// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const g = vi.hoisted(() => ({
  consultas: vi.fn(),
  conexao: vi.fn(),
  marcar: vi.fn(),
  alterar: vi.fn(),
  remarcar: vi.fn(),
  vagas: vi.fn(),
  profissionais: vi.fn(),
}));
vi.mock("@/lib/easydental/agenda", () => ({ consultasDoContato: g.consultas }));
vi.mock("@/lib/easydental/store", () => ({ loadEasyDentalConnection: g.conexao }));
vi.mock("@/lib/easydental/escritas", () => ({
  marcarConsulta: g.marcar,
  alterarConfirmacao: g.alterar,
  remarcarConsulta: g.remarcar,
}));
vi.mock("@/lib/easydental/vagas", () => ({
  consultarVagas: g.vagas,
  profissionaisParaVagas: g.profissionais,
}));

import { EasyDentalDomainError } from "@/lib/easydental/errors";
import type { McpContext } from "../types";
import {
  crmEasydentalAlterarConsulta,
  crmEasydentalMarcar,
  crmEasydentalPaciente,
  crmEasydentalVerVagas,
} from "./easydental";

const CONTATO = "00000000-0000-4000-8000-000000000001";
const ctx = (extra: Partial<McpContext> = {}) =>
  ({
    organizationId: "org-1",
    role: "ai_operator",
    actor: { type: "agent", id: "run-1" },
    apiTokenId: "tok-1",
    requestId: "req-1",
    supabase: {},
    contatoDoTurno: CONTATO,
    ...extra,
  }) as unknown as McpContext;

const consulta = (id: number, startsAt: string) => ({
  id_agenda_item: id,
  id_paciente: 7,
  starts_at: startsAt,
  ends_at: startsAt,
  prestador: "Dra. Ana",
  unidade: "Centro",
  cd_status: "PEN",
  situacao: "pending",
  synced_at: null,
});

const run = (
  tool: { handler: (i: never, c: McpContext) => Promise<unknown> },
  input: unknown,
  c = ctx(),
) => tool.handler(input as never, c) as Promise<Record<string, unknown>>;

beforeEach(() => {
  vi.clearAllMocks();
  g.conexao.mockResolvedValue({ id: "conn-1", timezone: "America/Sao_Paulo" });
  g.consultas.mockResolvedValue({ pacientes: [7], proximas: [], historico: [] });
});

describe("contrato comum", () => {
  it("nenhuma ferramenta deixa o modelo escolher o contato, a organização ou o papel", () => {
    for (const t of [
      crmEasydentalPaciente,
      crmEasydentalVerVagas,
      crmEasydentalMarcar,
      crmEasydentalAlterarConsulta,
    ]) {
      const campos = Object.keys(t.inputSchema);
      expect(campos).not.toContain("contact_id");
      expect(campos).not.toContain("organization_id");
      expect(campos).not.toContain("role");
    }
  });

  it("escrita é do agente publicado; leitura, de agente", () => {
    expect(crmEasydentalMarcar.category).toBe("write");
    expect(crmEasydentalAlterarConsulta.requiresRole).toBe("ai_operator");
    expect(crmEasydentalPaciente.category).toBe("read");
    expect(crmEasydentalVerVagas.requiresRole).toBe("agent");
  });

  it("sem contato do turno (fora de uma conversa), nenhuma ferramenta chama a agenda", async () => {
    const semConversa = ctx({ contatoDoTurno: undefined });
    for (const [t, entrada] of [
      [crmEasydentalPaciente, {}],
      [crmEasydentalVerVagas, { id_integracao: "int-1" }],
      [crmEasydentalMarcar, { id_integracao: "int-1", dia: "2026-12-21", hora: "08:30" }],
      [crmEasydentalAlterarConsulta, { id_agenda_item: 55, acao: "cancelar" }],
    ] as const) {
      expect(await run(t as never, entrada, semConversa)).toMatchObject({
        motivo: "sem_conversa",
      });
    }
    expect(g.marcar).not.toHaveBeenCalled();
    expect(g.alterar).not.toHaveBeenCalled();
    expect(g.vagas).not.toHaveBeenCalled();
    expect(g.consultas).not.toHaveBeenCalled();
  });
});

