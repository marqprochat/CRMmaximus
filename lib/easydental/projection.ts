import type { SupabaseClient } from "@supabase/supabase-js";
import { instanteDe, partesNoFuso } from "@/lib/agenda/fuso";
import type { Actor } from "@/lib/api/handlers/types";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { agendeiItemSchemas } from "./contracts";

/**
 * Projeção da agenda da EasyDental (Agendei) em `calendar_appointments`.
 *
 * A Agendei é a AUTORIDADE; a linha local é espelho (`authority = 'easydental'`).
 * O vínculo `easydental_appointment_links` é dono da identidade remota
 * (`id_agenda_item`) e o seu UUID é dono da única linha local. Paciente sem
 * vínculo com um contato só guarda o estado: nada vira compromisso, contato,
 * negócio nem mensagem.
 */

export type StatusLocal = "pending" | "confirmed" | "cancelled" | "completed" | "no_show";

// PEN/AGU/CON: a reserva está aceita; DCA/DSA: cancelada. Qualquer outro código
// (`OUT`) só se conserva em `external_status` — o estado local não muda.
const STATUS_LOCAL: Readonly<Record<string, StatusLocal>> = {
  PEN: "confirmed",
  AGU: "confirmed",
  CON: "confirmed",
  DCA: "cancelled",
  DSA: "cancelled",
};
export function statusLocalDe(cdStatus: string | null | undefined): StatusLocal | null {
  return (cdStatus && STATUS_LOCAL[cdStatus.trim().toUpperCase()]) || null;
}

const DATA = /^(\d{4})-(\d{2})-(\d{2})/;
const COM_DATA = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
const SO_HORA = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Hora de parede da clínica → instante UTC. Aceita data+hora, só hora (com o dia
 * do agendamento) ou instante com fuso explícito; nunca usa o fuso do servidor.
 */
export function instanteDaAgendei(valor: string, dia: string | null, timezone: string): string {
  const texto = valor.trim();
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(texto) && COM_DATA.test(texto.slice(0, 19))) {
    const d = new Date(texto);
    if (Number.isNaN(d.getTime())) throw new Error("Data EasyDental inválida.");
    return d.toISOString();
  }
  let partes: [number, number, number, number, number, number] | null = null;
  const completa = COM_DATA.exec(texto);
  if (completa) {
    partes = [
      Number(completa[1]),
      Number(completa[2]),
      Number(completa[3]),
      Number(completa[4]),
      Number(completa[5]),
      Number(completa[6] ?? 0),
    ];
  } else {
    const hora = SO_HORA.exec(texto);
    const data = dia ? DATA.exec(dia) : null;
    if (hora && data)
      partes = [
        Number(data[1]),
        Number(data[2]),
        Number(data[3]),
        Number(hora[1]),
        Number(hora[2]),
        Number(hora[3] ?? 0),
      ];
  }
  if (!partes) throw new Error("Data EasyDental sem formato reconhecido.");
  const [ano, mes, diaDoMes, hora, minuto, segundo] = partes;
  const instante = instanteDe({ ano, mes, dia: diaDoMes, hora, minuto, segundo }, timezone);
  const parede = partesNoFuso(instante, timezone);
  if (
    parede.ano !== ano ||
    parede.mes !== mes ||
    parede.dia !== diaDoMes ||
    parede.hora !== hora ||
    parede.minuto !== minuto ||
    parede.segundo !== segundo
  )
    throw new Error("Horário inexistente no fuso da clínica.");
  return instante.toISOString();
}

export interface AgendamentoNormalizado {
  idAgendaItem: number;
  idPaciente: number | null;
  idPrestador: number | null;
  cdStatus: string | null;
  startsAt: string;
  endsAt: string;
  titulo: string;
  unidade: string | null;
  prestador: string | null;
  statusLocal: StatusLocal | null;
}

