import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { audit } from "@/lib/audit";
import { roleAtLeast } from "@/lib/auth/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { prestadoresDaConexao } from "./catalog";
import { EasyDentalDomainError, EasyDentalError } from "./errors";
import {
  carregarConexao,
  carregarContato,
  exigirAgente,
  negado,
  type ContextoDePaciente,
} from "./pacientes";
import {
  instanteDaAgendei,
  normalizarAgendamento,
  projetarAgendamento,
  type AgendamentoNormalizado,
} from "./projection";
import {
  abrirRecibo,
  hashDoPedido,
  moverRecibo,
  type EstadoDoRecibo,
  type Recibo,
} from "./recibos";
import { loadEasyDentalConnection } from "./store";
import { requestAgendei } from "./transport";
import { hojeNaClinica, pacienteDoContato, telefoneDaReserva } from "./vagas";

/**
 * As ESCRITAS do módulo na Agendei: marcar, confirmar, cancelar e remarcar uma consulta.
 *
 * Toda escrita nasce de um recibo (`recibos.ts`) e obedece a três regras:
 *  1. O recibo é aberto ANTES de enviar. Quem não o abriu (porque a mesma intenção ou o mesmo
 *     alvo já tinha um) NÃO envia — devolve o que o recibo diz.
 *  2. Resposta perdida não autoriza reenvio. Timeout, 5xx ou corpo ilegível depois de enviar
 *     viram `uncertain`; antes de desistir, a escrita CONFERE na agenda (uma leitura) e só
 *     declara sucesso se achar exatamente uma consulta que bate.
 *  3. Remarcar nunca cancela a consulta antiga antes de a nova estar confirmada. A nova que
 *     deu certo com o cancelamento da antiga falhando vira `duas_consultas`: a recepção confere,
 *     porque duas consultas é um erro visível e a perda da consulta do cliente não é.
 *
 * O `cd_token` de reserva é aberto aqui mesmo, na hora de marcar, e vive só nesta função
 * (sem tabela, sem log): a validade dele (D5) deixa de importar, e nada fica guardado.
 */

export type SituacaoDaEscrita = "confirmado" | "nao_gravou" | "incerto" | "duas_consultas";

export interface ResultadoDaEscrita {
  situacao: SituacaoDaEscrita;
  /** Prova do que foi feito; a tela usa para "conferir na agenda". */
  recibo_id: string;
  id_agenda_item?: number;
  /** Código LOCAL do motivo (`EASYDENTAL_REJECTED`…): nunca texto do fornecedor. */
  motivo?: string;
  /** Nome do campo que a Agendei recusou, já validado como identificador curto. */
  campo?: string;
}

const DATA = /^\d{4}-\d{2}-\d{2}$/;
const HORA = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const OBSERVACAO_MAX = 500;

export interface EntradaDeMarcacao {
  contact_id: string;
  id_paciente: number;
  id_integracao: string;
  dia: string;
  hora: string;
  observacao?: string | undefined;
}

export interface OpcoesDeEscrita {
  /** `Idempotency-Key` da intenção. Sem ela, cada chamada é uma intenção nova. */
  chave?: string | undefined;
  agora?: Date;
  parentId?: string | null;
}

function invalido(mensagem: string): never {
  throw new EasyDentalDomainError("easydental_invalid_input", 422, mensagem);
}

function motivoDe(error: unknown): { motivo: string; campo?: string } {
  if (error instanceof EasyDentalError)
    return { motivo: error.code, ...(error.field ? { campo: error.field } : {}) };
  if (error instanceof EasyDentalDomainError) return { motivo: error.code };
  return { motivo: "easydental_internal" };
}

/** O recibo já existente diz o que fazer: nunca reenviar. */
function resultadoDoRecibo(r: Recibo): ResultadoDaEscrita {
  const res = r.result ?? {};
  const idItem = typeof res.id_agenda_item === "number" ? res.id_agenda_item : undefined;
  if (r.state === "confirmed")
    return {
      situacao: "confirmado",
      recibo_id: r.id,
      ...(idItem !== undefined ? { id_agenda_item: idItem } : {}),
    };
  if (r.state === "rejected")
    return {
      situacao: "nao_gravou",
      recibo_id: r.id,
      ...(typeof res.motivo === "string" ? { motivo: res.motivo } : {}),
      ...(typeof res.campo === "string" ? { campo: res.campo } : {}),
    };
  return { situacao: "incerto", recibo_id: r.id };
}

type ConexaoAberta = NonNullable<Awaited<ReturnType<typeof loadEasyDentalConnection>>>;

function projecaoDe(org: string, conexao: ConexaoAberta) {
  return { id: conexao.id, organizationId: org, timezone: conexao.timezone };
}

interface LinhaDoDia {
  n: AgendamentoNormalizado;
  linha: unknown;
}

