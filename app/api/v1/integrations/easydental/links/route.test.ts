// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  support: vi.fn(async () => null as Response | null),
  ligado: vi.fn(async () => true),
  visivel: vi.fn(() => true),
  config: vi.fn(),
  consultas: vi.fn(),
  vincular: vi.fn(),
  desvincular: vi.fn(),
  buscar: vi.fn(),
  links: vi.fn(),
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
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const c: any = {
        select: () => c,
        eq: () => c,
        limit: () => c,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        then: (ok: any, ko: any) => mocks.links().then(ok, ko),
      };
      return c;
    },
  }),
}));
vi.mock("@/lib/easydental/store", () => ({ getEasyDentalConfig: mocks.config }));
vi.mock("@/lib/easydental/agenda", () => ({ consultasDoContato: mocks.consultas }));
vi.mock("@/lib/easydental/pacientes", () => ({
  vincularPaciente: mocks.vincular,
  desvincularPaciente: mocks.desvincular,
  buscarPacientesDoContato: mocks.buscar,
}));

import { DELETE, GET, POST } from "./route";
import { GET as BUSCAR } from "../pacientes/route";
import { EasyDentalDomainError } from "@/lib/easydental/errors";

const org = "11111111-1111-4111-8111-111111111111";
const user = "22222222-2222-4222-8222-222222222222";
const conexao = "33333333-3333-4333-8333-333333333333";
const contato = "44444444-4444-4444-8444-444444444444";
const sessao = { ok: true, org: { orgId: org, role: "agent" }, user: { id: user } };
const negado = { ok: false, response: new Response("proibido", { status: 403 }) };

const get = (url: string, cabecalhos: Record<string, string> = {}) =>
  new Request(`http://localhost/api/v1/integrations/easydental/${url}`, { headers: cabecalhos });
const apagar = (consulta: string, cabecalhos: Record<string, string> = {}) =>
  new Request(`http://localhost/api/v1/integrations/easydental/links?${consulta}`, {
    method: "DELETE",
    headers: cabecalhos,
  });
const post = (corpo: unknown, cabecalhos: Record<string, string> = {}) =>
  new Request("http://localhost/api/v1/integrations/easydental/links", {
    method: "POST",
    headers: { "content-type": "application/json", ...cabecalhos },
    body: JSON.stringify(corpo),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(sessao);
  mocks.support.mockResolvedValue(null);
  mocks.ligado.mockResolvedValue(true);
  mocks.visivel.mockReturnValue(true as never);
  mocks.config.mockResolvedValue({ connection_id: conexao, last_sync_at: "2026-12-16T12:00:00Z" });
  mocks.consultas.mockResolvedValue({ proximas: [], historico: [], pacientes: [7] });
  mocks.links.mockResolvedValue({ data: [{ id_paciente: 7, lead_id: null }], error: null });
  mocks.vincular.mockResolvedValue({ linked: true, agenda_pendente: false });
  mocks.desvincular.mockResolvedValue({ unlinked: true, id_paciente: 7 });
  mocks.buscar.mockResolvedValue([]);
});

describe("GET /links", () => {
  it("sem papel de atendente: devolve o que o guarda decidiu", async () => {
    mocks.requireRole.mockResolvedValueOnce(negado);
    const r = await GET(get(`links?contact_id=${contato}`));
    expect(r.status).toBe(403);
    expect(mocks.consultas).not.toHaveBeenCalled();
  });
  it("módulo desligado: a rota não existe (404)", async () => {
    mocks.ligado.mockResolvedValueOnce(false);
    const r = await GET(get(`links?contact_id=${contato}`));
    expect(r.status).toBe(404);
  });
  it("contato fora do alcance da sessão: 403, sem ler vínculo nem consulta", async () => {
    mocks.visivel.mockReturnValue(false as never);
    const r = await GET(get(`links?contact_id=${contato}`, { "X-EasyDental-Connection": conexao }));
    expect(r.status).toBe(403);
    expect(mocks.consultas).not.toHaveBeenCalled();
  });
  it("exige o contato (uuid) na consulta", async () => {
    const r = await GET(get("links", { "X-EasyDental-Connection": conexao }));
    expect(r.status).toBe(422);
  });
  it("a conexão da tela precisa ser a atual (409)", async () => {
    const r = await GET(
      get(`links?contact_id=${contato}`, {
        "X-EasyDental-Connection": "99999999-9999-4999-8999-999999999999",
      }),
    );
    expect(r.status).toBe(409);
  });
  it("devolve vínculos e consultas do contato", async () => {
    const r = await GET(get(`links?contact_id=${contato}`, { "X-EasyDental-Connection": conexao }));
    expect(r.status).toBe(200);
    const corpo = await r.json();
    expect(corpo.data).toMatchObject({
      links: [{ id_paciente: 7, lead_id: null }],
      proximas: [],
      historico: [],
      sincronizado_em: "2026-12-16T12:00:00Z",
    });
    expect(mocks.consultas.mock.calls[0]?.slice(1, 4)).toEqual([org, conexao, contato]);
  });
  it("sem conexão configurada: lista vazia, sem erro", async () => {
    mocks.config.mockResolvedValueOnce({ connection_id: null, last_sync_at: null });
    const r = await GET(get(`links?contact_id=${contato}`));
    expect(r.status).toBe(200);
    expect((await r.json()).data.links).toEqual([]);
  });
});

