import { z } from "zod";
import { urlDoPersonalEasy } from "../ambientes";
import { EasyDentalError } from "../errors";
import { chamarJson } from "../http";

/**
 * PersonalEasy (EasyDental Cloud): um endpoint RPC só — `POST /v1/rpc` com
 * `{ clientId, method, params }` e a chave em `x-api-key`. A lista de métodos é
 * FECHADA: nenhum outro método passa, e escrita é só o cadastro de paciente
 * (decisão P3 do plano, 2026-12-09).
 *
 * A documentação recebida NÃO descreve o formato das respostas nem dos erros
 * (dúvida P4); por isso a resposta é devolvida como JSON bruto e a classificação
 * de erro é conservadora (HTTP não-2xx, ou objeto com `error`/`success:false`).
 */
export const personalEasyLeituras = [
  "RPCGetAgendamentos",
  "RPCGetKPIPrd",
  "RPCGetUnidadeAtendimento",
  "RPCGetPrestadorCPF",
  "RPCGetPacienteCPF",
  "RPCGetPacienteCelular",
  "RPCGetPacienteCOD",
] as const;
export const personalEasyEscritas = [
  "RPCPutPaciente",
  "RPCPutPacienteFone",
  "RPCPutPacienteEmail",
] as const;
export const personalEasyMetodos = [...personalEasyLeituras, ...personalEasyEscritas] as const;
export type PersonalEasyMetodo = (typeof personalEasyMetodos)[number];

export interface CredencialPersonalEasy {
  apiKey: string;
  clientId: string;
}

const params = z
  .record(z.string().min(1).max(60), z.union([z.string().max(500), z.number()]))
  .refine((p) => Object.keys(p).length <= 40);

/** A primeira chamada ao Render pode levar dezenas de segundos (instância dormindo). */
const TIMEOUT_LEITURA_MS = 30_000;

export function isPersonalEasyEscrita(metodo: PersonalEasyMetodo): boolean {
  return (personalEasyEscritas as readonly string[]).includes(metodo);
}

export async function requestPersonalEasy(
  credencial: CredencialPersonalEasy,
  metodo: PersonalEasyMetodo,
  entrada: unknown = {},
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<unknown> {
  if (!credencial?.apiKey?.trim() || !credencial.clientId?.trim())
    throw new EasyDentalError("EASYDENTAL_NOT_CONFIGURED", 503);
  if (credencial.apiKey.length > 512 || /\s/.test(credencial.apiKey))
    throw new EasyDentalError("EASYDENTAL_INVALID_INPUT", 400);
  if (!(personalEasyMetodos as readonly string[]).includes(metodo))
    throw new EasyDentalError("EASYDENTAL_INVALID_INPUT", 400);
  const parsed = params.safeParse(entrada);
  if (!parsed.success) throw new EasyDentalError("EASYDENTAL_INVALID_INPUT", 400);
  const mutation = isPersonalEasyEscrita(metodo);
  const bruto = await chamarJson({
    url: urlDoPersonalEasy(),
    method: "POST",
    headers: {
      "x-api-key": credencial.apiKey,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ clientId: credencial.clientId, method: metodo, params: parsed.data }),
    mutation,
    timeoutMs: options.timeoutMs ?? TIMEOUT_LEITURA_MS,
    fetchImpl: options.fetchImpl,
  });
  if (bruto && typeof bruto === "object" && !Array.isArray(bruto)) {
    const o = bruto as Record<string, unknown>;
    // Recusa certa (nada gravado). Só o código local volta; o texto remoto não.
    if (o.success === false || (o.error !== undefined && o.error !== null && o.error !== false))
      throw new EasyDentalError("EASYDENTAL_REJECTED", 422, false);
  }
  return bruto;
}
