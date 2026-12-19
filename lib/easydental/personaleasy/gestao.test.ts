// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const g = vi.hoisted(() => ({ conexao: vi.fn() }));
vi.mock("../store", () => ({ loadEasyDentalConnection: g.conexao }));

import { EasyDentalDomainError } from "../errors";
import {
  MAX_COLUNAS,
  MAX_LINHAS,
  VALIDADE_DO_CACHE_MS,
  consultarGestao,
  extrairLinhas,
  limparCacheDaGestao,
  paraTabela,
} from "./gestao";

const GERENTE = { organizationId: "org-1", role: "manager" };
const CRED = { apiKey: "chave-ficticia", clientId: "cli-1" };
const AGORA = new Date("2026-12-18T12:00:00.000Z");
const PERIODO = {
  relatorio: "agendamentos",
  dt_inicio: "2026-12-01",
  dt_termino: "2026-12-07",
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  limparCacheDaGestao();
  g.conexao.mockResolvedValue({ id: "conn-1", personaleasy: CRED });
});

describe("extrairLinhas", () => {
  it("aceita lista, invólucro conhecido, primeira lista qualquer e objeto solto", () => {
    expect(extrairLinhas([{ a: 1 }])).toEqual([{ a: 1 }]);
    expect(extrairLinhas({ data: [{ a: 1 }] })).toEqual([{ a: 1 }]);
    expect(extrairLinhas({ ok: true, qualquer: [{ a: 2 }] })).toEqual([{ a: 2 }]);
    expect(extrairLinhas({ total: 3 })).toEqual([{ total: 3 }]);
    expect(extrairLinhas(["x"])).toEqual([{ valor: "x" }]);
    expect(extrairLinhas(null)).toEqual([]);
  });
});

describe("paraTabela", () => {
  it("monta colunas pela união das chaves e limita colunas e linhas", () => {
    const largo = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`c${i}`, i]));
    const t = paraTabela("unidades", [largo], AGORA);
    expect(t.colunas).toHaveLength(MAX_COLUNAS);

    const muitas = Array.from({ length: MAX_LINHAS + 7 }, (_, i) => ({ n: i }));
    const m = paraTabela("unidades", muitas, AGORA);
    expect(m.linhas).toHaveLength(MAX_LINHAS);
    expect(m).toMatchObject({ total: MAX_LINHAS + 7, truncado: true });
  });

  it("mascara CPF pela coluna e pelo valor, sem vazar os dígitos", () => {
    const t = paraTabela(
      "agendamentos",
      [
        {
          nome: "Fulano Ficticio",
          tx_doc_nro: "12345678901",
          obs: "123.456.789-01",
          fone: "11987654321",
        },
      ],
      AGORA,
    );
    const texto = JSON.stringify(t);
    expect(texto).not.toContain("12345678901");
    expect(texto).not.toContain("123.456.789");
    expect(t.linhas[0]).toContain("***.***.*89-01");
    // Telefone não é CPF: continua legível para quem opera.
    expect(t.linhas[0]).toContain("11987654321");
  });

  it("coluna de documento com valor que não é CPF sai asteriscada", () => {
    const t = paraTabela("agendamentos", [{ cpf: "RG 998877" }], AGORA);
    expect(t.linhas[0]?.[0]).not.toMatch(/\d/);
  });
});