describe("POST /links", () => {
  it("suporte temporário só leitura: não chega ao domínio", async () => {
    mocks.support.mockResolvedValueOnce(new Response("suporte", { status: 403 }));
    const r = await POST(post({ id_paciente: 7, contact_id: contato }));
    expect(r.status).toBe(403);
    expect(mocks.vincular).not.toHaveBeenCalled();
  });
  it("corpo com campo desconhecido é recusado (strict)", async () => {
    const r = await POST(post({ id_paciente: 7, contact_id: contato, organization_id: org }));
    expect(r.status).toBe(422);
    expect(mocks.vincular).not.toHaveBeenCalled();
  });
  it("a organização vem da sessão, nunca do corpo", async () => {
    const r = await POST(
      post({ id_paciente: 7, contact_id: contato }, { "X-EasyDental-Connection": conexao }),
    );
    expect(r.status).toBe(200);
    expect(mocks.vincular.mock.calls[0]?.[0]).toMatchObject({
      organizationId: org,
      userId: user,
      role: "agent",
      expectedConnectionId: conexao,
    });
  });
  it("contato fora do alcance: 403 antes do domínio", async () => {
    mocks.visivel.mockReturnValue(false as never);
    const r = await POST(post({ id_paciente: 7, contact_id: contato }));
    expect(r.status).toBe(403);
    expect(mocks.vincular).not.toHaveBeenCalled();
  });
  it("recusa do domínio chega com o código e a mensagem LOCAIS", async () => {
    mocks.vincular.mockRejectedValueOnce(
      new EasyDentalDomainError(
        "easydental_patient_already_linked",
        409,
        "Esse paciente já pertence a outro contato.",
      ),
    );
    const r = await POST(post({ id_paciente: 7, contact_id: contato }));
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("easydental_patient_already_linked");
  });
  it("erro inesperado não vaza detalhe", async () => {
    mocks.vincular.mockRejectedValueOnce(new Error("senha do banco: hunter2"));
    const r = await POST(post({ id_paciente: 7, contact_id: contato }));
    expect(r.status).toBe(503);
    expect(JSON.stringify(await r.json())).not.toContain("hunter2");
  });
});

describe("DELETE /links", () => {
  const consulta = `contact_id=${contato}&id_paciente=7`;
  it("suporte temporário só leitura: não chega ao domínio", async () => {
    mocks.support.mockResolvedValueOnce(new Response("suporte", { status: 403 }));
    const r = await DELETE(apagar(consulta));
    expect(r.status).toBe(403);
    expect(mocks.desvincular).not.toHaveBeenCalled();
  });
  it("sem papel de atendente ou módulo desligado: não chega ao domínio", async () => {
    mocks.requireRole.mockResolvedValueOnce(negado);
    expect((await DELETE(apagar(consulta))).status).toBe(403);
    mocks.ligado.mockResolvedValueOnce(false);
    expect((await DELETE(apagar(consulta))).status).toBe(404);
    expect(mocks.desvincular).not.toHaveBeenCalled();
  });
  it("a organização vem da sessão e a conexão da tela vai junto", async () => {
    const r = await DELETE(apagar(consulta, { "X-EasyDental-Connection": conexao }));
    expect(r.status).toBe(200);
    expect((await r.json()).data).toEqual({ unlinked: true, id_paciente: 7 });
    expect(mocks.desvincular.mock.calls[0]?.[0]).toMatchObject({
      organizationId: org,
      userId: user,
      role: "agent",
      expectedConnectionId: conexao,
    });
    expect(mocks.desvincular.mock.calls[0]?.[1]).toEqual({ id_paciente: 7, contact_id: contato });
  });
  it("paciente ou contato inválido: 422, sem domínio", async () => {
    expect((await DELETE(apagar(`contact_id=${contato}`))).status).toBe(422);
    expect((await DELETE(apagar(`contact_id=${contato}&id_paciente=-1`))).status).toBe(422);
    expect((await DELETE(apagar("contact_id=x&id_paciente=7"))).status).toBe(422);
    expect(mocks.desvincular).not.toHaveBeenCalled();
  });
  it("contato fora do alcance: 403 antes do domínio", async () => {
    mocks.visivel.mockReturnValue(false as never);
    expect((await DELETE(apagar(consulta))).status).toBe(403);
    expect(mocks.desvincular).not.toHaveBeenCalled();
  });
});

describe("GET /pacientes", () => {
  it("devolve os candidatos mascarados, na sessão da organização certa", async () => {
    mocks.buscar.mockResolvedValueOnce([{ id_paciente: 7, cpf_mascarado: "***.***.*89-01" }]);
    const r = await BUSCAR(
      get(`pacientes?contact_id=${contato}`, { "X-EasyDental-Connection": conexao }),
    );
    expect(r.status).toBe(200);
    expect((await r.json()).data.candidatos).toHaveLength(1);
    expect(mocks.buscar.mock.calls[0]?.[0]).toMatchObject({
      organizationId: org,
      expectedConnectionId: conexao,
    });
  });
  it("módulo desligado: 404; contato fora do alcance: 403", async () => {
    mocks.ligado.mockResolvedValueOnce(false);
    expect((await BUSCAR(get(`pacientes?contact_id=${contato}`))).status).toBe(404);
    mocks.visivel.mockReturnValue(false as never);
    expect((await BUSCAR(get(`pacientes?contact_id=${contato}`))).status).toBe(403);
    expect(mocks.buscar).not.toHaveBeenCalled();
  });
});
