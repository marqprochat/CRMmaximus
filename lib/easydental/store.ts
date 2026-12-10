// Só o servidor chega aqui: a credencial é aberta pelo client de serviço, que
// não existe no navegador. Sem `server-only` porque o motor do agente (outro
// processo, fora do Next) carrega as ferramentas que passam por este arquivo.
import { z } from "zod";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptWebhookSecret, decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { fusoValido } from "@/lib/tempo/fusos";
import { AMBIENTES, ambienteDisponivel, ambienteValido, type Ambiente } from "./ambientes";
import { EasyDentalDomainError } from "./errors";
import { requestAgendei, type CredencialAgendei } from "./transport";
import { requestPersonalEasy, type CredencialPersonalEasy } from "./personaleasy/transport";

export interface EasyDentalSafeConfig {
  configured: boolean;
  active: boolean;
  connection_id: string | null;
  ambiente: Ambiente | null;
  /** A empresa aponta para o ambiente de TESTES: a tela mostra um aviso visível. */
  em_testes: boolean;
  token_last4: string | null;
  parceiro_last4: string | null;
  personaleasy_last4: string | null;
  validated_at: string | null;
  personaleasy_validated_at: string | null;
  timezone: string;
  last_sync_at: string | null;
  last_error: string | null;
}
export interface EasyDentalConfigInput {
  ambiente?: Ambiente;
  bearer?: string;
  parceiro?: string;
  personaleasy_api_key?: string;
  personaleasy_client_id?: string;
  active?: boolean;
  timezone?: string;
}

const semEspaco = (max: number) => z.string().trim().min(1).max(max).regex(/^\S+$/);
const inputSchema = z
  .object({
    ambiente: z.enum(AMBIENTES).optional(),
    bearer: semEspaco(8192).optional(),
    parceiro: semEspaco(64).optional(),
    personaleasy_api_key: semEspaco(512).optional(),
    personaleasy_client_id: semEspaco(64).optional(),
    active: z.boolean().optional(),
    timezone: z.string().min(1).refine(fusoValido).optional(),
  })
  .strict();

const SAFE_COLUMNS =
  "id,active,ambiente,token_last4,parceiro_last4,personaleasy_last4,validated_at,personaleasy_validated_at,timezone,last_sync_at,last_error";
type ConnectionRow = {
  id: string;
  active: boolean;
  ambiente: string;
  token_last4: string | null;
  parceiro_last4: string | null;
  personaleasy_last4: string | null;
  validated_at: string | null;
  personaleasy_validated_at: string | null;
  timezone: string;
  last_sync_at: string | null;
  last_error: string | null;
};

function safeConfig(row: ConnectionRow | null): EasyDentalSafeConfig {
  if (!row)
    return {
      configured: false,
      active: false,
      connection_id: null,
      ambiente: null,
      em_testes: false,
      token_last4: null,
      parceiro_last4: null,
      personaleasy_last4: null,
      validated_at: null,
      personaleasy_validated_at: null,
      timezone: "America/Sao_Paulo",
      last_sync_at: null,
      last_error: null,
    };
  const ambiente = ambienteValido(row.ambiente) ? row.ambiente : null;
  return {
    configured: !!row.token_last4 && !!row.parceiro_last4 && !!row.validated_at,
    active: row.active,
    connection_id: row.id,
    ambiente,
    em_testes: ambiente === "tst",
    token_last4: row.token_last4,
    parceiro_last4: row.parceiro_last4,
    personaleasy_last4: row.personaleasy_last4,
    validated_at: row.validated_at,
    personaleasy_validated_at: row.personaleasy_validated_at,
    timezone: row.timezone,
    last_sync_at: row.last_sync_at,
    // Nunca repassa erro remoto arbitrário (pode trazer dado de paciente) a uma resposta de configuração.
    last_error: row.last_error
      ? "Não foi possível sincronizar com a EasyDental. Teste a conexão."
      : null,
  };
}

async function currentConnection(
  orgId: string,
  connectionId?: string,
): Promise<ConnectionRow | null> {
  // A porta única de toda leitura da conexão — tela, rotas, ferramentas da IA e
  // robô. Com o módulo desligado na instalação, não há conexão: nada abre a
  // credencial e nada fala com a EasyDental, mesmo que as tabelas existam.
  if (!(await moduloLigado(createAdminClient(), "easydental"))) return null;
  let query = createAdminClient()
    .from("easydental_connections")
    .select(SAFE_COLUMNS)
    .eq("organization_id", orgId);
  if (connectionId) query = query.eq("id", connectionId);
  const { data, error } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error?.code === "42P01" || error?.code === "PGRST205") return null;
  if (error)
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "Não foi possível ler a configuração EasyDental.",
    );
  return data as ConnectionRow | null;
}

