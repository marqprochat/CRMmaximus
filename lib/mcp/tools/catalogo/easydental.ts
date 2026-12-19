/**
 * Capacidades do módulo opcional EASYDENTAL (agenda Agendei) — ADR-0002.
 *
 * `modulo: "easydental"`: com o módulo desligado, estas entradas somem da tela de capacidades,
 * do agente publicado e do cliente MCP externo. As quatro moram em `reter` (a jornada de quem
 * agenda e acompanha o paciente), e NÃO em `atender`: `atender` já está no teto de
 * `TETO_TOOLS_POR_AGENTE` e duas leituras a mais o estourariam
 * (`pacote-reserva-vaga-da-critica.test.ts`, medido na criação). As duas escritas são `critico`:
 * efeito fora do sistema, que só o humano liga, uma a uma.
 */
import { declararTools } from "./tipos";

export const TOOLS_EASYDENTAL = declararTools([
  {
    name: "crm_easydental_paciente",
    category: "read",
    rotulo: "Ver se o cliente é paciente e quando tem consulta",
    explicacao:
      "Mostra se o cliente desta conversa é paciente da clínica na EasyDental e quais são as próximas consultas dele (dia, hora, profissional e unidade), para o assistente não oferecer horário a quem já tem um marcado.",
    oQueToca: "Pacientes e consultas da EasyDental",
    risco: "seguro",
    pacotes: ["reter"],
    modulo: "easydental",
  },
  {
    name: "crm_easydental_ver_vagas",
    category: "read",
    rotulo: "Consultar horários livres na agenda da clínica",
    explicacao:
      "Consulta na agenda da EasyDental os profissionais, as datas e os horários livres, para o assistente oferecer só o que existe de verdade em vez de inventar uma vaga.",
    oQueToca: "Agenda da EasyDental",
    risco: "seguro",
    pacotes: ["reter"],
    modulo: "easydental",
  },
  {
    name: "crm_easydental_marcar",
    category: "write",
    rotulo: "Marcar consulta na agenda da clínica",
    explicacao:
      "Marca de verdade uma consulta na agenda da EasyDental, no horário que o cliente escolheu entre os livres. Se a agenda não responder, o assistente avisa que a equipe confirma e não marca duas vezes.",
    oQueToca: "Agenda da EasyDental",
    risco: "critico",
    pacotes: ["reter"],
    modulo: "easydental",
  },
  {
    name: "crm_easydental_alterar_consulta",
    category: "write",
    rotulo: "Confirmar, cancelar ou remarcar consulta na clínica",
    explicacao:
      "Confirma a presença, cancela ou remarca uma consulta que o cliente já tem na agenda da EasyDental. Cancelar libera o horário na hora; remarcar só tira o antigo depois de gravar o novo.",
    oQueToca: "Agenda da EasyDental",
    risco: "critico",
    pacotes: ["reter"],
    modulo: "easydental",
  },
]);
