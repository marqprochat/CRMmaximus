import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { EasyDentalDomainError } from "./errors";

/**
 * Recibo durável das escritas na Agendei (`easydental_operations`).
 *
 * `prepared → sent → confirmed | rejected | uncertain`. A regra que dá sentido ao recibo:
 * resposta perdida NÃO autoriza reenvio. Uma escrita que pode ter gravado do outro lado
 * (timeout, 5xx, corpo ilegível depois de enviar) fica `uncertain`, segura o alvo pelo índice
 * único parcial e só sai dali por conferência — a automática (lendo a agenda) ou a de uma
 * pessoa. Enviar de novo "para garantir" é o erro que marca duas consultas.
 *
 * Duas chaves, com papéis diferentes:
 *  - `key` (única por organização + conexão): a INTENÇÃO. O mesmo clique repetido, com a mesma
 *    chave e o mesmo pedido, devolve o mesmo recibo em vez de enviar outra vez;
 *  - `target_id`: o ALVO natural (paciente + profissional + data + hora, ou a consulta). Enquanto
 *    uma operação do alvo está em voo, outra intenção sobre ele é recusada.
 */

export type EstadoDoRecibo = "prepared" | "sent" | "confirmed" | "rejected" | "uncertain";

export interface Recibo {
  id: string;
  key: string;
  operation: string;
  request_hash: string;
  state: EstadoDoRecibo;
  result: Record<string, unknown> | null;
  request_context: Record<string, unknown>;
  target_id: string | null;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
}

const COLUNAS =
  "id,key,operation,request_hash,state,result,request_context,target_id,parent_id,created_at,updated_at";

/** Estados em que a escrita pode existir do outro lado e o alvo continua ocupado. */
export const ESTADOS_EM_VOO: readonly EstadoDoRecibo[] = ["prepared", "sent", "uncertain"];

/** Hash estável de um pedido: chaves em ordem, para o mesmo conteúdo dar o mesmo hash. */
export function hashDoPedido(valor: unknown): string {
  const ordenar = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(ordenar)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, x]) => [k, ordenar(x)]),
          )
        : v;
  return createHash("sha256")
    .update(JSON.stringify(ordenar(valor)))
    .digest("hex");
}

export interface AbrirRecibo {
  organizationId: string;
  connectionId: string;
  key: string;
  operation: string;
  requestHash: string;
  targetId: string;
  parentId?: string | null;
  /** Só identificadores (contato, paciente, dia…): nunca nome, telefone ou CPF. */
  context: Record<string, unknown>;
}

export interface ReciboAberto {
  recibo: Recibo;
  /** `true` só na primeira vez: quem recebe `false` NÃO envia nada. */
  criado: boolean;
}

export async function abrirRecibo(db: SupabaseClient, p: AbrirRecibo): Promise<ReciboAberto> {
  const { data, error } = await db
    .from("easydental_operations")
    .insert({
      organization_id: p.organizationId,
      connection_id: p.connectionId,
      key: p.key,
      request_hash: p.requestHash,
      operation: p.operation,
      state: "prepared",
      request_context: p.context,
      target_id: p.targetId,
      parent_id: p.parentId ?? null,
    })
    .select(COLUNAS)
    .single();
  if (!error && data) return { recibo: data as Recibo, criado: true };
  if (error?.code !== "23505") throw new Error("Não foi possível abrir o recibo da operação.");

  // Conflito: a mesma intenção (chave) ou o mesmo alvo em voo.
  const { data: porChave } = await db
    .from("easydental_operations")
    .select(COLUNAS)
    .eq("organization_id", p.organizationId)
    .eq("connection_id", p.connectionId)
    .eq("key", p.key)
    .maybeSingle();
  if (porChave) {
    if ((porChave as Recibo).request_hash !== p.requestHash)
      throw new EasyDentalDomainError(
        "easydental_idempotency_conflict",
        409,
        "Esta chave já foi usada com outro pedido. Refaça a operação.",
      );
    return { recibo: porChave as Recibo, criado: false };
  }
  const { data: emVoo } = await db
    .from("easydental_operations")
    .select(COLUNAS)
    .eq("organization_id", p.organizationId)
    .eq("connection_id", p.connectionId)
    .eq("target_id", p.targetId)
    .in("state", [...ESTADOS_EM_VOO])
    .limit(1)
    .maybeSingle();
  if (emVoo) return { recibo: emVoo as Recibo, criado: false };
  throw new Error("Não foi possível abrir o recibo da operação.");
}

/**
 * Move o recibo de `de` para `para`. `false` quando outro processo já o moveu: quem chama
 * trata como "não é mais comigo" e não envia nem reenvia.
 */
export async function moverRecibo(
  db: SupabaseClient,
  org: string,
  connectionId: string,
  id: string,
  de: readonly EstadoDoRecibo[],
  para: EstadoDoRecibo,
  result?: Record<string, unknown>,
): Promise<boolean> {
  const { data, error } = await db
    .from("easydental_operations")
    .update({
      state: para,
      ...(result ? { result } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("organization_id", org)
    .eq("connection_id", connectionId)
    .eq("id", id)
    .in("state", [...de])
    .select("id");
  if (error) throw new Error("Não foi possível atualizar o recibo da operação.");
  return (data ?? []).length > 0;
}
