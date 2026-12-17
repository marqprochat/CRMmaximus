import type { SupabaseClient } from "@supabase/supabase-js";
import { audit } from "@/lib/audit";
import { roleAtLeast } from "@/lib/auth/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { atualizarAgendaDoPaciente } from "./agenda";
import { prestadoresDaConexao } from "./catalog";
import { EasyDentalDomainError, checkConnection } from "./errors";
import { loadEasyDentalConnection, type EasyDentalConnection } from "./store";
import { requestAgendei } from "./transport";

/**
 * Pacientes da EasyDental ligados a contatos do CRM. O vínculo é EXPLÍCITO: o
 * paciente só entra pelo telefone do próprio contato (a Agendei confirma) ou,
 * fora disso, por uma pessoa da gestão. Nada é criado do outro lado.
 */

export interface ContextoDePaciente {
  organizationId: string;
  userId: string;
  role: string;
  requestId: string;
  /** Conexão que a tela viu: a ação só vale nela. */
  expectedConnectionId?: string;
}

export interface CandidatoPaciente {
  id_paciente: number;
  nome: string | null;
  nascimento: string | null;
  /** Sempre mascarado: o CPF cru nunca sai do servidor. */
  cpf_mascarado: string | null;
  /** Contato a que este paciente já está ligado (se houver). */
  vinculado_ao_contato: string | null;
}

const MAX_IDS_DE_INTEGRACAO = 5;

/** `***.***.*78-90` — mostra só o que ajuda a distinguir homônimos. */
export function mascararCpf(valor: string | null | undefined): string | null {
  const d = String(valor ?? "").replace(/\D/g, "");
  if (d.length !== 11) return null;
  return `***.***.*${d[7]}${d[8]}-${d[9]}${d[10]}`;
}

/** Telefone nacional (DDD + número); o `55` do WhatsApp é retirado. */
export function telefoneNacional(valor: unknown): string {
  const digitos = String(valor ?? "").replace(/\D/g, "");
  return digitos.length >= 12 && digitos.startsWith("55") ? digitos.slice(2) : digitos;
}

export function negado(mensagem = "Este contato não está disponível para você."): never {
  throw new EasyDentalDomainError("forbidden", 403, mensagem);
}

export function exigirAgente(role: string) {
  if (!roleAtLeast(role, "agent"))
    negado("Seu perfil não pode acessar os pacientes da EasyDental.");
}

export async function carregarContato(db: SupabaseClient, org: string, contactId: string) {
  const { data, error } = await db
    .from("contacts")
    .select("id,phone_number,is_anonymized")
    .eq("organization_id", org)
    .eq("id", contactId)
    .maybeSingle();
  if (error || !data || data.is_anonymized) negado();
  return data as { id: string; phone_number: string | null };
}

export async function carregarConexao(ctx: ContextoDePaciente): Promise<EasyDentalConnection> {
  const conexao = await loadEasyDentalConnection(ctx.organizationId);
  if (!conexao)
    throw new EasyDentalDomainError(
      "easydental_not_configured",
      422,
      "Configure a EasyDental antes de vincular pacientes.",
    );
  checkConnection(conexao.id, ctx.expectedConnectionId, true);
  return conexao;
}

/** Procura na Agendei os pacientes cadastrados com o telefone do contato. */
export async function buscarPacientesDoContato(
  ctx: ContextoDePaciente,
  contactId: string,
): Promise<CandidatoPaciente[]> {
  exigirAgente(ctx.role);
  const db = createAdminClient();
  const contato = await carregarContato(db, ctx.organizationId, contactId);
  const conexao = await carregarConexao(ctx);
  const telefone = telefoneNacional(contato.phone_number);
  if (telefone.length < 10)
    throw new EasyDentalDomainError(
      "easydental_contact_phone",
      422,
      "Cadastre um telefone válido no contato para procurar o paciente na EasyDental.",
    );
  const catalogo = await prestadoresDaConexao(db, {
    id: conexao.id,
    organizationId: ctx.organizationId,
    agendei: conexao.agendei,
  });
  const ids = [...new Set(catalogo.map((p) => p.id_integracao))].slice(0, MAX_IDS_DE_INTEGRACAO);
  const achados = new Map<number, CandidatoPaciente>();
  for (const idIntegracao of ids) {
    const resposta = await requestAgendei(
      conexao.agendei,
      "paciente",
      { id_integracao: idIntegracao, tx_fone_cel: telefone },
      { timeoutMs: 8_000 },
    );
    for (const p of resposta.data) {
      if (achados.has(p.id_paciente)) continue;
      achados.set(p.id_paciente, {
        id_paciente: p.id_paciente,
        nome: p.tx_nome ?? null,
        nascimento: p.dt_nascimento ?? null,
        cpf_mascarado: mascararCpf(p.tx_cpf),
        vinculado_ao_contato: null,
      });
    }
    if (achados.size > 0) break;
  }
  const lista = [...achados.values()];
  if (lista.length === 0) return lista;
  const { data: vinculos, error } = await db
    .from("easydental_patient_links")
    .select("id_paciente,contact_id")
    .eq("organization_id", ctx.organizationId)
    .eq("connection_id", conexao.id)
    .in(
      "id_paciente",
      lista.map((c) => c.id_paciente),
    );
  if (error) throw new Error("Não foi possível conferir os vínculos existentes.");
  const por = new Map((vinculos ?? []).map((v) => [Number(v.id_paciente), String(v.contact_id)]));
  return lista.map((c) => ({ ...c, vinculado_ao_contato: por.get(c.id_paciente) ?? null }));
}

