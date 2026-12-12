// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  agendei: vi.fn(),
  personal: vi.fn(),
  encrypt: vi.fn(),
  decrypt: vi.fn(),
  ligado: vi.fn(async () => true),
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.ligado }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: mocks.encrypt,
  decryptWebhookSecret: mocks.decrypt,
}));
vi.mock("./transport", () => ({ requestAgendei: mocks.agendei }));
vi.mock("./personaleasy/transport", () => ({ requestPersonalEasy: mocks.personal }));

import {
  disconnectEasyDental,
  getEasyDentalConfig,
  loadEasyDentalConnection,
  saveEasyDentalConfig,
} from "./store";

const org = "11111111-1111-4111-8111-111111111111";
const outraOrg = "99999999-9999-4999-8999-999999999999";
const actor = "22222222-2222-4222-8222-222222222222";
const conexao = "33333333-3333-4333-8333-333333333333";
const bearer = "token-ficticio-abcd1234";
const parceiro = "parceiro-ficticio-9876";
const row = {
  id: conexao,
  active: false,
  ambiente: "tst",
  token_last4: "1234",
  parceiro_last4: "9876",
  personaleasy_last4: null,
  validated_at: "2026-12-01T12:00:00Z",
  personaleasy_validated_at: null,
  timezone: "America/Sao_Paulo",
  last_sync_at: null,
  last_error: null,
};

type Tabela = "easydental_connections" | "easydental_credentials" | "user_organizations";
let respostas: Record<Tabela, { data: unknown; error: unknown }>;
let consultas: Array<{ table: string; metodos: Array<[string, unknown[]]> }>;

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.EASYDENTAL_API_ORIGIN_LOCAL;
  mocks.ligado.mockResolvedValue(true);
  respostas = {
    easydental_connections: { data: row, error: null },
    easydental_credentials: {
      data: [{ provedor: "agendei", ciphertext: "\\xcifra" }],
      error: null,
    },
    user_organizations: { data: { role: "admin" }, error: null },
  };
  consultas = [];
  mocks.from.mockImplementation((table: string) => {
    const entrada = { table, metodos: [] as Array<[string, unknown[]]> };
    consultas.push(entrada);
    const q: Record<string, unknown> = {};
    for (const metodo of ["select", "eq", "is", "not", "order", "limit"])
      q[metodo] = (...args: unknown[]) => {
        entrada.metodos.push([metodo, args]);
        return q;
      };
    q.maybeSingle = () => Promise.resolve(respostas[table as Tabela]);
    // A leitura das credenciais termina no `eq`, sem `maybeSingle`.
    q.then = (resolve: (v: unknown) => unknown) => resolve(respostas[table as Tabela]);
    return q;
  });
  mocks.rpc.mockResolvedValue({ data: row, error: null });
  mocks.agendei.mockResolvedValue({ success: true, total: 2, data: [{}, {}] });
  mocks.personal.mockResolvedValue({});
  mocks.encrypt.mockResolvedValue("\\xcifra");
  mocks.decrypt.mockResolvedValue(JSON.stringify({ bearer, parceiro }));
});

