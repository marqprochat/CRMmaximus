/**
 * Origens FIXAS do módulo EasyDental. Nenhum campo, variável ou corpo de
 * requisição escolhe o host: o ambiente é uma opção de uma lista fechada, e o
 * endereço de cada opção é constante deste arquivo. É isso que impede o token
 * de ir parar em outro destino.
 *
 * A única troca aceita é para ESTE computador
 * (`EASYDENTAL_API_ORIGIN_LOCAL=http://127.0.0.1:<porta>`), que é como a prova
 * de tela aponta um receptor de mentira. Qualquer outro valor é ignorado e a
 * origem segue a do fornecedor — falha fechada.
 */
export const AMBIENTES = ["tst", "hom", "prod"] as const;
export type Ambiente = (typeof AMBIENTES)[number];

/** O caminho `/wsagendei` faz parte da base (confirmado em uso real). */
const AGENDEI: Record<Exclude<Ambiente, "prod">, string> = {
  tst: "https://tst.agendei.com.br/wsagendei",
  hom: "https://hom.agendei.com.br/wsagendei",
};
const PERSONALEASY = "https://prsrb.onrender.com/v1/rpc";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * A Agendei ainda não confirmou o endereço de produção; até lá o ambiente
 * `prod` existe no banco e na lista, mas não é selecionável nem chamável.
 */
export function ambienteDisponivel(ambiente: string): ambiente is Exclude<Ambiente, "prod"> {
  return Object.hasOwn(AGENDEI, ambiente);
}
export function ambienteValido(valor: unknown): valor is Ambiente {
  return typeof valor === "string" && (AMBIENTES as readonly string[]).includes(valor);
}
export const ROTULO_DO_AMBIENTE: Record<Ambiente, string> = {
  tst: "Testes",
  hom: "Homologação",
  prod: "Produção",
};

export function origemLocal(
  valor: string | undefined = process.env.EASYDENTAL_API_ORIGIN_LOCAL,
): string | null {
  if (!valor || !URL.canParse(valor)) return null;
  const url = new URL(valor);
  const local =
    (url.protocol === "http:" || url.protocol === "https:") &&
    LOOPBACK.has(url.hostname) &&
    url.pathname === "/";
  return local ? url.origin : null;
}

/** Base da Agendei para o ambiente, ou `null` se o ambiente não está disponível. */
export function baseDaAgendei(
  ambiente: string,
  local: string | undefined = process.env.EASYDENTAL_API_ORIGIN_LOCAL,
): string | null {
  const loopback = origemLocal(local);
  if (loopback) return `${loopback}/wsagendei`;
  return ambienteDisponivel(ambiente) ? AGENDEI[ambiente] : null;
}
export function urlDoPersonalEasy(
  local: string | undefined = process.env.EASYDENTAL_API_ORIGIN_LOCAL,
): string {
  const loopback = origemLocal(local);
  return loopback ? `${loopback}/v1/rpc` : PERSONALEASY;
}
