// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  bancoFalsoDoEasyDental,
  type BancoFalso,
} from "../../tests/helpers/banco-falso-do-easydental";
import { EasyDentalError } from "./errors";

const g = vi.hoisted(() => ({
  agendei: vi.fn(),
  projetar: vi.fn(),
  audit: vi.fn(),
  catalogo: vi.fn(),
  conexao: vi.fn(),
  contato: vi.fn(),
  loadStore: vi.fn(),
  banco: null as unknown,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => g.banco }));
vi.mock("@/lib/audit", () => ({ audit: g.audit }));
vi.mock("./transport", () => ({ requestAgendei: g.agendei }));
vi.mock("./catalog", () => ({ prestadoresDaConexao: g.catalogo }));
vi.mock("./store", () => ({ loadEasyDentalConnection: g.loadStore }));
vi.mock("./pacientes", async (original) => ({
  ...(await original<typeof import("./pacientes")>()),
  carregarContato: g.contato,
  carregarConexao: g.conexao,
}));
vi.mock("./projection", async (original) => ({
  ...(await original<typeof import("./projection")>()),
  projetarAgendamento: g.projetar,
}));

import {
  alterarConfirmacao,
  conferirOperacao,
  liberarOperacao,
  marcarConsulta,
  operacoesPendentesDoContato,
  reconciliarPendentes,
  remarcarConsulta,
} from "./escritas";

const CONTATO = "00000000-0000-4000-8000-000000000001";
const AGORA = new Date("2026-12-18T15:00:00.000Z");
const TOKEN = "cd-token-secreto-123";
const conexao = {
  id: "conn-1",
  active: true,
  timezone: "America/Sao_Paulo",
  agendei: { bearer: "b", parceiro: "p", ambiente: "tst" },
};
const ctx = (role = "agent") => ({
  organizationId: "org-1",
  userId: "user-1",
  role,
  requestId: "req-1",
  expectedConnectionId: "conn-1",
});
const MARCAR = {
  contact_id: CONTATO,
  id_paciente: 7,
  id_integracao: "int-1",
  dia: "2026-12-21",
  hora: "08:30",
};

type Passo = unknown;
let roteiro: Record<string, Passo | Passo[]>;
let banco: BancoFalso;

const resp = (data: unknown[]) => ({ success: true, total: data.length, data });
const linhaDaAgenda = (id: number, hora: string, extra: Record<string, unknown> = {}) => ({
  id_agenda_item: id,
  id_paciente: 7,
  dt_data: "2026-12-21",
  dt_hora_ini: hora,
  dt_hora_fin: "23:59",
  cd_status: "PEN",
  tx_unidade_atendimento: "Unidade A",
  tx_prestador: "Dra. Exemplo",
  ...extra,
});
const timeout = () => new EasyDentalError("EASYDENTAL_TIMEOUT", 504, true);
const recusa = () =>
  new EasyDentalError("EASYDENTAL_REJECTED", 422, false, undefined, "dt_hora_ini");

const chamadas = (op: string) =>
  g.agendei.mock.calls.filter((c) => c[1] === op).map((c) => c[2] as Record<string, unknown>);
const operacoes = () => banco.tabelas.easydental_operations!;

const consulta55 = {
  organization_id: "org-1",
  connection_id: "conn-1",
  id_agenda_item: 55,
  id_paciente: 7,
  id_integracao: "int-1",
  cd_status: "PEN",
  remote_data: { startsAt: "2026-12-22T11:30:00.000Z" },
  synced_at: "2026-12-18T10:00:00.000Z",
};

function preparar(seed: Record<string, Array<Record<string, unknown>>> = {}) {
  banco = bancoFalsoDoEasyDental({
    easydental_patient_links: [
      { organization_id: "org-1", connection_id: "conn-1", contact_id: CONTATO, id_paciente: 7 },
    ],
    ...seed,
  });
  g.banco = banco;
}

