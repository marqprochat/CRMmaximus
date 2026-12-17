// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: {} as { from: (t: string) => unknown },
  load: vi.fn(),
  prestadores: vi.fn(),
  agendei: vi.fn(),
  agenda: vi.fn(),
  audit: vi.fn(async (_entrada: unknown) => undefined),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.db }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("./store", () => ({ loadEasyDentalConnection: mocks.load }));
vi.mock("./catalog", () => ({ prestadoresDaConexao: mocks.prestadores }));
vi.mock("./transport", () => ({ requestAgendei: mocks.agendei }));
vi.mock("./agenda", () => ({ atualizarAgendaDoPaciente: mocks.agenda }));

import {
  buscarPacientesDoContato,
  mascararCpf,
  telefoneNacional,
  vincularPaciente,
  type ContextoDePaciente,
} from "./pacientes";

const org = "11111111-1111-4111-8111-111111111111";
const conexaoId = "33333333-3333-4333-8333-333333333333";
const contato = "44444444-4444-4444-8444-444444444444";
const outroContato = "55555555-5555-4555-8555-555555555555";

interface Dados {
  [chave: string]: { data?: unknown; error?: unknown } | undefined;
}
/** Banco falso: cada tabela devolve o que o teste pôs; grava o que foi escrito e filtrado. */
function bancoFalso(dados: Dados) {
  const gravados: Array<{ tabela: string; linha: unknown }> = [];
  const filtros: Array<{ tabela: string; coluna: string; valor: unknown }> = [];
  const cadeia = (tabela: string) => {
    const lista = () =>
      Promise.resolve({ data: dados[tabela]?.data ?? null, error: dados[tabela]?.error ?? null });
    const um = () => {
      const especifico = dados[`${tabela}:um`] ?? dados[tabela];
      return Promise.resolve({ data: especifico?.data ?? null, error: especifico?.error ?? null });
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c: any = {
      select: () => c,
      in: () => c,
      limit: () => c,
      order: () => c,
      eq: (coluna: string, valor: unknown) => {
        filtros.push({ tabela, coluna, valor });
        return c;
      },
      upsert: (linha: unknown) => {
        gravados.push({ tabela, linha });
        return Promise.resolve({ error: dados[`${tabela}:upsert`]?.error ?? null });
      },
      maybeSingle: um,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      then: (ok: any, ko: any) => lista().then(ok, ko),
    };
    return c;
  };
  return { db: { from: cadeia }, gravados, filtros };
}

const ctx = (extra: Partial<ContextoDePaciente> = {}): ContextoDePaciente => ({
  organizationId: org,
  userId: "22222222-2222-4222-8222-222222222222",
  role: "agent",
  requestId: "req-1",
  expectedConnectionId: conexaoId,
  ...extra,
});

const contatoOk = { id: contato, phone_number: "+5511999998888", is_anonymized: false };
const paciente = {
  id_paciente: 7,
  tx_nome: "Paciente Teste",
  dt_nascimento: "2000-01-31",
  tx_cpf: "12345678901",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.load.mockResolvedValue({
    id: conexaoId,
    active: true,
    timezone: "America/Sao_Paulo",
    agendei: { bearer: "b", parceiro: "p", ambiente: "tst" },
  });
  mocks.prestadores.mockResolvedValue([
    { id_prestador: 1, id_integracao: "int-1" },
    { id_prestador: 2, id_integracao: "int-1" },
  ]);
  mocks.agendei.mockResolvedValue({ success: true, total: 1, data: [paciente] });
  mocks.agenda.mockResolvedValue({ examined: 1, ignored: 0, incompleta: false, falhas: 0 });
});

describe("mascararCpf e telefoneNacional", () => {
  it("mostra só o fim do CPF e recusa o que não tem 11 dígitos", () => {
    expect(mascararCpf("12345678901")).toBe("***.***.*89-01");
    expect(mascararCpf("123.456.789-01")).toBe("***.***.*89-01");
    expect(mascararCpf("123")).toBeNull();
    expect(mascararCpf(undefined)).toBeNull();
  });
  it("tira o 55 do WhatsApp e deixa o número nacional", () => {
    expect(telefoneNacional("+55 (11) 99999-8888")).toBe("11999998888");
    expect(telefoneNacional("1133334444")).toBe("1133334444");
  });
});

