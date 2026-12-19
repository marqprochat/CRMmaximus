// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  ligado: vi.fn(async () => true),
  consultar: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.ligado }));
vi.mock("@/lib/easydental/personaleasy/gestao", () => ({ consultarGestao: mocks.consultar }));

import { GET } from "./route";
import { EasyDentalDomainError } from "@/lib/easydental/errors";

const org = "11111111-1111-4111-8111-111111111111";
const user = "22222222-2222-4222-8222-222222222222";
const conexao = "33333333-3333-4333-8333-333333333333";
const sessao = { ok: true, org: { orgId: org, role: "manager" }, user: { id: user } };
const negado = { ok: false, response: new Response("proibido", { status: 403 }) };

const get = (consulta: string, cabecalhos: Record<string, string> = {}) =>
  new Request(`http://localhost/api/v1/integrations/easydental/gestao?${consulta}`, {
    headers: cabecalhos,
  });

const TABELA = {
  relatorio: "agendamentos",
  colunas: ["unidade"],
  linhas: [["Centro"]],
  total: 1,
  truncado: false,
  buscado_em: "2026-12-18T12:00:00.000Z",
  do_cache: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(sessao);
  mocks.ligado.mockResolvedValue(true);
  mocks.consultar.mockResolvedValue(TABELA);
});

describe("GET /integrations/easydental/gestao", () => {
  it("exige gerente: quem não tem o papel recebe a recusa da sessão e nada é consultado", async () => {
    mocks.requireRole.mockResolvedValue(negado);
    const res = await GET(get("relatorio=unidades"));
    expect(res.status).toBe(403);
    expect(mocks.requireRole).toHaveBeenCalledWith("manager", expect.anything());
    expect(mocks.consultar).not.toHaveBeenCalled();
  });

  it("módulo desligado: a rota não existe (404) e nada é consultado", async () => {
    mocks.ligado.mockResolvedValue(false);
    const res = await GET(get("relatorio=unidades"));
    expect(res.status).toBe(404);
    expect(mocks.consultar).not.toHaveBeenCalled();
  });

  it("devolve a tabela e passa organização e papel da SESSÃO, nunca da query", async () => {
    const res = await GET(
      get(
        "relatorio=agendamentos&dt_inicio=2026-12-01&dt_termino=2026-12-07&nm_unidade=Centro&organization_id=outra",
        { "X-EasyDental-Connection": conexao },
      ),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual(TABELA);
    expect(mocks.consultar).toHaveBeenCalledWith(
      { organizationId: org, role: "manager", expectedConnectionId: conexao },
      {
        relatorio: "agendamentos",
        dt_inicio: "2026-12-01",
        dt_termino: "2026-12-07",
        nm_unidade: "Centro",
      },
    );
  });

  it("relatório fora da lista é recusado (422) sem consultar", async () => {
    const res = await GET(get("relatorio=RPCPutPaciente"));
    expect(res.status).toBe(422);
    expect(mocks.consultar).not.toHaveBeenCalled();
  });

  it("recusa de negócio do serviço volta com a mensagem local e o status dela", async () => {
    mocks.consultar.mockRejectedValue(
      new EasyDentalDomainError("easydental_personaleasy_missing", 422, "Cadastre a chave."),
    );
    const res = await GET(get("relatorio=unidades"));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatchObject({
      code: "easydental_personaleasy_missing",
      message: "Cadastre a chave.",
    });
  });

  it("erro inesperado não reflete o texto interno", async () => {
    mocks.consultar.mockRejectedValue(new Error("postgres://segredo"));
    const res = await GET(get("relatorio=unidades"));
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain("segredo");
  });
});
