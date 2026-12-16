// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prestadores: vi.fn(),
  agendei: vi.fn(),
  projetar: vi.fn(async (..._a: unknown[]) => ({ linkId: "l", appointmentId: "a" })),
}));
vi.mock("./catalog", () => ({ prestadoresDaConexao: mocks.prestadores }));
vi.mock("./transport", () => ({ requestAgendei: mocks.agendei }));
vi.mock("./sync", () => ({
  janelasDeSync: () => [
    { dt_ini: "2026-12-03", dt_fin: "2027-01-01" },
    { dt_ini: "2027-01-02", dt_fin: "2027-01-31" },
  ],
}));
vi.mock("./projection", () => ({
  normalizarAgendamento: (linha: { id_paciente?: number; quebrada?: boolean }) => {
    if (linha.quebrada) throw new Error("fora do contrato");
    return { idPaciente: linha.id_paciente ?? null };
  },
  projetarAgendamento: mocks.projetar,
}));

import {
  LIMITE_DO_HISTORICO,
  atualizarAgendaDoPaciente,
  consultasDoContato,
  dividirConsultas,
  type ConsultaDoContato,
} from "./agenda";

const org = "11111111-1111-4111-8111-111111111111";
const conexaoId = "33333333-3333-4333-8333-333333333333";
const contato = "44444444-4444-4444-8444-444444444444";

const conexao = {
  id: conexaoId,
  organizationId: org,
  timezone: "America/Sao_Paulo",
  agendei: { bearer: "b", parceiro: "p", ambiente: "tst" as const },
};

describe("atualizarAgendaDoPaciente", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prestadores.mockResolvedValue([
      { id_prestador: 1, id_integracao: "int-1" },
      { id_prestador: 2, id_integracao: "int-1" },
    ]);
  });

  it("uma leitura por janela, mesmo com vários prestadores no mesmo id de integração", async () => {
    mocks.agendei.mockResolvedValue({ success: true, total: 0, data: [] });
    await atualizarAgendaDoPaciente({} as never, conexao, 7);
    expect(mocks.agendei).toHaveBeenCalledTimes(2);
    for (const chamada of mocks.agendei.mock.calls) {
      expect(chamada[1]).toBe("reserva_listar");
      expect(chamada[2]).toMatchObject({ id_integracao: "int-1", id_paciente: 7 });
    }
  });

  it("só projeta a consulta do paciente pedido; a de outro paciente é ignorada", async () => {
    mocks.agendei.mockResolvedValue({
      success: true,
      total: 3,
      data: [{ id_paciente: 7 }, { id_paciente: 8 }, { quebrada: true }],
    });
    const r = await atualizarAgendaDoPaciente({} as never, conexao, 7, { bootstrap: true });
    expect(mocks.projetar).toHaveBeenCalledTimes(2); // uma por janela
    expect(r).toMatchObject({ examined: 2, ignored: 4, falhas: 0, incompleta: false });
    expect(mocks.projetar.mock.calls[0]?.[3]).toMatchObject({
      bootstrap: true,
      idIntegracao: "int-1",
    });
  });

  it("leitura que falha conta como falha e não derruba a rodada", async () => {
    mocks.agendei
      .mockRejectedValueOnce(new Error("rede"))
      .mockResolvedValueOnce({ success: true, total: 1, data: [{ id_paciente: 7 }] });
    const r = await atualizarAgendaDoPaciente({} as never, conexao, 7);
    expect(r).toMatchObject({ examined: 1, falhas: 1 });
  });

  it("orçamento esgotado: marca incompleta sem chamar a Agendei", async () => {
    const r = await atualizarAgendaDoPaciente({} as never, conexao, 7, { orcamentoMs: -1 });
    expect(mocks.agendei).not.toHaveBeenCalled();
    expect(r.incompleta).toBe(true);
  });
});

const consulta = (n: number, extra: Partial<ConsultaDoContato> = {}): ConsultaDoContato => ({
  id_agenda_item: n,
  id_paciente: 7,
  starts_at: `2026-12-${String(n).padStart(2, "0")}T13:00:00.000Z`,
  ends_at: `2026-12-${String(n).padStart(2, "0")}T13:30:00.000Z`,
  prestador: "Dra. Teste",
  unidade: "Unidade Teste",
  cd_status: "AGU",
  situacao: "confirmed",
  synced_at: "2026-12-16T12:00:00Z",
  ...extra,
});

