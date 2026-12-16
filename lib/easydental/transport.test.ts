import { describe, expect, it, vi } from "vitest";
import { baseDaAgendei, urlDoPersonalEasy, ambienteDisponivel } from "./ambientes";
import { EasyDentalError } from "./errors";
import { requestAgendei } from "./transport";
import { requestPersonalEasy } from "./personaleasy/transport";

const cred = {
  bearer: "token-ficticio-0001",
  parceiro: "parceiro-ficticio",
  ambiente: "tst" as const,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("ambientes", () => {
  it("fixa a origem por ambiente, produção inclusive, e recusa ambiente desconhecido", () => {
    expect(baseDaAgendei("tst", undefined)).toBe("https://tst.agendei.com.br/wsagendei");
    expect(baseDaAgendei("hom", undefined)).toBe("https://hom.agendei.com.br/wsagendei");
    expect(baseDaAgendei("prod", undefined)).toBe("https://dentalkids.agendei.com.br/wsagendei");
    expect(ambienteDisponivel("prod")).toBe(true);
    expect(baseDaAgendei("outro", undefined)).toBeNull();
    expect(ambienteDisponivel("outro")).toBe(false);
    expect(urlDoPersonalEasy(undefined)).toBe("https://prsrb.onrender.com/v1/rpc");
  });
  it("origem local só vale em loopback", () => {
    expect(baseDaAgendei("tst", "http://127.0.0.1:4010")).toBe("http://127.0.0.1:4010/wsagendei");
    expect(baseDaAgendei("tst", "https://evil.example.com")).toBe(
      "https://tst.agendei.com.br/wsagendei",
    );
  });
});

describe("requestAgendei", () => {
  it("lê com Bearer e injeta o parceiro no filtro, sem nunca usar a credencial na URL", async () => {
    const fetchImpl = vi.fn(async () =>
      json({ success: true, total: 1, data: [{ id_prestador: 1 }], errors: [] }),
    );
    const r = await requestAgendei(
      cred,
      "prestador",
      {},
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(r.data).toHaveLength(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url.startsWith("https://tst.agendei.com.br/wsagendei/")).toBe(true);
    expect(url).not.toContain(cred.bearer);
    expect(decodeURIComponent(url)).toContain("id_parceiro_integracao");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${cred.bearer}`);
  });
  it("success:false com HTTP 200 é recusa certa, não incerteza", async () => {
    const fetchImpl = vi.fn(async () =>
      json({
        success: false,
        total: 0,
        data: [],
        errors: [{ message: "dado do paciente Fulano" }],
      }),
    );
    const erro = await requestAgendei(
      cred,
      "prestador",
      {},
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    ).catch((e) => e);
    expect(erro).toBeInstanceOf(EasyDentalError);
    expect(erro.code).toBe("EASYDENTAL_REJECTED");
    expect(erro.uncertain).toBe(false);
    expect(erro.message).not.toContain("Fulano");
  });
  it("sem credencial completa não faz chamada", async () => {
    const fetchImpl = vi.fn();
    await expect(
      requestAgendei(
        { ...cred, bearer: "" },
        "prestador",
        {},
        { fetchImpl: fetchImpl as unknown as typeof fetch },
      ),
    ).rejects.toBeInstanceOf(EasyDentalError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("janela de 30 dias da agenda", () => {
  const listar = (dt_ini: string, dt_fin: string, fetchImpl: ReturnType<typeof vi.fn>) =>
    requestAgendei(
      cred,
      "reserva_listar",
      { id_integracao: "paciente-ficticio-1", dt_ini, dt_fin },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
  const vazio = () => vi.fn(async () => json({ success: true, total: 0, data: [], errors: [] }));

  it("aceita exatamente 30 dias", async () => {
    const fetchImpl = vazio();
    await listar("2026-12-01", "2026-12-31", fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("recusa 31 dias antes de qualquer chamada", async () => {
    const fetchImpl = vazio();
    await expect(listar("2026-12-01", "2027-01-01", fetchImpl)).rejects.toMatchObject({
      code: "EASYDENTAL_INVALID_INPUT",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("recusa intervalo invertido", async () => {
    const fetchImpl = vazio();
    await expect(listar("2026-12-10", "2026-12-01", fetchImpl)).rejects.toMatchObject({
      code: "EASYDENTAL_INVALID_INPUT",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("escrita com resultado incerto", () => {
  const reserva = {
    cd_token: "token-reserva-ficticio",
    dt_data: "2026-12-20",
    dt_hora_ini: "09:30",
    tx_fone_cel: "11999990000",
  };
  const escrever = (fetchImpl: ReturnType<typeof vi.fn>, timeoutMs?: number) =>
    requestAgendei(cred, "reserva_criar", reserva, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      ...(timeoutMs ? { timeoutMs } : {}),
    });

  it("o tempo esgotado numa escrita é incerto e a chamada não se repete", async () => {
    const fetchImpl = vi.fn(() => new Promise<Response>(() => {}));
    const erro = await escrever(fetchImpl, 30).catch((e: unknown) => e as EasyDentalError);
    expect(erro).toBeInstanceOf(EasyDentalError);
    expect(erro).toMatchObject({ code: "EASYDENTAL_TIMEOUT", uncertain: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("erro de rede numa escrita é incerto", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("rede caiu");
    });
    await expect(escrever(fetchImpl)).rejects.toMatchObject({ uncertain: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("5xx numa escrita é incerto; 4xx é recusa certa", async () => {
    await expect(escrever(vi.fn(async () => json({}, 503)))).rejects.toMatchObject({
      code: "EASYDENTAL_UNAVAILABLE",
      uncertain: true,
    });
    await expect(escrever(vi.fn(async () => json({}, 422)))).rejects.toMatchObject({
      uncertain: false,
    });
  });
  it("os mesmos defeitos numa LEITURA nunca são incertos", async () => {
    const leitura = vi.fn(async () => json({}, 503));
    await expect(
      requestAgendei(cred, "prestador", {}, { fetchImpl: leitura as unknown as typeof fetch }),
    ).rejects.toMatchObject({ uncertain: false });
  });
  it("redirecionamento não é seguido", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { location: "https://outro.example" } }),
    );
    await expect(escrever(fetchImpl)).rejects.toMatchObject({ code: "EASYDENTAL_REDIRECT" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("requestPersonalEasy", () => {
  const pe = { apiKey: "chave-ficticia-0001", clientId: "cliente-ficticio" };
  it("posta clientId/method/params com x-api-key", async () => {
    const fetchImpl = vi.fn(async () => json([{ unidade: "A" }]));
    await requestPersonalEasy(
      pe,
      "RPCGetUnidadeAtendimento",
      {},
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://prsrb.onrender.com/v1/rpc");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe(pe.apiKey);
    expect(JSON.parse(String(init.body))).toEqual({
      clientId: pe.clientId,
      method: "RPCGetUnidadeAtendimento",
      params: {},
    });
  });
  it("método fora da lista fechada não sai da máquina", async () => {
    const fetchImpl = vi.fn();
    await expect(
      requestPersonalEasy(
        pe,
        "RPCDeletePaciente" as never,
        {},
        { fetchImpl: fetchImpl as unknown as typeof fetch },
      ),
    ).rejects.toBeInstanceOf(EasyDentalError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("objeto com error é recusa certa", async () => {
    const fetchImpl = vi.fn(async () => json({ error: "x" }));
    await expect(
      requestPersonalEasy(
        pe,
        "RPCGetUnidadeAtendimento",
        {},
        { fetchImpl: fetchImpl as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({ code: "EASYDENTAL_REJECTED" });
  });
});
