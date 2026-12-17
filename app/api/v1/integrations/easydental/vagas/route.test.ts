// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  support: vi.fn(async () => null as Response | null),
  ligado: vi.fn(async () => true),
  visivel: vi.fn(() => true),
  profissionais: vi.fn(),
  consultar: vi.fn(),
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
vi.mock("@/lib/easydental/vagas", () => ({
  profissionaisParaVagas: mocks.profissionais,
  consultarVagas: mocks.consultar,
}));

import { GET, POST } from "./route";
import { EasyDentalDomainError } from "@/lib/easydental/errors";

const org = "11111111-1111-4111-8111-111111111111";
const user = "22222222-2222-4222-8222-222222222222";
const conexao = "33333333-3333-4333-8333-333333333333";
const contato = "44444444-4444-4444-8444-444444444444";
const sessao = { ok: true, org: { orgId: org, role: "agent" }, user: { id: user } };
const negado = { ok: false, response: new Response("proibido", { status: 403 }) };

const get = (consulta: string, cabecalhos: Record<string, string> = {}) =>
  new Request(`http://localhost/api/v1/integrations/easydental/vagas?${consulta}`, {
    headers: cabecalhos,
  });
const post = (corpo: unknown, cabecalhos: Record<string, string> = {}) =>
  new Request("http://localhost/api/v1/integrations/easydental/vagas", {
    method: "POST",
    headers: { "content-type": "application/json", ...cabecalhos },
    body: JSON.stringify(corpo),
  });
const corpo = { contact_id: contato, id_paciente: 7, id_integracao: "int-1" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(sessao);
  mocks.support.mockResolvedValue(null);
  mocks.ligado.mockResolvedValue(true);
  mocks.visivel.mockReturnValue(true as never);
  mocks.profissionais.mockResolvedValue([
    { id_integracao: "int-1", nomes: ["Dra. Ana"], unidades: ["Centro"] },
  ]);
  mocks.consultar.mockResolvedValue({
    id_integracao: "int-1",
    datas: ["2026-12-18"],
    dia: null,
    horarios: [],
  });
});

describe("GET /vagas", () => {
  it("lista os profissionais, na organização da sessão", async () => {
    const r = await GET(get(`contact_id=${contato}`, { "X-EasyDental-Connection": conexao }));
    expect(r.status).toBe(200);
    expect((await r.json()).data.profissionais).toHaveLength(1);
    expect(mocks.profissionais.mock.calls[0]?.[0]).toMatchObject({
      organizationId: org,
      userId: user,
      role: "agent",
      expectedConnectionId: conexao,
    });
    expect(mocks.profissionais.mock.calls[0]?.[1]).toBe(contato);
  });
  it("sem papel de atendente, módulo desligado ou contato de fora: não chega ao domínio", async () => {
    mocks.requireRole.mockResolvedValueOnce(negado);
    expect((await GET(get(`contact_id=${contato}`))).status).toBe(403);
    mocks.ligado.mockResolvedValueOnce(false);
    expect((await GET(get(`contact_id=${contato}`))).status).toBe(404);
    mocks.visivel.mockReturnValue(false as never);
    expect((await GET(get(`contact_id=${contato}`))).status).toBe(403);
    expect(mocks.profissionais).not.toHaveBeenCalled();
  });
  it("exige o contato (uuid): 422", async () => {
    expect((await GET(get("contact_id=x"))).status).toBe(422);
    expect(mocks.profissionais).not.toHaveBeenCalled();
  });
});

describe("POST /vagas", () => {
  it("suporte temporário só leitura: não abre reserva na Agendei", async () => {
    mocks.support.mockResolvedValueOnce(new Response("suporte", { status: 403 }));
    const r = await POST(post(corpo));
    expect(r.status).toBe(403);
    expect(mocks.consultar).not.toHaveBeenCalled();
  });
  it("a organização vem da sessão, nunca do corpo; a conexão da tela vai junto", async () => {
    const r = await POST(
      post({ ...corpo, dia: "2026-12-21" }, { "X-EasyDental-Connection": conexao }),
    );
    expect(r.status).toBe(200);
    expect(mocks.consultar.mock.calls[0]?.[0]).toMatchObject({
      organizationId: org,
      userId: user,
      role: "agent",
      expectedConnectionId: conexao,
    });
    expect(mocks.consultar.mock.calls[0]?.[1]).toEqual({ ...corpo, dia: "2026-12-21" });
  });
  it("corpo com campo desconhecido, dia ou id inválidos: 422, sem domínio", async () => {
    for (const invalido of [
      { ...corpo, organization_id: org },
      { ...corpo, dia: "amanhã" },
      { ...corpo, id_paciente: -1 },
      { ...corpo, id_integracao: "../etc" },
      { contact_id: contato },
    ])
      expect((await POST(post(invalido))).status).toBe(422);
    expect(mocks.consultar).not.toHaveBeenCalled();
  });
  it("papel insuficiente, módulo desligado e contato de fora: não abre reserva", async () => {
    mocks.requireRole.mockResolvedValueOnce(negado);
    expect((await POST(post(corpo))).status).toBe(403);
    mocks.ligado.mockResolvedValueOnce(false);
    expect((await POST(post(corpo))).status).toBe(404);
    mocks.visivel.mockReturnValue(false as never);
    expect((await POST(post(corpo))).status).toBe(403);
    expect(mocks.consultar).not.toHaveBeenCalled();
  });
  it("recusa do domínio chega com código e mensagem LOCAIS", async () => {
    mocks.consultar.mockRejectedValueOnce(
      new EasyDentalDomainError("easydental_contact_phone", 422, "Cadastre um telefone válido."),
    );
    const r = await POST(post(corpo));
    expect(r.status).toBe(422);
    expect((await r.json()).error.code).toBe("easydental_contact_phone");
  });
  it("erro inesperado não vaza detalhe", async () => {
    mocks.consultar.mockRejectedValueOnce(new Error("senha do banco: hunter2"));
    const r = await POST(post(corpo));
    expect(r.status).toBe(503);
    expect(JSON.stringify(await r.json())).not.toContain("hunter2");
  });
});
