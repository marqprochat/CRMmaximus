// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  support: vi.fn(async () => null as Response | null),
  ligado: vi.fn(async () => true),
  visivel: vi.fn(() => true),
  pendentes: vi.fn(),
  conferir: vi.fn(),
  liberar: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.support }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.ligado }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: mocks.visivel() ? {} : null }) }),
          }),
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/easydental/escritas", () => ({
  operacoesPendentesDoContato: mocks.pendentes,
  conferirOperacao: mocks.conferir,
  liberarOperacao: mocks.liberar,
}));

import { GET, POST } from "./route";

const org = "11111111-1111-4111-8111-111111111111";
const user = "22222222-2222-4222-8222-222222222222";
const contato = "44444444-4444-4444-8444-444444444444";
const operacao = "55555555-5555-4555-8555-555555555555";
const sessao = { ok: true, org: { orgId: org, role: "manager" }, user: { id: user } };
const get = (consulta: string) =>
  new Request(`http://localhost/api/v1/integrations/easydental/operacoes?${consulta}`);
const post = (c: unknown) =>
  new Request("http://localhost/api/v1/integrations/easydental/operacoes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(c),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(sessao);
  mocks.support.mockResolvedValue(null);
  mocks.ligado.mockResolvedValue(true);
  mocks.visivel.mockReturnValue(true as never);
  mocks.pendentes.mockResolvedValue([{ id: operacao, operation: "marcar", state: "uncertain" }]);
  mocks.conferir.mockResolvedValue({ situacao: "incerto", recibo_id: operacao });
  mocks.liberar.mockResolvedValue({ situacao: "nao_gravou", recibo_id: operacao });
});

describe("GET /operacoes", () => {
  it("lista as pendências do contato, na organização da sessão", async () => {
    const r = await GET(get(`contact_id=${contato}`));
    expect(r.status).toBe(200);
    expect((await r.json()).data.operacoes).toHaveLength(1);
    expect(mocks.pendentes.mock.calls[0]?.[0]).toMatchObject({ organizationId: org, userId: user });
    expect(mocks.pendentes.mock.calls[0]?.[1]).toBe(contato);
  });

  it("contato inválido ou fora do alcance: não lista", async () => {
    expect((await GET(get("contact_id=nao-e-uuid"))).status).toBe(422);
    mocks.visivel.mockReturnValueOnce(false as never);
    expect((await GET(get(`contact_id=${contato}`))).status).toBe(403);
    expect(mocks.pendentes).not.toHaveBeenCalled();
  });
});

describe("POST /operacoes", () => {
  it("`conferir` e `liberar` chamam funções diferentes, com o mesmo alvo", async () => {
    await POST(post({ contact_id: contato, operation_id: operacao, acao: "conferir" }));
    await POST(post({ contact_id: contato, operation_id: operacao, acao: "liberar" }));
    expect(mocks.conferir.mock.calls[0]?.[1]).toEqual({
      contact_id: contato,
      operation_id: operacao,
    });
    expect(mocks.liberar.mock.calls[0]?.[1]).toEqual({
      contact_id: contato,
      operation_id: operacao,
    });
  });

  it("ação desconhecida, id que não é uuid e campo extra: 422", async () => {
    for (const ruim of [
      { contact_id: contato, operation_id: operacao, acao: "reenviar" },
      { contact_id: contato, operation_id: "123", acao: "conferir" },
      { contact_id: contato, operation_id: operacao, acao: "conferir", forcar: true },
    ]) {
      expect((await POST(post(ruim))).status).toBe(422);
    }
    expect(mocks.conferir).not.toHaveBeenCalled();
    expect(mocks.liberar).not.toHaveBeenCalled();
  });

  it("o suporte temporário e o módulo desligado não chegam ao domínio", async () => {
    mocks.support.mockResolvedValueOnce(new Response("suporte", { status: 403 }));
    expect(
      (await POST(post({ contact_id: contato, operation_id: operacao, acao: "conferir" }))).status,
    ).toBe(403);
    mocks.ligado.mockResolvedValueOnce(false);
    expect(
      (await POST(post({ contact_id: contato, operation_id: operacao, acao: "liberar" }))).status,
    ).toBe(404);
    expect(mocks.conferir).not.toHaveBeenCalled();
    expect(mocks.liberar).not.toHaveBeenCalled();
  });
});