/** A agenda de UM paciente num dia, lida na Agendei. Só leitura. */
async function lerDoDia(
  conexao: ConexaoAberta,
  p: { id_paciente: number; id_integracao: string; dia: string },
): Promise<LinhaDoDia[]> {
  const resposta = await requestAgendei(
    conexao.agendei,
    "reserva_listar",
    { id_integracao: p.id_integracao, id_paciente: p.id_paciente, dt_ini: p.dia, dt_fin: p.dia },
    { timeoutMs: 5_000 },
  );
  const linhas: LinhaDoDia[] = [];
  for (const linha of resposta.data) {
    try {
      const n = normalizarAgendamento(linha, conexao.timezone);
      // O filtro é da Agendei; a conferência é nossa.
      if (n.idPaciente === p.id_paciente) linhas.push({ n, linha });
    } catch {
      // Linha fora do contrato: não conta.
    }
  }
  return linhas;
}

/** Espelha no CRM o que a Agendei acabou de confirmar. Falhar aqui não desfaz a escrita: o robô refaz. */
async function projetar(
  db: SupabaseClient,
  org: string,
  conexao: ConexaoAberta,
  ctx: ContextoDePaciente,
  linhas: unknown[],
  idIntegracao: string,
): Promise<void> {
  for (const linha of linhas) {
    try {
      await projetarAgendamento(db, projecaoDe(org, conexao), linha, {
        idIntegracao,
        actor: { type: "user", id: ctx.userId, role: ctx.role },
      });
    } catch {
      // O robô de sincronização refaz o espelho.
    }
  }
}

/** Consultas do paciente que o espelho já tinha ANTES do recibo: não podem ser tomadas pela nova. */
async function idsAnteriores(
  db: SupabaseClient,
  org: string,
  connectionId: string,
  idPaciente: number,
  antesDe: string,
): Promise<Set<number>> {
  const { data } = await db
    .from("easydental_appointment_links")
    .select("id_agenda_item,synced_at")
    .eq("organization_id", org)
    .eq("connection_id", connectionId)
    .eq("id_paciente", idPaciente)
    .lt("synced_at", antesDe)
    .limit(500);
  return new Set((data ?? []).map((l) => Number(l.id_agenda_item)));
}

interface ContextoDeRecibo {
  contact_id: string;
  id_paciente: number;
  id_integracao: string;
  dia: string;
  hora?: string;
  id_agenda_item?: number;
}

/**
 * Confere na agenda se a escrita do recibo aconteceu. `achou` só é verdadeiro com PROVA:
 * marcar exige exatamente UMA consulta no horário, ativa e que o espelho ainda não tinha;
 * confirmar exige o código `CON`; cancelar exige a situação cancelada.
 */
async function conferirNaAgenda(
  db: SupabaseClient,
  org: string,
  conexao: ConexaoAberta,
  ctx: ContextoDePaciente,
  recibo: Recibo,
  c: ContextoDeRecibo,
): Promise<{ achou: boolean; id_agenda_item?: number }> {
  const anteriores =
    recibo.operation === "marcar"
      ? await idsAnteriores(db, org, conexao.id, c.id_paciente, recibo.created_at)
      : new Set<number>();
  const linhas = await lerDoDia(conexao, c);
  await projetar(
    db,
    org,
    conexao,
    ctx,
    linhas.map((l) => l.linha),
    c.id_integracao,
  );
  if (recibo.operation === "marcar") {
    if (!c.hora) return { achou: false };
    const esperado = instanteDaAgendei(c.hora, c.dia, conexao.timezone);
    const iguais = linhas.filter(
      (l) =>
        l.n.startsAt === esperado &&
        l.n.statusLocal !== "cancelled" &&
        !anteriores.has(l.n.idAgendaItem),
    );
    const unica = iguais.length === 1 ? iguais[0] : undefined;
    return unica ? { achou: true, id_agenda_item: unica.n.idAgendaItem } : { achou: false };
  }
  const alvo = linhas.find((l) => l.n.idAgendaItem === c.id_agenda_item);
  if (!alvo) return { achou: false };
  const achou =
    recibo.operation === "confirmar"
      ? alvo.n.cdStatus?.toUpperCase() === "CON"
      : alvo.n.statusLocal === "cancelled";
  return { achou, id_agenda_item: alvo.n.idAgendaItem };
}

function fecharComoConfirmado(
  db: SupabaseClient,
  org: string,
  conexao: ConexaoAberta,
  recibo: Recibo,
  de: readonly EstadoDoRecibo[],
  idItem: number | undefined,
): Promise<boolean> {
  return moverRecibo(
    db,
    org,
    conexao.id,
    recibo.id,
    de,
    "confirmed",
    idItem !== undefined ? { id_agenda_item: idItem } : {},
  );
}

