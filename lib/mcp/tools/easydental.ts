/**
 * Capacidades do módulo opcional EASYDENTAL (agenda Agendei) para o agente de IA (ADR-0002).
 *
 * Quatro ferramentas, de propósito (e não uma por verbo): cada ferramenta vai inteira em todo
 * passo do turno, e há teto por agente. Todas valem SÓ para o contato da conversa
 * (`ctx.contatoDoTurno`, que o runtime injeta e o modelo não escreve) e só para o paciente já
 * vinculado a ele — o agente nunca recebe CPF, nunca escolhe o contato e nunca fala com a
 * Agendei fora dos mesmos serviços que a tela usa (`lib/easydental/*`).
 *
 * Escrita (marcar, confirmar, cancelar, remarcar) passa pelo recibo durável da fase D: resposta
 * perdida vira `incerto`, e `incerto` nunca autoriza repetir. A mensagem devolvida ao modelo diz
 * isso com todas as letras.
 */
import { z } from "zod";

import { consultasDoContato } from "@/lib/easydental/agenda";
import { EasyDentalDomainError } from "@/lib/easydental/errors";
import {
  alterarConfirmacao,
  marcarConsulta,
  remarcarConsulta,
  type ResultadoDaEscrita,
} from "@/lib/easydental/escritas";
import type { ContextoDePaciente } from "@/lib/easydental/pacientes";
import { loadEasyDentalConnection } from "@/lib/easydental/store";
import { consultarVagas, profissionaisParaVagas } from "@/lib/easydental/vagas";

import type { McpContext, McpToolDefinition } from "../types";

const MAX_PROFISSIONAIS = 20;
const MAX_DATAS = 10;
const MAX_CONSULTAS = 5;

const SEM_CONVERSA = {
  disponivel: false,
  motivo: "sem_conversa",
  mensagem:
    "esta ferramenta só funciona dentro de uma conversa com um cliente — não há contato neste turno.",
} as const;

function contexto(ctx: McpContext): ContextoDePaciente {
  return {
    organizationId: ctx.organizationId,
    userId: ctx.actor.id,
    role: ctx.role,
    requestId: ctx.requestId,
    atorDeAgente: true,
  };
}

/** Erro de negócio vira resposta que o modelo repassa; erro de infraestrutura sobe. */
async function semDerrubarOTurno<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof EasyDentalDomainError)) throw e;
    return { feito: false, motivo: e.code, mensagem: e.message };
  }
}

function dizerDaEscrita(r: ResultadoDaEscrita & { etapa?: string }, oQue: string) {
  switch (r.situacao) {
    case "confirmado":
      return {
        feito: true,
        id_agenda_item: r.id_agenda_item ?? null,
        mensagem: `${oQue} na agenda. Pode confirmar ao cliente.`,
      };
    case "nao_gravou":
      return {
        feito: false,
        motivo: r.motivo ?? "nao_gravou",
        mensagem:
          "a agenda NÃO gravou e nada mudou. Diga isso ao cliente e ofereça outro horário; não diga que deu certo.",
      };
    case "duas_consultas":
      return {
        feito: true,
        incerto: true,
        id_agenda_item: r.id_agenda_item ?? null,
        mensagem:
          "o horário novo foi marcado, mas o antigo não saiu da agenda. Avise que a equipe vai conferir; NÃO tente cancelar de novo.",
      };
    default:
      return {
        feito: false,
        incerto: true,
        mensagem:
          "a agenda não respondeu e ainda não dá para saber se gravou. NÃO tente de novo e NÃO diga que deu certo: avise o cliente que a equipe confirma em instantes.",
      };
  }
}

function noFusoDaClinica(timezone: string, iso: string) {
  const [dia = "", hora = ""] = new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone,
    dateStyle: "short",
    timeStyle: "short",
  })
    .format(new Date(iso))
    .split(" ");
  return { dia, hora };
}

async function pacienteUnico(ctx: McpContext, contactId: string, pedido?: number) {
  const conexao = await loadEasyDentalConnection(ctx.organizationId);
  if (!conexao) return { erro: "nao_configurado" as const };
  const { pacientes } = await consultasDoContato(
    ctx.supabase,
    ctx.organizationId,
    conexao.id,
    contactId,
  );
  if (pacientes.length === 0) return { erro: "sem_paciente" as const };
  if (pedido !== undefined) {
    return pacientes.includes(pedido)
      ? { conexao, idPaciente: pedido }
      : { erro: "paciente_de_outro_contato" as const };
  }
  if (pacientes.length > 1) return { erro: "mais_de_um_paciente" as const, pacientes };
  return { conexao, idPaciente: pacientes[0] as number };
}