describe("consultarGestao", () => {
  it("só gerente: agente e viewer são recusados antes de qualquer chamada", async () => {
    const chamar = vi.fn();
    for (const role of ["agent", "viewer", "ai_operator"]) {
      await expect(
        consultarGestao({ organizationId: "org-1", role }, PERIODO, { chamar }),
      ).rejects.toMatchObject({ status: 403 });
    }
    expect(chamar).not.toHaveBeenCalled();
    expect(g.conexao).not.toHaveBeenCalled();
  });

  it("chama o método certo com os parâmetros do relatório e devolve a tabela", async () => {
    const chamar = vi.fn().mockResolvedValue([{ unidade: "Centro", total: 4 }]);
    const t = await consultarGestao(
      GERENTE,
      { ...PERIODO, nm_unidade: " Centro " },
      { chamar, agora: AGORA },
    );
    expect(chamar).toHaveBeenCalledWith(CRED, "RPCGetAgendamentos", {
      dt_inicio: "2026-12-01",
      dt_termino: "2026-12-07",
      nm_unidade: "Centro",
    });
    expect(t).toMatchObject({
      colunas: ["unidade", "total"],
      linhas: [["Centro", "4"]],
      do_cache: false,
    });
  });

  it("produção leva o prestador; unidades não leva parâmetro nenhum", async () => {
    const chamar = vi.fn().mockResolvedValue([]);
    await consultarGestao(
      GERENTE,
      { ...PERIODO, relatorio: "producao", nm_prestador: "Dra. Ana" },
      { chamar, agora: AGORA },
    );
    expect(chamar).toHaveBeenLastCalledWith(CRED, "RPCGetKPIPrd", {
      dt_inicio: "2026-12-01",
      dt_termino: "2026-12-07",
      nm_unidade: "",
      nm_prestador: "Dra. Ana",
    });
    await consultarGestao(GERENTE, { relatorio: "unidades" }, { chamar, agora: AGORA });
    expect(chamar).toHaveBeenLastCalledWith(CRED, "RPCGetUnidadeAtendimento", {});
  });

  it("repete dentro de 5 minutos: vem do cache, sem nova chamada; depois, busca de novo", async () => {
    const chamar = vi.fn().mockResolvedValue([{ a: 1 }]);
    await consultarGestao(GERENTE, PERIODO, { chamar, agora: AGORA });
    const de = await consultarGestao(GERENTE, PERIODO, {
      chamar,
      agora: new Date(AGORA.getTime() + VALIDADE_DO_CACHE_MS - 1),
    });
    expect(de.do_cache).toBe(true);
    expect(chamar).toHaveBeenCalledTimes(1);
    await consultarGestao(GERENTE, PERIODO, {
      chamar,
      agora: new Date(AGORA.getTime() + VALIDADE_DO_CACHE_MS),
    });
    expect(chamar).toHaveBeenCalledTimes(2);
  });

  it("o cache é por organização: a outra organização não lê o resultado da primeira", async () => {
    const chamar = vi.fn().mockResolvedValue([{ a: 1 }]);
    await consultarGestao(GERENTE, PERIODO, { chamar, agora: AGORA });
    await consultarGestao({ ...GERENTE, organizationId: "org-2" }, PERIODO, {
      chamar,
      agora: AGORA,
    });
    expect(chamar).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ ...PERIODO, dt_inicio: undefined }],
    [{ ...PERIODO, dt_inicio: "01/12/2026" }],
    [{ ...PERIODO, dt_inicio: "2026-12-08", dt_termino: "2026-12-07" }],
    [{ ...PERIODO, dt_inicio: "2026-01-01", dt_termino: "2026-12-07" }],
  ])("período inválido é recusado sem chamar a API (%#)", async (entrada) => {
    const chamar = vi.fn();
    await expect(consultarGestao(GERENTE, entrada as never, { chamar })).rejects.toMatchObject({
      code: "easydental_invalid_period",
    });
    expect(chamar).not.toHaveBeenCalled();
  });

  it("sem conexão, ou sem chave do PersonalEasy, diz o que falta", async () => {
    g.conexao.mockResolvedValueOnce(null);
    await expect(consultarGestao(GERENTE, PERIODO, { chamar: vi.fn() })).rejects.toMatchObject({
      code: "easydental_not_configured",
    });
    g.conexao.mockResolvedValueOnce({ id: "conn-1", personaleasy: null });
    await expect(consultarGestao(GERENTE, PERIODO, { chamar: vi.fn() })).rejects.toBeInstanceOf(
      EasyDentalDomainError,
    );
  });

  it("falha da API não entra no cache: a próxima tentativa chama de novo", async () => {
    const chamar = vi
      .fn()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce([{ a: 1 }]);
    await expect(consultarGestao(GERENTE, PERIODO, { chamar, agora: AGORA })).rejects.toThrow();
    const t = await consultarGestao(GERENTE, PERIODO, { chamar, agora: AGORA });
    expect(t.linhas).toEqual([["1"]]);
    expect(chamar).toHaveBeenCalledTimes(2);
  });
});
