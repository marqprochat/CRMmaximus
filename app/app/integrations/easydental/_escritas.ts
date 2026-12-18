import type { OperacaoPendente, ResultadoDaEscrita } from "@/lib/easydental/escritas";

export type { OperacaoPendente, ResultadoDaEscrita };

/** O resultado da remarcação traz, além do da escrita, em que etapa ela parou. */
export type ResultadoDaTela = ResultadoDaEscrita & { etapa?: "nova" | "antiga" | "completa" };

export interface DesfechoNaTela {
  /** `ok` fecha a ação; `aviso` pede atenção da recepção; `erro` diz que nada foi gravado. */
  tipo: "ok" | "aviso" | "erro";
  texto: string;
}

/**
 * Traduz o resultado de uma escrita para uma frase que a recepção entende. O ponto que importa:
 * "incerto" NUNCA é apresentado como falha nem como sucesso — a pessoa não deve tentar de novo
 * às cegas, e sim conferir na agenda.
 */
export function desfechoDaEscrita(
  t: (texto: string) => string,
  r: ResultadoDaTela,
  verbo: "marcar" | "confirmar" | "cancelar" | "remarcar",
): DesfechoNaTela {
  if (r.situacao === "confirmado") {
    const frases = {
      marcar: "Consulta marcada na EasyDental.",
      confirmar: "Presença confirmada na EasyDental.",
      cancelar: "Consulta cancelada na EasyDental.",
      remarcar: "Consulta remarcada na EasyDental.",
    } as const;
    return { tipo: "ok", texto: t(frases[verbo]) };
  }
  if (r.situacao === "duas_consultas") {
    return {
      tipo: "aviso",
      texto: t(
        "A nova consulta foi marcada, mas a antiga não saiu da agenda. Confira na EasyDental e cancele a antiga.",
      ),
    };
  }
  if (r.situacao === "incerto") {
    return {
      tipo: "aviso",
      texto: t(
        "A EasyDental não respondeu a tempo e ainda não dá para saber se gravou. Não tente de novo: use “Conferir na agenda”.",
      ),
    };
  }
  return {
    tipo: "erro",
    texto: t("A EasyDental não gravou. Nada foi alterado; você pode tentar outro horário."),
  };
}