type AcaoDeEscrita =
  | "easydental.appointment_booked"
  | "easydental.appointment_confirmed"
  | "easydental.appointment_cancelled"
  | "easydental.appointment_rescheduled"
  | "easydental.operation_uncertain"
  | "easydental.operation_reconciled"
  | "easydental.operation_released";

async function auditarEscrita(
  ctx: ContextoDePaciente,
  action: AcaoDeEscrita,
  contactId: string,
  metadata: Record<string, unknown>,
) {
  await audit({
    action,
    organizationId: ctx.organizationId,
    // O agente não é um usuário: o id dele (run) não cabe na coluna de usuário.
    ...(ctx.atorDeAgente ? {} : { actorUserId: ctx.userId }),
    resourceType: "contact",
    resourceId: contactId,
    requestId: ctx.requestId,
    metadata: ctx.atorDeAgente ? { ...metadata, ator: "agente_de_ia" } : metadata,
  });
}

/**
 * Depois do envio, sem resposta confiável: confere uma vez. Achou → confirmado; não achou
 * (ou não deu para ler) → incerto, e o alvo fica segurado até alguém conferir.
 */
async function resolverIncerto(
  db: SupabaseClient,
  ctx: ContextoDePaciente,
  conexao: ConexaoAberta,
  recibo: Recibo,
  c: ContextoDeRecibo,
  acaoConfirmada: AcaoDeEscrita,
): Promise<ResultadoDaEscrita> {
  const org = ctx.organizationId;
  let prova: { achou: boolean; id_agenda_item?: number } = { achou: false };
  try {
    prova = await conferirNaAgenda(db, org, conexao, ctx, recibo, c);
  } catch {
    // Não deu para ler: continua incerto.
  }
  if (prova.achou) {
    await fecharComoConfirmado(
      db,
      org,
      conexao,
      recibo,
      ["sent", "uncertain"],
      prova.id_agenda_item,
    );
    await auditarEscrita(ctx, acaoConfirmada, c.contact_id, {
      connection_id: conexao.id,
      operation_id: recibo.id,
      id_paciente: c.id_paciente,
      id_agenda_item: prova.id_agenda_item ?? null,
      conferido_na_agenda: true,
    });
    return {
      situacao: "confirmado",
      recibo_id: recibo.id,
      ...(prova.id_agenda_item !== undefined ? { id_agenda_item: prova.id_agenda_item } : {}),
    };
  }
  await moverRecibo(db, org, conexao.id, recibo.id, ["sent"], "uncertain", {
    motivo: "sem_confirmacao",
  });
  await auditarEscrita(ctx, "easydental.operation_uncertain", c.contact_id, {
    connection_id: conexao.id,
    operation_id: recibo.id,
    operation: recibo.operation,
    id_paciente: c.id_paciente,
  });
  return { situacao: "incerto", recibo_id: recibo.id };
}

async function conexaoDaEscrita(ctx: ContextoDePaciente): Promise<ConexaoAberta> {
  return (await carregarConexao(ctx)) as ConexaoAberta;
}

/* ───────────────────────────── marcar ───────────────────────────── */

