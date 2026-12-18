// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  support: vi.fn(async () => null as Response | null),
  ligado: vi.fn(async () => true),
  visivel: vi.fn(() => true),
  marcar: vi.fn(),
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
vi.mock("@/lib/easydental/escritas", () => ({ marcarConsulta: mocks.marcar }));

import { POST } from "./route";
import { EasyDentalDomainError } from "@/lib/easydental/errors";

const org = "11111111-1111-4111-8111-111111111111";
const user = "22222222-2222-4222-8222-222222222222";
const conexao = "33333333-3333-4333-8333-333333333333";
const contato = "44444444-4444-4444-8444-444444444444";
const sessao = { ok: true, org: { orgId: org, role: "agent" }, user: { id: user } };
const corpo = {
  contact_id: contato,
  id_paciente: 7,
  id_integracao: "int-1",
  dia: "2026-12-21",
  hora: "08:30",
};
const post = (c: unknown, cabecalhos: Record<string, string> = {}) =>
  new Request("http://localhost/api/v1/integrations/easydental/marcar", {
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
  mocks.marcar.mockResolvedValue({ situacao: "confirmado", recibo_id: "r-1", id_agenda_item: 700 });
});

describe("POST /marcar", () => {
  it("marca na organização da sessão e repassa a conexão e a chave de idempotência", async () => {
    const r = await POST(
      post(corpo, { "X-EasyDental-Connection": conexao, "Idempotency-Key": "chave-12345678" }),
    );
    expect(r.status).toBe(200);
    expect((await r.json()).data).toMatchObject({ situacao: "confirmado", id_agenda_item: 700 });
    expect(mocks.marcar.mock.calls[0]?.[0]).toMatchObject({
      organizationId: org,
      userId: user,
      role: "agent",
      expectedConnectionId: conexao,
    });
    expect(mocks.marcar.mock.calls[0]?.[1]).toEqual(corpo);
    expect(mocks.marcar.mock.calls[0]?.[2]).toEqual({ chave: "chave-12345678" });
  });

  it("chave de idempotência fora do formato é ignorada (a chamada vira uma intenção nova)", async () => {
    await POST(post(corpo, { "Idempotency-Key": "curta" }));
    expect(mocks.marcar.mock.calls[0]?.[2]).toEqual({ chave: undefined });
  });

  it("o suporte temporário, que só lê, não passa: nada é chamado", async () => {
    mocks.support.mockResolvedValue(new Response("suporte", { status: 403 }));
    const r = await POST(post(corpo));
    expect(r.status).toBe(403);
    expect(mocks.marcar).not.toHaveBeenCalled();
    expect(mocks.requireRole).not.toHaveBeenCalled();
  });

  it("sem papel de agente, recusa antes de qualquer efeito", async () => {
    mocks.requireRole.mockResolvedValue({
      ok: false,
      response: new Response("proibido", { status: 403 }),
    });
    expect((await POST(post(corpo))).status).toBe(403);
    expect(mocks.marcar).not.toHaveBeenCalled();
  });

  it("módulo desligado: a rota não existe (404)", async () => {
    mocks.ligado.mockResolvedValue(false);
    expect((await POST(post(corpo))).status).toBe(404);
    expect(mocks.marcar).not.toHaveBeenCalled();
  });

  it("contato fora do alcance da sessão: 403, sem chamar o domínio", async () => {
    mocks.visivel.mockReturnValue(false as never);
    expect((await POST(post(corpo))).status).toBe(403);
    expect(mocks.marcar).not.toHaveBeenCalled();
  });

  it("corpo com campo desconhecido, hora inválida ou dia inventado: 422", async () => {
    for (const ruim of [
      { ...corpo, organization_id: org },
      { ...corpo, hora: "8h30" },
      { ...corpo, dia: "amanhã" },
      { ...corpo, id_paciente: "7" },
    ]) {
      expect((await POST(post(ruim))).status).toBe(422);
    }
    expect(mocks.marcar).not.toHaveBeenCalled();
  });

  it("erro de domínio vira o status e o código dele, sem texto do fornecedor", async () => {
    mocks.marcar.mockRejectedValue(
      new EasyDentalDomainError("easydental_past_day", 422, "Escolha um dia que ainda não passou."),
    );
    const r = await POST(post(corpo));
    expect(r.status).toBe(422);
    expect((await r.json()).error).toMatchObject({ code: "easydental_past_day" });
  });

  it("falha inesperada não vaza a causa", async () => {
    mocks.marcar.mockRejectedValue(new Error("connection string postgres://segredo"));
    const r = await POST(post(corpo));
    expect(r.status).toBe(503);
    expect(JSON.stringify(await r.json())).not.toContain("segredo");
  });
});
