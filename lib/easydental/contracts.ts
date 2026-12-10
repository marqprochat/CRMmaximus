import { z } from "zod";

/**
 * Contratos da API Agendei v1.2.0 (`https://agendei.com.br/doc/agendei_v1.2.0.yaml`).
 * Sem segredo nem Node: também alimentam formulários e ferramentas.
 *
 * O que a prática mostrou e a documentação não diz (ver docs/easydental-api.md):
 *  - a base inclui `/wsagendei`; erro vem em `success:false` com HTTP 200;
 *  - o telefone tem NOMES DIFERENTES conforme o endpoint (`tx_fone_celular` no
 *    token de reserva, `tx_fone_cel` na criação da consulta e no `GET /paciente`);
 *  - `GET /agenda/reserva` recusa intervalo maior que 30 dias.
 */
export const agendeiOperations = [
  "prestador",
  "especialidade",
  "convenio",
  "paciente",
  "paciente_beneficios",
  "token_reserva",
  "reserva_datas",
  "reserva_horarios",
  "reserva_criar",
  "reserva_listar",
  "reserva_ultima",
  "token_confirmacao",
  "confirmacao",
  "status_listar",
  "status_alterar",
  "crm_funil",
  "crm_lead",
] as const;
export type AgendeiOperation = (typeof agendeiOperations)[number];

/** Limite da Agendei para `dt_ini`…`dt_fin` em `GET /agenda/reserva`. */
export const JANELA_MAXIMA_DIAS = 30;

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const date = z.iso.date();
const hour = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
// O id de integração é opaco (o OpenAPI diz uuid, mas a origem do valor varia: ver D4).
const idIntegracao = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{1,64}$/);
const cdToken = z.string().trim().min(1).max(200);
const phone = z
  .string()
  .trim()
  .regex(/^\d{8,15}$/);
const texto = (max: number) => z.string().trim().min(1).max(max);

function diasEntre(inicio: string, fim: string): number {
  return Math.round(
    (Date.parse(`${fim}T00:00:00Z`) - Date.parse(`${inicio}T00:00:00Z`)) / 86_400_000,
  );
}

export const agendeiInputSchemas = {
  prestador: z.strictObject({
    id_prestador: id.optional(),
    id_especialidade: id.optional(),
    id_operadora: id.optional(),
  }),
  especialidade: z.strictObject({}),
  convenio: z.strictObject({}),
  paciente: z
    .strictObject({
      id_integracao: idIntegracao,
      tx_nome: texto(100).optional(),
      tx_cpf: z
        .string()
        .trim()
        .regex(/^\d{11}$/)
        .optional(),
      dt_nascimento: date.optional(),
      tx_fone_cel: phone.optional(),
    })
    // A Agendei exige pelo menos um filtro além de `id_integracao`.
    .refine((v) => v.tx_nome || v.tx_cpf || v.dt_nascimento || v.tx_fone_cel),
  paciente_beneficios: z.strictObject({ id_paciente: id }),
  token_reserva: z
    .strictObject({
      id_integracao: idIntegracao,
      // Separado em DDI + DDD + número (o número sozinho não funciona em uso real).
      tx_fone_celular: z
        .string()
        .trim()
        .regex(/^\d{8,9}$/),
      tx_ddi_celular: z
        .string()
        .trim()
        .regex(/^\d{1,3}$/)
        .optional(),
      tx_ddd_celular: z
        .string()
        .trim()
        .regex(/^\d{2}$/)
        .optional(),
      id_paciente: id.optional(),
      tx_reg_ans: texto(6).optional(),
      tx_matricula: texto(20).optional(),
      tx_nome: texto(100).optional(),
      tx_cpf: z
        .string()
        .trim()
        .regex(/^\d{11}$/)
        .optional(),
      dt_nascimento: date.optional(),
      tx_email: z.email().max(320).optional(),
    })
    // Sem `id_paciente`, a reserva exige nome + CPF + nascimento (não está no schema do OpenAPI).
    .refine((v) => v.id_paciente !== undefined || (v.tx_nome && v.tx_cpf && v.dt_nascimento)),
  reserva_datas: z.strictObject({ cd_token: cdToken, dt_ini: date, dt_fin: date }),
  reserva_horarios: z.strictObject({ cd_token: cdToken, dt_ini: date }),
  reserva_criar: z.strictObject({
    cd_token: cdToken,
    dt_data: date,
    dt_hora_ini: hour,
    tx_fone_cel: phone,
    tx_email: z.email().max(320).optional(),
    tx_observacoes: z.string().trim().max(500).optional(),
  }),
  reserva_listar: z
    .strictObject({
      id_integracao: idIntegracao,
      id_paciente: id.optional(),
      dt_ini: date.optional(),
      dt_fin: date.optional(),
      tx_cpf: z
        .string()
        .trim()
        .regex(/^\d{11}$/)
        .optional(),
    })
    // Corte em 30 dias NO CÓDIGO: a Agendei recusa mais que isso.
    .refine(
      (v) =>
        !v.dt_ini ||
        !v.dt_fin ||
        (diasEntre(v.dt_ini, v.dt_fin) >= 0 && diasEntre(v.dt_ini, v.dt_fin) <= JANELA_MAXIMA_DIAS),
    ),
  reserva_ultima: z
    .strictObject({
      id_integracao: idIntegracao.optional(),
      id_paciente: id.optional(),
      tx_cpf: z
        .string()
        .trim()
        .regex(/^\d{11}$/)
        .optional(),
      dt_fin: date.optional(),
    })
    .refine((v) => v.id_paciente !== undefined || v.tx_cpf !== undefined),
  token_confirmacao: z.strictObject({ id_integracao: idIntegracao, id_agenda_item: id }),
  confirmacao: z.strictObject({ cd_token: cdToken, fl_confirmar: z.boolean() }),
  status_listar: z.strictObject({ id_integracao: idIntegracao }),
  status_alterar: z.strictObject({ id_agenda_item: id, id_status: id }),
  crm_funil: z.strictObject({}),
  crm_lead: z.strictObject({
    id_crm_funil: id,
    tx_nome: texto(100),
    tx_fone_celular: texto(15),
    id_paciente: id.optional(),
    tx_email: z.email().max(70).optional(),
  }),
} satisfies Record<AgendeiOperation, z.ZodType>;
export type AgendeiInput<O extends AgendeiOperation> = z.input<(typeof agendeiInputSchemas)[O]>;