/** Caller supplies organization from authenticated context, never from a request body. */
export async function getEasyDentalConfig(orgId: string): Promise<EasyDentalSafeConfig> {
  return safeConfig(await currentConnection(orgId));
}

const ultimos4 = (valor: string) => valor.slice(-4);

/** Prova a credencial da Agendei com a leitura mais barata (`GET /prestador`): valida o bearer E o id do parceiro. */
export async function testarAgendei(
  credencial: CredencialAgendei,
): Promise<{ prestadores: number }> {
  try {
    const r = await requestAgendei(credencial, "prestador", {}, { timeoutMs: 15_000 });
    return { prestadores: r.data.length };
  } catch {
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "Não foi possível validar a credencial da Agendei. Confira o ambiente, o token e o identificador do parceiro.",
    );
  }
}
/** Prova a chave do PersonalEasy com `RPCGetUnidadeAtendimento` (sem dado pessoal). */
export async function testarPersonalEasy(credencial: CredencialPersonalEasy): Promise<void> {
  try {
    await requestPersonalEasy(credencial, "RPCGetUnidadeAtendimento", {});
  } catch {
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "Não foi possível validar a chave do PersonalEasy. Confira a chave e o ID do cliente.",
    );
  }
}

async function cifrar(
  admin: ReturnType<typeof createAdminClient>,
  segredo: unknown,
): Promise<string> {
  const ciphertext = await encryptWebhookSecret(admin, JSON.stringify(segredo));
  if (!ciphertext)
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "A cifra está indisponível. Configure a chave de criptografia do servidor antes de salvar.",
    );
  return ciphertext;
}

/** Session-derived actor/org only. Route also enforces support/MFA before calling. */
export async function saveEasyDentalConfig(
  orgId: string,
  actorId: string,
  input: EasyDentalConfigInput,
): Promise<EasyDentalSafeConfig> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success)
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "Configuração EasyDental inválida. Confira os campos e o fuso.",
    );
  const { bearer, parceiro, ambiente, personaleasy_api_key, personaleasy_client_id, ...opcoes } =
    parsed.data;
  const admin = createAdminClient();
  const { data: member, error: memberError } = await admin
    .from("user_organizations")
    .select("role")
    .eq("organization_id", orgId)
    .eq("user_id", actorId)
    .is("revoked_at", null)
    .not("accepted_at", "is", null)
    .maybeSingle();
  if (memberError || member?.role !== "admin")
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "Somente administrador da organização pode configurar a EasyDental.",
    );

  // As três peças da credencial da Agendei andam JUNTAS: o token novo pode ser de outra clínica.
  const trocaAgendei = bearer !== undefined || parceiro !== undefined || ambiente !== undefined;
  if (trocaAgendei && !(bearer && parceiro && ambiente))
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "Para trocar a credencial, informe o ambiente, o token e o identificador do parceiro.",
    );
  const trocaPersonalEasy =
    personaleasy_api_key !== undefined || personaleasy_client_id !== undefined;
  if (trocaPersonalEasy && !(personaleasy_api_key && personaleasy_client_id))
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "Para configurar o PersonalEasy, informe a chave e o ID do cliente.",
    );

  const patch: Record<string, unknown> = { ...opcoes };
  let ciphertext: string | null = null;
  let peCiphertext: string | null = null;
  let expectedConnection: string | null = null;

  if (bearer && parceiro && ambiente) {
    if (!ambienteDisponivel(ambiente) && !process.env.EASYDENTAL_API_ORIGIN_LOCAL)
      throw new EasyDentalDomainError(
        "easydental_configuration",
        422,
        "Este ambiente da EasyDental ainda não está disponível. Escolha Testes ou Homologação.",
      );
    await testarAgendei({ bearer, parceiro, ambiente });
    ciphertext = await cifrar(admin, { bearer, parceiro });
    patch.ambiente = ambiente;
    patch.token_last4 = ultimos4(bearer);
    patch.parceiro_last4 = ultimos4(parceiro);
    // Credencial nova = conexão nova e INATIVA, mesmo que seja válida.
    delete patch.active;
  } else {
    const current = await currentConnection(orgId);
    expectedConnection = current?.id ?? null;
    if (
      opcoes.active &&
      (!current?.validated_at ||
        !current.token_last4 ||
        !fusoValido(opcoes.timezone ?? current.timezone))
    )
      throw new EasyDentalDomainError(
        "easydental_configuration",
        422,
        "Valide a credencial e confirme o fuso antes de ativar a EasyDental.",
      );
  }
  if (personaleasy_api_key && personaleasy_client_id) {
    await testarPersonalEasy({ apiKey: personaleasy_api_key, clientId: personaleasy_client_id });
    peCiphertext = await cifrar(admin, {
      apiKey: personaleasy_api_key,
      clientId: personaleasy_client_id,
    });
    patch.personaleasy_last4 = ultimos4(personaleasy_api_key);
  }

  // As tabelas nascem na instalação do módulo (`fn_easydental_provisionar`, em
  // Administração › Módulos), nunca aqui; `fn_easydental_save_config` recusa
  // com o módulo desligado.
  const { data, error } = await admin.rpc("fn_easydental_save_config", {
    p_org: orgId,
    p_actor: actorId,
    p_input: patch,
    p_ciphertext: ciphertext,
    p_pe_ciphertext: peCiphertext,
    p_connection: expectedConnection,
  });
  if (error || !data)
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "Não foi possível salvar a configuração EasyDental.",
    );
  return safeConfig(data as ConnectionRow);
}

