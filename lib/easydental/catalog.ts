import type { SupabaseClient } from "@supabase/supabase-js";
import { requestAgendei, type CredencialAgendei } from "./transport";

/**
 * Catálogo de prestadores da Agendei, em cache por conexão.
 *
 * A fonte de verdade é a Agendei (DIRC): o cache só poupa refazer
 * `GET /prestador` a cada turno e a cada rodada do robô. Vale 6 h; some o que
 * a Agendei deixou de devolver.
 */
export const TTL_CATALOGO_MS = 6 * 3_600_000;

export type FonteDoIdIntegracao = "id_integracao" | "cd_token_reserva_integracao" | "id_parceiro";
export interface PrestadorEmCache {
  id_prestador: number;
  id_integracao: string;
  id_integracao_fonte: FonteDoIdIntegracao;
  nome: string;
  unidade: string;
  refreshed_at: string;
}
export interface ConexaoDoCatalogo {
  id: string;
  organizationId: string;
  agendei: CredencialAgendei;
}

// O mesmo formato que o contrato de `reserva_listar` aceita em `id_integracao`.
const ID_INTEGRACAO = /^[A-Za-z0-9-]{1,64}$/;

/**
 * O OpenAPI não diz de onde sai o `id_integracao` do prestador (dúvida D4 do
 * plano). Tenta, em ordem, o campo próprio, o token de reserva do prestador e
 * por fim o id do parceiro — e REGISTRA qual foi usado, para a homologação no
 * `tst` mostrar a resposta sem adivinhação.
 */
export function resolverIdIntegracao(
  item: { id_integracao?: string | null; cd_token_reserva_integracao?: string | null },
  parceiro: string,
): { valor: string; fonte: FonteDoIdIntegracao } | null {
  const candidatos: Array<[string | null | undefined, FonteDoIdIntegracao]> = [
    [item.id_integracao, "id_integracao"],
    [item.cd_token_reserva_integracao, "cd_token_reserva_integracao"],
    [parceiro, "id_parceiro"],
  ];
  for (const [valor, fonte] of candidatos) {
    const limpo = valor?.trim();
    if (limpo && ID_INTEGRACAO.test(limpo)) return { valor: limpo, fonte };
  }
  return null;
}

export async function atualizarPrestadores(
  db: SupabaseClient,
  conexao: ConexaoDoCatalogo,
  agora: Date = new Date(),
): Promise<number> {
  const resposta = await requestAgendei(conexao.agendei, "prestador", {}, { timeoutMs: 8_000 });
  const inicio = agora.toISOString();
  const linhas = resposta.data.flatMap((p) => {
    const id = resolverIdIntegracao(p, conexao.agendei.parceiro);
    if (!id) return [];
    return [
      {
        organization_id: conexao.organizationId,
        connection_id: conexao.id,
        id_prestador: p.id_prestador,
        id_integracao: id.valor,
        id_integracao_fonte: id.fonte,
        nome: p.tx_nome ?? "",
        unidade: p.tx_unidade_atendimento ?? "",
        especialidades: (p.especialidades ?? []).map((e) => ({
          id_especialidade: e.id_especialidade,
          nome: e.tx_nome_especialidade ?? "",
        })),
        convenios: (p.convenios ?? []).map((c) => ({
          id_operadora: c.id_operadora,
          nome: c.tx_nome_convenio ?? "",
        })),
        refreshed_at: inicio,
      },
    ];
  });
  if (linhas.length > 0) {
    const { error } = await db
      .from("easydental_prestadores")
      .upsert(linhas, { onConflict: "organization_id,connection_id,id_prestador,id_integracao" });
    if (error) throw new Error("Não foi possível guardar os prestadores da EasyDental.");
  }
  // O que a Agendei deixou de devolver sai do cache (sempre com a organização no filtro).
  const { error: limpeza } = await db
    .from("easydental_prestadores")
    .delete()
    .eq("organization_id", conexao.organizationId)
    .eq("connection_id", conexao.id)
    .lt("refreshed_at", inicio);
  if (limpeza) throw new Error("Não foi possível atualizar os prestadores da EasyDental.");
  return linhas.length;
}

/** Lê do cache e só vai à Agendei quando está vazio ou vencido. */
export async function prestadoresDaConexao(
  db: SupabaseClient,
  conexao: ConexaoDoCatalogo,
  agora: Date = new Date(),
): Promise<PrestadorEmCache[]> {
  const ler = async () => {
    const { data, error } = await db
      .from("easydental_prestadores")
      .select("id_prestador,id_integracao,id_integracao_fonte,nome,unidade,refreshed_at")
      .eq("organization_id", conexao.organizationId)
      .eq("connection_id", conexao.id)
      .order("id_prestador", { ascending: true })
      .order("id_integracao", { ascending: true });
    if (error) throw new Error("Não foi possível ler os prestadores da EasyDental.");
    return (data ?? []) as PrestadorEmCache[];
  };
  const emCache = await ler();
  const vencido = emCache.some(
    (p) => Date.parse(p.refreshed_at) < agora.getTime() - TTL_CATALOGO_MS,
  );
  if (emCache.length > 0 && !vencido) return emCache;
  await atualizarPrestadores(db, conexao, agora);
  return ler();
}
