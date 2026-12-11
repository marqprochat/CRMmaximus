/**
 * Erros do módulo EasyDental. As mensagens são LOCAIS: nunca transportam texto,
 * corpo, URL ou causa vindos do fornecedor (a `description` da Agendei pode
 * trazer dado do paciente).
 */
const MENSAGENS: Record<string, string> = {
  EASYDENTAL_NOT_CONFIGURED: "Configure a credencial da EasyDental.",
  EASYDENTAL_INVALID_INPUT: "Revise os dados da operação EasyDental.",
  EASYDENTAL_AMBIENTE_INDISPONIVEL: "Este ambiente da EasyDental ainda não está disponível.",
  EASYDENTAL_UNAUTHORIZED: "A credencial da EasyDental é inválida.",
  EASYDENTAL_FORBIDDEN: "A EasyDental recusou o acesso.",
  EASYDENTAL_NOT_FOUND: "O registro não foi encontrado na EasyDental.",
  EASYDENTAL_RATE_LIMITED: "O limite de consultas da EasyDental foi atingido.",
  EASYDENTAL_REJECTED: "A EasyDental recusou a operação.",
  EASYDENTAL_UNAVAILABLE: "A EasyDental está indisponível.",
  EASYDENTAL_TIMEOUT: "O prazo de resposta da EasyDental foi excedido.",
  EASYDENTAL_INVALID_RESPONSE: "A EasyDental retornou uma resposta inválida.",
  EASYDENTAL_RESPONSE_TOO_LARGE: "A resposta da EasyDental excedeu o limite permitido.",
  EASYDENTAL_REDIRECT: "A EasyDental retornou um redirecionamento não permitido.",
};

export class EasyDentalError extends Error {
  readonly code: string;
  readonly status: number;
  /** Só `true` quando uma ESCRITA pode ter sido gravada do outro lado. */
  readonly uncertain: boolean;
  readonly retryAfterSeconds?: number;
  /** Nome do campo recusado pela Agendei (`field`), já validado como identificador curto. */
  readonly field?: string;
  constructor(
    code: string,
    status: number,
    uncertain = false,
    retryAfterSeconds?: number,
    field?: string,
  ) {
    super(MENSAGENS[code] ?? "Não foi possível concluir a operação EasyDental.");
    this.name = "EasyDentalError";
    this.code = code;
    this.status = status;
    this.uncertain = uncertain;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
    if (field !== undefined) this.field = field;
  }
}

export class EasyDentalDomainError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Uma seleção só vale na conexão em que foi obtida. */
export function checkConnection(actual: string, expected: string | undefined, required: boolean) {
  if ((required && !expected) || (expected && expected !== actual))
    throw new EasyDentalDomainError(
      "easydental_connection_changed",
      409,
      "A conexão EasyDental mudou. Atualize os dados e selecione de novo.",
    );
}