export async function marcarConsulta(
  ctx: ContextoDePaciente,
  input: EntradaDeMarcacao,
  opcoes: OpcoesDeEscrita = {},
): Promise<ResultadoDaEscrita> {
  exigirAgente(ctx.role);
  if (!DATA.test(input.dia)) invalido("Escolha um dia válido.");
  if (!HORA.test(input.hora)) invalido("Escolha um horário válido.");
  if ((input.observacao ?? "").length > OBSERVACAO_MAX)
    invalido("A observação é longa demais para a EasyDental.");
  const agora = opcoes.agora ?? new Date();
  const db = createAdminClient();
  const org = ctx.organizationId;
  const contato = await carregarContato(db, org, input.contact_id);
  const conexao = await conexaoDaEscrita(ctx);
  await pacienteDoContato(db, ctx, conexao.id, input.contact_id, input.id_paciente);
  const telefone = telefoneDaReserva(contato.phone_number);
  const catalogo = await prestadoresDaConexao(db, {
    id: conexao.id,
    organizationId: org,
    agendei: conexao.agendei,
  });
  if (!catalogo.some((p) => p.id_integracao === input.id_integracao))
    negado("Este profissional não está disponível para a conexão atual.");
  if (input.dia < hojeNaClinica(agora, conexao.timezone))
    throw new EasyDentalDomainError(
      "easydental_past_day",
      422,
      "Escolha um dia que ainda não passou.",
    );

  const observacao = input.observacao?.trim() || undefined;
  const alvo = hashDoPedido({
    p: input.id_paciente,
    i: input.id_integracao,
    d: input.dia,
    h: input.hora,
  });
  const { recibo, criado } = await abrirRecibo(db, {
    organizationId: org,
    connectionId: conexao.id,
    key: `marcar:${opcoes.chave ?? randomUUID()}`,
    operation: "marcar",
    requestHash: hashDoPedido({
      operation: "marcar",
      contact_id: input.contact_id,
      id_paciente: input.id_paciente,
      id_integracao: input.id_integracao,
      dia: input.dia,
      hora: input.hora,
      observacao: observacao ?? null,
    }),
    targetId: `marcar:${alvo}`,
    parentId: opcoes.parentId ?? null,
    context: {
      contact_id: input.contact_id,
      id_paciente: input.id_paciente,
      id_integracao: input.id_integracao,
      dia: input.dia,
      hora: input.hora,
    },
  });
  // Quem não abriu o recibo não envia: a mesma intenção, ou o mesmo horário já em voo.
  if (!criado) return resultadoDoRecibo(recibo);

  const c: ContextoDeRecibo = {
    contact_id: input.contact_id,
    id_paciente: input.id_paciente,
    id_integracao: input.id_integracao,
    dia: input.dia,
    hora: input.hora,
  };

  // 1) Abre a reserva. Nada foi marcado ainda: qualquer falha aqui é "não gravou", com certeza.
  let cdToken: string | undefined;
  try {
    const reserva = await requestAgendei(
      conexao.agendei,
      "token_reserva",
      {
        id_integracao: input.id_integracao,
        id_paciente: input.id_paciente,
        tx_ddi_celular: telefone.ddi,
        tx_ddd_celular: telefone.ddd,
        tx_fone_celular: telefone.numero,
      },
      { timeoutMs: 8_000 },
    );
    cdToken = reserva.data[0]?.cd_token;
  } catch (error) {
    const m = motivoDe(error);
    await moverRecibo(db, org, conexao.id, recibo.id, ["prepared"], "rejected", {
      ...m,
      etapa: "reserva",
    });
    return { situacao: "nao_gravou", recibo_id: recibo.id, ...m };
  }
  if (!cdToken) {
    await moverRecibo(db, org, conexao.id, recibo.id, ["prepared"], "rejected", {
      motivo: "easydental_slots_unavailable",
      etapa: "reserva",
    });
    return {
      situacao: "nao_gravou",
      recibo_id: recibo.id,
      motivo: "easydental_slots_unavailable",
    };
  }

  // 2) A partir daqui o envio pode ter gravado. O recibo passa a `sent` ANTES de enviar.
  if (!(await moverRecibo(db, org, conexao.id, recibo.id, ["prepared"], "sent")))
    return { situacao: "incerto", recibo_id: recibo.id };
  try {
    const criada = await requestAgendei(
      conexao.agendei,
      "reserva_criar",
      {
        cd_token: cdToken,
        dt_data: input.dia,
        dt_hora_ini: input.hora,
        tx_fone_cel: `${telefone.ddd}${telefone.numero}`,
        ...(observacao ? { tx_observacoes: observacao } : {}),
      },
      { timeoutMs: 5_000 },
    );
    const item = criada.data[0];
    // Sucesso sem a consulta no corpo: pode ter gravado. Confere em vez de supor.
    if (!item)
      return await resolverIncerto(db, ctx, conexao, recibo, c, "easydental.appointment_booked");
    await fecharComoConfirmado(db, org, conexao, recibo, ["sent"], item.id_agenda_item);
    await projetar(
      db,
      org,
      conexao,
      ctx,
      [{ ...item, id_paciente: input.id_paciente }],
      input.id_integracao,
    );
    await auditarEscrita(ctx, "easydental.appointment_booked", input.contact_id, {
      connection_id: conexao.id,
      operation_id: recibo.id,
      id_paciente: input.id_paciente,
      id_agenda_item: item.id_agenda_item,
      dia: input.dia,
      hora: input.hora,
    });
    return { situacao: "confirmado", recibo_id: recibo.id, id_agenda_item: item.id_agenda_item };
  } catch (error) {
    const incerto = !(error instanceof EasyDentalError) || error.uncertain;
    if (incerto)
      return resolverIncerto(db, ctx, conexao, recibo, c, "easydental.appointment_booked");
    const m = motivoDe(error);
    await moverRecibo(db, org, conexao.id, recibo.id, ["sent"], "rejected", {
      ...m,
      etapa: "marcar",
    });
    return { situacao: "nao_gravou", recibo_id: recibo.id, ...m };
  }
}

/* ─────────────────────── confirmar e cancelar ─────────────────────── */

export interface EntradaDeConfirmacao {
  contact_id: string;
  id_agenda_item: number;
  /** `true` confirma a presença; `false` cancela a consulta. */
  confirmar: boolean;
}

