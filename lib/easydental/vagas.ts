import type { SupabaseClient } from "@supabase/supabase-js";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { prestadoresDaConexao } from "./catalog";
import { EasyDentalDomainError } from "./errors";
import {
  carregarConexao,
  carregarContato,
  exigirAgente,
  negado,
  telefoneNacional,
  type ContextoDePaciente,
} from "./pacientes";
import { requestAgendei } from "./transport";

/**
 * Horários livres de um profissional, para a recepção CONSULTAR. Aqui nada é marcado.
 *
 * A Agendei só lista data e hora dentro de uma reserva aberta (`cd_token`), e abrir a
 * reserva é uma chamada que o módulo trata como possível escrita (`token_reserva`, dúvida
 * D1). Por isso:
 *  - só abre para um paciente JÁ vinculado ao contato (o `id_paciente` vai na chamada, e
 *    com ele a Agendei não tem o que cadastrar);
 *  - o `cd_token` vive só dentro desta função: não é devolvido, não é guardado em tabela
 *    nem registrado em log. Cada consulta abre a sua, e a que sobra expira lá;
 *  - nenhuma retentativa (o transporte já não faz): falha vira "tente de novo".
 */

/** Quantos dias à frente a lista de datas olha. */
export const DIAS_DE_VAGAS = 30;
const DATA = /^\d{4}-\d{2}-\d{2}$/;

export interface ProfissionalParaVagas {
  /** Chave do que a Agendei abre: profissionais que partilham o id aparecem juntos. */
  id_integracao: string;
  nomes: string[];
  unidades: string[];
}

export interface VagasConsultadas {
  id_integracao: string;
  /** Dias com horário livre. Vazio quando a consulta foi de um dia só. */
  datas: string[];
  dia: string | null;
  /** `HH:MM`, em ordem. Só vem quando `dia` foi pedido. */
  horarios: string[];
}

export interface EntradaDeVagas {
  contact_id: string;
  id_paciente: number;
  id_integracao: string;
  dia?: string | undefined;
}

/** Hoje, no fuso da clínica, como `AAAA-MM-DD`. */
export function hojeNaClinica(agora: Date, timezone: string): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone || "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(agora);
  const pega = (tipo: string) => partes.find((p) => p.type === tipo)?.value ?? "";
  return `${pega("year")}-${pega("month")}-${pega("day")}`;
}

