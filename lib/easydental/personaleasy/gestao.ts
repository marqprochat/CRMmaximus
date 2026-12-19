/**
 * Gestão EasyDental (fase f): relatórios de LEITURA lidos ao vivo do PersonalEasy.
 *
 * A documentação recebida não traz o formato das respostas (dúvida P4 do plano), então esta
 * camada NÃO inventa colunas: devolve o que a API mandou como tabela genérica, com duas regras
 * firmes — CPF sempre mascarado (pela coluna e pelo valor) e NADA persistido: só um cache curto
 * em memória, por organização. Quando o formato for conhecido, a tela ganha colunas nomeadas
 * sem mudar este contrato.
 *
 * Só gerente lê. Nenhuma ferramenta de IA chama isto (a primeira chamada ao Render pode levar
 * dezenas de segundos, o que não cabe num turno do agente).
 */
import { roleAtLeast } from "@/lib/auth/types";

import { EasyDentalDomainError } from "../errors";
import { mascararCpf, negado } from "../pacientes";
import { loadEasyDentalConnection } from "../store";
import { requestPersonalEasy, type CredencialPersonalEasy } from "./transport";

export const RELATORIOS = {
  unidades: "RPCGetUnidadeAtendimento",
  agendamentos: "RPCGetAgendamentos",
  producao: "RPCGetKPIPrd",
} as const;
export type Relatorio = keyof typeof RELATORIOS;

export const MAX_DIAS_DO_PERIODO = 92;
export const MAX_LINHAS = 500;
export const MAX_COLUNAS = 12;
export const VALIDADE_DO_CACHE_MS = 5 * 60_000;
const MAX_ENTRADAS_NO_CACHE = 50;
const DATA = /^\d{4}-\d{2}-\d{2}$/;

export interface ContextoDeGestao {
  organizationId: string;
  role: string;
  expectedConnectionId?: string;
}

export interface EntradaDeGestao {
  relatorio: Relatorio;
  dt_inicio?: string | undefined;
  dt_termino?: string | undefined;
  nm_unidade?: string | undefined;
  nm_prestador?: string | undefined;
}

export interface TabelaDeGestao {
  relatorio: Relatorio;
  colunas: string[];
  linhas: string[][];
  /** Quantas linhas a API devolveu (pode passar de `linhas.length` quando truncou). */
  total: number;
  truncado: boolean;
  buscado_em: string;
  do_cache: boolean;
}

const cache = new Map<string, { em: number; valor: Omit<TabelaDeGestao, "do_cache"> }>();

/** Só para os testes. */
export function limparCacheDaGestao() {
  cache.clear();
}

