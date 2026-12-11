import { diaLocalISO } from "@/lib/agenda/fuso";
import { ehOperante } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";
import { prestadoresDaConexao, type PrestadorEmCache } from "./catalog";
import { JANELA_MAXIMA_DIAS } from "./contracts";
import { EasyDentalDomainError } from "./errors";
import { normalizarAgendamento, projetarAgendamento } from "./projection";
import { loadEasyDentalConnection } from "./store";
import { requestAgendei } from "./transport";

/** O robô roda de 10 em 10 minutos; o orçamento deixa folga para os 60 s da rota. */
export const ORCAMENTO_MS = 40_000;
export const RODADA_MS = 600_000;
export const CONCORRENCIA = 4;
const DIAS_PARA_TRAS = 7;
const DIAS_PARA_FRENTE = 90;

/**
 * Janelas contíguas de datas civis NO FUSO DA CLÍNICA, de -7 a +90 dias, cada
 * uma cortada em `JANELA_MAXIMA_DIAS` (a Agendei recusa mais que isso).
 */
export function janelasDeSync(now: Date, timezone: string) {
  const dia = new Date(`${diaLocalISO(now, timezone)}T12:00:00Z`);
  const data = (deslocamento: number) =>
    new Date(dia.getTime() + deslocamento * 86_400_000).toISOString().slice(0, 10);
  const janelas: Array<{ dt_ini: string; dt_fin: string }> = [];
  for (let inicio = -DIAS_PARA_TRAS; inicio <= DIAS_PARA_FRENTE; inicio += JANELA_MAXIMA_DIAS)
    janelas.push({
      dt_ini: data(inicio),
      dt_fin: data(Math.min(inicio + JANELA_MAXIMA_DIAS - 1, DIAS_PARA_FRENTE)),
    });
  return janelas;
}

/**
 * Gira o ponto de partida a cada rodada. Se o orçamento acabar antes de ler
 * todos, a rodada seguinte começa por outro prestador — ninguém fica sempre por
 * último, e sem cursor guardado em banco.
 */
export function ordemDeLeitura<T>(itens: readonly T[], agora: Date, rodadaMs = RODADA_MS): T[] {
  if (itens.length < 2) return [...itens];
  const inicio = Math.floor(agora.getTime() / rodadaMs) % itens.length;
  return [...itens.slice(inicio), ...itens.slice(0, inicio)];
}

async function emParalelo(tarefas: Array<() => Promise<void>>, limite: number): Promise<void> {
  let proxima = 0;
  const trabalhador = async () => {
    while (proxima < tarefas.length) {
      const tarefa = tarefas[proxima++];
      if (tarefa) await tarefa();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limite, tarefas.length) }, trabalhador));
}

export interface ResultadoDoSync {
  examined: number;
  ignored: number;
  prestadores: number;
  request_id: string;
}

/** Fronteira interna do robô; a rota confere o segredo do cron antes de chamar. */
export async function syncEasyDental(
  organizationId: string,
  requestId: string,
  options: { agora?: Date; orcamentoMs?: number } = {},
): Promise<ResultadoDoSync> {
  const agora = options.agora ?? new Date();
  const connection = await loadEasyDentalConnection(organizationId);
  if (!connection?.active)
    throw new EasyDentalDomainError(
      "easydental_inactive",
      422,
      "Ative a integração para atualizar a agenda.",
    );
  const db = createAdminClient();
  const { data: org } = await db
    .from("organizations")
    .select("status")
    .eq("id", organizationId)
    .maybeSingle();
  if (!ehOperante(org?.status))
    throw new EasyDentalDomainError(
      "org_suspended",
      403,
      "Esta clínica está com a operação pausada.",
    );
  // A vez na fila anda a cada TENTATIVA, com sucesso ou não: a conexão que falha
  // volta para o fim, e as outras organizações não ficam sem vez.
  await db
    .from("easydental_connections")
    .update({ last_attempt_at: agora.toISOString() })
    .eq("organization_id", organizationId)
    .eq("id", connection.id);

  const limite = Date.now() + (options.orcamentoMs ?? ORCAMENTO_MS);
  let examined = 0;
  let ignored = 0;
  let falhas = 0;
  let incompleta = false;
  let totalDePrestadores = 0;
  try {
    const catalogo = await prestadoresDaConexao(
      db,
      { id: connection.id, organizationId, agendei: connection.agendei },
      agora,
    );
    totalDePrestadores = catalogo.length;
    const prestadores: PrestadorEmCache[] = ordemDeLeitura(catalogo, agora);
    const janelas = janelasDeSync(agora, connection.timezone);
    // A primeira leitura só registra a linha de base: sem automação, contato, negócio ou mensagem.
    const bootstrap = connection.last_sync_at === null;
    const projecao = { id: connection.id, organizationId, timezone: connection.timezone };
    const tarefas = prestadores.flatMap((prestador) =>
      janelas.map((janela) => async () => {
        if (Date.now() > limite) {
          incompleta = true;
          return;
        }
        try {
          const resposta = await requestAgendei(
            connection.agendei,
            "reserva_listar",
            { id_integracao: prestador.id_integracao, ...janela },
            { timeoutMs: 5_000 },
          );
          for (const linha of resposta.data) {
            try {
              normalizarAgendamento(linha, connection.timezone);
            } catch {
              // Linha fora do contrato: conta e segue, sem derrubar a rodada.
              ignored++;
              continue;
            }
            await projetarAgendamento(db, projecao, linha, {
              bootstrap,
              idIntegracao: prestador.id_integracao,
              actor: { type: "api_token", id: "easydental-sync", role: "manager" },
            });
            examined++;
          }
        } catch {
          falhas++;
        }
      }),
    );
    await emParalelo(tarefas, CONCORRENCIA);
  } catch {
    falhas++;
  }

  if (falhas > 0 || incompleta) {
    await db
      .from("easydental_connections")
      .update({ last_error: falhas > 0 ? "sync_failed" : "sync_budget" })
      .eq("organization_id", organizationId)
      .eq("id", connection.id);
    throw new EasyDentalDomainError(
      "easydental_sync_failed",
      503,
      "A agenda não foi totalmente atualizada. Confira a conexão; nada foi gravado na EasyDental.",
    );
  }
  const { error } = await db
    .from("easydental_connections")
    .update({ last_sync_at: new Date().toISOString(), last_error: null })
    .eq("organization_id", organizationId)
    .eq("id", connection.id);
  if (error) throw new Error("sync_receipt_pending");
  return { examined, ignored, prestadores: totalDePrestadores, request_id: requestId };
}