// ── Respostas: `data[]` com os campos que o OpenAPI nomeia. Campos de que o
// código ainda não depende ficam opcionais e `passthrough` (a Agendei acrescenta
// campos entre versões). ──
const opcional = <T extends z.ZodType>(t: T) => t.nullable().optional();
const item = <T extends z.ZodRawShape>(shape: T) => z.looseObject(shape);

const agendamento = {
  id_agenda_item: z.number(),
  id_agenda: opcional(z.number()),
  id_prestador: opcional(z.number()),
  id_unidade_atendimento: opcional(z.number()),
  tx_unidade_atendimento: opcional(z.string()),
  tx_prestador: opcional(z.string()),
  dt_data: opcional(z.string()),
  id_status: opcional(z.number()),
  tx_status: opcional(z.string()),
  cd_status: opcional(z.string()),
  dt_hora_ini: opcional(z.string()),
  dt_hora_fin: opcional(z.string()),
  vl_duracao: opcional(z.number()),
};
const operadora = item({ id_operadora: z.number(), tx_nome: opcional(z.string()) });

export const agendeiItemSchemas = {
  prestador: item({
    id_prestador: z.number(),
    tx_nome: opcional(z.string()),
    cd_token_reserva_integracao: opcional(z.string()),
    id_integracao: opcional(z.string()),
    tx_unidade_atendimento: opcional(z.string()),
    especialidades: z
      .array(item({ id_especialidade: z.number(), tx_nome_especialidade: opcional(z.string()) }))
      .optional(),
    convenios: z
      .array(item({ id_operadora: z.number(), tx_nome_convenio: opcional(z.string()) }))
      .optional(),
  }),
  especialidade: item({
    id_especialidade: z.number(),
    tx_nome_especialidade: opcional(z.string()),
  }),
  convenio: operadora,
  paciente: item({
    id_paciente: z.number(),
    tx_nome: opcional(z.string()),
    dt_nascimento: opcional(z.string()),
    tx_cpf: opcional(z.string()),
    beneficios: z.array(operadora).optional(),
  }),
  paciente_beneficios: operadora,
  token_reserva: item({ cd_token: z.string(), tx_url: opcional(z.string()) }),
  reserva_datas: item({ dt_data: z.string(), horarios: z.boolean() }),
  reserva_horarios: item({
    dt_data: z.string(),
    horarios: z.array(item({ dt_hora_ini: z.string() })),
  }),
  reserva_criar: item(agendamento),
  reserva_listar: item({ ...agendamento, id_paciente: opcional(z.number()) }),
  reserva_ultima: item({ ...agendamento, id_paciente: opcional(z.number()) }),
  token_confirmacao: item({ cd_token: z.string() }),
  confirmacao: item({ cd_token: opcional(z.string()) }),
  status_listar: item({
    id_status: z.number(),
    tx_status: opcional(z.string()),
    cd_status: opcional(z.string()),
  }),
  status_alterar: item({ id_agenda_item: z.number(), id_status: opcional(z.number()) }),
  crm_funil: item({
    id_crm_funil: z.number(),
    tx_nome_funil: opcional(z.string()),
    fl_ativo: z.boolean().optional(),
  }),
  crm_lead: item({ id_crm_lead: z.number() }),
} satisfies Record<AgendeiOperation, z.ZodType>;

/** Envelope comum. `success:false` pode vir com HTTP 200 e um campo `errors`. */
export const agendeiEnvelope = z.looseObject({
  success: z.boolean(),
  total: z.number().optional(),
  page: z.number().optional(),
  size: z.number().optional(),
  data: z.array(z.unknown()).optional(),
  errors: z
    .array(
      z.looseObject({
        level: z.number().optional(),
        description: z.string().optional(),
        field: z.string().optional(),
      }),
    )
    .optional(),
});

/**
 * Operações que podem GRAVAR do outro lado. Falha de rede ou 5xx depois do
 * envio nelas é resultado INCERTO (a criação de consulta já gravou mesmo depois
 * do timeout do cliente). `token_reserva` entra por cautela: pode cadastrar o
 * paciente (dúvida D1).
 */
const ESCRITAS: ReadonlySet<AgendeiOperation> = new Set<AgendeiOperation>([
  "token_reserva",
  "reserva_criar",
  "confirmacao",
  "status_alterar",
  "crm_lead",
]);
export function isAgendeiMutation(operation: AgendeiOperation): boolean {
  return ESCRITAS.has(operation);
}

export type AgendeiResultado<O extends AgendeiOperation> = {
  success: true;
  total: number;
  data: Array<z.infer<(typeof agendeiItemSchemas)[O]>>;
};
