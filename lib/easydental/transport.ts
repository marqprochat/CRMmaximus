import {
  agendeiEnvelope,
  agendeiInputSchemas,
  agendeiItemSchemas,
  agendeiOperations,
  isAgendeiMutation,
  type AgendeiOperation,
  type AgendeiResultado,
} from "./contracts";
import { baseDaAgendei } from "./ambientes";
import { EasyDentalError } from "./errors";
import { chamarJson } from "./http";

/** O que o transporte precisa para falar com a Agendei — a credencial já aberta pelo servidor. */
export interface CredencialAgendei {
  bearer: string;
  /** `id_parceiro_integracao` (GUID do parceiro). */
  parceiro: string;
  ambiente: string;
}

type Rota = {
  method: "GET" | "POST" | "PUT";
  path: string;
  /** Onde o `id_parceiro_integracao` da conexão entra: no `filter` (GET) ou no corpo. */
  parceiro?: boolean;
};
const rotas: Record<AgendeiOperation, Rota> = {
  prestador: { method: "GET", path: "/prestador", parceiro: true },
  especialidade: { method: "GET", path: "/especialidade", parceiro: true },
  convenio: { method: "GET", path: "/convenio", parceiro: true },
  paciente: { method: "GET", path: "/paciente" },
  paciente_beneficios: { method: "GET", path: "/paciente/beneficios", parceiro: true },
  token_reserva: { method: "POST", path: "/agenda/token/reserva" },
  reserva_datas: { method: "GET", path: "/agenda/reserva/datas" },
  reserva_horarios: { method: "GET", path: "/agenda/reserva/horarios" },
  reserva_criar: { method: "POST", path: "/agenda/reserva" },
  reserva_listar: { method: "GET", path: "/agenda/reserva", parceiro: true },
  reserva_ultima: { method: "GET", path: "/agenda/reserva/ultima", parceiro: true },
  token_confirmacao: { method: "POST", path: "/agenda/token/confirmacao" },
  confirmacao: { method: "PUT", path: "/agenda/confirmacao" },
  status_listar: { method: "GET", path: "/agenda/status" },
  status_alterar: { method: "PUT", path: "/agendamento/status", parceiro: true },
  crm_funil: { method: "GET", path: "/crm/funil", parceiro: true },
  crm_lead: { method: "POST", path: "/crm/lead", parceiro: true },
};

/** `field` volta ao chamador só se for um identificador curto (nunca texto livre do fornecedor). */
function campoSeguro(valor: unknown): string | undefined {
  return typeof valor === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(valor)
    ? valor
    : undefined;
}

/**
 * Uma chamada à Agendei, sem retentativa (inclusive GET). Valida a entrada com o
 * contrato, monta o `filter` (GET) ou o corpo, e só devolve `data` depois de
 * conferir o formato. `success:false` é recusa CERTA (nada gravado): vira erro 422
 * com mensagem local, sem repassar o texto remoto.
 */
export async function requestAgendei<O extends AgendeiOperation>(
  credencial: CredencialAgendei,
  operation: O,
  input: unknown,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<AgendeiResultado<O>> {
  if (
    typeof credencial?.bearer !== "string" ||
    !credencial.bearer.trim() ||
    !credencial.parceiro?.trim()
  )
    throw new EasyDentalError("EASYDENTAL_NOT_CONFIGURED", 503);
  if (credencial.bearer.length > 16_384 || /\s/.test(credencial.bearer))
    throw new EasyDentalError("EASYDENTAL_INVALID_INPUT", 400);
  if (!agendeiOperations.includes(operation))
    throw new EasyDentalError("EASYDENTAL_INVALID_INPUT", 400);
  const parsed = agendeiInputSchemas[operation].safeParse(input);
  if (!parsed.success) throw new EasyDentalError("EASYDENTAL_INVALID_INPUT", 400);
  const base = baseDaAgendei(credencial.ambiente);
  if (!base) throw new EasyDentalError("EASYDENTAL_AMBIENTE_INDISPONIVEL", 422);

  const rota = rotas[operation];
  const mutation = isAgendeiMutation(operation);
  const valores = Object.entries(parsed.data as Record<string, unknown>).filter(
    ([, v]) => v !== undefined,
  );
  const headers: Record<string, string> = {
    Authorization: `Bearer ${credencial.bearer}`,
    Accept: "application/json",
  };
  let url = `${base}${rota.path}`;
  let body: string | undefined;
  if (rota.method === "GET") {
    const filtro: Array<{ property: string; value: unknown }> = [];
    if (rota.parceiro)
      filtro.push({ property: "id_parceiro_integracao", value: credencial.parceiro });
    for (const [property, value] of valores) filtro.push({ property, value });
    // Um único parâmetro `filter`: lista JSON URL-encoded de { property, value }.
    url += `?filter=${encodeURIComponent(JSON.stringify(filtro))}`;
  } else {
    const payload: Record<string, unknown> = Object.fromEntries(valores);
    if (rota.parceiro) payload.id_parceiro_integracao = credencial.parceiro;
    body = JSON.stringify(payload);
    headers["Content-Type"] = "application/json";
  }
  // Defesa final: o destino tem de ser o host da base escolhida, nunca outro.
  if (!URL.canParse(url) || new URL(url).origin !== new URL(base).origin)
    throw new EasyDentalError("EASYDENTAL_INVALID_INPUT", 400);

  const bruto = await chamarJson({ url, method: rota.method, headers, body, mutation, ...options });
  const envelope = agendeiEnvelope.safeParse(bruto);
  if (!envelope.success) throw new EasyDentalError("EASYDENTAL_INVALID_RESPONSE", 502, mutation);
  if (!envelope.data.success) {
    // Recusa certa: nada foi gravado. Só o NOME do campo volta — a descrição pode trazer dado do paciente.
    throw new EasyDentalError(
      "EASYDENTAL_REJECTED",
      422,
      false,
      undefined,
      campoSeguro(envelope.data.errors?.[0]?.field),
    );
  }
  const itens = (envelope.data.data ?? []).map((linha) =>
    agendeiItemSchemas[operation].safeParse(linha),
  );
  if (itens.some((i) => !i.success))
    throw new EasyDentalError("EASYDENTAL_INVALID_RESPONSE", 502, mutation);
  return {
    success: true,
    total: envelope.data.total ?? itens.length,
    data: itens.map((i) => (i as { data: unknown }).data),
  } as AgendeiResultado<O>;
}