/** Lança em linha malformada: quem chama conta como ignorada, sem derrubar a rodada. */
export function normalizarAgendamento(input: unknown, timezone: string): AgendamentoNormalizado {
  const row = agendeiItemSchemas.reserva_listar.parse(input);
  const dia = row.dt_data ?? null;
  if (!row.dt_hora_ini) throw new Error("Agendamento EasyDental sem horário de início.");
  const startsAt = instanteDaAgendei(row.dt_hora_ini, dia, timezone);
  let endsAt: string;
  if (row.dt_hora_fin) endsAt = instanteDaAgendei(row.dt_hora_fin, dia, timezone);
  else if (row.vl_duracao && row.vl_duracao > 0)
    endsAt = new Date(Date.parse(startsAt) + row.vl_duracao * 60_000).toISOString();
  else throw new Error("Agendamento EasyDental sem término nem duração.");
  if (endsAt <= startsAt) throw new Error("Intervalo de consulta EasyDental inválido.");
  const cdStatus = row.cd_status?.trim() || null;
  return {
    idAgendaItem: row.id_agenda_item,
    idPaciente: row.id_paciente ?? null,
    idPrestador: row.id_prestador ?? null,
    cdStatus,
    startsAt,
    endsAt,
    titulo: "Consulta EasyDental",
    unidade: row.tx_unidade_atendimento ?? null,
    prestador: row.tx_prestador ?? null,
    statusLocal: statusLocalDe(cdStatus),
  };
}

export interface ProjectionConnection {
  id: string;
  organizationId: string;
  timezone: string;
}

