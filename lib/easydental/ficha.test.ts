// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  vinculos: vi.fn(),
  buscar: vi.fn(),
  conexao: vi.fn(),
  agendei: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const c: any = {
        select: () => c,
        eq: () => c,
        limit: () => c,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        then: (ok: any, ko: any) => mocks.vinculos().then(ok, ko),
      };
      return c;
    },
  }),
}));
vi.mock("./pacientes", async () => {
  const real = await vi.importActual<Record<string, unknown>>("./pacientes");
  return {
    ...real,
    buscarPacientesDoContato: mocks.buscar,
    carregarConexao: mocks.conexao,
  };
});
vi.mock("./transport", () => ({ requestAgendei: mocks.agendei }));

import { fichaDosPacientesDoContato } from "./ficha";
import { EasyDentalDomainError } from "./errors";

const org = "11111111-1111-4111-8111-111111111111";
const contato = "44444444-4444-4444-8444-444444444444";
const CONEXAO = {
  id: "33333333-3333-4333-8333-333333333333",
  agendei: { bearer: "x", parceiro: "p", ambiente: "tst" },
};
const ctx = (role = "agent") => ({
  organizationId: org,
  userId: "22222222-2222-4222-8222-222222222222",
  role,
  requestId: "r-1",
});
const candidato = (id: number, nome: string) => ({
  id_paciente: id,
  nome,
  nascimento: "2018-03-04",
  cpf_mascarado: "***.***.*78-90",
  vinculado_ao_contato: contato,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.conexao.mockResolvedValue(CONEXAO);
  mocks.vinculos.mockResolvedValue({ data: [{ id_paciente: 7 }], error: null });
  mocks.buscar.mockResolvedValue([candidato(7, "Paciente Fictício")]);
  mocks.agendei.mockResolvedValue({ data: [{ id_operadora: 1, tx_nome: "Convênio Fictício" }] });
});

describe("fichaDosPacientesDoContato", () => {
  it("viewer é recusado antes de qualquer leitura", async () => {
    await expect(fichaDosPacientesDoContato(ctx("viewer"), contato)).rejects.toBeInstanceOf(
      EasyDentalDomainError,
    );
    expect(mocks.vinculos).not.toHaveBeenCalled();
    expect(mocks.buscar).not.toHaveBeenCalled();
  });

  it("devolve nome, nascimento, CPF mascarado e convênio do paciente vinculado", async () => {
    const r = await fichaDosPacientesDoContato(ctx(), contato);
    expect(r).toEqual({
      pacientes: [
        {
          id_paciente: 7,
          nome: "Paciente Fictício",
          nascimento: "2018-03-04",
          cpf_mascarado: "***.***.*78-90",
          convenios: ["Convênio Fictício"],
          convenios_lidos: true,
        },
      ],
      nao_encontrados: [],
    });
    expect(mocks.agendei).toHaveBeenCalledWith(
      CONEXAO.agendei,
      "paciente_beneficios",
      { id_paciente: 7 },
      expect.anything(),
    );
  });

  it("sem paciente vinculado: não consulta a Agendei", async () => {
    mocks.vinculos.mockResolvedValue({ data: [], error: null });
    const r = await fichaDosPacientesDoContato(ctx(), contato);
    expect(r).toEqual({ pacientes: [], nao_encontrados: [] });
    expect(mocks.buscar).not.toHaveBeenCalled();
    expect(mocks.agendei).not.toHaveBeenCalled();
  });

  it("só mostra quem está vinculado a ESTE contato: homônimo do mesmo telefone fica de fora", async () => {
    mocks.buscar.mockResolvedValue([candidato(7, "Paciente Fictício"), candidato(8, "Outro Fictício")]);
    const r = await fichaDosPacientesDoContato(ctx(), contato);
    expect(r.pacientes.map((p) => p.id_paciente)).toEqual([7]);
    expect(mocks.agendei).toHaveBeenCalledTimes(1);
  });

  it("vinculado que a procura pelo telefone não devolveu vai em nao_encontrados", async () => {
    mocks.vinculos.mockResolvedValue({ data: [{ id_paciente: 7 }, { id_paciente: 9 }], error: null });
    const r = await fichaDosPacientesDoContato(ctx(), contato);
    expect(r.pacientes.map((p) => p.id_paciente)).toEqual([7]);
    expect(r.nao_encontrados).toEqual([9]);
  });

  it("falha ao ler o convênio não derruba a ficha nem vira 'sem convênio'", async () => {
    mocks.agendei.mockRejectedValue(new Error("fora do ar"));
    const r = await fichaDosPacientesDoContato(ctx(), contato);
    expect(r.pacientes[0]).toMatchObject({ convenios: [], convenios_lidos: false });
  });

  it("não repete convênio e ignora nome vazio", async () => {
    mocks.agendei.mockResolvedValue({
      data: [
        { id_operadora: 1, tx_nome: "Plano A" },
        { id_operadora: 2, tx_nome: " Plano A " },
        { id_operadora: 3 },
      ],
    });
    const r = await fichaDosPacientesDoContato(ctx(), contato);
    expect(r.pacientes[0]?.convenios).toEqual(["Plano A"]);
  });
});