describe("crm_easydental_paciente", () => {
  it("módulo sem conexão: diz que não está configurado", async () => {
    g.conexao.mockResolvedValue(null);
    expect(await run(crmEasydentalPaciente, {})).toMatchObject({
      vinculado: false,
      motivo: "nao_configurado",
    });
  });

  it("contato sem paciente vinculado: orienta a vincular", async () => {
    g.consultas.mockResolvedValue({ pacientes: [], proximas: [], historico: [] });
    expect(await run(crmEasydentalPaciente, {})).toMatchObject({
      vinculado: false,
      motivo: "sem_paciente",
    });
  });

  it("traz as próximas consultas no fuso da clínica, no máximo 5, só do contato do turno", async () => {
    g.consultas.mockResolvedValue({
      pacientes: [7],
      proximas: Array.from({ length: 7 }, (_, i) => consulta(50 + i, "2026-12-22T11:30:00.000Z")),
      historico: [],
    });
    const r = await run(crmEasydentalPaciente, {});
    expect(g.consultas).toHaveBeenCalledWith({}, "org-1", "conn-1", CONTATO);
    expect(r.vinculado).toBe(true);
    const proximas = r.proximas as Array<Record<string, unknown>>;
    expect(proximas).toHaveLength(5);
    expect(proximas[0]).toMatchObject({
      id_agenda_item: 50,
      dia: "2026-12-22",
      hora: "08:30",
      profissional: "Dra. Ana",
      unidade: "Centro",
      situacao: "pending",
    });
    expect(JSON.stringify(r)).not.toMatch(/cpf|nome_completo|telefone/i);
  });
});

describe("crm_easydental_ver_vagas", () => {
  it("sem profissional: lista os profissionais, limitando", async () => {
    g.profissionais.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => ({ id_integracao: `i${i}`, nomes: [], unidades: [] })),
    );
    const r = await run(crmEasydentalVerVagas, {});
    expect(r.profissionais).toHaveLength(20);
    expect(r.ha_mais).toBe(true);
    expect(g.profissionais.mock.calls[0]?.[1]).toBe(CONTATO);
    expect(g.profissionais.mock.calls[0]?.[0]).toMatchObject({
      atorDeAgente: true,
      role: "ai_operator",
    });
  });

  it("com profissional: devolve as datas (limitadas); com dia: os horários", async () => {
    g.vagas.mockResolvedValueOnce({
      id_integracao: "int-1",
      datas: Array.from(
        { length: 14 },
        (_, i) => `2026-12-${String(10 + i).padStart(2, "0")}`,
      ),
      dia: null,
      horarios: [],
    });
    const datas = await run(crmEasydentalVerVagas, { id_integracao: "int-1" });
    expect(datas.datas).toHaveLength(10);
    expect(datas.ha_mais).toBe(true);
    expect(g.vagas.mock.calls[0]?.[1]).toEqual({
      contact_id: CONTATO,
      id_paciente: 7,
      id_integracao: "int-1",
    });

    g.vagas.mockResolvedValueOnce({
      id_integracao: "int-1",
      datas: [],
      dia: "2026-12-21",
      horarios: ["08:30", "09:00"],
    });
    expect(
      await run(crmEasydentalVerVagas, { id_integracao: "int-1", dia: "2026-12-21" }),
    ).toEqual({ dia: "2026-12-21", horarios: ["08:30", "09:00"] });
  });

  it("dois pacientes no contato: pede para escolher, sem consultar a agenda", async () => {
    g.consultas.mockResolvedValue({ pacientes: [7, 8], proximas: [], historico: [] });
    expect(await run(crmEasydentalVerVagas, { id_integracao: "int-1" })).toMatchObject({
      feito: false,
      motivo: "mais_de_um_paciente",
      pacientes: [7, 8],
    });
    expect(g.vagas).not.toHaveBeenCalled();
  });

  it("paciente que o modelo informa e não é deste contato: recusa", async () => {
    expect(
      await run(crmEasydentalVerVagas, { id_integracao: "int-1", id_paciente: 99 }),
    ).toMatchObject({ motivo: "paciente_de_outro_contato" });
    expect(g.vagas).not.toHaveBeenCalled();
  });

  it("erro de negócio da agenda vira resposta, não derruba o turno; erro de infraestrutura sobe", async () => {
    g.vagas.mockRejectedValueOnce(
      new EasyDentalDomainError("easydental_invalid_day", 422, "Escolha um dia válido."),
    );
    expect(await run(crmEasydentalVerVagas, { id_integracao: "int-1", dia: "x" })).toMatchObject({
      feito: false,
      motivo: "easydental_invalid_day",
    });
    g.vagas.mockRejectedValueOnce(new Error("postgres://segredo"));
    await expect(run(crmEasydentalVerVagas, { id_integracao: "int-1" })).rejects.toThrow();
  });
});