export function somarDias(data: string, dias: number): string {
  const d = new Date(`${data}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** `2026-12-18`, ou `2026-12-18T00:00:00`, vira `2026-12-18`. O que não é data some. */
export function dataDaResposta(valor: string): string | null {
  const dia = valor.slice(0, 10);
  return DATA.test(dia) ? dia : null;
}

/** `08:30`, `08:30:00` ou `2026-12-18T08:30:00` viram `08:30`. */
export function horaDaResposta(valor: string): string | null {
  const m = /(\d{2}):(\d{2})/.exec(valor);
  return m ? `${m[1]}:${m[2]}` : null;
}

export function telefoneDaReserva(valor: unknown) {
  const nacional = telefoneNacional(valor);
  if (nacional.length < 10 || nacional.length > 11)
    throw new EasyDentalDomainError(
      "easydental_contact_phone",
      422,
      "Cadastre um telefone válido no contato (com DDD) para consultar as vagas na EasyDental.",
    );
  return { ddi: "55", ddd: nacional.slice(0, 2), numero: nacional.slice(2) };
}

export async function pacienteDoContato(
  db: SupabaseClient,
  ctx: ContextoDePaciente,
  connectionId: string,
  contactId: string,
  idPaciente: number,
) {
  const { data, error } = await db
    .from("easydental_patient_links")
    .select("id_paciente")
    .eq("organization_id", ctx.organizationId)
    .eq("connection_id", connectionId)
    .eq("contact_id", contactId)
    .eq("id_paciente", idPaciente)
    .maybeSingle();
  if (error || !data) negado("Este paciente não está vinculado a este contato.");
}

/** Profissionais que a Agendei atende, para escolher de quem ver as vagas. Só lê. */
export async function profissionaisParaVagas(
  ctx: ContextoDePaciente,
  contactId: string,
): Promise<ProfissionalParaVagas[]> {
  exigirAgente(ctx.role);
  const db = createAdminClient();
  await carregarContato(db, ctx.organizationId, contactId);
  const conexao = await carregarConexao(ctx);
  const catalogo = await prestadoresDaConexao(db, {
    id: conexao.id,
    organizationId: ctx.organizationId,
    agendei: conexao.agendei,
  });
  const por = new Map<string, ProfissionalParaVagas>();
  for (const p of catalogo) {
    const item = por.get(p.id_integracao) ?? {
      id_integracao: p.id_integracao,
      nomes: [],
      unidades: [],
    };
    if (p.nome && !item.nomes.includes(p.nome)) item.nomes.push(p.nome);
    if (p.unidade && !item.unidades.includes(p.unidade)) item.unidades.push(p.unidade);
    por.set(p.id_integracao, item);
  }
  return [...por.values()];
}

export async function consultarVagas(
  ctx: ContextoDePaciente,
  input: EntradaDeVagas,
  agora: Date = new Date(),
): Promise<VagasConsultadas> {
  exigirAgente(ctx.role);
  if (input.dia !== undefined && !DATA.test(input.dia))
    throw new EasyDentalDomainError("easydental_invalid_day", 422, "Escolha um dia válido.");
  const db = createAdminClient();
  const contato = await carregarContato(db, ctx.organizationId, input.contact_id);
  const conexao = await carregarConexao(ctx);
  await pacienteDoContato(db, ctx, conexao.id, input.contact_id, input.id_paciente);
  const telefone = telefoneDaReserva(contato.phone_number);
  // O id vindo do corpo só vale se for de um profissional que a Agendei devolveu à conexão.
  const catalogo = await prestadoresDaConexao(db, {
    id: conexao.id,
    organizationId: ctx.organizationId,
    agendei: conexao.agendei,
  });
  if (!catalogo.some((p) => p.id_integracao === input.id_integracao))
    negado("Este profissional não está disponível para a conexão atual.");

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
  const cdToken = reserva.data[0]?.cd_token;
  if (!cdToken)
    throw new EasyDentalDomainError(
      "easydental_slots_unavailable",
      422,
      "A EasyDental não abriu a consulta de horários agora. Tente de novo em instantes.",
    );

  let datas: string[] = [];
  let horarios: string[] = [];
  if (input.dia) {
    const resposta = await requestAgendei(
      conexao.agendei,
      "reserva_horarios",
      { cd_token: cdToken, dt_ini: input.dia },
      { timeoutMs: 8_000 },
    );
    horarios = [
      ...new Set(
        resposta.data
          .filter((linha) => dataDaResposta(linha.dt_data) === input.dia)
          .flatMap((linha) => linha.horarios.map((h) => horaDaResposta(h.dt_hora_ini)))
          .filter((h): h is string => h !== null),
      ),
    ].sort();
  } else {
    const hoje = hojeNaClinica(agora, conexao.timezone);
    const resposta = await requestAgendei(
      conexao.agendei,
      "reserva_datas",
      { cd_token: cdToken, dt_ini: hoje, dt_fin: somarDias(hoje, DIAS_DE_VAGAS) },
      { timeoutMs: 8_000 },
    );
    datas = [
      ...new Set(
        resposta.data
          .filter((linha) => linha.horarios)
          .map((linha) => dataDaResposta(linha.dt_data))
          .filter((d): d is string => d !== null),
      ),
    ].sort();
  }
  await audit({
    action: "easydental.slots_viewed",
    organizationId: ctx.organizationId,
    actorUserId: ctx.userId,
    resourceType: "contact",
    resourceId: input.contact_id,
    requestId: ctx.requestId,
    metadata: {
      connection_id: conexao.id,
      id_paciente: input.id_paciente,
      dia: input.dia ?? null,
      datas: datas.length,
      horarios: horarios.length,
    },
  });
  return { id_integracao: input.id_integracao, datas, dia: input.dia ?? null, horarios };
}
