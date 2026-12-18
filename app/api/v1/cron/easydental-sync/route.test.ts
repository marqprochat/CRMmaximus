// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const g = vi.hoisted(() => ({
  db: vi.fn(),
  sync: vi.fn(),
  reconciliar: vi.fn(),
  ligado: vi.fn(),
  from: vi.fn(),
  autoriza: vi.fn(),
  audit: vi.fn(),
  filtros: [] as Array<[string, unknown[]]>,
  linhas: [] as Array<{ organization_id: string; organizations: { status: string } }>,
}));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: g.autoriza }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: g.db }));
vi.mock("@/lib/easydental/sync", () => ({ syncEasyDental: g.sync }));
vi.mock("@/lib/easydental/escritas", () => ({ reconciliarPendentes: g.reconciliar }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: g.ligado }));
vi.mock("@/lib/audit", () => ({ audit: g.audit }));
import { POST } from "./route";

const pedir = () =>
  POST(new NextRequest("http://localhost/api/v1/cron/easydental-sync", { method: "POST" }));

beforeEach(() => {
  vi.clearAllMocks();
  g.filtros = [];
  g.linhas = [];
  g.autoriza.mockReturnValue(true);
  g.ligado.mockResolvedValue(true);
  g.sync.mockResolvedValue({ examined: 0, ignored: 0, prestadores: 0, request_id: "r" });
  g.reconciliar.mockResolvedValue({ conferidas: 0, confirmadas: 0 });
  g.from.mockImplementation(() => {
    let selecao = "";
    const q: Record<string, unknown> = {
      select: (valor: string) => {
        selecao = valor;
        return q;
      },
      eq: (...a: unknown[]) => (g.filtros.push(["eq", a]), q),
      or: (...a: unknown[]) => (g.filtros.push(["or", a]), q),
      order: (...a: unknown[]) => (g.filtros.push(["order", a]), q),
      limit: async () =>
        selecao.includes("!easydental_connections_organization_id_fkey!inner")
          ? { data: g.linhas, error: null }
          : { data: null, error: { code: "PGRST201" } },
    };
    return q;
  });
  g.db.mockReturnValue({ from: g.from });
});

it("sem o segredo do cron, recusa antes de tocar no banco", async () => {
  g.autoriza.mockReturnValue(false);
  const r = await pedir();
  expect(r.status).toBe(403);
  expect(g.db).not.toHaveBeenCalled();
});

it("com o módulo desligado sai sem ler nenhuma tabela do módulo", async () => {
  g.ligado.mockResolvedValue(false);
  const r = await pedir();
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ data: { pulado: "modulo_desligado" } });
  expect(g.from).not.toHaveBeenCalled();
  expect(g.sync).not.toHaveBeenCalled();
});

it("usa a chave estrangeira explícita e pega a conexão mais antiga da fila", async () => {
  const r = await pedir();
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ data: { examined: 0, failed: 0 } });
  expect(g.filtros).toContainEqual(["order", ["last_attempt_at", { nullsFirst: true }]]);
  expect(g.filtros).toContainEqual(["eq", ["active", true]]);
});

it("sincroniza a organização escolhida e audita quando houve consulta lida", async () => {
  g.linhas = [{ organization_id: "org-1", organizations: { status: "active" } }];
  g.sync.mockResolvedValue({ examined: 3, ignored: 1, prestadores: 2, request_id: "r" });
  const r = await pedir();
  expect(await r.json()).toMatchObject({ data: { examined: 3, ignored: 1, failed: 0 } });
  expect(g.sync).toHaveBeenCalledWith("org-1", expect.any(String));
  expect(g.audit).toHaveBeenCalledTimes(1);
  expect(g.audit.mock.calls[0]?.[0]).toMatchObject({
    action: "easydental.synced",
    organizationId: "org-1",
  });
});

it("rodada que não leu nada não audita", async () => {
  g.linhas = [{ organization_id: "org-1", organizations: { status: "active" } }];
  await pedir();
  expect(g.sync).toHaveBeenCalledTimes(1);
  expect(g.audit).not.toHaveBeenCalled();
});

it("organização com a operação pausada é pulada", async () => {
  g.linhas = [{ organization_id: "org-1", organizations: { status: "suspended" } }];
  await pedir();
  expect(g.sync).not.toHaveBeenCalled();
});

it("falha da sincronização é contada, não derruba a rodada e não audita", async () => {
  g.linhas = [{ organization_id: "org-1", organizations: { status: "active" } }];
  g.sync.mockRejectedValue(new Error("falhou"));
  const r = await pedir();
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ data: { failed: 1 } });
  expect(g.audit).not.toHaveBeenCalled();
});

it("depois do sync, confere as escritas sem resposta e conta as que fechou com prova", async () => {
  g.linhas = [{ organization_id: "org-1", organizations: { status: "active" } }];
  g.reconciliar.mockResolvedValue({ conferidas: 2, confirmadas: 1 });
  const r = await pedir();
  expect(await r.json()).toMatchObject({ data: { reconciled: 1, failed: 0 } });
  expect(g.reconciliar).toHaveBeenCalledWith(
    "org-1",
    expect.any(String),
    expect.any(Date),
    expect.any(Number),
  );
});

it("confere mesmo quando o sync falhou, e falha na conferência não derruba a rodada", async () => {
  g.linhas = [{ organization_id: "org-1", organizations: { status: "active" } }];
  g.sync.mockRejectedValue(new Error("falhou"));
  g.reconciliar.mockRejectedValue(new Error("sem leitura"));
  const r = await pedir();
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ data: { failed: 1, reconciled: 0 } });
  expect(g.reconciliar).toHaveBeenCalledTimes(1);
});