describe("crm_easydental_marcar", () => {
  const entrada = { id_integracao: "int-1", dia: "2026-12-21", hora: "08:30" };

  it("marca para o contato do turno, como agente, com a chave de idempotência da chamada", async () => {
    g.marcar.mockResolvedValue({ situacao: "confirmado", recibo_id: "r-1", id_agenda_item: 700 });
    const r = await run(crmEasydentalMarcar, entrada, ctx({ idempotencyKey: "chave-abcdefgh" }));
    expect(r).toMatchObject({ feito: true, id_agenda_item: 700 });
    expect(g.marcar.mock.calls[0]?.[0]).toMatchObject({
      organizationId: "org-1",
      role: "ai_operator",
      atorDeAgente: true,
    });
    expect(g.marcar.mock.calls[0]?.[1]).toEqual({
      contact_id: CONTATO,
      id_paciente: 7,
      ...entrada,
    });
    expect(g.marcar.mock.calls[0]?.[2]).toEqual({ chave: "chave-abcdefgh" });
  });

  it("a agenda não gravou: diz isso, para o modelo não afirmar sucesso", async () => {
    g.marcar.mockResolvedValue({
      situacao: "nao_gravou",
      recibo_id: "r-1",
      motivo: "EASYDENTAL_REJECTED",
    });
    const r = await run(crmEasydentalMarcar, entrada);
    expect(r).toMatchObject({ feito: false, motivo: "EASYDENTAL_REJECTED" });
    expect(String(r.mensagem)).toContain("NÃO gravou");
  });

  it("sem resposta: incerto, e a mensagem proíbe repetir e afirmar", async () => {
    g.marcar.mockResolvedValue({ situacao: "incerto", recibo_id: "r-1" });
    const r = await run(crmEasydentalMarcar, entrada);
    expect(r).toMatchObject({ feito: false, incerto: true });
    expect(String(r.mensagem)).toMatch(/NÃO tente de novo/);
    expect(String(r.mensagem)).toMatch(/NÃO diga que deu certo/);
  });

  it("sem paciente vinculado: não chega a tentar marcar", async () => {
    g.consultas.mockResolvedValue({ pacientes: [], proximas: [], historico: [] });
    expect(await run(crmEasydentalMarcar, entrada)).toMatchObject({ motivo: "sem_paciente" });
    expect(g.marcar).not.toHaveBeenCalled();
  });

  it("recusa de negócio (dia passado) volta como resposta", async () => {
    g.marcar.mockRejectedValue(
      new EasyDentalDomainError("easydental_past_day", 422, "Escolha um dia que ainda não passou."),
    );
    expect(await run(crmEasydentalMarcar, entrada)).toMatchObject({
      feito: false,
      motivo: "easydental_past_day",
    });
  });
});

describe("crm_easydental_alterar_consulta", () => {
  it("confirmar e cancelar passam o booleano certo, para o contato do turno", async () => {
    g.alterar.mockResolvedValue({ situacao: "confirmado", recibo_id: "r-1", id_agenda_item: 55 });
    await run(crmEasydentalAlterarConsulta, { id_agenda_item: 55, acao: "confirmar" });
    await run(crmEasydentalAlterarConsulta, { id_agenda_item: 55, acao: "cancelar" });
    expect(g.alterar.mock.calls[0]?.[1]).toEqual({
      contact_id: CONTATO,
      id_agenda_item: 55,
      confirmar: true,
    });
    expect(g.alterar.mock.calls[1]?.[1]).toMatchObject({ confirmar: false });
    expect(g.alterar.mock.calls[0]?.[0]).toMatchObject({ atorDeAgente: true });
  });

  it("remarcar exige dia e hora e nunca chama a agenda sem eles", async () => {
    expect(
      await run(crmEasydentalAlterarConsulta, {
        id_agenda_item: 55,
        acao: "remarcar",
        dia: "2026-12-23",
      }),
    ).toMatchObject({ feito: false, motivo: "faltou_dia_e_hora" });
    expect(g.remarcar).not.toHaveBeenCalled();
  });

  it("remarcar chama a remarcação e repassa o profissional, se vier", async () => {
    g.remarcar.mockResolvedValue({
      situacao: "confirmado",
      recibo_id: "r-2",
      id_agenda_item: 800,
    });
    const r = await run(crmEasydentalAlterarConsulta, {
      id_agenda_item: 55,
      acao: "remarcar",
      dia: "2026-12-23",
      hora: "10:00",
      id_integracao: "int-2",
    });
    expect(r).toMatchObject({ feito: true, id_agenda_item: 800 });
    expect(g.remarcar.mock.calls[0]?.[1]).toEqual({
      contact_id: CONTATO,
      id_agenda_item: 55,
      dia: "2026-12-23",
      hora: "10:00",
      id_integracao: "int-2",
    });
    expect(g.alterar).not.toHaveBeenCalled();
  });

  it("nova marcada e antiga que não saiu: avisa a equipe e proíbe cancelar de novo", async () => {
    g.remarcar.mockResolvedValue({
      situacao: "duas_consultas",
      recibo_id: "r-3",
      id_agenda_item: 800,
    });
    const r = await run(crmEasydentalAlterarConsulta, {
      id_agenda_item: 55,
      acao: "remarcar",
      dia: "2026-12-23",
      hora: "10:00",
    });
    expect(r).toMatchObject({ incerto: true });
    expect(String(r.mensagem)).toMatch(/NÃO tente cancelar de novo/);
  });

  it("consulta de outro paciente/contato: a recusa do serviço volta como resposta", async () => {
    g.alterar.mockRejectedValue(
      new EasyDentalDomainError("easydental_forbidden", 403, "Esta consulta não é deste contato."),
    );
    expect(
      await run(crmEasydentalAlterarConsulta, { id_agenda_item: 55, acao: "cancelar" }),
    ).toMatchObject({ feito: false, motivo: "easydental_forbidden" });
  });
});