beforeEach(() => {
  vi.clearAllMocks();
  preparar();
  roteiro = {};
  g.agendei.mockImplementation(async (_cred: unknown, op: string, input: unknown) => {
    const r = roteiro[op];
    if (r === undefined) throw new Error(`sem roteiro para ${op}`);
    const passo = Array.isArray(r) ? (r.length > 1 ? r.shift() : r[0]) : r;
    const v = typeof passo === "function" ? (passo as (i: unknown) => unknown)(input) : passo;
    if (v instanceof Error) throw v;
    return v;
  });
  g.conexao.mockResolvedValue(conexao);
  g.loadStore.mockResolvedValue(conexao);
  g.contato.mockResolvedValue({ id: CONTATO, phone_number: "5511987654321" });
  g.catalogo.mockResolvedValue([{ id_integracao: "int-1" }]);
  g.projetar.mockResolvedValue({ linkId: "l", appointmentId: null });
});

const reservaOk = () => ({
  token_reserva: resp([{ cd_token: TOKEN }]),
  reserva_criar: resp([{ id_agenda_item: 700, dt_data: "2026-12-21", dt_hora_ini: "08:30" }]),
});

describe("marcarConsulta", () => {
  it("marca, fecha o recibo como confirmado, espelha a consulta e audita sem vazar o token", async () => {
    roteiro = reservaOk();
    const r = await marcarConsulta(ctx(), MARCAR, { chave: "chave-1234", agora: AGORA });
    expect(r).toMatchObject({ situacao: "confirmado", id_agenda_item: 700 });
    expect(chamadas("reserva_criar")).toEqual([
      { cd_token: TOKEN, dt_data: "2026-12-21", dt_hora_ini: "08:30", tx_fone_cel: "11987654321" },
    ]);
    expect(operacoes()[0]).toMatchObject({
      state: "confirmed",
      operation: "marcar",
      result: { id_agenda_item: 700 },
    });
    expect(g.projetar).toHaveBeenCalledTimes(1);
    expect(g.audit.mock.calls[0]?.[0]).toMatchObject({
      action: "easydental.appointment_booked",
      organizationId: "org-1",
      resourceId: CONTATO,
    });
    expect(JSON.stringify([banco.tabelas, g.audit.mock.calls])).not.toContain(TOKEN);
  });

  it("quando quem marca é o agente de IA, o id do run NÃO vira usuário na auditoria", async () => {
    roteiro = reservaOk();
    await marcarConsulta(
      { ...ctx("ai_operator"), userId: "run-do-agente", atorDeAgente: true },
      MARCAR,
      { chave: "chave-agente", agora: AGORA },
    );
    const chamada = g.audit.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(chamada).toMatchObject({ action: "easydental.appointment_booked", organizationId: "org-1" });
    expect(chamada).not.toHaveProperty("actorUserId");
    expect(chamada.metadata).toMatchObject({ ator: "agente_de_ia" });
  });

  it("uma pessoa continua auditada como usuário", async () => {
    roteiro = reservaOk();
    await marcarConsulta(ctx(), MARCAR, { chave: "chave-pessoa", agora: AGORA });
    const chamada = g.audit.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(chamada).toMatchObject({ actorUserId: "user-1" });
    expect(chamada.metadata).not.toHaveProperty("ator");
  });

  it("o mesmo clique repetido (mesma chave) devolve o mesmo resultado e NÃO envia de novo", async () => {
    roteiro = reservaOk();
    const a = await marcarConsulta(ctx(), MARCAR, { chave: "chave-1234", agora: AGORA });
    const b = await marcarConsulta(ctx(), MARCAR, { chave: "chave-1234", agora: AGORA });
    expect(b).toEqual(a);
    expect(chamadas("reserva_criar")).toHaveLength(1);
    expect(chamadas("token_reserva")).toHaveLength(1);
    expect(operacoes()).toHaveLength(1);
  });

  it("recusa certa da Agendei: não gravou, com o motivo local, e o horário fica livre para outra tentativa", async () => {
    roteiro = { ...reservaOk(), reserva_criar: recusa() };
    const r = await marcarConsulta(ctx(), MARCAR, { chave: "chave-1111", agora: AGORA });
    expect(r).toMatchObject({
      situacao: "nao_gravou",
      motivo: "EASYDENTAL_REJECTED",
      campo: "dt_hora_ini",
    });
    expect(operacoes()[0]?.state).toBe("rejected");
    roteiro = reservaOk();
    const outra = await marcarConsulta(ctx(), MARCAR, { chave: "chave-2222", agora: AGORA });
    expect(outra.situacao).toBe("confirmado");
    expect(chamadas("reserva_criar")).toHaveLength(2);
  });

  it("falha ao abrir a reserva: não gravou, com certeza, e nada foi enviado", async () => {
    roteiro = { token_reserva: timeout() };
    const r = await marcarConsulta(ctx(), MARCAR, { agora: AGORA });
    expect(r).toMatchObject({ situacao: "nao_gravou", motivo: "EASYDENTAL_TIMEOUT" });
    expect(chamadas("reserva_criar")).toHaveLength(0);
    expect(operacoes()[0]?.state).toBe("rejected");
  });

  it("timeout depois do envio: confere na agenda e, achando a consulta nova, confirma sem reenviar", async () => {
    roteiro = {
      ...reservaOk(),
      reserva_criar: timeout(),
      reserva_listar: resp([linhaDaAgenda(701, "08:30")]),
    };
    const r = await marcarConsulta(ctx(), MARCAR, { agora: AGORA });
    expect(r).toMatchObject({ situacao: "confirmado", id_agenda_item: 701 });
    expect(chamadas("reserva_criar")).toHaveLength(1);
    expect(operacoes()[0]?.state).toBe("confirmed");
    expect(g.audit.mock.calls.at(-1)?.[0]).toMatchObject({
      action: "easydental.appointment_booked",
      metadata: expect.objectContaining({ conferido_na_agenda: true }),
    });
  });

  it("timeout sem prova na agenda: INCERTO, e o horário fica preso — outra tentativa não envia", async () => {
    roteiro = { ...reservaOk(), reserva_criar: timeout(), reserva_listar: resp([]) };
    const r = await marcarConsulta(ctx(), MARCAR, { chave: "chave-1111", agora: AGORA });
    expect(r.situacao).toBe("incerto");
    expect(operacoes()[0]?.state).toBe("uncertain");
    expect(g.audit.mock.calls.at(-1)?.[0]).toMatchObject({
      action: "easydental.operation_uncertain",
    });

    const outra = await marcarConsulta(ctx(), MARCAR, { chave: "chave-2222", agora: AGORA });
    expect(outra).toMatchObject({ situacao: "incerto", recibo_id: r.recibo_id });
    expect(chamadas("reserva_criar")).toHaveLength(1);
    expect(chamadas("token_reserva")).toHaveLength(1);
  });

  it("se a conferência também falha, continua incerto (nunca presume sucesso nem fracasso)", async () => {
    roteiro = { ...reservaOk(), reserva_criar: timeout(), reserva_listar: timeout() };
    const r = await marcarConsulta(ctx(), MARCAR, { agora: AGORA });
    expect(r.situacao).toBe("incerto");
    expect(operacoes()[0]?.state).toBe("uncertain");
  });

  it("uma consulta que o paciente JÁ tinha no mesmo horário não é tomada como a nova", async () => {
    preparar({
      easydental_appointment_links: [
        {
          organization_id: "org-1",
          connection_id: "conn-1",
          id_agenda_item: 900,
          id_paciente: 7,
          synced_at: "2000-01-01T00:00:00.000Z",
        },
      ],
    });
    roteiro = {
      ...reservaOk(),
      reserva_criar: timeout(),
      reserva_listar: resp([linhaDaAgenda(900, "08:30")]),
    };
    const r = await marcarConsulta(ctx(), MARCAR, { agora: AGORA });
    expect(r.situacao).toBe("incerto");
  });

  it("duas consultas no mesmo horário na leitura: não dá para saber qual é a nova — incerto", async () => {
    roteiro = {
      ...reservaOk(),
      reserva_criar: timeout(),
      reserva_listar: resp([linhaDaAgenda(701, "08:30"), linhaDaAgenda(702, "08:30")]),
    };
    expect((await marcarConsulta(ctx(), MARCAR, { agora: AGORA })).situacao).toBe("incerto");
  });

  it("recusa, antes de qualquer chamada: dia que passou, horário inválido, profissional fora do catálogo, paciente de outro contato e papel viewer", async () => {
    await expect(
      marcarConsulta(ctx(), { ...MARCAR, dia: "2026-12-17" }, { agora: AGORA }),
    ).rejects.toMatchObject({ code: "easydental_past_day", status: 422 });
    await expect(
      marcarConsulta(ctx(), { ...MARCAR, hora: "8h30" }, { agora: AGORA }),
    ).rejects.toMatchObject({ status: 422 });
    g.catalogo.mockResolvedValue([{ id_integracao: "int-9" }]);
    await expect(marcarConsulta(ctx(), MARCAR, { agora: AGORA })).rejects.toMatchObject({
      status: 403,
    });
    g.catalogo.mockResolvedValue([{ id_integracao: "int-1" }]);
    await expect(
      marcarConsulta(ctx(), { ...MARCAR, id_paciente: 8 }, { agora: AGORA }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(marcarConsulta(ctx("viewer"), MARCAR, { agora: AGORA })).rejects.toMatchObject({
      status: 403,
    });
    expect(g.agendei).not.toHaveBeenCalled();
    expect(operacoes()).toHaveLength(0);
  });
});

describe("alterarConfirmacao", () => {
  beforeEach(() => preparar({ easydental_appointment_links: [consulta55] }));
  const CONFIRMAR = { contact_id: CONTATO, id_agenda_item: 55, confirmar: true };
  const CANCELAR = { ...CONFIRMAR, confirmar: false };
  const caminho = () => ({
    token_confirmacao: resp([{ cd_token: TOKEN }]),
    confirmacao: resp([{}]),
    reserva_listar: resp([linhaDaAgenda(55, "08:30", { dt_data: "2026-12-22", cd_status: "CON" })]),
  });

  it("confirma a presença: pede o token da consulta, envia `fl_confirmar:true` e audita", async () => {
    roteiro = caminho();
    const r = await alterarConfirmacao(ctx(), CONFIRMAR, { chave: "chave-1234" });
    expect(r).toMatchObject({ situacao: "confirmado", id_agenda_item: 55 });
    expect(chamadas("token_confirmacao")).toEqual([{ id_integracao: "int-1", id_agenda_item: 55 }]);
    expect(chamadas("confirmacao")).toEqual([{ cd_token: TOKEN, fl_confirmar: true }]);
    expect(g.audit.mock.calls.at(-1)?.[0]).toMatchObject({
      action: "easydental.appointment_confirmed",
    });
    expect(JSON.stringify([banco.tabelas, g.audit.mock.calls])).not.toContain(TOKEN);
  });

  it("cancela com `fl_confirmar:false`", async () => {
    roteiro = caminho();
    const r = await alterarConfirmacao(ctx(), CANCELAR);
    expect(r.situacao).toBe("confirmado");
    expect(chamadas("confirmacao")).toEqual([{ cd_token: TOKEN, fl_confirmar: false }]);
    expect(g.audit.mock.calls.at(-1)?.[0]).toMatchObject({
      action: "easydental.appointment_cancelled",
    });
  });

  it("cancelamento sem resposta: a agenda mostra a consulta cancelada, então confirma sem reenviar", async () => {
    roteiro = {
      ...caminho(),
      confirmacao: timeout(),
      reserva_listar: resp([
        linhaDaAgenda(55, "08:30", { dt_data: "2026-12-22", cd_status: "DCA" }),
      ]),
    };
    const r = await alterarConfirmacao(ctx(), CANCELAR);
    expect(r.situacao).toBe("confirmado");
    expect(chamadas("confirmacao")).toHaveLength(1);
  });

  it("cancelamento sem resposta e a agenda ainda mostra a consulta ativa: incerto, e confirmar/cancelar a mesma consulta fica bloqueado", async () => {
    roteiro = {
      ...caminho(),
      confirmacao: timeout(),
      reserva_listar: resp([linhaDaAgenda(55, "08:30", { dt_data: "2026-12-22" })]),
    };
    const r = await alterarConfirmacao(ctx(), CANCELAR);
    expect(r.situacao).toBe("incerto");
    const outra = await alterarConfirmacao(ctx(), CONFIRMAR);
    expect(outra).toMatchObject({ situacao: "incerto", recibo_id: r.recibo_id });
    expect(chamadas("confirmacao")).toHaveLength(1);
  });

  it("recusa da Agendei na confirmação: não gravou", async () => {
    roteiro = { ...caminho(), confirmacao: recusa() };
    const r = await alterarConfirmacao(ctx(), CONFIRMAR);
    expect(r).toMatchObject({ situacao: "nao_gravou", motivo: "EASYDENTAL_REJECTED" });
  });

  it("consulta já cancelada, desconhecida ou de paciente de outro contato: recusa sem chamar a Agendei", async () => {
    preparar({ easydental_appointment_links: [{ ...consulta55, cd_status: "DCA" }] });
    await expect(alterarConfirmacao(ctx(), CANCELAR)).rejects.toMatchObject({
      code: "easydental_appointment_closed",
    });
    preparar();
    await expect(alterarConfirmacao(ctx(), CANCELAR)).rejects.toMatchObject({
      code: "easydental_appointment_unknown",
      status: 404,
    });
    preparar({ easydental_appointment_links: [{ ...consulta55, id_paciente: 8 }] });
    await expect(alterarConfirmacao(ctx(), CANCELAR)).rejects.toMatchObject({ status: 403 });
    expect(g.agendei).not.toHaveBeenCalled();
  });
});

describe("remarcarConsulta", () => {
  beforeEach(() => preparar({ easydental_appointment_links: [consulta55] }));
  const REMARCAR = { contact_id: CONTATO, id_agenda_item: 55, dia: "2026-12-23", hora: "10:00" };
  const completo = () => ({
    ...reservaOk(),
    reserva_criar: resp([{ id_agenda_item: 800, dt_data: "2026-12-23", dt_hora_ini: "10:00" }]),
    token_confirmacao: resp([{ cd_token: "tc" }]),
    confirmacao: resp([{}]),
    reserva_listar: resp([linhaDaAgenda(55, "08:30", { dt_data: "2026-12-22", cd_status: "DCA" })]),
  });
  const ordem = () => g.agendei.mock.calls.map((c) => c[1] as string);

  it("marca a nova, confirma que gravou e SÓ ENTÃO cancela a antiga (recibo filho da nova)", async () => {
    roteiro = completo();
    const r = await remarcarConsulta(ctx(), REMARCAR, { chave: "chave-1234", agora: AGORA });
    expect(r).toMatchObject({ situacao: "confirmado", etapa: "completa", id_agenda_item: 800 });
    expect(ordem().indexOf("reserva_criar")).toBeLessThan(ordem().indexOf("confirmacao"));
    expect(chamadas("confirmacao")).toEqual([{ cd_token: "tc", fl_confirmar: false }]);
    const [nova, antiga] = operacoes();
    expect(antiga).toMatchObject({
      operation: "cancelar",
      parent_id: nova?.id,
      state: "confirmed",
    });
    expect(g.audit.mock.calls.at(-1)?.[0]).toMatchObject({
      action: "easydental.appointment_rescheduled",
    });
  });

  it("nova recusada: a consulta antiga NÃO é tocada", async () => {
    roteiro = { ...completo(), reserva_criar: recusa() };
    const r = await remarcarConsulta(ctx(), REMARCAR, { agora: AGORA });
    expect(r).toMatchObject({ situacao: "nao_gravou", etapa: "nova" });
    expect(chamadas("token_confirmacao")).toHaveLength(0);
    expect(chamadas("confirmacao")).toHaveLength(0);
  });

  it("nova incerta: a consulta antiga NÃO é tocada", async () => {
    roteiro = { ...completo(), reserva_criar: timeout(), reserva_listar: resp([]) };
    const r = await remarcarConsulta(ctx(), REMARCAR, { agora: AGORA });
    expect(r).toMatchObject({ situacao: "incerto", etapa: "nova" });
    expect(chamadas("confirmacao")).toHaveLength(0);
  });

  it("nova gravou e a antiga não saiu: `duas_consultas`, para a recepção conferir", async () => {
    roteiro = {
      ...completo(),
      confirmacao: timeout(),
      reserva_listar: resp([linhaDaAgenda(55, "08:30", { dt_data: "2026-12-22" })]),
    };
    const r = await remarcarConsulta(ctx(), REMARCAR, { agora: AGORA });
    expect(r).toMatchObject({ situacao: "duas_consultas", etapa: "antiga", id_agenda_item: 800 });
    expect(g.audit.mock.calls.at(-1)?.[0]).toMatchObject({
      action: "easydental.operation_uncertain",
      metadata: expect.objectContaining({ motivo: "duas_consultas" }),
    });
  });

  it("repetir a remarcação (mesma chave) não marca nem cancela de novo", async () => {
    roteiro = {
      ...completo(),
      confirmacao: timeout(),
      reserva_listar: resp([linhaDaAgenda(55, "08:30", { dt_data: "2026-12-22" })]),
    };
    await remarcarConsulta(ctx(), REMARCAR, { chave: "chave-1234", agora: AGORA });
    const deNovo = await remarcarConsulta(ctx(), REMARCAR, { chave: "chave-1234", agora: AGORA });
    expect(deNovo.situacao).toBe("duas_consultas");
    expect(chamadas("reserva_criar")).toHaveLength(1);
    expect(chamadas("confirmacao")).toHaveLength(1);
  });
});

describe("conferir, liberar e listar pendências", () => {
  async function deixarIncerta() {
    roteiro = { ...reservaOk(), reserva_criar: timeout(), reserva_listar: resp([]) };
    return marcarConsulta(ctx(), MARCAR, { chave: "chave-1111", agora: AGORA });
  }

  it("lista a operação sem resposta do contato, sem dado pessoal", async () => {
    await deixarIncerta();
    const lista = await operacoesPendentesDoContato(ctx(), CONTATO);
    expect(lista).toEqual([
      expect.objectContaining({
        operation: "marcar",
        state: "uncertain",
        dia: "2026-12-21",
        hora: "08:30",
      }),
    ]);
    expect(JSON.stringify(lista)).not.toMatch(/987654321|cpf|nome/i);
  });

  it("conferir: achando UMA consulta nova no horário, fecha como confirmado e audita; sem prova, segue incerto", async () => {
    const incerta = await deixarIncerta();
    roteiro.reserva_listar = resp([]);
    const sem = await conferirOperacao(ctx(), {
      contact_id: CONTATO,
      operation_id: incerta.recibo_id,
    });
    expect(sem.situacao).toBe("incerto");
    expect(operacoes()[0]?.state).toBe("uncertain");

    roteiro.reserva_listar = resp([linhaDaAgenda(702, "08:30")]);
    const com = await conferirOperacao(ctx(), {
      contact_id: CONTATO,
      operation_id: incerta.recibo_id,
    });
    expect(com).toMatchObject({ situacao: "confirmado", id_agenda_item: 702 });
    expect(operacoes()[0]).toMatchObject({ state: "confirmed", result: { id_agenda_item: 702 } });
    expect(g.audit.mock.calls.at(-1)?.[0]).toMatchObject({
      action: "easydental.operation_reconciled",
    });
    expect(chamadas("reserva_criar")).toHaveLength(1);
  });

  it("operação de outro contato não é conferível por este", async () => {
    const incerta = await deixarIncerta();
    await expect(
      conferirOperacao(ctx(), {
        contact_id: "00000000-0000-4000-8000-000000000002",
        operation_id: incerta.recibo_id,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("liberar: só a gestão, só o que está incerto; vira recusado, libera o horário e audita", async () => {
    const incerta = await deixarIncerta();
    await expect(
      liberarOperacao(ctx("agent"), { contact_id: CONTATO, operation_id: incerta.recibo_id }),
    ).rejects.toMatchObject({ status: 403 });
    const r = await liberarOperacao(ctx("manager"), {
      contact_id: CONTATO,
      operation_id: incerta.recibo_id,
    });
    expect(r).toMatchObject({ situacao: "nao_gravou", motivo: "liberado_pela_equipe" });
    expect(operacoes()[0]?.state).toBe("rejected");
    expect(g.audit.mock.calls.at(-1)?.[0]).toMatchObject({
      action: "easydental.operation_released",
    });
    await expect(
      liberarOperacao(ctx("manager"), { contact_id: CONTATO, operation_id: incerta.recibo_id }),
    ).rejects.toMatchObject({ code: "easydental_operation_not_pending", status: 409 });
    roteiro = reservaOk();
    expect((await marcarConsulta(ctx(), MARCAR, { agora: AGORA })).situacao).toBe("confirmado");
  });
});

describe("reconciliarPendentes (o robô)", () => {
  async function deixarIncerta() {
    roteiro = { ...reservaOk(), reserva_criar: timeout(), reserva_listar: resp([]) };
    await marcarConsulta(ctx(), MARCAR, { chave: "chave-1111", agora: AGORA });
  }

  it("fecha com prova o que passou de 60 s, sem reenviar", async () => {
    await deixarIncerta();
    roteiro.reserva_listar = resp([linhaDaAgenda(703, "08:30")]);
    const r = await reconciliarPendentes("org-1", "req-robo", new Date(Date.now() + 120_000));
    expect(r).toEqual({ conferidas: 1, confirmadas: 1 });
    expect(operacoes()[0]?.state).toBe("confirmed");
    expect(chamadas("reserva_criar")).toHaveLength(1);
    expect(g.audit.mock.calls.at(-1)?.[0]).toMatchObject({
      action: "easydental.operation_reconciled",
      metadata: expect.objectContaining({ por: "robo" }),
    });
  });

  it("não mexe no que é recente, no que não tem prova nem depois do prazo", async () => {
    await deixarIncerta();
    expect(await reconciliarPendentes("org-1", "r", new Date())).toEqual({
      conferidas: 0,
      confirmadas: 0,
    });
    expect(
      await reconciliarPendentes("org-1", "r", new Date(Date.now() + 120_000), Date.now() - 1),
    ).toEqual({ conferidas: 0, confirmadas: 0 });
    expect(await reconciliarPendentes("org-1", "r", new Date(Date.now() + 120_000))).toEqual({
      conferidas: 1,
      confirmadas: 0,
    });
    expect(operacoes()[0]?.state).toBe("uncertain");
  });

  it("conexão inativa: não faz nada", async () => {
    await deixarIncerta();
    g.loadStore.mockResolvedValue({ ...conexao, active: false });
    expect(await reconciliarPendentes("org-1", "r", new Date(Date.now() + 120_000))).toEqual({
      conferidas: 0,
      confirmadas: 0,
    });
  });
});