async function consultaDoEspelho(
  db: SupabaseClient,
  ctx: ContextoDePaciente,
  conexao: ConexaoAberta,
  contactId: string,
  idAgendaItem: number,
) {
  const { data } = await db
    .from("easydental_appointment_links")
    .select("id_paciente,id_integracao,cd_status,remote_data")
    .eq("organization_id", ctx.organizationId)
    .eq("connection_id", conexao.id)
    .eq("id_agenda_item", idAgendaItem)
    .maybeSingle();
  if (!data || data.id_paciente === null)
    throw new EasyDentalDomainError(
      "easydental_appointment_unknown",
      404,
      "Esta consulta não está na agenda do CRM. Atualize a agenda do paciente.",
    );
  const idPaciente = Number(data.id_paciente);
  await pacienteDoContato(db, ctx, conexao.id, contactId, idPaciente);
  const idIntegracao = typeof data.id_integracao === "string" ? data.id_integracao : "";
  const inicio = (data.remote_data as { startsAt?: string } | null)?.startsAt;
  if (!idIntegracao || !inicio)
    throw new EasyDentalDomainError(
      "easydental_appointment_incomplete",
      422,
      "Atualize a agenda do paciente antes de alterar esta consulta.",
    );
  return {
    idPaciente,
    idIntegracao,
    dia: hojeNaClinica(new Date(inicio), conexao.timezone),
    cdStatus: (data.cd_status as string | null) ?? null,
  };
}

export async function alterarConfirmacao(
  ctx: ContextoDePaciente,
  input: EntradaDeConfirmacao,
  opcoes: OpcoesDeEscrita = {},
): Promise<ResultadoDaEscrita> {
  exigirAgente(ctx.role);
  const db = createAdminClient();
  const org = ctx.organizationId;
  await carregarContato(db, org, input.contact_id);
  const conexao = await conexaoDaEscrita(ctx);
  const consulta = await consultaDoEspelho(
    db,
    ctx,
    conexao,
    input.contact_id,
    input.id_agenda_item,
  );
  const operation = input.confirmar ? "confirmar" : "cancelar";
  if (["DCA", "DSA"].includes((consulta.cdStatus ?? "").toUpperCase()))
    throw new EasyDentalDomainError(
      "easydental_appointment_closed",
      422,
      "Esta consulta já está cancelada na EasyDental.",
    );

  const { recibo, criado } = await abrirRecibo(db, {
    organizationId: org,
    connectionId: conexao.id,
    key: `${operation}:${opcoes.chave ?? randomUUID()}`,
    operation,
    requestHash: hashDoPedido({
      operation,
      contact_id: input.contact_id,
      id_agenda_item: input.id_agenda_item,
    }),
    // Confirmar e cancelar da MESMA consulta se excluem enquanto uma está em voo.
    targetId: `consulta:${input.id_agenda_item}`,
    parentId: opcoes.parentId ?? null,
    context: {
      contact_id: input.contact_id,
      id_paciente: consulta.idPaciente,
      id_integracao: consulta.idIntegracao,
      id_agenda_item: input.id_agenda_item,
      dia: consulta.dia,
    },
  });
  if (!criado) return resultadoDoRecibo(recibo);

  const c: ContextoDeRecibo = {
    contact_id: input.contact_id,
    id_paciente: consulta.idPaciente,
    id_integracao: consulta.idIntegracao,
    dia: consulta.dia,
    id_agenda_item: input.id_agenda_item,
  };
  const acao: AcaoDeEscrita = input.confirmar
    ? "easydental.appointment_confirmed"
    : "easydental.appointment_cancelled";

  let cdToken: string | undefined;
  try {
    const token = await requestAgendei(
      conexao.agendei,
      "token_confirmacao",
      { id_integracao: consulta.idIntegracao, id_agenda_item: input.id_agenda_item },
      { timeoutMs: 8_000 },
    );
    cdToken = token.data[0]?.cd_token;
  } catch (error) {
    const m = motivoDe(error);
    await moverRecibo(db, org, conexao.id, recibo.id, ["prepared"], "rejected", {
      ...m,
      etapa: "token",
    });
    return { situacao: "nao_gravou", recibo_id: recibo.id, ...m };
  }
  if (!cdToken) {
    await moverRecibo(db, org, conexao.id, recibo.id, ["prepared"], "rejected", {
      motivo: "easydental_token_unavailable",
      etapa: "token",
    });
    return { situacao: "nao_gravou", recibo_id: recibo.id, motivo: "easydental_token_unavailable" };
  }

  if (!(await moverRecibo(db, org, conexao.id, recibo.id, ["prepared"], "sent")))
    return { situacao: "incerto", recibo_id: recibo.id };
  try {
    await requestAgendei(
      conexao.agendei,
      "confirmacao",
      { cd_token: cdToken, fl_confirmar: input.confirmar },
      { timeoutMs: 5_000 },
    );
  } catch (error) {
    const incerto = !(error instanceof EasyDentalError) || error.uncertain;
    if (incerto) return resolverIncerto(db, ctx, conexao, recibo, c, acao);
    const m = motivoDe(error);
    await moverRecibo(db, org, conexao.id, recibo.id, ["sent"], "rejected", {
      ...m,
      etapa: operation,
    });
    return { situacao: "nao_gravou", recibo_id: recibo.id, ...m };
  }
  await fecharComoConfirmado(db, org, conexao, recibo, ["sent"], input.id_agenda_item);
  // Traz o estado novo para o espelho; se a leitura falhar, o robô faz.
  try {
    const linhas = await lerDoDia(conexao, c);
    await projetar(
      db,
      org,
      conexao,
      ctx,
      linhas.map((l) => l.linha),
      consulta.idIntegracao,
    );
  } catch {
    // O espelho se acerta na próxima sincronização.
  }
  await auditarEscrita(ctx, acao, input.contact_id, {
    connection_id: conexao.id,
    operation_id: recibo.id,
    id_paciente: consulta.idPaciente,
    id_agenda_item: input.id_agenda_item,
  });
  return { situacao: "confirmado", recibo_id: recibo.id, id_agenda_item: input.id_agenda_item };
}

