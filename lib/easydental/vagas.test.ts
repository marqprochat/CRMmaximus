// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: {} as { from: (t: string) => unknown },
  load: vi.fn(),
  prestadores: vi.fn(),
  agendei: vi.fn(),
  audit: vi.fn(async (_entrada: unknown) => undefined),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.db }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("./store", () => ({ loadEasyDentalConnection: mocks.load }));
vi.mock("./catalog", () => ({ prestadoresDaConexao: mocks.prestadores }));
vi.mock("./transport", () => ({ requestAgendei: mocks.agendei }));
vi.mock("./agenda", () => ({ atualizarAgendaDoPaciente: vi.fn() }));

import {
  consultarVagas,
  dataDaResposta,
  hojeNaClinica,
  horaDaResposta,
  profissionaisParaVagas,
  somarDias,
} from "./vagas";
import type { ContextoDePaciente } from "./pacientes";

const org = "11111111-1111-4111-8111-111111111111";
const conexaoId = "33333333-3333-4333-8333-333333333333";
const contato = "44444444-4444-4444-8444-444444444444";
const outraConexao = "99999999-9999-4999-8999-999999999999";
const TOKEN = "token-secreto-da-reserva";
const AGORA = new Date("2026-12-17T15:00:00Z");

const contatoOk = { id: contato, phone_number: "+5511999998888", is_anonymized: false };

/** Banco falso: `contacts` e `easydental_patient_links` devolvem o que o teste pôs. */
function bancoFalso(opcoes: { contato?: unknown; vinculo?: unknown } = {}) {
  const filtros: Array<{ tabela: string; coluna: string; valor: unknown }> = [];
  const dados: Record<string, unknown> = {
    contacts: "contato" in opcoes ? opcoes.contato : contatoOk,
    easydental_patient_links: "vinculo" in opcoes ? opcoes.vinculo : { id_paciente: 7 },
  };
  const cadeia = (tabela: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c: any = {
      select: () => c,
      eq: (coluna: string, valor: unknown) => {
        filtros.push({ tabela, coluna, valor });
        return c;
      },
      maybeSingle: () => Promise.resolve({ data: dados[tabela] ?? null, error: null }),
    };
    return c;
  };
  return { db: { from: cadeia }, filtros };
}

const ctx = (extra: Partial<ContextoDePaciente> = {}): ContextoDePaciente => ({
  organizationId: org,
  userId: "22222222-2222-4222-8222-222222222222",
  role: "agent",
  requestId: "req-1",
  expectedConnectionId: conexaoId,
  ...extra,
});
const entrada = { contact_id: contato, id_paciente: 7, id_integracao: "int-1" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.db = bancoFalso().db;
  mocks.load.mockResolvedValue({
    id: conexaoId,
    active: true,
    timezone: "America/Sao_Paulo",
    agendei: { bearer: "b", parceiro: "p", ambiente: "tst" },
  });
  mocks.prestadores.mockResolvedValue([
    { id_prestador: 1, id_integracao: "int-1", nome: "Dra. Ana", unidade: "Centro" },
    { id_prestador: 2, id_integracao: "int-1", nome: "Dr. Bruno", unidade: "Centro" },
    { id_prestador: 3, id_integracao: "int-2", nome: "Dra. Carla", unidade: "Norte" },
  ]);
  mocks.agendei.mockImplementation(async (_cred: unknown, operacao: string) => {
    if (operacao === "token_reserva")
      return { success: true, total: 1, data: [{ cd_token: TOKEN }] };
    if (operacao === "reserva_datas")
      return {
        success: true,
        total: 4,
        data: [
          { dt_data: "2026-12-21", horarios: true },
          { dt_data: "2026-12-18T00:00:00", horarios: true },
          { dt_data: "2026-12-19", horarios: false },
          { dt_data: "2026-12-18", horarios: true },
        ],
      };
    return {
      success: true,
      total: 2,
      data: [
        {
          dt_data: "2026-12-21",
          horarios: [
            { dt_hora_ini: "14:30:00" },
            { dt_hora_ini: "08:00" },
            { dt_hora_ini: "08:00:00" },
          ],
        },
        { dt_data: "2026-12-22", horarios: [{ dt_hora_ini: "09:00" }] },
      ],
    };
  });
});

