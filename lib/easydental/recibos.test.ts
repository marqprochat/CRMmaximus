// @vitest-environment node
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { bancoFalsoDoEasyDental } from "../../tests/helpers/banco-falso-do-easydental";
import { abrirRecibo, hashDoPedido, moverRecibo, type AbrirRecibo } from "./recibos";

const base = (extra: Partial<AbrirRecibo> = {}): AbrirRecibo => ({
  organizationId: "org-1",
  connectionId: "conn-1",
  key: "marcar:k1",
  operation: "marcar",
  requestHash: "h1",
  targetId: "marcar:alvo-1",
  context: { contact_id: "c-1", id_paciente: 7 },
  ...extra,
});

const cliente = (b: ReturnType<typeof bancoFalsoDoEasyDental>) => b as unknown as SupabaseClient;

describe("hashDoPedido", () => {
  it("dá o mesmo hash para o mesmo conteúdo, em qualquer ordem de chaves", () => {
    expect(hashDoPedido({ a: 1, b: { c: 2, d: [1, 2] } })).toBe(
      hashDoPedido({ b: { d: [1, 2], c: 2 }, a: 1 }),
    );
  });

  it("muda quando o conteúdo muda", () => {
    expect(hashDoPedido({ dia: "2026-12-21" })).not.toBe(hashDoPedido({ dia: "2026-12-22" }));
  });
});

describe("abrirRecibo", () => {
  it("abre o recibo em `prepared` na primeira vez", async () => {
    const b = bancoFalsoDoEasyDental();
    const r = await abrirRecibo(cliente(b), base());
    expect(r.criado).toBe(true);
    expect(r.recibo.state).toBe("prepared");
    expect(b.tabelas.easydental_operations).toHaveLength(1);
  });

  it("a mesma intenção repetida (mesma chave, mesmo pedido) devolve o MESMO recibo e não cria outro", async () => {
    const b = bancoFalsoDoEasyDental();
    const a = await abrirRecibo(cliente(b), base());
    const c = await abrirRecibo(cliente(b), base());
    expect(c.criado).toBe(false);
    expect(c.recibo.id).toBe(a.recibo.id);
    expect(b.tabelas.easydental_operations).toHaveLength(1);
  });

  it("a mesma chave com OUTRO pedido é conflito de idempotência (409)", async () => {
    const b = bancoFalsoDoEasyDental();
    await abrirRecibo(cliente(b), base());
    await expect(abrirRecibo(cliente(b), base({ requestHash: "outro" }))).rejects.toMatchObject({
      code: "easydental_idempotency_conflict",
      status: 409,
    });
  });

  it("outra intenção sobre o MESMO alvo em voo devolve o recibo em voo e não cria outro", async () => {
    const b = bancoFalsoDoEasyDental();
    const a = await abrirRecibo(cliente(b), base());
    const c = await abrirRecibo(cliente(b), base({ key: "marcar:k2" }));
    expect(c.criado).toBe(false);
    expect(c.recibo.id).toBe(a.recibo.id);
    expect(b.tabelas.easydental_operations).toHaveLength(1);
  });

  it("resultado incerto SEGURA o alvo; recusado o libera para uma intenção nova", async () => {
    const b = bancoFalsoDoEasyDental();
    const a = await abrirRecibo(cliente(b), base());
    await moverRecibo(cliente(b), "org-1", "conn-1", a.recibo.id, ["prepared"], "sent");
    await moverRecibo(cliente(b), "org-1", "conn-1", a.recibo.id, ["sent"], "uncertain");
    const preso = await abrirRecibo(cliente(b), base({ key: "marcar:k2" }));
    expect(preso.criado).toBe(false);

    await moverRecibo(cliente(b), "org-1", "conn-1", a.recibo.id, ["uncertain"], "rejected", {
      motivo: "liberado_pela_equipe",
    });
    const livre = await abrirRecibo(cliente(b), base({ key: "marcar:k3" }));
    expect(livre.criado).toBe(true);
    expect(livre.recibo.id).not.toBe(a.recibo.id);
  });

  it("alvos diferentes não se bloqueiam", async () => {
    const b = bancoFalsoDoEasyDental();
    await abrirRecibo(cliente(b), base());
    const outro = await abrirRecibo(
      cliente(b),
      base({ key: "marcar:k2", targetId: "marcar:alvo-2" }),
    );
    expect(outro.criado).toBe(true);
  });
});

describe("moverRecibo", () => {
  it("só move de um estado permitido: quem chega atrasado recebe `false` e não sobrescreve", async () => {
    const b = bancoFalsoDoEasyDental();
    const a = await abrirRecibo(cliente(b), base());
    expect(
      await moverRecibo(cliente(b), "org-1", "conn-1", a.recibo.id, ["prepared"], "sent"),
    ).toBe(true);
    expect(
      await moverRecibo(cliente(b), "org-1", "conn-1", a.recibo.id, ["prepared"], "rejected"),
    ).toBe(false);
    expect(b.tabelas.easydental_operations[0]?.state).toBe("sent");
  });

  it("não mexe em recibo de outra organização", async () => {
    const b = bancoFalsoDoEasyDental();
    const a = await abrirRecibo(cliente(b), base());
    expect(
      await moverRecibo(cliente(b), "org-2", "conn-1", a.recibo.id, ["prepared"], "sent"),
    ).toBe(false);
    expect(b.tabelas.easydental_operations[0]?.state).toBe("prepared");
  });
});