/* ───────────────────────────── remarcar ───────────────────────────── */

export interface EntradaDeRemarcacao {
  contact_id: string;
  /** A consulta que sai. */
  id_agenda_item: number;
  dia: string;
  hora: string;
  /** Padrão: o mesmo profissional da consulta que sai. */
  id_integracao?: string | undefined;
  observacao?: string | undefined;
}

export interface ResultadoDaRemarcacao extends ResultadoDaEscrita {
  /** Em qual passo parou: `nova` (a marcação), `antiga` (o cancelamento) ou `completa`. */
  etapa: "nova" | "antiga" | "completa";
}

/**
 * Marca a nova, CONFIRMA que gravou, e só então cancela a antiga (recibo filho da nova).
 * A antiga nunca é cancelada antes. Se a nova gravou e a antiga não saiu, o resultado é
 * `duas_consultas` — a recepção resolve, e a consulta do cliente não se perde.
 */
export async function remarcarConsulta(
  ctx: ContextoDePaciente,
  input: EntradaDeRemarcacao,
  opcoes: OpcoesDeEscrita = {},
): Promise<ResultadoDaRemarcacao> {
  exigirAgente(ctx.role);
  const db = createAdminClient();
  await carregarContato(db, ctx.organizationId, input.contact_id);
  const conexao = await conexaoDaEscrita(ctx);
  const antiga = await consultaDoEspelho(db, ctx, conexao, input.contact_id, input.id_agenda_item);
  const base = opcoes.chave ?? randomUUID();

  const nova = await marcarConsulta(
    ctx,
    {
      contact_id: input.contact_id,
      id_paciente: antiga.idPaciente,
      id_integracao: input.id_integracao ?? antiga.idIntegracao,
      dia: input.dia,
      hora: input.hora,
      observacao: input.observacao,
    },
    { chave: `${base}:nova`, ...(opcoes.agora ? { agora: opcoes.agora } : {}) },
  );
  // A antiga só se mexe com a nova CONFIRMADA. Qualquer outra coisa deixa tudo como está.
  if (nova.situacao !== "confirmado") return { ...nova, etapa: "nova" };

  let saida: ResultadoDaEscrita;
  try {
    saida = await alterarConfirmacao(
      ctx,
      { contact_id: input.contact_id, id_agenda_item: input.id_agenda_item, confirmar: false },
      { chave: `${base}:antiga`, parentId: nova.recibo_id },
    );
  } catch (error) {
    saida = { situacao: "nao_gravou", recibo_id: nova.recibo_id, ...motivoDe(error) };
  }
  if (saida.situacao === "confirmado") {
    await auditarEscrita(ctx, "easydental.appointment_rescheduled", input.contact_id, {
      connection_id: conexao.id,
      id_paciente: antiga.idPaciente,
      id_agenda_item_antiga: input.id_agenda_item,
      id_agenda_item_nova: nova.id_agenda_item ?? null,
    });
    return { ...nova, etapa: "completa" };
  }
  await auditarEscrita(ctx, "easydental.operation_uncertain", input.contact_id, {
    connection_id: conexao.id,
    operation_id: saida.recibo_id,
    operation: "remarcar",
    id_paciente: antiga.idPaciente,
    motivo: "duas_consultas",
  });
  return {
    situacao: "duas_consultas",
    recibo_id: nova.recibo_id,
    ...(nova.id_agenda_item !== undefined ? { id_agenda_item: nova.id_agenda_item } : {}),
    etapa: "antiga",
  };
}

