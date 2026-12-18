// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  support: vi.fn(async () => null as Response | null),
  ligado: vi.fn(async () => true),
  visivel: vi.fn(() => true),
  alterar: vi.fn(),
  remarcar: vi.fn(),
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
  alterarConfirmacao: mocks.alterar,
  remarcarConsulta: mocks.remarcar,
}));

import { POST } from "./route";

const org = "11111111-1111-4111-8111-111111111111";
const user = "22222222-2222-4222-8222-222222222222";
const contato = "44444444-4444-4444-8444-444444444444";
const sessao = { ok: true, org: { orgId: org, role: "agent" }, user: { id: user } };
const base = { contact_id: contato, id_agenda_item: 55 };
const post = (c: unknown, cabecalhos: Record<string, string> = {}) =>
  new Request("http://localhost/api/v1/integrations/easydental/consultas", {
    method: "POST",
    headers: { "content-type": "application/json", ...cabecalhos },
    body: JSON.stringify(c),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(sessao);
  mocks.support.mockResolvedValue(null);
  mocks.ligado.mockResolvedValue(true);
  mocks.visivel.mockReturnValue(true as never);
  mocks.alterar.mockResolvedValue({ situacao: "confirmado", recibo_id: "r-1" });
  mocks.remarcar.mockResolvedValue({ situacao: "confirmado", recibo_id: "r-2", etapa: "completa" });
});

describe("POST /consultas", () => {
  it("confirmar e cancelar passam o booleano certo e a chave de idempotência", async () => {
    await POST(post({ ...base, acao: "confirmar" }, { "Idempotency-Key": "chave-12345678" }));
    await POST(post({ ...base, acao: "cancelar" }));
    expect(mocks.alterar.mock.calls[0]?.[1]).toEqual({ ...base, confirmar: true });
    expect(mocks.alterar.mock.calls[0]?.[2]).toEqual({ chave: "chave-12345678" });
    expect(mocks.alterar.mock.calls[1]?.[1]).toEqual({ ...base, confirmar: false });
    expect(mocks.alterar.mock.calls[0]?.[0]).toMatchObject({ organizationId: org, userId: user });
  });

  it("remarcar leva dia, hora e (se vier) o profissional, sem o campo `acao`", async () => {
    const r = await POST(
      post({ ...base, acao: "remarcar", dia: "2026-12-23", hora: "10:00", id_integracao: "int-2" }),
    );
    expect(r.status).toBe(200);
    expect(mocks.remarcar.mock.calls[0]?.[1]).toEqual({
      ...base,
      dia: "2026-12-23",
      hora: "10:00",
      id_integracao: "int-2",
    });
    expect(mocks.alterar).not.toHaveBeenCalled();
  });

  it("remarcar sem dia ou hora, ação desconhecida e campo extra: 422", async () => {
    for (const ruim of [
      { ...base, acao: "remarcar" },
      { ...base, acao: "remarcar", dia: "2026-12-23" },
      { ...base, acao: "apagar" },
      { ...base, acao: "confirmar", organization_id: org },
      { contact_id: contato, acao: "confirmar" },
    ]) {
      expect((await POST(post(ruim))).status).toBe(422);
    }
    expect(mocks.alterar).not.toHaveBeenCalled();
    expect(mocks.remarcar).not.toHaveBeenCalled();
  });

  it("suporte temporário, papel insuficiente, módulo desligado e contato fora do alcance não chegam ao domínio", async () => {
    mocks.support.mockResolvedValueOnce(new Response("suporte", { status: 403 }));
    expect((await POST(post({ ...base, acao: "cancelar" }))).status).toBe(403);
    mocks.requireRole.mockResolvedValueOnce({
      ok: false,
      response: new Response("proibido", { status: 403 }),
    });
    expect((await POST(post({ ...base, acao: "cancelar" }))).status).toBe(403);
    mocks.ligado.mockResolvedValueOnce(false);
    expect((await POST(post({ ...base, acao: "cancelar" }))).status).toBe(404);
    mocks.visivel.mockReturnValueOnce(false as never);
    expect((await POST(post({ ...base, acao: "cancelar" }))).status).toBe(403);
    expect(mocks.alterar).not.toHaveBeenCalled();
  });
});
