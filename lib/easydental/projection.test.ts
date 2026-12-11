// @vitest-environment node
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  mover: vi.fn(async (..._args: unknown[]) => ({ motivo: "movido" })),
  atividade: vi.fn((entrada: Record<string, unknown>) => ({ ...entrada, marca: "atividade" })),
}));
vi.mock("@/lib/leads/appointment-stage-move", () => ({
  moverLeadParaEtapaDeAgendamento: mocks.mover,
}));
vi.mock("@/lib/leads/activity-emitter", () => ({ buildLeadActivityRow: mocks.atividade }));

import {
  instanteDaAgendei,
  normalizarAgendamento,
  projetarAgendamento,
  statusLocalDe,
} from "./projection";

const org = "11111111-1111-4111-8111-111111111111";
const conexao = "33333333-3333-4333-8333-333333333333";
const vinculo = "44444444-4444-4444-8444-444444444444";
const contato = "55555555-5555-4555-8555-555555555555";
const negocio = "66666666-6666-4666-8666-666666666666";
const tz = "America/Sao_Paulo";
const projecao = { id: conexao, organizationId: org, timezone: tz };
const linha = {
  id_agenda_item: 901,
  id_paciente: 7,
  id_prestador: 3,
  dt_data: "2026-12-20",
  dt_hora_ini: "09:30",
  dt_hora_fin: "10:00",
  cd_status: "CON",
  tx_unidade_atendimento: "Unidade fictícia",
  tx_prestador: "Dra. Fictícia",
};

type Resposta = { data?: unknown; error?: unknown };
type Chamada = { table: string; op: string; args: unknown[]; filtros: Array<[string, unknown]> };
let respostas: Record<string, Resposta>;
let chamadas: Chamada[];

function bancoFalso(): SupabaseClient {
  return {
    from(table: string) {
      const chamada: Chamada = { table, op: "select", args: [], filtros: [] };
      let escreveu = false;
      chamadas.push(chamada);
      const chave = () => `${table}.${chamada.op}`;
      const q: Record<string, unknown> = {
        select: (...args: unknown[]) => {
          if (!escreveu) chamada.args = args;
          return q;
        },
        upsert: (...args: unknown[]) => {
          escreveu = true;
          chamada.op = "upsert";
          chamada.args = args;
          return q;
        },
        update: (...args: unknown[]) => {
          escreveu = true;
          chamada.op = "update";
          chamada.args = args;
          return q;
        },
        eq: (coluna: string, valor: unknown) => {
          chamada.filtros.push([coluna, valor]);
          return q;
        },
        maybeSingle: () => Promise.resolve(respostas[chave()] ?? { data: null, error: null }),
        single: () => Promise.resolve(respostas[chave()] ?? { data: null, error: null }),
        then: (resolve: (v: unknown) => unknown) =>
          resolve(respostas[`${chave()}.await`] ?? { error: null }),
      };
      return q;
    },
  } as unknown as SupabaseClient;
}
const usos = (table: string, op: string) =>
  chamadas.filter((c) => c.table === table && c.op === op);

beforeEach(() => {
  vi.clearAllMocks();
  chamadas = [];
  respostas = {
    "easydental_appointment_links.select": { data: null, error: null },
    "easydental_appointment_links.upsert": {
      data: { id: vinculo, appointment_id: null },
      error: null,
    },
    "easydental_patient_links.select": { data: { contact_id: contato, lead_id: null } },
    "calendar_event_types.upsert": { data: { id: "tipo-1" }, error: null },
    "calendar_appointments.select": { data: { revision: 3, status: "confirmed" }, error: null },
  };
});

describe("statusLocalDe", () => {
  it("PEN, AGU e CON viram confirmada; DCA e DSA, cancelada", () => {
    expect(["PEN", "AGU", "CON"].map(statusLocalDe)).toEqual([
      "confirmed",
      "confirmed",
      "confirmed",
    ]);
    expect(["DCA", "DSA"].map(statusLocalDe)).toEqual(["cancelled", "cancelled"]);
    expect(statusLocalDe(" con ")).toBe("confirmed");
  });
  it("código desconhecido ou ausente não decide o estado local", () => {
    expect(statusLocalDe("OUT")).toBeNull();
    expect(statusLocalDe(null)).toBeNull();
    expect(statusLocalDe("")).toBeNull();
  });
});

