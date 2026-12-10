import { EasyDentalError } from "./errors";

/**
 * Chamada HTTP única e limitada, compartilhada pelos dois transportes
 * (Agendei e PersonalEasy): sem retentativa (inclusive GET), sem redirecionar,
 * corpo com teto, prazo total e nenhuma mensagem remota repassada.
 */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const TIMEOUT_PADRAO_MS = 15_000;
export const TIMEOUT_MAXIMO_MS = 60_000;

function retryAfter(response: Response): number | undefined {
  const value = response.headers.get("retry-after");
  if (!value || value.length > 128) return undefined;
  const seconds = /^\d+$/.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : undefined;
}

export function httpError(response: Response, mutation: boolean): EasyDentalError {
  const status = response.status;
  const code =
    status === 401
      ? "EASYDENTAL_UNAUTHORIZED"
      : status === 403
        ? "EASYDENTAL_FORBIDDEN"
        : status === 404
          ? "EASYDENTAL_NOT_FOUND"
          : status === 429
            ? "EASYDENTAL_RATE_LIMITED"
            : status >= 500 || status === 408
              ? "EASYDENTAL_UNAVAILABLE"
              : "EASYDENTAL_REJECTED";
  return new EasyDentalError(
    code,
    status,
    mutation && (status >= 500 || status === 408),
    retryAfter(response),
  );
}

// Cancelar não deve aguardar um produtor remoto que deixou de responder.
function cancelBody(body: ReadableStream<Uint8Array> | null): void {
  if (body) void body.cancel().catch(() => {});
}

async function readBounded(
  response: Response,
  signal: AbortSignal,
  mutation: boolean,
): Promise<unknown> {
  const declared = response.headers.get("content-length");
  if (declared && Number(declared) > MAX_RESPONSE_BYTES) {
    cancelBody(response.body);
    throw new EasyDentalError("EASYDENTAL_RESPONSE_TOO_LARGE", 502, mutation);
  }
  if (!response.body) throw new EasyDentalError("EASYDENTAL_INVALID_RESPONSE", 502, mutation);
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (signal.aborted) {
      cancel();
      throw new EasyDentalError("EASYDENTAL_TIMEOUT", 504, mutation);
    }
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        cancel();
        throw new EasyDentalError("EASYDENTAL_RESPONSE_TOO_LARGE", 502, mutation);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new EasyDentalError("EASYDENTAL_INVALID_RESPONSE", 502, mutation);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export interface ChamadaHttp {
  url: string;
  method: "GET" | "POST" | "PUT";
  headers: Record<string, string>;
  body?: string;
  /** Escrita: erro de rede ou 5xx depois do envio é resultado INCERTO. */
  mutation: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Devolve o JSON já decodificado; qualquer falha vira `EasyDentalError` com mensagem local. */
export async function chamarJson(chamada: ChamadaHttp): Promise<unknown> {
  const { url, method, headers, body, mutation, fetchImpl } = chamada;
  const timeoutMs = chamada.timeoutMs ?? TIMEOUT_PADRAO_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > TIMEOUT_MAXIMO_MS)
    throw new EasyDentalError("EASYDENTAL_INVALID_INPUT", 400);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new EasyDentalError("EASYDENTAL_TIMEOUT", 504, mutation));
      controller.abort();
    }, timeoutMs);
  });
  const perform = async (): Promise<unknown> => {
    const response = await (fetchImpl ?? fetch)(url, {
      method,
      headers,
      body,
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    if (controller.signal.aborted) {
      cancelBody(response.body);
      throw new EasyDentalError("EASYDENTAL_TIMEOUT", 504, mutation);
    }
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      cancelBody(response.body);
      throw new EasyDentalError("EASYDENTAL_REDIRECT", 502, mutation);
    }
    if (!response.ok) {
      cancelBody(response.body);
      throw httpError(response, mutation);
    }
    if (
      !/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(
        response.headers.get("content-type") ?? "",
      )
    ) {
      cancelBody(response.body);
      throw new EasyDentalError("EASYDENTAL_INVALID_RESPONSE", 502, mutation);
    }
    return readBounded(response, controller.signal, mutation);
  };
  try {
    return await Promise.race([deadline, perform()]);
  } catch (error) {
    if (error instanceof EasyDentalError) throw error;
    throw new EasyDentalError("EASYDENTAL_UNAVAILABLE", 502, mutation);
  } finally {
    clearTimeout(timer);
  }
}