describe("buscarPacientesDoContato", () => {
  it("procura uma vez por id de integração distinto e nunca devolve o CPF cru", async () => {
    const { db } = bancoFalso({
      contacts: { data: contatoOk },
      easydental_patient_links: { data: [] },
    });
    mocks.db = db;
    const r = await buscarPacientesDoContato(ctx(), contato);
    expect(mocks.agendei).toHaveBeenCalledTimes(1);
    expect(mocks.agendei.mock.calls[0]?.[2]).toEqual({
      id_integracao: "int-1",
      tx_fone_cel: "11999998888",
    });
    expect(r).toEqual([
      {
        id_paciente: 7,
        nome: "Paciente Teste",
        nascimento: "2000-01-31",
        cpf_mascarado: "***.***.*89-01",
        vinculado_ao_contato: null,
      },
    ]);
    expect(JSON.stringify(r)).not.toContain("12345678901");
  });
  it("diz a que contato o paciente já está ligado", async () => {
    const { db } = bancoFalso({
      contacts: { data: contatoOk },
      easydental_patient_links: { data: [{ id_paciente: 7, contact_id: outroContato }] },
    });
    mocks.db = db;
    const r = await buscarPacientesDoContato(ctx(), contato);
    expect(r[0]?.vinculado_ao_contato).toBe(outroContato);
  });
  it("telefone curto: recusa sem chamar a Agendei", async () => {
    const { db } = bancoFalso({
      contacts: { data: { ...contatoOk, phone_number: "123" } },
    });
    mocks.db = db;
    await expect(buscarPacientesDoContato(ctx(), contato)).rejects.toMatchObject({
      code: "easydental_contact_phone",
      status: 422,
    });
    expect(mocks.agendei).not.toHaveBeenCalled();
  });
  it("contato anonimizado ou de outra empresa não abre a busca", async () => {
    mocks.db = bancoFalso({ contacts: { data: { ...contatoOk, is_anonymized: true } } }).db;
    await expect(buscarPacientesDoContato(ctx(), contato)).rejects.toMatchObject({ status: 403 });
    mocks.db = bancoFalso({ contacts: { data: null } }).db;
    await expect(buscarPacientesDoContato(ctx(), contato)).rejects.toMatchObject({ status: 403 });
    expect(mocks.agendei).not.toHaveBeenCalled();
  });
  it("viewer não procura paciente", async () => {
    mocks.db = bancoFalso({ contacts: { data: contatoOk } }).db;
    await expect(buscarPacientesDoContato(ctx({ role: "viewer" }), contato)).rejects.toMatchObject({
      status: 403,
    });
    expect(mocks.agendei).not.toHaveBeenCalled();
  });
  it("a conexão da tela precisa ser a atual", async () => {
    mocks.db = bancoFalso({ contacts: { data: contatoOk } }).db;
    await expect(
      buscarPacientesDoContato(ctx({ expectedConnectionId: outroContato }), contato),
    ).rejects.toMatchObject({ code: "easydental_connection_changed", status: 409 });
  });
});

