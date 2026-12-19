import { createAdminClient } from "@/lib/supabase/admin";
import {
  buscarPacientesDoContato,
  carregarConexao,
  exigirAgente,
  type ContextoDePaciente,
} from "./pacientes";
import { requestAgendei } from "./transport";

/**
 * A FICHA DO PACIENTE NO INBOX — o que a EasyDental sabe dele AGORA.
 *
 * Só leitura, e sem guardar nada: a lateral da conversa mostra nome, nascimento,
 * CPF mascarado e convênio lidos ao vivo da Agendei. O vínculo paciente ↔ contato
 * continua sendo o que uma pessoa fez (`easydental_patient_links`): esta função
 * nunca vincula, só lê quem já está ligado a ESTE contato.
 *
 * Como a Agendei não procura paciente por id, o paciente é reencontrado pelo
 * telefone do contato (o mesmo caminho do vínculo). Quem foi vinculado à mão e
 * mora noutro telefone não volta na procura: ele vai em `nao_encontrados`, e a
 * tela diz isso em vez de inventar um nome.
 */

export interface FichaDoPaciente {
  id_paciente: number;
  nome: string | null;
  nascimento: string | null;
  /** Sempre mascarado: o CPF cru nunca sai do servidor. */
  cpf_mascarado: string | null;
  convenios: string[];
  /** `false` quando a leitura dos convênios falhou: a tela não pode dizer "sem convênio". */
  convenios_lidos: boolean;
}

export interface FichasDoContato {
  pacientes: FichaDoPaciente[];
  /** Vinculados que a procura pelo telefone não devolveu. */
  nao_encontrados: number[];
}

const MAX_PACIENTES = 5;

export async function fichaDosPacientesDoContato(
  ctx: ContextoDePaciente,
  contactId: string,
): Promise<FichasDoContato> {
  exigirAgente(ctx.role);
  const conexao = await carregarConexao(ctx);
  const db = createAdminClient();
  const { data: vinculos, error } = await db
    .from("easydental_patient_links")
    .select("id_paciente")
    .eq("organization_id", ctx.organizationId)
    .eq("connection_id", conexao.id)
    .eq("contact_id", contactId)
    .limit(MAX_PACIENTES);
  if (error) throw new Error("Não foi possível ler os pacientes vinculados.");
  const ligados = (vinculos ?? []).map((v) => Number(v.id_paciente));
  if (ligados.length === 0) return { pacientes: [], nao_encontrados: [] };

  const candidatos = await buscarPacientesDoContato(ctx, contactId);
  const daqui = candidatos.filter((c) => ligados.includes(c.id_paciente));
  const achados = new Set(daqui.map((c) => c.id_paciente));

  const pacientes: FichaDoPaciente[] = [];
  for (const c of daqui) {
    let convenios: string[] = [];
    let lidos = true;
    try {
      const r = await requestAgendei(
        conexao.agendei,
        "paciente_beneficios",
        { id_paciente: c.id_paciente },
        { timeoutMs: 8_000 },
      );
      convenios = [
        ...new Set(
          r.data
            .map((b) => (typeof b.tx_nome === "string" ? b.tx_nome.trim() : ""))
            .filter(Boolean),
        ),
      ];
    } catch {
      lidos = false;
    }
    pacientes.push({
      id_paciente: c.id_paciente,
      nome: c.nome,
      nascimento: c.nascimento,
      cpf_mascarado: c.cpf_mascarado,
      convenios,
      convenios_lidos: lidos,
    });
  }
  return { pacientes, nao_encontrados: ligados.filter((id) => !achados.has(id)) };
}
