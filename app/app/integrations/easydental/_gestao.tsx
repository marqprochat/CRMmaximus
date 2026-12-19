"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { easydentalRequest, errorText } from "./_api";
import { Field, Notice, Panel, Pick } from "./_ui";

type Relatorio = "unidades" | "agendamentos" | "producao";

interface TabelaDeGestao {
  relatorio: Relatorio;
  colunas: string[];
  linhas: string[][];
  total: number;
  truncado: boolean;
  buscado_em: string;
  do_cache: boolean;
}

/** `AAAA-MM-DD` no calendário LOCAL de quem olha a tela (o relatório é por dia civil). */
function dia(deslocamento = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + deslocamento);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Relatórios de gestão do PersonalEasy, só para gerente. Nada carrega sozinho: a primeira
 * chamada ao servidor deles pode levar dezenas de segundos, então só o clique em "Consultar"
 * dispara. A tabela mostra o que a API devolveu (colunas dela), com o CPF sempre mascarado.
 */
export function EasyDentalGestao() {
  const t = useT();
  const [relatorio, setRelatorio] = useState<Relatorio>("agendamentos");
  const [inicio, setInicio] = useState(() => dia(-6));
  const [termino, setTermino] = useState(() => dia(0));
  const [unidade, setUnidade] = useState("");
  const [prestador, setPrestador] = useState("");
  const [tabela, setTabela] = useState<TabelaDeGestao | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");
  const comPeriodo = relatorio !== "unidades";

  async function consultar() {
    if (carregando) return;
    setCarregando(true);
    setErro("");
    try {
      const q = new URLSearchParams({ relatorio });
      if (comPeriodo) {
        q.set("dt_inicio", inicio);
        q.set("dt_termino", termino);
        if (unidade.trim()) q.set("nm_unidade", unidade.trim());
        if (relatorio === "producao" && prestador.trim()) q.set("nm_prestador", prestador.trim());
      }
      setTabela(await easydentalRequest<TabelaDeGestao>(`/gestao?${q.toString()}`));
    } catch (e) {
      setTabela(null);
      setErro(errorText(e));
    } finally {
      setCarregando(false);
    }
  }

  return (
    <Panel
      title={t("Gestão")}
      description={t(
        "Relatórios lidos ao vivo do PersonalEasy. O CPF aparece sempre mascarado e nada é guardado no CRM.",
      )}
    >
      <form
        className="grid min-w-0 gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          void consultar();
        }}
      >
        <Pick
          label={t("Relatório")}
          value={relatorio}
          onChange={(e) => {
            setRelatorio(e.target.value as Relatorio);
            setTabela(null);
          }}
          options={[
            { value: "agendamentos", label: t("Agendamentos do período") },
            { value: "producao", label: t("Produção do período") },
            { value: "unidades", label: t("Unidades de atendimento") },
          ]}
        />
        {comPeriodo && (
          <>
            <Field label={t("De")}>
              <Input type="date" value={inicio} onChange={(e) => setInicio(e.target.value)} />
            </Field>
            <Field label={t("Até")}>
              <Input type="date" value={termino} onChange={(e) => setTermino(e.target.value)} />
            </Field>
            <Field label={t("Unidade (nome, opcional)")}>
              <Input value={unidade} maxLength={100} onChange={(e) => setUnidade(e.target.value)} />
            </Field>
          </>
        )}
        {relatorio === "producao" && (
          <Field label={t("Profissional (nome, opcional)")}>
            <Input
              value={prestador}
              maxLength={100}
              onChange={(e) => setPrestador(e.target.value)}
            />
          </Field>
        )}
        <div className="flex items-end sm:col-span-2">
          <Button disabled={carregando || (comPeriodo && (!inicio || !termino))}>
            {t("Consultar")}
          </Button>
        </div>
      </form>
      {carregando && (
        <p className="text-sm text-muted-foreground">
          {t(
            "A primeira consulta do dia pode demorar: o servidor do PersonalEasy fica em repouso.",
          )}
        </p>
      )}
      <Notice error={erro} loading={carregando} />
      {tabela && !carregando && (
        <div className="min-w-0 space-y-2">
          {tabela.linhas.length === 0 ? (
            <p className="text-sm">{t("Nenhum registro neste período.")}</p>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-left text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    {tabela.colunas.map((c) => (
                      <th key={c} className="px-3 py-2 font-medium whitespace-nowrap">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {tabela.linhas.map((l, i) => (
                    <tr key={i} className="border-t">
                      {l.map((v, j) => (
                        <td key={j} className="px-3 py-2">
                          {v}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {t("Linhas")}: {tabela.total}
            {tabela.truncado && ` — ${t("Lista cortada: reduza o período ou filtre por unidade.")}`}
            {tabela.do_cache && ` — ${t("Resultado guardado há menos de 5 minutos.")}`}
          </p>
        </div>
      )}
    </Panel>
  );
}