/** Privileged boundary: caller must authorize disconnect before invoking this function. */
export async function disconnectEasyDental(orgId: string): Promise<void> {
  const { error } = await createAdminClient().rpc("fn_easydental_disconnect", { p_org: orgId });
  if (error)
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "Não foi possível desconectar a EasyDental.",
    );
}

export interface EasyDentalConnection extends EasyDentalSafeConfig {
  id: string;
  agendei: CredencialAgendei;
  personaleasy: CredencialPersonalEasy | null;
}

async function abrir<T>(
  admin: ReturnType<typeof createAdminClient>,
  ciphertext: string | undefined,
  valido: (v: unknown) => v is T,
): Promise<T | null> {
  if (!ciphertext) return null;
  const aberto = await decryptWebhookSecret(admin, ciphertext);
  if (!aberto) return null;
  try {
    const valor: unknown = JSON.parse(aberto);
    return valido(valor) ? valor : null;
  } catch {
    return null;
  }
}
const ehAgendei = (v: unknown): v is { bearer: string; parceiro: string } =>
  !!v &&
  typeof v === "object" &&
  typeof (v as { bearer?: unknown }).bearer === "string" &&
  typeof (v as { parceiro?: unknown }).parceiro === "string";
const ehPersonalEasy = (v: unknown): v is CredencialPersonalEasy =>
  !!v &&
  typeof v === "object" &&
  typeof (v as { apiKey?: unknown }).apiKey === "string" &&
  typeof (v as { clientId?: unknown }).clientId === "string";

/** Secret gateway: only an already-authorized backend service may call this. Inactive configured connections are returned for testing. */
export async function loadEasyDentalConnection(
  orgId: string,
  connectionId?: string,
): Promise<EasyDentalConnection | null> {
  const row = await currentConnection(orgId, connectionId);
  if (!row || !row.token_last4 || !row.validated_at || !ambienteValido(row.ambiente)) return null;
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("easydental_credentials")
    .select("provedor,ciphertext")
    .eq("organization_id", orgId)
    .eq("connection_id", row.id);
  if (error || !data)
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "Não foi possível ler a credencial EasyDental.",
    );
  const por = (provedor: string) =>
    (data as Array<{ provedor: string; ciphertext: string }>).find((c) => c.provedor === provedor)
      ?.ciphertext;
  const agendei = await abrir(admin, por("agendei"), ehAgendei);
  if (!agendei)
    throw new EasyDentalDomainError(
      "easydental_configuration",
      422,
      "Não foi possível abrir a credencial EasyDental. Confira a chave de criptografia do servidor.",
    );
  const personaleasy = await abrir(admin, por("personaleasy"), ehPersonalEasy);
  return {
    ...safeConfig(row),
    id: row.id,
    agendei: { bearer: agendei.bearer, parceiro: agendei.parceiro, ambiente: row.ambiente },
    personaleasy,
  };
}
