/**
 * Banco em memória para os testes do módulo EasyDental. Imita só o que o módulo usa do
 * PostgREST (`select/insert/update` com `eq/in/lt/order/limit`) e, principalmente, as duas
 * regras de unicidade de `easydental_operations` que dão sentido ao recibo:
 *  - `(organization_id, connection_id, key)` único: a mesma INTENÇÃO;
 *  - `(organization_id, connection_id, target_id)` único enquanto o estado é
 *    `prepared | sent | uncertain`: um alvo em voo por vez.
 */
type Linha = Record<string, unknown>;

export interface BancoFalso {
  tabelas: Record<string, Linha[]>;
  from: (tabela: string) => unknown;
}

const EM_VOO = new Set(["prepared", "sent", "uncertain"]);

function ler(linha: Linha, coluna: string): unknown {
  if (coluna.includes("->>")) {
    const [base, campo] = coluna.split("->>") as [string, string];
    return (linha[base] as Linha | undefined)?.[campo];
  }
  return linha[coluna];
}

export function bancoFalsoDoEasyDental(seed: Record<string, Linha[]> = {}): BancoFalso {
  const tabelas: Record<string, Linha[]> = {
    easydental_operations: [],
    easydental_patient_links: [],
    easydental_appointment_links: [],
    ...Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map((l) => ({ ...l }))])),
  };
  let sequencia = 0;

  const violaUnicidade = (nome: string, nova: Linha): boolean => {
    if (nome !== "easydental_operations") return false;
    return tabelas[nome]!.some(
      (l) =>
        l.organization_id === nova.organization_id &&
        l.connection_id === nova.connection_id &&
        (l.key === nova.key ||
          (l.target_id !== null &&
            l.target_id === nova.target_id &&
            EM_VOO.has(String(l.state)) &&
            EM_VOO.has(String(nova.state)))),
    );
  };

  const from = (nome: string) => {
    tabelas[nome] ??= [];
    const st = {
      op: "select" as "select" | "insert" | "update",
      filtros: [] as Array<(l: Linha) => boolean>,
      payload: {} as Linha,
      retorna: false,
      limite: Number.POSITIVE_INFINITY,
      um: null as null | "maybe" | "single",
    };
    const executa = async (): Promise<{ data: unknown; error: { code: string } | null }> => {
      if (st.op === "insert") {
        const nova: Linha = {
          id: `id-${++sequencia}`,
          state: "prepared",
          result: null,
          parent_id: null,
          created_at: new Date(Date.now() + sequencia).toISOString(),
          updated_at: new Date(Date.now() + sequencia).toISOString(),
          ...st.payload,
        };
        if (violaUnicidade(nome, nova)) return { data: null, error: { code: "23505" } };
        tabelas[nome]!.push(nova);
        return { data: st.retorna ? { ...nova } : null, error: null };
      }
      const alvo = tabelas[nome]!.filter((l) => st.filtros.every((f) => f(l)));
      if (st.op === "update") {
        for (const l of alvo) Object.assign(l, st.payload);
        return { data: st.retorna ? alvo.map((l) => ({ ...l })) : null, error: null };
      }
      const copia = alvo.slice(0, st.limite).map((l) => ({ ...l }));
      if (st.um) return { data: copia[0] ?? null, error: null };
      return { data: copia, error: null };
    };
    const q: Record<string, unknown> = {
      select: () => ((st.retorna = true), q),
      insert: (p: Linha) => ((st.op = "insert"), (st.payload = p), q),
      update: (p: Linha) => ((st.op = "update"), (st.payload = p), q),
      eq: (c: string, v: unknown) => (st.filtros.push((l) => ler(l, c) === v), q),
      in: (c: string, vs: unknown[]) => (st.filtros.push((l) => vs.includes(ler(l, c))), q),
      lt: (c: string, v: string) => (st.filtros.push((l) => String(ler(l, c)) < v), q),
      order: () => q,
      limit: (n: number) => ((st.limite = n), q),
      maybeSingle: () => ((st.um = "maybe"), executa()),
      single: () => ((st.um = "single"), executa()),
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        executa().then(resolve, reject),
    };
    return q;
  };
  return { tabelas, from };
}
