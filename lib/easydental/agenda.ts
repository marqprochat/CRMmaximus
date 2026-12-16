import type { SupabaseClient } from "@supabase/supabase-js";
import type { Actor } from "@/lib/api/handlers/types";
import { prestadoresDaConexao } from "./catalog";
import {
  normalizarAgendamento,
  projetarAgendamento,
  type AgendamentoNormalizado,
} from "./projection";
import { janelasDeSync } from "./sync";
import { requestAgendei, type CredencialAgendei } from "./transport";

/**
 * Agenda de UM paciente vinculado, para a ficha do contato.
 *
 * Duas fronteiras separadas de propósito:
 *  - `consultasDoContato` só LÊ o espelho local (nenhuma chamada à Agendei);
 *  - `atualizarAgendaDoPaciente` lê a Agendei (`reserva_listar` com `id_paciente`)
 *    e projeta. Nunca grava do outro lado.
 */

const ORCAMENTO_PADRAO_MS = 25_000;
const CONCORRENCIA = 4;

export interface ConexaoDaAgenda {
  id: string;
  organizationId: string;
  timezone: string;
  agendei: CredencialAgendei;
}

export interface ResultadoDaAtualizacao {
  examined: number;
  ignored: number;
  /** `true` quando o orçamento de tempo acabou antes de ler tudo. */
  incompleta: boolean;
  /** Leituras que falharam (rede, recusa). A tela diz "tente de novo", sem texto remoto. */
  falhas: number;
}

export async function atualizarAgendaDoPaciente(
  db: SupabaseClient,
  conexao: ConexaoDaAgenda,
  idPaciente: number,
  options: { agora?: Date; orcamentoMs?: number; bootstrap?: boolean; actor?: Actor } = {},
): Promise<ResultadoDaAtualizacao> {
  const agora = options.agora ?? new Date();
  const limite = Date.now() + (options.orcamentoMs ?? ORCAMENTO_PADRAO_MS);
  const catalogo = await prestadoresDaConexao(db, conexao, agora);
  // Vários prestadores podem partilhar o mesmo id de integração: uma leitura basta.
  const idsDeIntegracao = [...new Set(catalogo.map((p) => p.id_integracao))];
  const janelas = janelasDeSync(agora, conexao.timezone);
  const projecao = {
    id: conexao.id,
    organizationId: conexao.organizationId,
    timezone: conexao.timezone,
  };
  const resultado: ResultadoDaAtualizacao = {
    examined: 0,
    ignored: 0,
    incompleta: false,
    falhas: 0,
  };
  const tarefas = idsDeIntegracao.flatMap((idIntegracao) =>
    janelas.map((janela) => async () => {
      if (Date.now() > limite) {
        resultado.incompleta = true;
        return;
      }
      try {
        const resposta = await requestAgendei(
          conexao.agendei,
          "reserva_listar",
          { id_integracao: idIntegracao, id_paciente: idPaciente, ...janela },
          { timeoutMs: 5_000 },
        );
        for (const linha of resposta.data) {
          let normalizado: AgendamentoNormalizado;
          try {
            normalizado = normalizarAgendamento(linha, conexao.timezone);
          } catch {
            resultado.ignored++;
            continue;
          }
          // O filtro é da Agendei; a conferência é nossa: só entra o que é deste paciente.
          if (normalizado.idPaciente !== idPaciente) {
            resultado.ignored++;
            continue;
          }
          await projetarAgendamento(db, projecao, linha, {
            ...(options.bootstrap !== undefined ? { bootstrap: options.bootstrap } : {}),
            ...(options.actor ? { actor: options.actor } : {}),
            idIntegracao,
          });
          resultado.examined++;
        }
      } catch {
        resultado.falhas++;
      }
    }),
  );
  let proxima = 0;
  const trabalhador = async () => {
    while (proxima < tarefas.length) {
      const tarefa = tarefas[proxima++];
      if (tarefa) await tarefa();
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCORRENCIA, tarefas.length) }, trabalhador));
  return resultado;
}

export interface ConsultaDoContato {
  id_agenda_item: number;
  id_paciente: number;
  starts_at: string;
  ends_at: string;
  prestador: string | null;
  unidade: string | null;
  /** Código remoto (`PEN`, `AGU`, `CON`, `DCA`, `DSA`…) — só para exibir. */
  cd_status: string | null;
  /** Situação traduzida para o vocabulário local; `null` quando o código é desconhecido. */
  situacao: AgendamentoNormalizado["statusLocal"];
  synced_at: string | null;
}

export interface ConsultasDoContato {
  proximas: ConsultaDoContato[];
  historico: ConsultaDoContato[];
}

/** Quantas consultas passadas a ficha mostra: o resto está a um clique na Agendei. */
export const LIMITE_DO_HISTORICO = 20;

export function dividirConsultas(consultas: ConsultaDoContato[], agora: Date): ConsultasDoContato {
  const marco = agora.toISOString();
  const futuras = (c: ConsultaDoContato) =>
    c.ends_at >= marco && c.situacao !== "cancelled" && c.situacao !== "no_show";
  return {
    proximas: consultas.filter(futuras).sort((a, b) => a.starts_at.localeCompare(b.starts_at)),
    historico: consultas
      .filter((c) => !futuras(c))
      .sort((a, b) => b.starts_at.localeCompare(a.starts_at))
      .slice(0, LIMITE_DO_HISTORICO),
  };
}

/** Lê só o espelho local, sempre com `organization_id` e conexão. Não chama a Agendei. */
export async function consultasDoContato(
  db: SupabaseClient,
  org: string,
  connectionId: string,
  contactId: string,
  agora: Date = new Date(),
): Promise<ConsultasDoContato & { pacientes: number[] }> {
  const { data: vinculos, error } = await db
    .from("easydental_patient_links")
    .select("id_paciente")
    .eq("organization_id", org)
    .eq("connection_id", connectionId)
    .eq("contact_id", contactId);
  if (error) throw new Error("Não foi possível ler os pacientes vinculados.");
  const pacientes = (vinculos ?? []).map((v) => Number(v.id_paciente));
  if (pacientes.length === 0) return { proximas: [], historico: [], pacientes };
  const { data, error: consultaError } = await db
    .from("easydental_appointment_links")
    .select("id_agenda_item,id_paciente,cd_status,remote_data,synced_at")
    .eq("organization_id", org)
    .eq("connection_id", connectionId)
    .in("id_paciente", pacientes)
    .limit(500);
  if (consultaError) throw new Error("Não foi possível ler as consultas do espelho local.");
  const consultas = (data ?? []).flatMap((linha): ConsultaDoContato[] => {
    const r = linha.remote_data as Partial<AgendamentoNormalizado> | null;
    // Linha sem horário não é exibível: a próxima sincronização a refaz.
    if (!r?.startsAt || !r.endsAt) return [];
    return [
      {
        id_agenda_item: Number(linha.id_agenda_item),
        id_paciente: Number(linha.id_paciente),
        starts_at: r.startsAt,
        ends_at: r.endsAt,
        prestador: r.prestador ?? null,
        unidade: r.unidade ?? null,
        cd_status: (linha.cd_status as string | null) ?? null,
        situacao: r.statusLocal ?? null,
        synced_at: (linha.synced_at as string | null) ?? null,
      },
    ];
  });
  return { ...dividirConsultas(consultas, agora), pacientes };
}