function diasEntre(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

function dataValida(valor: string): boolean {
  return DATA.test(valor) && !Number.isNaN(Date.parse(`${valor}T00:00:00Z`));
}

function paramsDe(input: EntradaDeGestao): Record<string, string> {
  if (input.relatorio === "unidades") return {};
  const { dt_inicio, dt_termino } = input;
  if (!dt_inicio || !dt_termino || !dataValida(dt_inicio) || !dataValida(dt_termino))
    throw new EasyDentalDomainError(
      "easydental_invalid_period",
      422,
      "Informe o período, de uma data inicial até uma final.",
    );
  const dias = diasEntre(dt_inicio, dt_termino);
  if (dias < 0)
    throw new EasyDentalDomainError(
      "easydental_invalid_period",
      422,
      "A data final não pode ser anterior à inicial.",
    );
  if (dias > MAX_DIAS_DO_PERIODO)
    throw new EasyDentalDomainError(
      "easydental_invalid_period",
      422,
      `Escolha um período de até ${MAX_DIAS_DO_PERIODO} dias.`,
    );
  const base = { dt_inicio, dt_termino, nm_unidade: (input.nm_unidade ?? "").trim() };
  return input.relatorio === "producao"
    ? { ...base, nm_prestador: (input.nm_prestador ?? "").trim() }
    : base;
}

/** Acha a lista de registros na resposta, qualquer que seja o invólucro. */
export function extrairLinhas(bruto: unknown): Array<Record<string, unknown>> {
  const comoObjetos = (lista: unknown[]) =>
    lista.map((item) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? (item as Record<string, unknown>)
        : { valor: item },
    );
  if (Array.isArray(bruto)) return comoObjetos(bruto);
  if (bruto && typeof bruto === "object") {
    const o = bruto as Record<string, unknown>;
    for (const chave of ["data", "result", "rows", "items", "resultado"]) {
      if (Array.isArray(o[chave])) return comoObjetos(o[chave] as unknown[]);
    }
    const lista = Object.values(o).find(Array.isArray);
    if (lista) return comoObjetos(lista);
    return [o];
  }
  return bruto === null || bruto === undefined ? [] : [{ valor: bruto }];
}

const COLUNA_DE_DOCUMENTO = /cpf|doc_nro|documento/i;
const COLUNA_DE_TELEFONE = /fone|celular|whats|phone|tel$/i;

function celula(coluna: string, valor: unknown): string {
  if (valor === null || valor === undefined) return "";
  const texto =
    typeof valor === "object" ? JSON.stringify(valor).slice(0, 80) : String(valor).slice(0, 200);
  const mascarado = mascararCpf(texto);
  if (COLUNA_DE_DOCUMENTO.test(coluna)) return mascarado ?? texto.replace(/\d/g, "*");
  // Fora de coluna de documento, o CPF também não pode vazar: 11 dígitos (ou a forma pontuada) em
  // coluna de nome inesperado são mascarados. Celular com DDD também tem 11 dígitos, então a coluna
  // que se diz telefone fica legível — errar para o lado de esconder é o lado seguro.
  if (mascarado && /^\d{3}\.?\d{3}\.?\d{3}-?\d{2}$/.test(texto) && !COLUNA_DE_TELEFONE.test(coluna))
    return mascarado;
  return texto;
}

export function paraTabela(
  relatorio: Relatorio,
  bruto: unknown,
  agora: Date,
): Omit<TabelaDeGestao, "do_cache"> {
  const todas = extrairLinhas(bruto);
  const linhas = todas.slice(0, MAX_LINHAS);
  const colunas: string[] = [];
  for (const l of linhas)
    for (const k of Object.keys(l))
      if (!colunas.includes(k) && colunas.length < MAX_COLUNAS) colunas.push(k);
  return {
    relatorio,
    colunas,
    linhas: linhas.map((l) => colunas.map((c) => celula(c, l[c]))),
    total: todas.length,
    truncado: todas.length > linhas.length,
    buscado_em: agora.toISOString(),
  };
}

export async function consultarGestao(
  ctx: ContextoDeGestao,
  input: EntradaDeGestao,
  opcoes: {
    agora?: Date;
    chamar?: typeof requestPersonalEasy;
    credencial?: CredencialPersonalEasy;
  } = {},
): Promise<TabelaDeGestao> {
  if (!roleAtLeast(ctx.role, "manager"))
    negado("Só gerentes e administradores veem a gestão da EasyDental.");
  const params = paramsDe(input);
  const agora = opcoes.agora ?? new Date();
  const chave = `${ctx.organizationId}|${input.relatorio}|${JSON.stringify(params)}`;
  const guardado = cache.get(chave);
  if (guardado && agora.getTime() - guardado.em < VALIDADE_DO_CACHE_MS)
    return { ...guardado.valor, do_cache: true };

  let credencial = opcoes.credencial;
  if (!credencial) {
    const conexao = await loadEasyDentalConnection(ctx.organizationId, ctx.expectedConnectionId);
    if (!conexao)
      throw new EasyDentalDomainError(
        "easydental_not_configured",
        422,
        "Salve e teste a conexão com a EasyDental na aba Configuração.",
      );
    if (!conexao.personaleasy)
      throw new EasyDentalDomainError(
        "easydental_personaleasy_missing",
        422,
        "Cadastre a chave e o ID do cliente do PersonalEasy na aba Configuração.",
      );
    credencial = conexao.personaleasy;
  }
  const bruto = await (opcoes.chamar ?? requestPersonalEasy)(
    credencial,
    RELATORIOS[input.relatorio],
    params,
  );
  const valor = paraTabela(input.relatorio, bruto, agora);
  if (cache.size >= MAX_ENTRADAS_NO_CACHE) cache.delete(cache.keys().next().value as string);
  cache.set(chave, { em: agora.getTime(), valor });
  return { ...valor, do_cache: false };
}