describe("instanteDaAgendei", () => {
  it("hora de parede no fuso da clínica vira UTC, nunca o fuso do servidor", () => {
    expect(instanteDaAgendei("09:30", "2026-12-20", tz)).toBe("2026-12-20T12:30:00.000Z");
    expect(instanteDaAgendei("2026-12-20T09:30:00", null, tz)).toBe("2026-12-20T12:30:00.000Z");
    expect(instanteDaAgendei("2026-12-20 09:30", null, tz)).toBe("2026-12-20T12:30:00.000Z");
    expect(instanteDaAgendei("09:30", "2026-12-20T00:00:00", tz)).toBe("2026-12-20T12:30:00.000Z");
  });
  it("instante com fuso explícito é preservado", () => {
    expect(instanteDaAgendei("2026-12-20T12:30:00Z", null, tz)).toBe("2026-12-20T12:30:00.000Z");
    expect(instanteDaAgendei("2026-12-20T09:30:00-03:00", null, tz)).toBe(
      "2026-12-20T12:30:00.000Z",
    );
  });
  it("recusa o que não é horário, em vez de rolar para outro dia", () => {
    expect(() => instanteDaAgendei("amanhã", "2026-12-20", tz)).toThrow();
    expect(() => instanteDaAgendei("09:30", null, tz)).toThrow();
    expect(() => instanteDaAgendei("2026-02-30 14:00", null, tz)).toThrow();
    expect(() => instanteDaAgendei("25:00", "2026-12-20", tz)).toThrow();
  });
  it("hora que não existe no fuso (salto de relógio) é recusada", () => {
    expect(() => instanteDaAgendei("2026-03-08 02:30", null, "America/New_York")).toThrow();
  });
});

describe("normalizarAgendamento", () => {
  it("conserva ids, instantes UTC e o status remoto", () => {
    expect(normalizarAgendamento(linha, tz)).toMatchObject({
      idAgendaItem: 901,
      idPaciente: 7,
      idPrestador: 3,
      cdStatus: "CON",
      startsAt: "2026-12-20T12:30:00.000Z",
      endsAt: "2026-12-20T13:00:00.000Z",
      statusLocal: "confirmed",
      unidade: "Unidade fictícia",
    });
  });
  it("sem término usa a duração; sem nenhum dos dois, recusa", () => {
    const { dt_hora_fin: _fim, ...semFim } = linha;
    expect(normalizarAgendamento({ ...semFim, vl_duracao: 45 }, tz).endsAt).toBe(
      "2026-12-20T13:15:00.000Z",
    );
    expect(() => normalizarAgendamento(semFim, tz)).toThrow();
  });
  it("não inventa horário: sem início, intervalo invertido ou sem id, recusa", () => {
    const { dt_hora_ini: _ini, ...semInicio } = linha;
    expect(() => normalizarAgendamento(semInicio, tz)).toThrow();
    expect(() => normalizarAgendamento({ ...linha, dt_hora_fin: "09:00" }, tz)).toThrow();
    const { id_agenda_item: _id, ...semId } = linha;
    expect(() => normalizarAgendamento(semId, tz)).toThrow();
  });
  it("campos novos da Agendei não derrubam a leitura", () => {
    expect(() => normalizarAgendamento({ ...linha, campo_novo: { x: 1 } }, tz)).not.toThrow();
  });
});

