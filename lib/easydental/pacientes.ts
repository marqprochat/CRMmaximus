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
  /**
   * Quem age é o AGENTE de IA do turno, não uma pessoa: `userId` é o id do run (não é um
   * usuário) e por isso nunca vai para uma coluna de usuário da auditoria.
   */
  atorDeAgente?: true;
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

/** Como procurar o paciente quando o telefone do contato não basta (dependente, número trocado). */
export interface BuscaPorDados {
  nome?: string | undefined;
  /** 11 dígitos. Vai à Agendei; nunca volta cru, nem vai para log ou auditoria. */
  cpf?: string | undefined;
}

const MAX_CANDIDATOS_POR_DADOS = 20;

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
  return procurarNaAgendei(db, ctx, conexao, { tx_fone_cel: telefone });
}

function filtroDaBusca(busca: BuscaPorDados): { tx_nome?: string; tx_cpf?: string } {
  const nome = busca.nome?.trim() ?? "";
  const cpf = String(busca.cpf ?? "").replace(/\D/g, "");
  if (cpf && cpf.length !== 11)
    throw new EasyDentalDomainError("easydental_invalid_input", 422, "O CPF tem 11 números.");
  if (!cpf && nome.length < 3)
    throw new EasyDentalDomainError(
      "easydental_invalid_input",
      422,
      "Informe o CPF ou ao menos 3 letras do nome.",
    );
  // Com CPF, o nome não entra: um erro de grafia esconderia o paciente certo.
  return cpf ? { tx_cpf: cpf } : { tx_nome: nome };
}

async function procurarPorDados(
  ctx: ContextoDePaciente,
  contactId: string,
  busca: BuscaPorDados,
): Promise<CandidatoPaciente[]> {
  exigirAgente(ctx.role);
  // Procurar por nome ou CPF é olhar o cadastro inteiro da clínica: só uma pessoa.
  if (ctx.atorDeAgente) negado("Só uma pessoa pode procurar o paciente por nome ou CPF.");
  const db = createAdminClient();
  await carregarContato(db, ctx.organizationId, contactId);
  const filtro = filtroDaBusca(busca);
  const conexao = await carregarConexao(ctx);
  return procurarNaAgendei(db, ctx, conexao, filtro);
}

/** Procura por nome ou CPF, para o paciente cadastrado com outro telefone. */
export async function buscarPacientesPorDados(
  ctx: ContextoDePaciente,
  contactId: string,
  busca: BuscaPorDados,
): Promise<CandidatoPaciente[]> {
  return (await procurarPorDados(ctx, contactId, busca)).slice(0, MAX_CANDIDATOS_POR_DADOS);
}

