// @vitest-environment node
import { describe, expect, it } from "vitest";
import { resolverIdIntegracao } from "./catalog";
import { janelasDeSync, ordemDeLeitura } from "./sync";

const dias = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000 + 1;

describe("janelasDeSync", () => {
  const agora = new Date("2026-12-10T15:00:00Z");
  const janelas = janelasDeSync(agora, "America/Sao_Paulo");
  it("cobre de -7 a +90 dias sem lacuna nem sobreposição", () => {
    expect(janelas[0]?.dt_ini).toBe("2026-12-03");
    expect(janelas.at(-1)?.dt_fin).toBe("2027-03-10");
    for (let i = 1; i < janelas.length; i++) {
      const anterior = janelas[i - 1]!;
      const atual = janelas[i]!;
      expect(dias(anterior.dt_fin, atual.dt_ini)).toBe(2);
    }
  });
  it("nenhuma janela passa de 30 dias (limite da Agendei)", () => {
    expect(janelas.length).toBe(4);
    for (const j of janelas) expect(dias(j.dt_ini, j.dt_fin)).toBeLessThanOrEqual(30);
  });
  it("o dia é o da clínica, não o do servidor", () => {
    // 02:00 UTC ainda é o dia anterior em São Paulo.
    const cedo = janelasDeSync(new Date("2026-12-10T02:00:00Z"), "America/Sao_Paulo");
    expect(cedo[0]?.dt_ini).toBe("2026-12-02");
  });
});

describe("ordemDeLeitura", () => {
  const itens = ["a", "b", "c"];
  it("gira o ponto de partida a cada rodada, sem perder ninguém", () => {
    const rodada = (n: number) => ordemDeLeitura(itens, new Date(n * 600_000), 600_000);
    expect(rodada(0)).toEqual(["a", "b", "c"]);
    expect(rodada(1)).toEqual(["b", "c", "a"]);
    expect(rodada(2)).toEqual(["c", "a", "b"]);
    expect([...rodada(4)].sort()).toEqual(itens);
  });
  it("lista curta fica como está", () => {
    expect(ordemDeLeitura([], new Date())).toEqual([]);
    expect(ordemDeLeitura(["x"], new Date())).toEqual(["x"]);
  });
});

describe("resolverIdIntegracao", () => {
  it("prefere o campo próprio, depois o token de reserva, depois o parceiro", () => {
    expect(
      resolverIdIntegracao({ id_integracao: "abc", cd_token_reserva_integracao: "tok" }, "par"),
    ).toEqual({ valor: "abc", fonte: "id_integracao" });
    expect(resolverIdIntegracao({ cd_token_reserva_integracao: "tok" }, "par")).toEqual({
      valor: "tok",
      fonte: "cd_token_reserva_integracao",
    });
    expect(resolverIdIntegracao({}, "par")).toEqual({ valor: "par", fonte: "id_parceiro" });
  });
  it("valor fora do formato aceito é descartado, e sem nenhum válido devolve nulo", () => {
    expect(resolverIdIntegracao({ id_integracao: "a b!" }, "par")?.fonte).toBe("id_parceiro");
    expect(resolverIdIntegracao({ id_integracao: "  " }, "")).toBeNull();
  });
});