describe("dividirConsultas", () => {
  const agora = new Date("2026-12-16T12:00:00Z");
  it("futuras em ordem crescente, passadas da mais recente para a mais antiga", () => {
    const r = dividirConsultas([consulta(20), consulta(10), consulta(18), consulta(12)], agora);
    expect(r.proximas.map((c) => c.id_agenda_item)).toEqual([18, 20]);
    expect(r.historico.map((c) => c.id_agenda_item)).toEqual([12, 10]);
  });
  it("cancelada ou falta não é próxima, mesmo no futuro", () => {
    const r = dividirConsultas(
      [consulta(20, { situacao: "cancelled" }), consulta(21, { situacao: "no_show" })],
      agora,
    );
    expect(r.proximas).toEqual([]);
    expect(r.historico).toHaveLength(2);
  });
  it("o histórico tem teto", () => {
    const muitas = Array.from({ length: LIMITE_DO_HISTORICO + 5 }, (_, i) =>
      consulta(1, {
        id_agenda_item: i + 100,
        starts_at: `2026-11-${String((i % 28) + 1).padStart(2, "0")}T10:00:00.000Z`,
        ends_at: `2026-11-${String((i % 28) + 1).padStart(2, "0")}T10:30:00.000Z`,
      }),
    );
    expect(dividirConsultas(muitas, agora).historico).toHaveLength(LIMITE_DO_HISTORICO);
  });
});

describe("consultasDoContato", () => {
  function banco(vinculos: unknown[], consultas: unknown[]) {
    const filtros: Array<{ tabela: string; coluna: string; valor: unknown }> = [];
    const cadeia = (tabela: string) => {
      const dados = tabela === "easydental_patient_links" ? vinculos : consultas;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const c: any = {
        select: () => c,
        in: () => c,
        limit: () => c,
        eq: (coluna: string, valor: unknown) => {
          filtros.push({ tabela, coluna, valor });
          return c;
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        then: (ok: any, ko: any) => Promise.resolve({ data: dados, error: null }).then(ok, ko),
      };
      return c;
    };
    return { db: { from: cadeia } as never, filtros };
  }

  it("contato sem paciente vinculado: vazio, sem ler as consultas", async () => {
    const { db, filtros } = banco([], []);
    const r = await consultasDoContato(db, org, conexaoId, contato);
    expect(r).toEqual({ proximas: [], historico: [], pacientes: [] });
    expect(filtros.some((f) => f.tabela === "easydental_appointment_links")).toBe(false);
  });

  it("lê o espelho dos pacientes do contato, sempre com organização e conexão", async () => {
    const { db, filtros } = banco(
      [{ id_paciente: 7 }],
      [
        {
          id_agenda_item: 101,
          id_paciente: 7,
          cd_status: "AGU",
          synced_at: "2026-12-16T12:00:00Z",
          remote_data: {
            startsAt: "2026-12-20T13:00:00.000Z",
            endsAt: "2026-12-20T13:30:00.000Z",
            prestador: "Dra. Teste",
            unidade: "Unidade Teste",
            statusLocal: "confirmed",
          },
        },
        // Linha sem horário: não é exibível e não derruba a leitura.
        { id_agenda_item: 102, id_paciente: 7, cd_status: null, synced_at: null, remote_data: {} },
      ],
    );
    const r = await consultasDoContato(
      db,
      org,
      conexaoId,
      contato,
      new Date("2026-12-16T12:00:00Z"),
    );
    expect(r.pacientes).toEqual([7]);
    expect(r.proximas.map((c) => c.id_agenda_item)).toEqual([101]);
    for (const tabela of ["easydental_patient_links", "easydental_appointment_links"]) {
      expect(filtros).toContainEqual({ tabela, coluna: "organization_id", valor: org });
      expect(filtros).toContainEqual({ tabela, coluna: "connection_id", valor: conexaoId });
    }
  });
});