async function procurarNaAgendei(
  db: SupabaseClient,
  ctx: ContextoDePaciente,
  conexao: EasyDentalConnection,
  filtro: { tx_fone_cel?: string; tx_nome?: string; tx_cpf?: string },
): Promise<CandidatoPaciente[]> {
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
      { id_integracao: idIntegracao, ...filtro },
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

export interface EntradaDeDesvinculo {
  id_paciente: number;
  contact_id: string;
}

/**
 * Desfaz o vínculo paciente ↔ contato. Nada é apagado na EasyDental: o paciente e as consultas
 * seguem lá. Do lado do CRM, as consultas que a ligação trouxe para a agenda local deixam de
 * apontar para o contato (e para o negócio) — é o que corrige um vínculo errado sem expor o
 * histórico de outra pessoa.
 *
 * A ordem existe para o "tente de novo" funcionar: o vínculo só some por último, e o espelho
 * só é solto depois que a agenda e os negócios foram soltos. Se parar no meio, o vínculo ainda
 * está lá e repetir termina o trabalho.
 */
export async function desvincularPaciente(ctx: ContextoDePaciente, input: EntradaDeDesvinculo) {
  exigirAgente(ctx.role);
  const db = createAdminClient();
  await carregarContato(db, ctx.organizationId, input.contact_id);
  const conexao = await carregarConexao(ctx);
  const { data: vinculo, error: erroDoVinculo } = await db
    .from("easydental_patient_links")
    .select("lead_id")
    .eq("organization_id", ctx.organizationId)
    .eq("connection_id", conexao.id)
    .eq("id_paciente", input.id_paciente)
    .eq("contact_id", input.contact_id)
    .maybeSingle();
  if (erroDoVinculo) throw new Error("Não foi possível conferir o vínculo.");
  // Dois cliques seguidos: o segundo encontra o trabalho feito e não audita de novo.
  if (!vinculo) return { unlinked: false, id_paciente: input.id_paciente };

  const { data: espelho, error: erroDoEspelho } = await db
    .from("easydental_appointment_links")
    .select("appointment_id")
    .eq("organization_id", ctx.organizationId)
    .eq("connection_id", conexao.id)
    .eq("id_paciente", input.id_paciente)
    .not("appointment_id", "is", null);
  if (erroDoEspelho) throw new Error("Não foi possível ler as consultas do paciente.");
  const compromissos = [...new Set((espelho ?? []).map((l) => String(l.appointment_id)))];

  const soltar = (mensagem: string, erro: unknown) => {
    if (erro) throw new Error(mensagem);
  };
  if (compromissos.length > 0) {
    if (vinculo.lead_id) {
      const { error } = await db
        .from("crm_lead_links")
        .delete()
        .eq("organization_id", ctx.organizationId)
        .eq("lead_id", vinculo.lead_id)
        .eq("target_kind", "appointment")
        .eq("link_kind", "scheduled")
        .in("target_id", compromissos);
      soltar("Não foi possível soltar as consultas do negócio.", error);
    }
    const { error: erroDaAgenda } = await db
      .from("calendar_appointments")
      .update({ contact_id: null })
      .eq("organization_id", ctx.organizationId)
      .eq("authority", "easydental")
      .eq("external_connection_id", conexao.id)
      .eq("contact_id", input.contact_id)
      .in("id", compromissos);
    soltar("Não foi possível soltar as consultas da agenda local.", erroDaAgenda);
    // Sem isto, ligar de novo logo depois acharia a consulta "inalterada" e não a devolveria
    // ao contato. É o mesmo estado que a sincronização deixa para paciente sem vínculo.
    const { error: erroDoReset } = await db
      .from("easydental_appointment_links")
      .update({ appointment_id: null, effects_fingerprint: null })
      .eq("organization_id", ctx.organizationId)
      .eq("connection_id", conexao.id)
      .eq("id_paciente", input.id_paciente);
    soltar("Não foi possível soltar o espelho das consultas.", erroDoReset);
  }
  const { error: erroAoApagar } = await db
    .from("easydental_patient_links")
    .delete()
    .eq("organization_id", ctx.organizationId)
    .eq("connection_id", conexao.id)
    .eq("id_paciente", input.id_paciente)
    .eq("contact_id", input.contact_id);
  if (erroAoApagar)
    throw new EasyDentalDomainError(
      "easydental_unlink_failed",
      409,
      "Não foi possível desvincular o paciente. Tente novamente.",
    );
  await audit({
    action: "easydental.patient_unlinked",
    organizationId: ctx.organizationId,
    actorUserId: ctx.userId,
    resourceType: "contact",
    resourceId: input.contact_id,
    requestId: ctx.requestId,
    metadata: {
      connection_id: conexao.id,
      id_paciente: input.id_paciente,
      consultas_soltas: compromissos.length,
    },
  });
  return { unlinked: true, id_paciente: input.id_paciente };
}

export interface EntradaDeVinculo {
  id_paciente: number;
  contact_id: string;
  lead_id?: string | undefined;
  /** Número digitado à mão, sem conferência na Agendei: só a gestão. */
  manual?: boolean | undefined;
  /** Paciente achado por nome ou CPF: o servidor refaz a busca antes de vincular. */
  busca?: BuscaPorDados | undefined;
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
    const candidatos = input.busca
      ? await procurarPorDados(ctx, input.contact_id, input.busca)
      : await buscarPacientesDoContato(ctx, input.contact_id);
    if (!candidatos.some((c) => c.id_paciente === input.id_paciente))
      negado(
        input.busca
          ? "Este paciente não apareceu nesta busca. Procure de novo antes de vincular."
          : "Este paciente não aparece na EasyDental pelo telefone deste contato. Procure por nome ou CPF.",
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
    metadata: {
      connection_id: conexao.id,
      id_paciente: input.id_paciente,
      manual,
      // COMO o paciente foi achado. O CPF e o nome digitados nunca entram aqui.
      origem: manual ? "numero" : input.busca?.cpf ? "cpf" : input.busca ? "nome" : "telefone",
    },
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
