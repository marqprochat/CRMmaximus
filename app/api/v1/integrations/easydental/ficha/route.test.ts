// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  ligado: vi.fn(async () => true),
  visivel: vi.fn(() => true),
  ficha: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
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
vi.mock("@/lib/easydental/ficha", () => ({ fichaDosPacientesDoContato: mocks.ficha }));

import { GET } from "./route";
import { EasyDentalDomainError } from "@/lib/easydental/errors";

const org = "11111111-1111-4111-8111-111111111111";
const user = "22222222-2222-4222-8222-222222222222";
const conexao = "33333333-3333-4333-8333-333333333333";
const contato = "44444444-4444-4444-8444-444444444444";
const sessao = { ok: true, org: { orgId: org, role: "agent" }, user: { id: user } };
const negado = { ok: false, response: new Response("proibido", { status: 403 }) };
const FICHA = { pacientes: [], nao_encontrados: [] };

const get = (consulta: string, cabecalhos: Record<string, string> = {}) =>
  new Request(`http://localhost/api/v1/integrations/easydental/ficha?${consulta}`, {
    headers: cabecalhos,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(sessao);
  mocks.ligado.mockResolvedValue(true);
  mocks.visivel.mockReturnValue(true);
  mocks.ficha.mockResolvedValue(FICHA);
});

describe("GET /integrations/easydental/ficha", () => {
  it("exige agente: quem não tem o papel recebe a recusa e nada é lido", async () => {
    mocks.requireRole.mockResolvedValue(negado);
    const res = await GET(get(`contact_id=${contato}`));
    expect(res.status).toBe(403);
    expect(mocks.requireRole).toHaveBeenCalledWith("agent", expect.anything());
    expect(mocks.ficha).not.toHaveBeenCalled();
  });

  it("módulo desligado: a rota não existe (404) e nada é lido", async () => {
    mocks.ligado.mockResolvedValue(false);
    const res = await GET(get(`contact_id=${contato}`));
    expect(res.status).toBe(404);
    expect(mocks.ficha).not.toHaveBeenCalled();
  });

  it("contato fora do alcance da sessão: recusa sem ler a Agendei", async () => {
    mocks.visivel.mockReturnValue(false);
    const res = await GET(get(`contact_id=${contato}`));
    expect(res.status).toBeGreaterThanOrEqual(403);
    expect(mocks.ficha).not.toHaveBeenCalled();
  });

  it("contact_id que não é uuid: 4xx, sem leitura", async () => {
    const res = await GET(get("contact_id=nao-e-uuid"));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(mocks.ficha).not.toHaveBeenCalled();
  });

  it("devolve a ficha e passa organização e papel da SESSÃO, nunca da query", async () => {
    const res = await GET(
      get(`contact_id=${contato}&organization_id=outra`, { "X-EasyDental-Connection": conexao }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual(FICHA);
    expect(mocks.ficha).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: org,
        role: "agent",
        expectedConnectionId: conexao,
      }),
      contato,
    );
  });

  it("erro de domínio vira a resposta dele, sem vazar texto remoto", async () => {
    mocks.ficha.mockRejectedValue(
      new EasyDentalDomainError("easydental_not_configured", 422, "Configure a EasyDental antes."),
    );
    const res = await GET(get(`contact_id=${contato}`));
    expect(res.status).toBe(422);
  });
});