/** O que muda o espelho: o fingerprint do vínculo cobre o remoto, o contato e o negócio. */
export async function projetarAgendamento(
  db: SupabaseClient,
  connection: ProjectionConnection,
  input: unknown,
  options: { bootstrap?: boolean; actor?: Actor; idIntegracao?: string } = {},
): Promise<{ linkId: string; appointmentId: string | null }> {
  const a = normalizarAgendamento(input, connection.timezone);
  const org = connection.organizationId;
  const { data: before, error: readError } = await db
    .from("easydental_appointment_links")
    .select("id,appointment_id,remote_data,cd_status,effects_fingerprint")
    .eq("organization_id", org)
    .eq("connection_id", connection.id)
    .eq("id_agenda_item", a.idAgendaItem)
    .maybeSingle();
  if (readError) throw new Error("Não foi possível conferir o vínculo da consulta.");
  const { data: link, error } = await db
    .from("easydental_appointment_links")
    .upsert(
      {
        organization_id: org,
        connection_id: connection.id,
        id_agenda_item: a.idAgendaItem,
        id_paciente: a.idPaciente,
        id_prestador: a.idPrestador,
        ...(options.idIntegracao ? { id_integracao: options.idIntegracao } : {}),
      },
      { onConflict: "organization_id,connection_id,id_agenda_item" },
    )
    .select("id,appointment_id")
    .single();
  if (error || !link)
    throw new Error("Não foi possível guardar a consulta recebida da EasyDental.");

  const guardarEstado = async (appointmentId: string | null, fingerprint?: string) => {
    const { error: stateError } = await db
      .from("easydental_appointment_links")
      .update({
        cd_status: a.cdStatus,
        remote_data: a,
        synced_at: new Date().toISOString(),
        appointment_id: appointmentId,
        ...(fingerprint ? { effects_fingerprint: fingerprint } : {}),
      })
      .eq("organization_id", org)
      .eq("connection_id", connection.id)
      .eq("id", link.id);
    if (stateError) throw new Error("Estado local pendente de reconciliação.");
  };

  // Sem paciente identificado, ou ainda sem vínculo com um contato: só o estado.
  const paciente =
    a.idPaciente === null
      ? null
      : (
          await db
            .from("easydental_patient_links")
            .select("contact_id,lead_id")
            .eq("organization_id", org)
            .eq("connection_id", connection.id)
            .eq("id_paciente", a.idPaciente)
            .maybeSingle()
        ).data;
  if (!paciente) {
    await guardarEstado(null);
    return { linkId: String(link.id), appointmentId: null };
  }

  const duracao = Math.max(1, Math.round((Date.parse(a.endsAt) - Date.parse(a.startsAt)) / 60_000));
  const { data: type, error: typeError } = await db
    .from("calendar_event_types")
    .upsert(
      {
        organization_id: org,
        slug: `easydental-${connection.id.slice(0, 8)}`,
        name: a.titulo,
        duration_minutes: duracao,
        external_provider: "easydental",
        external_id: "consulta",
        external_connection_id: connection.id,
      },
      { onConflict: "organization_id,slug" },
    )
    .select("id")
    .single();
  if (typeError || !type) throw new Error("Não foi possível vincular o tipo de atendimento.");

  const appointmentId = String(link.appointment_id ?? link.id);
  // Código de status desconhecido: o estado local fica como está (ou nasce confirmado).
  let status: StatusLocal | null = a.statusLocal;
  if (!status) {
    const { data: atual } = await db
      .from("calendar_appointments")
      .select("status")
      .eq("organization_id", org)
      .eq("id", appointmentId)
      .maybeSingle();
    status = (atual?.status as StatusLocal | undefined) ?? "confirmed";
  }
  const inalterado =
    before?.appointment_id &&
    hashDoCorpo(before.remote_data) === hashDoCorpo(a) &&
    before.cd_status === a.cdStatus;
  if (!inalterado) {
    const { error: appointmentError } = await db.from("calendar_appointments").upsert(
      {
        id: appointmentId,
        organization_id: org,
        event_type_id: type.id,
        title: a.prestador ? `${a.titulo} — ${a.prestador}` : a.titulo,
        starts_at: a.startsAt,
        ends_at: a.endsAt,
        time_zone: connection.timezone,
        status,
        authority: "easydental",
        external_status: a.cdStatus ?? "OUT",
        external_connection_id: connection.id,
        contact_id: paciente.contact_id,
        owner_user_id: null,
        location_kind: "in_person",
        location_details: a.unidade,
        cancelled_at: status === "cancelled" ? new Date().toISOString() : null,
        created_by_kind: "sync",
        source: "ui",
      },
      { onConflict: "id" },
    );
    if (appointmentError)
      throw new Error(
        "Consulta confirmada na EasyDental; projeção local pendente de reconciliação.",
      );
  }
  await guardarEstado(appointmentId);

  const { data: revisao, error: revisionError } = await db
    .from("calendar_appointments")
    .select("revision")
    .eq("organization_id", org)
    .eq("id", appointmentId)
    .eq("authority", "easydental")
    .single();
  if (revisionError || !revisao) throw new Error("Revisão local pendente de leitura.");
  const fingerprint = hashDoCorpo({
    revision: revisao.revision,
    state: a,
    lead: paciente.lead_id,
    contact: paciente.contact_id,
  });
  // A primeira leitura só registra a linha de base: nenhuma automação dispara.
  if (options.bootstrap) await guardarEstado(appointmentId, fingerprint);

  if (paciente.lead_id) {
    const { error: leadLinkError } = await db.from("crm_lead_links").upsert(
      {
        organization_id: org,
        lead_id: paciente.lead_id,
        target_kind: "appointment",
        target_id: appointmentId,
        link_kind: "scheduled",
      },
      { onConflict: "lead_id,target_kind,target_id,link_kind" },
    );
    if (leadLinkError) throw new Error("Vínculo com o negócio pendente de reconciliação.");
    if (!options.bootstrap && options.actor && before?.effects_fingerprint !== fingerprint) {
      const { moverLeadParaEtapaDeAgendamento } =
        await import("@/lib/leads/appointment-stage-move");
      const moved = await moverLeadParaEtapaDeAgendamento(db, {
        organizationId: org,
        leadId: String(paciente.lead_id),
        transicao: status,
      });
      if (["indisponivel", "falha_de_escrita"].includes(moved.motivo))
        throw new Error("Etapa do negócio pendente de atualização.");
      const { buildLeadActivityRow } = await import("@/lib/leads/activity-emitter");
      const digest = hashDoCorpo({ org, connection: connection.id, appointmentId, fingerprint });
      const activityId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
      const antes = before?.remote_data as { startsAt?: string } | null | undefined;
      const activity = buildLeadActivityRow({
        organizationId: org,
        leadId: String(paciente.lead_id),
        contactId: String(paciente.contact_id),
        type: !before
          ? "appointment_scheduled"
          : status === "cancelled"
            ? "appointment_cancelled"
            : status === "completed"
              ? "appointment_completed"
              : status === "no_show"
                ? "appointment_no_show"
                : antes?.startsAt !== a.startsAt
                  ? "appointment_rescheduled"
                  : "appointment_scheduled",
        sourceModule: "easydental",
        sourceId: appointmentId,
        actor: options.actor,
        reason: "Consulta atualizada pela EasyDental.",
        payload: { appointment_id: appointmentId, external_status: a.cdStatus },
      });
      const { error: activityError } = await db
        .from("crm_lead_activities")
        .upsert({ ...activity, id: activityId }, { onConflict: "id", ignoreDuplicates: true });
      if (activityError) throw new Error("Atividade da consulta pendente de registro.");
      await guardarEstado(appointmentId, fingerprint);
    }
  }
  return { linkId: String(link.id), appointmentId };
}