const MENSAGEM_DO_ERRO = {
  nao_configurado: "a EasyDental não está configurada nesta clínica.",
  sem_paciente:
    "este contato ainda não está vinculado a um paciente da EasyDental — peça à equipe que vincule antes de marcar.",
  paciente_de_outro_contato: "esse paciente não é deste contato.",
  mais_de_um_paciente:
    "este contato tem mais de um paciente vinculado — pergunte de qual deles é a consulta e informe `id_paciente`.",
} as const;

function recusa(r: { erro: keyof typeof MENSAGEM_DO_ERRO; pacientes?: number[] }) {
  return {
    feito: false,
    motivo: r.erro,
    mensagem: MENSAGEM_DO_ERRO[r.erro],
    ...(r.pacientes ? { pacientes: r.pacientes } : {}),
  };
}

// ---------------------------------------------------------------------------
// o paciente e as consultas dele
// ---------------------------------------------------------------------------

const pacienteShape = {};

export const crmEasydentalPaciente: McpToolDefinition<typeof pacienteShape> = {
  name: "crm_easydental_paciente",
  description:
    "Diz se o cliente desta conversa é paciente da clínica (EasyDental) e traz as PRÓXIMAS consultas dele: " +
    "dia, hora, profissional, unidade e situação, mais o `id_agenda_item` que as outras ferramentas pedem. " +
    "Use antes de falar de horário, para saber se já há consulta marcada. Lê o espelho local, que se " +
    "atualiza a cada poucos minutos: para o que acabou de mudar, confirme com a equipe.",
  inputSchema: pacienteShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (_input, ctx) => {
    const contactId = ctx.contatoDoTurno;
    if (!contactId) return SEM_CONVERSA;
    const conexao = await loadEasyDentalConnection(ctx.organizationId);
    if (!conexao)
      return {
        vinculado: false,
        motivo: "nao_configurado",
        mensagem: MENSAGEM_DO_ERRO.nao_configurado,
      };
    const c = await consultasDoContato(ctx.supabase, ctx.organizationId, conexao.id, contactId);
    if (c.pacientes.length === 0)
      return { vinculado: false, motivo: "sem_paciente", mensagem: MENSAGEM_DO_ERRO.sem_paciente };
    return {
      vinculado: true,
      pacientes: c.pacientes,
      proximas: c.proximas.slice(0, MAX_CONSULTAS).map((x) => ({
        id_agenda_item: x.id_agenda_item,
        id_paciente: x.id_paciente,
        ...noFusoDaClinica(conexao.timezone, x.starts_at),
        profissional: x.prestador,
        unidade: x.unidade,
        situacao: x.situacao ?? x.cd_status,
      })),
    };
  },
};

// ---------------------------------------------------------------------------
// vagas
// ---------------------------------------------------------------------------

const vagasShape = {
  id_integracao: z
    .string()
    .max(100)
    .optional()
    .describe("O profissional, vindo da lista que esta mesma ferramenta devolve sem ele."),
  dia: z.string().max(10).optional().describe("AAAA-MM-DD, de uma das datas livres devolvidas."),
  id_paciente: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Só se o contato tiver mais de um paciente."),
};

export const crmEasydentalVerVagas: McpToolDefinition<typeof vagasShape> = {
  name: "crm_easydental_ver_vagas",
  description:
    "Consulta horários livres na agenda da clínica, em três passos. Sem `id_integracao`: lista os profissionais e " +
    "unidades. Com `id_integracao`: as datas livres dos próximos 30 dias. Com `id_integracao` e `dia`: os " +
    "horários desse dia. Só lê; cada passo é uma chamada à agenda, então não repita sem necessidade. " +
    "Nunca prometa um horário que esta ferramenta não devolveu.",
  inputSchema: vagasShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const contactId = ctx.contatoDoTurno;
    if (!contactId) return SEM_CONVERSA;
    return semDerrubarOTurno(async () => {
      const base = contexto(ctx);
      if (!input.id_integracao) {
        const todos = await profissionaisParaVagas(base, contactId);
        return {
          profissionais: todos.slice(0, MAX_PROFISSIONAIS),
          ...(todos.length > MAX_PROFISSIONAIS ? { ha_mais: true } : {}),
        };
      }
      const p = await pacienteUnico(ctx, contactId, input.id_paciente);
      if (p.erro) return recusa({ erro: p.erro, ...(p.pacientes ? { pacientes: p.pacientes } : {}) });
      const v = await consultarVagas(base, {
        contact_id: contactId,
        id_paciente: p.idPaciente,
        id_integracao: input.id_integracao,
        ...(input.dia ? { dia: input.dia } : {}),
      });
      return input.dia
        ? { dia: v.dia, horarios: v.horarios }
        : {
            datas: v.datas.slice(0, MAX_DATAS),
            ...(v.datas.length > MAX_DATAS ? { ha_mais: true } : {}),
          };
    });
  },
};