/* ─────────────────── conferir, liberar e listar pendentes ─────────────────── */

export interface OperacaoPendente {
  id: string;
  operation: string;
  state: EstadoDoRecibo;
  criada_em: string;
  dia: string | null;
  hora: string | null;
}

function contextoDe(recibo: Recibo): ContextoDeRecibo | null {
  const k = recibo.request_context;
  if (
    typeof k.contact_id !== "string" ||
    typeof k.id_paciente !== "number" ||
    typeof k.id_integracao !== "string" ||
    typeof k.dia !== "string"
  )
    return null;
  return {
    contact_id: k.contact_id,
    id_paciente: k.id_paciente,
    id_integracao: k.id_integracao,
    dia: k.dia,
    ...(typeof k.hora === "string" ? { hora: k.hora } : {}),
    ...(typeof k.id_agenda_item === "number" ? { id_agenda_item: k.id_agenda_item } : {}),
  };
}

const COLUNAS_DO_RECIBO =
  "id,key,operation,request_hash,state,result,request_context,target_id,parent_id,created_at,updated_at";

export async function operacoesPendentesDoContato(
  ctx: ContextoDePaciente,
  contactId: string,
): Promise<OperacaoPendente[]> {
  exigirAgente(ctx.role);
  const db = createAdminClient();
  await carregarContato(db, ctx.organizationId, contactId);
  const conexao = await conexaoDaEscrita(ctx);
  const { data, error } = await db
    .from("easydental_operations")
    .select(COLUNAS_DO_RECIBO)
    .eq("organization_id", ctx.organizationId)
    .eq("connection_id", conexao.id)
    .eq("request_context->>contact_id", contactId)
    .in("state", ["sent", "uncertain"])
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw new Error("Não foi possível ler as operações pendentes.");
  return ((data ?? []) as Recibo[]).map((r) => ({
    id: r.id,
    operation: r.operation,
    state: r.state,
    criada_em: r.created_at,
    dia: typeof r.request_context.dia === "string" ? r.request_context.dia : null,
    hora: typeof r.request_context.hora === "string" ? r.request_context.hora : null,
  }));
}

async function reciboDoContato(
  db: SupabaseClient,
  ctx: ContextoDePaciente,
  conexao: ConexaoAberta,
  contactId: string,
  operationId: string,
): Promise<{ recibo: Recibo; c: ContextoDeRecibo }> {
  const { data } = await db
    .from("easydental_operations")
    .select(COLUNAS_DO_RECIBO)
    .eq("organization_id", ctx.organizationId)
    .eq("connection_id", conexao.id)
    .eq("id", operationId)
    .maybeSingle();
  const recibo = data as Recibo | null;
  const c = recibo ? contextoDe(recibo) : null;
  if (!recibo || !c || c.contact_id !== contactId)
    throw new EasyDentalDomainError(
      "easydental_operation_unknown",
      404,
      "Esta operação não foi encontrada para este contato.",
    );
  return { recibo, c };
}

const ACAO_CONFIRMADA: Record<string, AcaoDeEscrita> = {
  marcar: "easydental.appointment_booked",
  confirmar: "easydental.appointment_confirmed",
  cancelar: "easydental.appointment_cancelled",
};

/** "Conferir na agenda": lê a Agendei e fecha o recibo se achar prova. Nunca reenvia. */
export async function conferirOperacao(
  ctx: ContextoDePaciente,
  input: { contact_id: string; operation_id: string },
): Promise<ResultadoDaEscrita> {
  exigirAgente(ctx.role);
  const db = createAdminClient();
  await carregarContato(db, ctx.organizationId, input.contact_id);
  const conexao = await conexaoDaEscrita(ctx);
  const { recibo, c } = await reciboDoContato(
    db,
    ctx,
    conexao,
    input.contact_id,
    input.operation_id,
  );
  await pacienteDoContato(db, ctx, conexao.id, input.contact_id, c.id_paciente);
  if (recibo.state !== "sent" && recibo.state !== "uncertain") return resultadoDoRecibo(recibo);
  if (!ACAO_CONFIRMADA[recibo.operation]) return resultadoDoRecibo(recibo);
  const prova = await conferirNaAgenda(db, ctx.organizationId, conexao, ctx, recibo, c);
  if (!prova.achou) return { situacao: "incerto", recibo_id: recibo.id };
  await fecharComoConfirmado(
    db,
    ctx.organizationId,
    conexao,
    recibo,
    ["sent", "uncertain"],
    prova.id_agenda_item,
  );
  await auditarEscrita(ctx, "easydental.operation_reconciled", input.contact_id, {
    connection_id: conexao.id,
    operation_id: recibo.id,
    operation: recibo.operation,
    id_paciente: c.id_paciente,
    id_agenda_item: prova.id_agenda_item ?? null,
  });
  return {
    situacao: "confirmado",
    recibo_id: recibo.id,
    ...(prova.id_agenda_item !== undefined ? { id_agenda_item: prova.id_agenda_item } : {}),
  };
}