describe("getEasyDentalConfig", () => {
  it("com o módulo desligado não consulta nada e devolve 'não configurado'", async () => {
    mocks.ligado.mockResolvedValue(false);
    expect(await getEasyDentalConfig(org)).toMatchObject({ configured: false, active: false });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("filtra pela organização da sessão e marca o ambiente de testes", async () => {
    const config = await getEasyDentalConfig(org);
    expect(config).toMatchObject({ configured: true, em_testes: true, ambiente: "tst" });
    const leitura = consultas.find((c) => c.table === "easydental_connections");
    expect(leitura?.metodos).toContainEqual(["eq", ["organization_id", org]]);
  });

  it("nunca devolve o texto do erro remoto na configuração", async () => {
    respostas.easydental_connections = {
      data: { ...row, last_error: "paciente Fulano de Tal CPF 000" },
      error: null,
    };
    const config = await getEasyDentalConfig(org);
    expect(config.last_error).not.toContain("Fulano");
    expect(config.last_error).toBeTruthy();
  });

  it("tabela ainda não provisionada vale como não configurado", async () => {
    respostas.easydental_connections = { data: null, error: { code: "42P01" } };
    expect(await getEasyDentalConfig(org)).toMatchObject({ configured: false });
  });

  it("outro erro de banco não vaza o texto e sobe", async () => {
    respostas.easydental_connections = { data: null, error: { code: "XX000", message: "segredo" } };
    await expect(getEasyDentalConfig(org)).rejects.toMatchObject({
      code: "easydental_configuration",
    });
  });
});

describe("saveEasyDentalConfig", () => {
  const credencial = { ambiente: "tst" as const, bearer, parceiro };

  it("só administrador da organização configura", async () => {
    respostas.user_organizations = { data: { role: "agent" }, error: null };
    await expect(saveEasyDentalConfig(org, actor, credencial)).rejects.toMatchObject({
      code: "easydental_configuration",
    });
    expect(mocks.agendei).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("confere o papel do ator na organização informada", async () => {
    await saveEasyDentalConfig(org, actor, credencial);
    const papel = consultas.find((c) => c.table === "user_organizations");
    expect(papel?.metodos).toContainEqual(["eq", ["organization_id", org]]);
    expect(papel?.metodos).toContainEqual(["eq", ["user_id", actor]]);
  });

  it("valida na Agendei, cifra o par e grava por RPC com a organização da sessão", async () => {
    await saveEasyDentalConfig(org, actor, { ...credencial, active: true });
    expect(mocks.agendei).toHaveBeenCalledTimes(1);
    const [, cifrado] = mocks.encrypt.mock.calls[0] ?? [];
    expect(JSON.parse(cifrado)).toEqual({ bearer, parceiro });
    const args = mocks.rpc.mock.calls[0] ?? [];
    expect(args[0]).toBe("fn_easydental_save_config");
    expect(args[1]).toMatchObject({ p_org: org, p_actor: actor, p_ciphertext: "\\xcifra" });
    expect(args[1].p_input).toMatchObject({
      ambiente: "tst",
      token_last4: "1234",
      parceiro_last4: "9876",
    });
    // Credencial nova nunca nasce ativa, mesmo que o pedido diga o contrário.
    expect(args[1].p_input).not.toHaveProperty("active");
    // Nenhum texto em claro da credencial vai ao banco.
    expect(JSON.stringify(args[1])).not.toContain(bearer);
  });

  it("recusa troca parcial da credencial (token sem parceiro)", async () => {
    await expect(
      saveEasyDentalConfig(org, actor, { ambiente: "tst", bearer }),
    ).rejects.toMatchObject({ code: "easydental_configuration" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("produção é testada na Agendei antes de gravar, como os outros ambientes", async () => {
    await saveEasyDentalConfig(org, actor, { ...credencial, ambiente: "prod" });
    expect(mocks.agendei.mock.calls[0]?.[0]).toMatchObject({ ambiente: "prod" });
    expect(mocks.rpc.mock.calls[0]?.[1].p_input).toMatchObject({ ambiente: "prod" });
  });

  it("credencial recusada pela Agendei não grava nada", async () => {
    mocks.agendei.mockRejectedValue(new Error("401"));
    await expect(saveEasyDentalConfig(org, actor, credencial)).rejects.toMatchObject({
      code: "easydental_configuration",
    });
    expect(mocks.encrypt).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("sem chave de criptografia no servidor, não grava", async () => {
    mocks.encrypt.mockResolvedValue(null);
    await expect(saveEasyDentalConfig(org, actor, credencial)).rejects.toMatchObject({
      code: "easydental_configuration",
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("PersonalEasy exige chave e ID do cliente juntos", async () => {
    await expect(
      saveEasyDentalConfig(org, actor, { personaleasy_api_key: "chave-ficticia" }),
    ).rejects.toMatchObject({ code: "easydental_configuration" });
    expect(mocks.personal).not.toHaveBeenCalled();
  });

  it("PersonalEasy: valida, cifra à parte e guarda só os últimos 4", async () => {
    await saveEasyDentalConfig(org, actor, {
      personaleasy_api_key: "chave-ficticia-wxyz",
      personaleasy_client_id: "cliente-ficticio",
    });
    expect(mocks.personal).toHaveBeenCalledTimes(1);
    const args = (mocks.rpc.mock.calls[0] ?? [])[1];
    expect(args.p_ciphertext).toBeNull();
    expect(args.p_pe_ciphertext).toBe("\\xcifra");
    expect(args.p_input.personaleasy_last4).toBe("wxyz");
  });

  it("ativar sem credencial validada é recusado", async () => {
    respostas.easydental_connections = { data: { ...row, validated_at: null }, error: null };
    await expect(saveEasyDentalConfig(org, actor, { active: true })).rejects.toMatchObject({
      code: "easydental_configuration",
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("campo desconhecido no corpo é recusado (organization_id não entra)", async () => {
    await expect(
      saveEasyDentalConfig(org, actor, { organization_id: outraOrg } as never),
    ).rejects.toMatchObject({ code: "easydental_configuration" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("falha do RPC vira erro local, sem texto do banco", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "tabela interna" } });
    const erro = await saveEasyDentalConfig(org, actor, credencial).catch((e: Error) => e);
    expect(erro).toMatchObject({ code: "easydental_configuration" });
    expect((erro as Error).message).not.toContain("tabela interna");
  });
});

describe("loadEasyDentalConnection", () => {
  it("com o módulo desligado não abre credencial", async () => {
    mocks.ligado.mockResolvedValue(false);
    expect(await loadEasyDentalConnection(org)).toBeNull();
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });

  it("abre a credencial só da organização e da conexão pedidas", async () => {
    const conn = await loadEasyDentalConnection(org);
    expect(conn?.agendei).toEqual({ bearer, parceiro, ambiente: "tst" });
    expect(conn?.personaleasy).toBeNull();
    const cred = consultas.find((c) => c.table === "easydental_credentials");
    expect(cred?.metodos).toContainEqual(["eq", ["organization_id", org]]);
    expect(cred?.metodos).toContainEqual(["eq", ["connection_id", conexao]]);
  });

  it("devolve a credencial do PersonalEasy quando existe", async () => {
    respostas.easydental_credentials = {
      data: [
        { provedor: "agendei", ciphertext: "\\xa" },
        { provedor: "personaleasy", ciphertext: "\\xb" },
      ],
      error: null,
    };
    mocks.decrypt.mockImplementation(async (_a: unknown, c: string) =>
      JSON.stringify(c === "\\xa" ? { bearer, parceiro } : { apiKey: "k", clientId: "c" }),
    );
    expect((await loadEasyDentalConnection(org))?.personaleasy).toEqual({
      apiKey: "k",
      clientId: "c",
    });
  });

  it("chave de criptografia errada não devolve credencial", async () => {
    mocks.decrypt.mockResolvedValue(null);
    await expect(loadEasyDentalConnection(org)).rejects.toMatchObject({
      code: "easydental_configuration",
    });
  });

  it("conteúdo cifrado com formato inesperado não vira credencial", async () => {
    mocks.decrypt.mockResolvedValue(JSON.stringify({ bearer: 1 }));
    await expect(loadEasyDentalConnection(org)).rejects.toMatchObject({
      code: "easydental_configuration",
    });
  });

  it("sem conexão validada não há credencial a abrir", async () => {
    respostas.easydental_connections = { data: { ...row, validated_at: null }, error: null };
    expect(await loadEasyDentalConnection(org)).toBeNull();
  });
});

describe("disconnectEasyDental", () => {
  it("desconecta pela organização informada", async () => {
    await disconnectEasyDental(org);
    expect(mocks.rpc).toHaveBeenCalledWith("fn_easydental_disconnect", { p_org: org });
  });

  it("falha do RPC vira erro local", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "x" } });
    await expect(disconnectEasyDental(org)).rejects.toMatchObject({
      code: "easydental_configuration",
    });
  });
});