describe("funções puras", () => {
  it("hoje na clínica respeita o fuso (01:00 UTC ainda é o dia anterior em São Paulo)", () => {
    expect(hojeNaClinica(new Date("2026-12-17T01:00:00Z"), "America/Sao_Paulo")).toBe("2026-12-16");
    expect(hojeNaClinica(new Date("2026-12-17T15:00:00Z"), "America/Sao_Paulo")).toBe("2026-12-17");
  });
  it("soma dias atravessando o fim do ano", () => {
    expect(somarDias("2026-12-17", 30)).toBe("2027-01-16");
  });
  it("normaliza data e hora; o que não é data ou hora some", () => {
    expect(dataDaResposta("2026-12-18T00:00:00")).toBe("2026-12-18");
    expect(dataDaResposta("amanhã")).toBeNull();
    expect(horaDaResposta("2026-12-18T08:30:00")).toBe("08:30");
    expect(horaDaResposta("08:30:00")).toBe("08:30");
    expect(horaDaResposta("cedo")).toBeNull();
  });
});

describe("profissionaisParaVagas", () => {
  it("junta quem partilha o id de integração e não chama a Agendei", async () => {
    const r = await profissionaisParaVagas(ctx(), contato);
    expect(r).toEqual([
      { id_integracao: "int-1", nomes: ["Dra. Ana", "Dr. Bruno"], unidades: ["Centro"] },
      { id_integracao: "int-2", nomes: ["Dra. Carla"], unidades: ["Norte"] },
    ]);
    expect(mocks.agendei).not.toHaveBeenCalled();
  });
});