/**
 * "Liberar": a gestão olhou a agenda na EasyDental e viu que NADA foi gravado. O recibo vira
 * recusado e o alvo fica livre para uma nova tentativa. É ato humano, auditado, de quem tem
 * papel de gestão — liberar errado é como se marca duas consultas.
 */
export async function liberarOperacao(
  ctx: ContextoDePaciente,
  input: { contact_id: string; operation_id: string },
): Promise<ResultadoDaEscrita> {
  if (!roleAtLeast(ctx.role, "manager"))
    negado("Só a gestão pode liberar uma operação que ficou sem resposta.");
  const db = createAdminClient();
  await carregarContato(db, ctx.organizationId, input.contact_id);
  const conexao = await conexaoDaEscrita(ctx);
  const { recibo, c } = await reciboDoContato(
    db,
    ctx,
    conexao,
    input.contact_id,
    input.operation_id,
  );
  if (recibo.state !== "uncertain")
    throw new EasyDentalDomainError(
      "easydental_operation_not_pending",
      409,
      "Só uma operação sem resposta pode ser liberada.",
    );
  const liberou = await moverRecibo(
    db,
    ctx.organizationId,
    conexao.id,
    recibo.id,
    ["uncertain"],
    "rejected",
    { motivo: "liberado_pela_equipe" },
  );
  if (!liberou) return resultadoDoRecibo(recibo);
  await auditarEscrita(ctx, "easydental.operation_released", input.contact_id, {
    connection_id: conexao.id,
    operation_id: recibo.id,
    operation: recibo.operation,
    id_paciente: c.id_paciente,
  });
  return { situacao: "nao_gravou", recibo_id: recibo.id, motivo: "liberado_pela_equipe" };
}

/* ──────────────────────── conferência pelo robô ──────────────────────── */

export const IDADE_MINIMA_DO_ROBO_MS = 60_000;
export const LIMITE_DO_ROBO = 20;

/**
 * Rodada do robô: recibos `sent`/`uncertain` com mais de 60 s, até 20 por vez. Só confere na
 * agenda e fecha com PROVA; sem prova, deixa como está. NUNCA reenvia e nunca libera.
 */
export async function reconciliarPendentes(
  organizationId: string,
  requestId: string,
  agora: Date = new Date(),
  /** Instante (ms) a partir do qual a rodada para: o cron tem teto de tempo. */
  prazoMs: number = Number.POSITIVE_INFINITY,
): Promise<{ conferidas: number; confirmadas: number }> {
  const db = createAdminClient();
  const conexao = await loadEasyDentalConnection(organizationId);
  if (!conexao?.active) return { conferidas: 0, confirmadas: 0 };
  const { data } = await db
    .from("easydental_operations")
    .select(COLUNAS_DO_RECIBO)
    .eq("organization_id", organizationId)
    .eq("connection_id", conexao.id)
    .in("state", ["sent", "uncertain"])
    .lt("updated_at", new Date(agora.getTime() - IDADE_MINIMA_DO_ROBO_MS).toISOString())
    .order("created_at", { ascending: true })
    .limit(LIMITE_DO_ROBO);
  let conferidas = 0;
  let confirmadas = 0;
  const ctx: ContextoDePaciente = {
    organizationId,
    userId: "easydental-sync",
    role: "manager",
    requestId,
    expectedConnectionId: conexao.id,
  };
  for (const recibo of (data ?? []) as Recibo[]) {
    if (Date.now() > prazoMs) break;
    const c = contextoDe(recibo);
    if (!c || !ACAO_CONFIRMADA[recibo.operation]) continue;
    conferidas++;
    try {
      const prova = await conferirNaAgenda(db, organizationId, conexao, ctx, recibo, c);
      if (!prova.achou) continue;
      const fechou = await fecharComoConfirmado(
        db,
        organizationId,
        conexao,
        recibo,
        ["sent", "uncertain"],
        prova.id_agenda_item,
      );
      if (!fechou) continue;
      confirmadas++;
      await audit({
        action: "easydental.operation_reconciled",
        organizationId,
        resourceType: "contact",
        resourceId: c.contact_id,
        requestId,
        metadata: {
          connection_id: conexao.id,
          operation_id: recibo.id,
          operation: recibo.operation,
          id_paciente: c.id_paciente,
          id_agenda_item: prova.id_agenda_item ?? null,
          por: "robo",
        },
      });
    } catch {
      // Sem leitura agora: a próxima rodada tenta de novo.
    }
  }
  return { conferidas, confirmadas };
}
