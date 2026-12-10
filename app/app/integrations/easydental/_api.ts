import { HEADER_ORG_DA_ABA, orgDaAba } from "@/lib/auth/org-da-aba";
import { randomId } from "@/lib/random-id";

let pinnedConnection: string | null = null;
/** A tela só altera a conexão que ela viu: se outro admin trocar a credencial, a gravação é recusada. */
export function pinEasyDentalConnection(id: string | null) {
  pinnedConnection = id;
}
export const BASE = "/api/v1/integrations/easydental";

export class EasyDentalUiError extends Error {
  constructor(
    public code: string,
    public safeMessage?: string,
    public status?: number,
  ) {
    super(code);
  }
}

export function errorText(error: unknown): string {
  if (error instanceof EasyDentalUiError) {
    // 422/409 do servidor trazem mensagem LOCAL (nunca texto remoto): é segura para exibir.
    if (error.safeMessage) return error.safeMessage;
    const code = error.code.toLowerCase();
    if (/unauth|401/.test(code))
      return "Confira o token e o identificador do parceiro. Um administrador pode testar a conexão novamente.";
    if (/forbidden|403/.test(code))
      return "Seu acesso não permite esta ação. Peça ajuda a um administrador.";
    if (/valid|input|400/.test(code)) return "Confira os campos. A solicitação não foi aceita.";
  }
  return "Não foi possível falar com a EasyDental. Confira a conexão e tente de novo.";
}

/** Transporte restrito à integração. Sem retry automático. */
export async function easydentalRequest<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (pinnedConnection) headers["X-EasyDental-Connection"] = pinnedConnection;
  if (method !== "GET") {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = randomId();
    const org = orgDaAba();
    if (org?.orgId) headers[HEADER_ORG_DA_ABA] = org.orgId;
  }
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    credentials: "same-origin",
    signal: AbortSignal.timeout(60_000),
  });
  let value;
  try {
    value = await res.json();
  } catch {
    throw new EasyDentalUiError("invalid_response");
  }
  if (!res.ok)
    throw new EasyDentalUiError(
      String(value?.error?.code ?? res.status),
      (res.status === 422 || res.status === 409) && typeof value?.error?.message === "string"
        ? value.error.message.slice(0, 1000)
        : undefined,
      res.status,
    );
  if (!value || !Object.hasOwn(value, "data")) throw new EasyDentalUiError("invalid_response");
  return value.data as T;
}