describe("consultarVagas", () => {
  it("abre a reserva com o paciente e o telefone do contato, e devolve só as datas livres", async () => {
    const r = await consultarVagas(ctx(), entrada, AGORA);
    expect(mocks.agendei.mock.calls[0]?.[1]).toBe("token_reserva");
    expect(mocks.agendei.mock.calls[0]?.[2]).toEqual({
      id_integracao: "int-1",
      id_paciente: 7,
      tx_ddi_celular: "55",
      tx_ddd_celular: "11",
      tx_fone_celular: "999998888",
    });
    expect(mocks.agendei.mock.calls[1]?.[1]).toBe("reserva_datas");
    expect(mocks.agendei.mock.calls[1]?.[2]).toEqual({
      cd_token: TOKEN,
      dt_ini: "2026-12-17",
      dt_fin: "2027-01-16",
    });
    // Sem repetição, em ordem, sem o dia sem horário.
    expect(r).toEqual({
      id_integracao: "int-1",
      datas: ["2026-12-18", "2026-12-21"],
      dia: null,
      horarios: [],
    });
    expect(mocks.agendei).toHaveBeenCalledTimes(2);
  });

  it("o token da reserva nunca sai da função: nem na resposta, nem na auditoria", async () => {
    const r = await consultarVagas(ctx(), entrada, AGORA);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(TOKEN);
  });

  it("com o dia, lê só os horários dele, em ordem e sem repetir, e não refaz a lista de datas", async () => {
    const r = await consultarVagas(ctx(), { ...entrada, dia: "2026-12-21" }, AGORA);
    expect(mocks.agendei.mock.calls.map((c) => c[1])).toEqual([
      "token_reserva",
      "reserva_horarios",
    ]);
    expect(mocks.agendei.mock.calls[1]?.[2]).toEqual({ cd_token: TOKEN, dt_ini: "2026-12-21" });
    expect(r).toEqual({
      id_integracao: "int-1",
      datas: [],
      dia: "2026-12-21",
      horarios: ["08:00", "14:30"],
    });
  });

  it("audita o que foi consultado, sem dado do paciente", async () => {
    await consultarVagas(ctx(), entrada, AGORA);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "easydental.slots_viewed",
        organizationId: org,
        resourceId: contato,
        metadata: expect.objectContaining({ id_paciente: 7, datas: 2, horarios: 0, dia: null }),
      }),
    );
  });

  it("profissional que a conexão não devolveu: 403, sem abrir reserva", async () => {
    await expect(
      consultarVagas(ctx(), { ...entrada, id_integracao: "de-outra-clinica" }, AGORA),
    ).rejects.toMatchObject({ status: 403 });
    expect(mocks.agendei).not.toHaveBeenCalled();
  });

  it("paciente que não é deste contato: 403, sem abrir reserva", async () => {
    mocks.db = bancoFalso({ vinculo: null }).db;
    await expect(consultarVagas(ctx(), entrada, AGORA)).rejects.toMatchObject({ status: 403 });
    expect(mocks.agendei).not.toHaveBeenCalled();
  });

  it("contato sem telefone válido: 422, sem abrir reserva", async () => {
    mocks.db = bancoFalso({ contato: { ...contatoOk, phone_number: "1234" } }).db;
    await expect(consultarVagas(ctx(), entrada, AGORA)).rejects.toMatchObject({
      code: "easydental_contact_phone",
      status: 422,
    });
    expect(mocks.agendei).not.toHaveBeenCalled();
  });

  it("dia inválido: 422 antes de qualquer leitura", async () => {
    await expect(consultarVagas(ctx(), { ...entrada, dia: "amanhã" }, AGORA)).rejects.toMatchObject(
      { status: 422 },
    );
    expect(mocks.agendei).not.toHaveBeenCalled();
  });

  it("viewer, contato de fora e conexão trocada são recusados sem tocar na Agendei", async () => {
    await expect(consultarVagas(ctx({ role: "viewer" }), entrada, AGORA)).rejects.toMatchObject({
      status: 403,
    });
    mocks.db = bancoFalso({ contato: null }).db;
    await expect(consultarVagas(ctx(), entrada, AGORA)).rejects.toMatchObject({ status: 403 });
    mocks.db = bancoFalso().db;
    await expect(
      consultarVagas(ctx({ expectedConnectionId: outraConexao }), entrada, AGORA),
    ).rejects.toMatchObject({ code: "easydental_connection_changed", status: 409 });
    expect(mocks.agendei).not.toHaveBeenCalled();
  });

  it("a Agendei não devolve o token: 422 local, sem seguir e sem auditar", async () => {
    mocks.agendei.mockResolvedValueOnce({ success: true, total: 0, data: [] });
    await expect(consultarVagas(ctx(), entrada, AGORA)).rejects.toMatchObject({
      code: "easydental_slots_unavailable",
      status: 422,
    });
    expect(mocks.agendei).toHaveBeenCalledTimes(1);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("falha do transporte na lista de datas sobe como está, sem auditar e sem tentar de novo", async () => {
    mocks.agendei
      .mockResolvedValueOnce({ success: true, total: 1, data: [{ cd_token: TOKEN }] })
      .mockRejectedValueOnce(new Error("rede"));
    await expect(consultarVagas(ctx(), entrada, AGORA)).rejects.toThrow("rede");
    expect(mocks.agendei).toHaveBeenCalledTimes(2);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("toda leitura de tabela do cliente filtra a organização", async () => {
    const { db, filtros } = bancoFalso();
    mocks.db = db;
    await consultarVagas(ctx(), entrada, AGORA);
    for (const tabela of new Set(filtros.map((f) => f.tabela)))
      expect(
        filtros.some(
          (f) => f.tabela === tabela && f.coluna === "organization_id" && f.valor === org,
        ),
      ).toBe(true);
  });
});
