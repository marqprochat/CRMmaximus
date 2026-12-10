// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  support: vi.fn(async () => null as Response | null),
  ligado: vi.fn(async () => true),
  audit: vi.fn(async (_entrada: unknown) => undefined),
  get: vi.fn(),
  save: vi.fn(),
  disconnect: vi.fn(),
  load: vi.fn(),
  testarAgendei: vi.fn(),
  testarPersonalEasy: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.support }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.ligado }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/easydental/store", () => ({
  getEasyDentalConfig: mocks.get,
  saveEasyDentalConfig: mocks.save,
  disconnectEasyDental: mocks.disconnect,
  loadEasyDentalConnection: mocks.load,
  testarAgendei: mocks.testarAgendei,
  testarPersonalEasy: mocks.testarPersonalEasy,
}));

import { DELETE, GET, PUT } from "./route";
import { POST as TESTAR } from "./test/route";
import { EasyDentalDomainError } from "@/lib/easydental/errors";

const org = "11111111-1111-4111-8111-111111111111";
const outraOrg = "99999999-9999-4999-8999-999999999999";
const user = "22222222-2222-4222-8222-222222222222";
const conexao = "33333333-3333-4333-8333-333333333333";
const sessao = { ok: true, org: { orgId: org }, user: { id: user } };
const negado = { ok: false, response: new Response("proibido", { status: 403 }) };
const config = { configured: true, active: false, connection_id: conexao, ambiente: "tst" };

const pedido = (metodo: string, corpo?: unknown, cabecalhos: Record<string, string> = {}) =>
  new Request("http://localhost/api/v1/integrations/easydental", {
    method: metodo,
    headers: { "content-type": "application/json", ...cabecalhos },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(sessao);
  mocks.support.mockResolvedValue(null);
  mocks.ligado.mockResolvedValue(true);
  mocks.get.mockResolvedValue(config);
  mocks.save.mockResolvedValue(config);
  mocks.disconnect.mockResolvedValue(undefined);
  mocks.load.mockResolvedValue(null);
  mocks.testarAgendei.mockResolvedValue({ prestadores: 3 });
  mocks.testarPersonalEasy.mockResolvedValue(undefined);
});