describe("vincularPaciente", () => {
  const entrada = { id_paciente: 7, contact_id: contato };

  it("vincula o paciente que a Agendei achou pelo telefone, audita e lê a agenda", async () => {
    const { db, gravados } = bancoFalso({
      contacts: { data: contatoOk },
      easydental_patient_links: { data: [] },
      "easydental_patient_links:um": { data: null },
    });
    mocks.db = db;
    const r = await vincularPaciente(ctx(), entrada);
    expect(gravados).toHaveLength(1);
    expect(gravados[0]?.linha).toMatchObject({
      organization_id: org,
      connection_id: conexaoId,
      id_paciente: 7,
      contact_id: contato,
      lead_id: null,
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "easydental.patient_linked",
        organizationId: org,
        resourceId: contato,
      }),
    );
    // A primeira leitura da agenda é linha de base: não dispara automação.
    expect(mocks.agenda.mock.calls[0]?.[3]).toEqual({ bootstrap: true });
    expect(r).toMatchObject({ linked: true, agenda_pendente: false });
  });

  it("falha ao ler a agenda NÃO desfaz o vínculo: avisa que a agenda está pendente", async () => {
    const { db, gravados } = bancoFalso({
      contacts: { data: contatoOk },
      easydental_patient_links: { data: [] },
      "easydental_patient_links:um": { data: null },
    });
    mocks.db = db;
    mocks.agenda.mockRejectedValueOnce(new Error("rede"));
    const r = await vincularPaciente(ctx(), entrada);
    expect(gravados).toHaveLength(1);
    expect(r.agenda_pendente).toBe(true);
  });

  it("paciente que não aparece pelo telefone do contato: recusa e não grava", async () => {
    const { db, gravados } = bancoFalso({
      contacts: { data: contatoOk },
      easydental_patient_links: { data: [] },
    });
    mocks.db = db;
    mocks.agendei.mockResolvedValue({ success: true, total: 0, data: [] });
    await expect(vincularPaciente(ctx(), entrada)).rejects.toMatchObject({ status: 403 });
    expect(gravados).toHaveLength(0);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("vínculo manual é da gestão: atendente é recusado sem tocar na Agendei", async () => {
    const { db, gravados } = bancoFalso({ contacts: { data: contatoOk } });
    mocks.db = db;
    await expect(vincularPaciente(ctx(), { ...entrada, manual: true })).rejects.toMatchObject({
      status: 403,
    });
    expect(mocks.agendei).not.toHaveBeenCalled();
    expect(gravados).toHaveLength(0);
  });

  it("gestão vincula manualmente sem a busca pelo telefone", async () => {
    const { db, gravados } = bancoFalso({
      contacts: { data: contatoOk },
      "easydental_patient_links:um": { data: null },
    });
    mocks.db = db;
    const r = await vincularPaciente(ctx({ role: "manager" }), { ...entrada, manual: true });
    expect(mocks.agendei).not.toHaveBeenCalled();
    expect(gravados).toHaveLength(1);
    expect(r.linked).toBe(true);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ manual: true }) }),
    );
  });

  it("paciente já ligado a outro contato: 409, sem sobrescrever", async () => {
    const { db, gravados } = bancoFalso({
      contacts: { data: contatoOk },
      easydental_patient_links: { data: [] },
      "easydental_patient_links:um": { data: { contact_id: outroContato } },
    });
    mocks.db = db;
    await expect(vincularPaciente(ctx(), entrada)).rejects.toMatchObject({
      code: "easydental_patient_already_linked",
      status: 409,
    });
    expect(gravados).toHaveLength(0);
  });

  it("negócio de outro contato é recusado", async () => {
    const { db, gravados } = bancoFalso({
      contacts: { data: contatoOk },
      crm_leads: { data: { id: "l1", contact_id: outroContato } },
    });
    mocks.db = db;
    await expect(
      vincularPaciente(ctx(), { ...entrada, lead_id: "66666666-6666-4666-8666-666666666666" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(gravados).toHaveLength(0);
  });

  it("toda leitura de tabela do cliente filtra a organização", async () => {
    const { db, filtros } = bancoFalso({
      contacts: { data: contatoOk },
      easydental_patient_links: { data: [] },
      "easydental_patient_links:um": { data: null },
    });
    mocks.db = db;
    await vincularPaciente(ctx(), entrada);
    const tabelas = new Set(filtros.map((f) => f.tabela));
    for (const tabela of tabelas)
      expect(
        filtros.some(
          (f) => f.tabela === tabela && f.coluna === "organization_id" && f.valor === org,
        ),
      ).toBe(true);
  });
});