export interface EntradaDeVinculo {
  id_paciente: number;
  contact_id: string;
  lead_id?: string | undefined;
  /** Fora da busca pelo telefone do contato: só a gestão. */
  manual?: boolean | undefined;
}

export async function vincularPaciente(ctx: ContextoDePaciente, input: EntradaDeVinculo) {
  exigirAgente(ctx.role);
  const manual = input.manual === true;
  if (manual && !roleAtLeast(ctx.role, "manager"))
    negado("Vincular um paciente que não aparece pelo telefone do contato exige a gestão.");
  const db = createAdminClient();
  await carregarContato(db, ctx.organizationId, input.contact_id);
  if (input.lead_id) {
    const { data: lead, error } = await db
      .from("crm_leads")
      .select("id,contact_id")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.lead_id)
      .maybeSingle();
    if (error || !lead || lead.contact_id !== input.contact_id)
      negado("O negócio não pertence ao contato selecionado.");
  }
  const conexao = await carregarConexao(ctx);
  if (!manual) {
    const candidatos = await buscarPacientesDoContato(ctx, input.contact_id);
    if (!candidatos.some((c) => c.id_paciente === input.id_paciente))
      negado(
        "Este paciente não aparece na EasyDental pelo telefone deste contato. Confira o paciente ou peça à gestão o vínculo manual.",
      );
  }
  const { data: anterior } = await db
    .from("easydental_patient_links")
    .select("contact_id")
    .eq("organization_id", ctx.organizationId)
    .eq("connection_id", conexao.id)
    .eq("id_paciente", input.id_paciente)
    .maybeSingle();
  if (anterior && anterior.contact_id !== input.contact_id)
    throw new EasyDentalDomainError(
      "easydental_patient_already_linked",
      409,
      "Esse paciente já pertence a outro contato. Confira o vínculo antes de alterá-lo.",
    );
  const { error: erroAoSalvar } = await db.from("easydental_patient_links").upsert(
    {
      organization_id: ctx.organizationId,
      connection_id: conexao.id,
      id_paciente: input.id_paciente,
      contact_id: input.contact_id,
      lead_id: input.lead_id ?? null,
    },
    { onConflict: "organization_id,connection_id,id_paciente" },
  );
  if (erroAoSalvar)
    throw new EasyDentalDomainError(
      "easydental_link_failed",
      409,
      "Não foi possível vincular o paciente. Confira os dados e tente novamente.",
    );
  await audit({
    action: "easydental.patient_linked",
    organizationId: ctx.organizationId,
    actorUserId: ctx.userId,
    resourceType: "contact",
    resourceId: input.contact_id,
    requestId: ctx.requestId,
    metadata: { connection_id: conexao.id, id_paciente: input.id_paciente, manual },
  });
  // As consultas já lidas ainda não tinham dono: agora entram na agenda local (sem disparar
  // automação — é linha de base). Falhar aqui NÃO desfaz o vínculo.
  let agendaPendente = false;
  try {
    const leitura = await atualizarAgendaDoPaciente(
      db,
      {
        id: conexao.id,
        organizationId: ctx.organizationId,
        timezone: conexao.timezone,
        agendei: conexao.agendei,
      },
      input.id_paciente,
      { bootstrap: true },
    );
    agendaPendente = leitura.falhas > 0 || leitura.incompleta;
  } catch {
    agendaPendente = true;
  }
  return {
    linked: true,
    id_paciente: input.id_paciente,
    contact_id: input.contact_id,
    lead_id: input.lead_id ?? null,
    connection_id: conexao.id,
    agenda_pendente: agendaPendente,
  };
}