describe("módulo desligado", () => {
  beforeEach(() => mocks.ligado.mockResolvedValue(false));
  it.each([
    ["GET", () => GET()],
    ["PUT", () => PUT(pedido("PUT", { active: true }))],
    ["DELETE", () => DELETE(pedido("DELETE"))],
    ["POST /test", () => TESTAR(pedido("POST", {}))],
  ])("%s responde 404 e não toca em nada", async (_nome, chamar) => {
    const res = await chamar();
    expect(res.status).toBe(404);
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.disconnect).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe("papéis", () => {
  it("GET exige agent, PUT/DELETE/test exigem admin", async () => {
    await GET();
    await PUT(pedido("PUT", { active: false }));
    await DELETE(pedido("DELETE"));
    await TESTAR(pedido("POST", {}));
    const papeis = mocks.requireRole.mock.calls.map((c) => c[0]);
    expect(papeis).toEqual(["agent", "admin", "admin", "admin"]);
  });
  it("sem o papel, a resposta é a da autorização e nada acontece", async () => {
    mocks.requireRole.mockResolvedValue(negado);
    expect((await PUT(pedido("PUT", { active: true }))).status).toBe(403);
    expect((await DELETE(pedido("DELETE"))).status).toBe(403);
    expect((await TESTAR(pedido("POST", {}))).status).toBe(403);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.disconnect).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it("suporte temporário sem escrita é barrado ANTES de qualquer efeito", async () => {
    mocks.support.mockResolvedValue(new Response("suporte", { status: 403 }));
    expect((await PUT(pedido("PUT", { active: true }))).status).toBe(403);
    expect((await DELETE(pedido("DELETE"))).status).toBe(403);
    expect((await TESTAR(pedido("POST", {}))).status).toBe(403);
    expect(mocks.requireRole).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.disconnect).not.toHaveBeenCalled();
  });
});

describe("isolamento", () => {
  it("a organização vem da sessão, nunca do corpo", async () => {
    await PUT(pedido("PUT", { active: false }, { "X-EasyDental-Connection": conexao }));
    expect(mocks.save).toHaveBeenCalledWith(org, user, { active: false });
    const res = await PUT(
      pedido("PUT", { organization_id: outraOrg }, { "X-EasyDental-Connection": conexao }),
    );
    expect(res.status).toBe(422);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it("desconectar usa a organização da sessão", async () => {
    await DELETE(pedido("DELETE", undefined, { "X-EasyDental-Connection": conexao }));
    expect(mocks.disconnect).toHaveBeenCalledWith(org);
  });
});

describe("conexão que a tela viu", () => {
  it("alterar sem informar a conexão é recusado (409)", async () => {
    const res = await PUT(pedido("PUT", { active: true }));
    expect(res.status).toBe(409);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("conexão de outro momento é recusada (409)", async () => {
    const res = await PUT(pedido("PUT", { active: true }, { "X-EasyDental-Connection": outraOrg }));
    expect(res.status).toBe(409);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("trocar a credencial cria conexão nova e dispensa o cabeçalho", async () => {
    const res = await PUT(
      pedido("PUT", { ambiente: "tst", bearer: "token-ficticio", parceiro: "parceiro-ficticio" }),
    );
    expect(res.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it("desconectar sem a conexão é recusado (409)", async () => {
    expect((await DELETE(pedido("DELETE"))).status).toBe(409);
    expect(mocks.disconnect).not.toHaveBeenCalled();
  });
});

describe("auditoria", () => {
  it("salvar audita sem credencial no metadata", async () => {
    mocks.save.mockResolvedValue({ ...config, active: true });
    await PUT(
      pedido("PUT", {
        ambiente: "tst",
        bearer: "token-ficticio-secreto",
        parceiro: "parceiro-ficticio",
      }),
    );
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    const entrada = (mocks.audit.mock.calls[0] ?? [])[0] as Record<string, unknown>;
    expect(entrada).toMatchObject({
      action: "easydental.configured",
      organizationId: org,
      actorUserId: user,
    });
    expect(JSON.stringify(entrada)).not.toContain("token-ficticio-secreto");
  });
  it("desconectar audita; falha não audita", async () => {
    await DELETE(pedido("DELETE", undefined, { "X-EasyDental-Connection": conexao }));
    expect((mocks.audit.mock.calls[0] ?? [])[0]).toMatchObject({
      action: "easydental.disconnected",
    });
    mocks.audit.mockClear();
    mocks.disconnect.mockRejectedValue(
      new EasyDentalDomainError("easydental_configuration", 422, "x"),
    );
    const res = await DELETE(pedido("DELETE", undefined, { "X-EasyDental-Connection": conexao }));
    expect(res.status).toBe(422);
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe("falhas", () => {
  it("erro inesperado vira 503 genérico, sem refletir o texto interno", async () => {
    mocks.get.mockRejectedValue(new Error("senha do banco: abc123"));
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("abc123");
  });
  it("corpo que não é JSON vira 422", async () => {
    const req = new Request("http://localhost/x", { method: "PUT", body: "{nao-json" });
    expect((await PUT(req)).status).toBe(422);
  });
});

describe("POST /test", () => {
  it("testa o que foi digitado sem gravar", async () => {
    const res = await TESTAR(
      pedido("POST", { ambiente: "tst", bearer: "token-ficticio", parceiro: "parceiro-ficticio" }),
    );
    expect(res.status).toBe(200);
    expect(mocks.testarAgendei).toHaveBeenCalledWith({
      bearer: "token-ficticio",
      parceiro: "parceiro-ficticio",
      ambiente: "tst",
    });
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it("sem nada digitado usa a credencial salva da organização da sessão", async () => {
    mocks.load.mockResolvedValue({
      agendei: { bearer: "b", parceiro: "p", ambiente: "hom" },
      personaleasy: null,
    });
    const res = await TESTAR(pedido("POST", {}));
    expect(res.status).toBe(200);
    expect(mocks.load).toHaveBeenCalledWith(org);
    expect(mocks.testarAgendei).toHaveBeenCalledWith({
      bearer: "b",
      parceiro: "p",
      ambiente: "hom",
    });
  });
  it("sem credencial digitada nem salva responde 422", async () => {
    const res = await TESTAR(pedido("POST", {}));
    expect(res.status).toBe(422);
    expect(mocks.testarAgendei).not.toHaveBeenCalled();
  });
  it("credencial digitada pela metade não cai na salva", async () => {
    mocks.load.mockResolvedValue({
      agendei: { bearer: "b", parceiro: "p", ambiente: "hom" },
      personaleasy: null,
    });
    const res = await TESTAR(pedido("POST", { bearer: "token-ficticio" }));
    expect(res.status).toBe(422);
    expect(mocks.testarAgendei).not.toHaveBeenCalled();
  });
  it("PersonalEasy pela metade é recusado", async () => {
    const res = await TESTAR(
      pedido("POST", {
        ambiente: "tst",
        bearer: "token-ficticio",
        parceiro: "parceiro-ficticio",
        personaleasy_api_key: "chave-ficticia",
      }),
    );
    expect(res.status).toBe(422);
    expect(mocks.testarPersonalEasy).not.toHaveBeenCalled();
  });
});