describe("projetarAgendamento", () => {
  it("paciente sem vínculo com contato só guarda o estado: nada vira compromisso", async () => {
    respostas["easydental_patient_links.select"] = { data: null };
    const r = await projetarAgendamento(bancoFalso(), projecao, linha, { bootstrap: true });
    expect(r).toEqual({ linkId: vinculo, appointmentId: null });
    expect(usos("calendar_appointments", "upsert")).toHaveLength(0);
    expect(usos("calendar_event_types", "upsert")).toHaveLength(0);
    expect(usos("crm_lead_links", "upsert")).toHaveLength(0);
    const estado = usos("easydental_appointment_links", "update")[0];
    expect(estado?.args[0]).toMatchObject({ cd_status: "CON", appointment_id: null });
  });

  it("consulta sem paciente identificado nem consulta o vínculo", async () => {
    const { id_paciente: _p, ...semPaciente } = linha;
    await projetarAgendamento(bancoFalso(), projecao, semPaciente, { bootstrap: true });
    expect(chamadas.some((c) => c.table === "easydental_patient_links")).toBe(false);
    expect(usos("calendar_appointments", "upsert")).toHaveLength(0);
  });

  it("paciente vinculado: projeta com autoridade easydental e o estado remoto", async () => {
    const r = await projetarAgendamento(bancoFalso(), projecao, linha, { bootstrap: true });
    expect(r.appointmentId).toBe(vinculo);
    const compromisso = usos("calendar_appointments", "upsert")[0]?.args[0];
    expect(compromisso).toMatchObject({
      id: vinculo,
      organization_id: org,
      authority: "easydental",
      external_status: "CON",
      external_connection_id: conexao,
      contact_id: contato,
      status: "confirmed",
      starts_at: "2026-12-20T12:30:00.000Z",
      time_zone: tz,
      created_by_kind: "sync",
    });
    expect(usos("calendar_event_types", "upsert")[0]?.args[0]).toMatchObject({
      external_provider: "easydental",
      external_connection_id: conexao,
    });
  });

  it("a primeira leitura (bootstrap) não dispara etapa, atividade nem automação", async () => {
    respostas["easydental_patient_links.select"] = {
      data: { contact_id: contato, lead_id: negocio },
    };
    await projetarAgendamento(bancoFalso(), projecao, linha, {
      bootstrap: true,
      actor: { type: "api_token", id: "easydental-sync", role: "manager" },
    });
    expect(mocks.mover).not.toHaveBeenCalled();
    expect(mocks.atividade).not.toHaveBeenCalled();
    expect(usos("crm_lead_activities", "upsert")).toHaveLength(0);
    // Mas registra a linha de base: o fingerprint de efeitos fica gravado.
    const gravouBase = usos("easydental_appointment_links", "update").some(
      (c) => typeof (c.args[0] as Record<string, unknown>).effects_fingerprint === "string",
    );
    expect(gravouBase).toBe(true);
    // O vínculo do negócio com a consulta existe mesmo no bootstrap.
    expect(usos("crm_lead_links", "upsert")).toHaveLength(1);
  });

  it("depois da primeira leitura, a mudança move a etapa e registra a atividade", async () => {
    respostas["easydental_patient_links.select"] = {
      data: { contact_id: contato, lead_id: negocio },
    };
    await projetarAgendamento(bancoFalso(), projecao, linha, {
      bootstrap: false,
      actor: { type: "api_token", id: "easydental-sync", role: "manager" },
    });
    expect(mocks.mover).toHaveBeenCalledTimes(1);
    expect(mocks.atividade).toHaveBeenCalledTimes(1);
    expect(mocks.atividade.mock.calls[0]?.[0]).toMatchObject({
      sourceModule: "easydental",
      type: "appointment_scheduled",
      leadId: negocio,
      contactId: contato,
    });
    expect(usos("crm_lead_activities", "upsert")).toHaveLength(1);
  });

  it("consulta cancelada na Agendei vira cancelada, com data de cancelamento", async () => {
    await projetarAgendamento(bancoFalso(), projecao, { ...linha, cd_status: "DCA" }, {});
    const compromisso = usos("calendar_appointments", "upsert")[0]?.args[0] as Record<
      string,
      unknown
    >;
    expect(compromisso).toMatchObject({ status: "cancelled", external_status: "DCA" });
    expect(compromisso.cancelled_at).toEqual(expect.any(String));
  });

  it("código desconhecido guarda o estado remoto e mantém o estado local", async () => {
    respostas["calendar_appointments.select"] = {
      data: { revision: 4, status: "completed" },
      error: null,
    };
    await projetarAgendamento(bancoFalso(), projecao, { ...linha, cd_status: "OUT" }, {});
    expect(usos("calendar_appointments", "upsert")[0]?.args[0]).toMatchObject({
      status: "completed",
      external_status: "OUT",
    });
  });

  it("leitura repetida sem mudança não reescreve o compromisso", async () => {
    const igual = normalizarAgendamento(linha, tz);
    respostas["easydental_appointment_links.select"] = {
      data: {
        id: vinculo,
        appointment_id: vinculo,
        remote_data: igual,
        cd_status: "CON",
        effects_fingerprint: "x",
      },
      error: null,
    };
    respostas["easydental_appointment_links.upsert"] = {
      data: { id: vinculo, appointment_id: vinculo },
      error: null,
    };
    await projetarAgendamento(bancoFalso(), projecao, linha, {});
    expect(usos("calendar_appointments", "upsert")).toHaveLength(0);
  });

  it("toda leitura e escrita do vínculo leva a organização e a conexão no filtro", async () => {
    await projetarAgendamento(bancoFalso(), projecao, linha, { bootstrap: true });
    const dosVinculos = chamadas.filter(
      (c) =>
        c.table.startsWith("easydental_") &&
        (c.op === "select" || c.op === "update") &&
        c.filtros.length > 0,
    );
    expect(dosVinculos.length).toBeGreaterThan(0);
    for (const c of dosVinculos) {
      expect(c.filtros).toContainEqual(["organization_id", org]);
      expect(c.filtros).toContainEqual(["connection_id", conexao]);
    }
  });

  it("falha ao gravar o compromisso não esconde o erro", async () => {
    respostas["calendar_appointments.upsert.await"] = { error: { code: "XX000" } };
    await expect(projetarAgendamento(bancoFalso(), projecao, linha, {})).rejects.toThrow(
      /reconcilia/,
    );
  });
});