// ---------------------------------------------------------------------------
// marcar
// ---------------------------------------------------------------------------

const marcarShape = {
  id_integracao: z
    .string()
    .max(100)
    .describe("O profissional, vindo de `crm_easydental_ver_vagas`."),
  dia: z.string().max(10).describe("AAAA-MM-DD, uma data livre devolvida."),
  hora: z.string().max(5).describe("HH:MM, um horário livre devolvido para esse dia."),
  id_paciente: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Só se o contato tiver mais de um paciente."),
};

export const crmEasydentalMarcar: McpToolDefinition<typeof marcarShape> = {
  name: "crm_easydental_marcar",
  description:
    "Marca uma consulta NA AGENDA DA CLÍNICA para o paciente desta conversa. Só use depois de o cliente escolher " +
    "um horário que `crm_easydental_ver_vagas` devolveu e de você repetir dia, hora e profissional para ele " +
    "confirmar. Se a resposta disser `incerto`, NÃO repita a chamada e NÃO diga que marcou.",
  inputSchema: marcarShape,
  category: "write",
  requiresRole: "ai_operator",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const contactId = ctx.contatoDoTurno;
    if (!contactId) return SEM_CONVERSA;
    return semDerrubarOTurno(async () => {
      const p = await pacienteUnico(ctx, contactId, input.id_paciente);
      if (p.erro) return recusa({ erro: p.erro, ...(p.pacientes ? { pacientes: p.pacientes } : {}) });
      const r = await marcarConsulta(
        contexto(ctx),
        {
          contact_id: contactId,
          id_paciente: p.idPaciente,
          id_integracao: input.id_integracao,
          dia: input.dia,
          hora: input.hora,
        },
        ctx.idempotencyKey ? { chave: ctx.idempotencyKey } : {},
      );
      return dizerDaEscrita(r, "Consulta marcada");
    });
  },
};

// ---------------------------------------------------------------------------
// confirmar, cancelar, remarcar
// ---------------------------------------------------------------------------

const alterarShape = {
  id_agenda_item: z
    .number()
    .int()
    .positive()
    .describe("A consulta, vinda de `crm_easydental_paciente`."),
  acao: z.enum(["confirmar", "cancelar", "remarcar"]),
  id_integracao: z.string().max(100).optional().describe("Só para remarcar com outro profissional."),
  dia: z.string().max(10).optional().describe("Só para remarcar: AAAA-MM-DD livre."),
  hora: z.string().max(5).optional().describe("Só para remarcar: HH:MM livre."),
};

export const crmEasydentalAlterarConsulta: McpToolDefinition<typeof alterarShape> = {
  name: "crm_easydental_alterar_consulta",
  description:
    "Confirma a presença, cancela ou remarca uma consulta que `crm_easydental_paciente` mostrou. Remarcar exige " +
    "`dia` e `hora` livres (de `crm_easydental_ver_vagas`): a nova é marcada primeiro e a antiga só sai depois. " +
    "Cancelar libera o horário na hora e não dá para desfazer: só cancele quando o cliente pediu. " +
    "Se a resposta disser `incerto`, NÃO repita e NÃO diga que deu certo.",
  inputSchema: alterarShape,
  category: "write",
  requiresRole: "ai_operator",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const contactId = ctx.contatoDoTurno;
    if (!contactId) return SEM_CONVERSA;
    const opcoes = ctx.idempotencyKey ? { chave: ctx.idempotencyKey } : {};
    return semDerrubarOTurno(async () => {
      if (input.acao === "remarcar") {
        if (!input.dia || !input.hora)
          return {
            feito: false,
            motivo: "faltou_dia_e_hora",
            mensagem: "para remarcar, informe `dia` e `hora` — escolha um horário livre antes.",
          };
        const r = await remarcarConsulta(
          contexto(ctx),
          {
            contact_id: contactId,
            id_agenda_item: input.id_agenda_item,
            dia: input.dia,
            hora: input.hora,
            ...(input.id_integracao ? { id_integracao: input.id_integracao } : {}),
          },
          opcoes,
        );
        return dizerDaEscrita(r, "Consulta remarcada");
      }
      const r = await alterarConfirmacao(
        contexto(ctx),
        {
          contact_id: contactId,
          id_agenda_item: input.id_agenda_item,
          confirmar: input.acao === "confirmar",
        },
        opcoes,
      );
      return dizerDaEscrita(
        r,
        input.acao === "confirmar" ? "Presença confirmada" : "Consulta cancelada",
      );
    });
  },
};
