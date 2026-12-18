"use client";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { easydentalRequest, errorText } from "./_api";
import {
  desfechoDaEscrita,
  type DesfechoNaTela,
  type OperacaoPendente,
  type ResultadoDaTela,
} from "./_escritas";
import { useLoad } from "./_hooks";
import { Notice, Panel } from "./_ui";
import type { ConsultaDoContato, LinksDoContato } from "./_types";

type Situacao = NonNullable<ConsultaDoContato["situacao"]>;

function Linha({
  consulta,
  timezone,
  acoes,
}: {
  consulta: ConsultaDoContato;
  timezone: string;
  acoes?: React.ReactNode;
}) {
  const t = useT();
  const tag = useTagDeIdioma();
  const nomes: Record<Situacao, string> = {
    pending: t("Aguardando confirmação"),
    confirmed: t("Confirmada"),
    cancelled: t("Cancelada"),
    completed: t("Concluída"),
    no_show: t("Faltou"),
  };
  const quando = new Intl.DateTimeFormat(tag, {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: timezone || undefined,
  }).format(new Date(consulta.starts_at));
  // Código remoto desconhecido: mostra o código, que é o que a recepção reconhece na Agendei.
  const situacao = consulta.situacao
    ? nomes[consulta.situacao]
    : consulta.cd_status
      ? `${t("Situação")} ${consulta.cd_status}`
      : t("Situação desconhecida");
  return (
    <li className="rounded-md border p-3 text-sm">
      <p className="font-medium">{quando}</p>
      <p>
        {[consulta.prestador, consulta.unidade].filter(Boolean).join(" · ") ||
          t("Consulta EasyDental")}
      </p>
      <p className="text-muted-foreground">{situacao}</p>
      {acoes}
    </li>
  );
}

/** Só consulta ainda aberta (aguardando ou confirmada) aceita confirmar, cancelar ou remarcar. */
const aberta = (c: ConsultaDoContato) => c.situacao === "pending" || c.situacao === "confirmed";

export function EasyDentalAgenda({
  contactId,
  data,
  timezone,
  canRefresh,
  canWrite = false,
  canManage = false,
  onRefreshed,
  onRemarcar,
}: {
  contactId: string;
  data: LinksDoContato;
  timezone: string;
  canRefresh: boolean;
  /** Papel de agente para cima: confirma, cancela e remarca. */
  canWrite?: boolean;
  /** Gestão: pode liberar uma operação que ficou sem resposta. */
  canManage?: boolean;
  onRefreshed: () => void;
  onRemarcar?: (consulta: ConsultaDoContato) => void;
}) {
  const t = useT();
  const tag = useTagDeIdioma();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  const [desfecho, setDesfecho] = useState<DesfechoNaTela | null>(null);
  const [cancelando, setCancelando] = useState<number | null>(null);

  const pendentes = useLoad(
    useCallback(async () => {
      const r = await easydentalRequest<{ operacoes: OperacaoPendente[] }>(
        `/operacoes?contact_id=${encodeURIComponent(contactId)}`,
      );
      if (!r || !Array.isArray(r.operacoes)) throw new Error("invalid_response");
      return r;
    }, [contactId]),
    canWrite && data.links.length > 0,
  );

  const atualizar = async () => {
    setPending(true);
    setError("");
    setAviso("");
    try {
      let incompleto = false;
      for (const link of data.links) {
        const r = await easydentalRequest<{ falhas: number; incompleta: boolean }>(
          "/agenda",
          "POST",
          { id_paciente: link.id_paciente, contact_id: contactId },
        );
        if (r.falhas > 0 || r.incompleta) incompleto = true;
      }
      if (incompleto)
        setAviso(
          t(
            "Parte da agenda não pôde ser lida agora. O que apareceu está atualizado; tente de novo em instantes.",
          ),
        );
      onRefreshed();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };

  const alterar = async (consulta: ConsultaDoContato, acao: "confirmar" | "cancelar") => {
    setPending(true);
    setError("");
    setDesfecho(null);
    setCancelando(null);
    try {
      const r = await easydentalRequest<ResultadoDaTela>("/consultas", "POST", {
        contact_id: contactId,
        id_agenda_item: consulta.id_agenda_item,
        acao,
      });
      if (!r || typeof r.situacao !== "string") throw new Error("invalid_response");
      setDesfecho(desfechoDaEscrita(t, r, acao));
      onRefreshed();
      void pendentes.refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };

  const resolver = async (operacao: OperacaoPendente, acao: "conferir" | "liberar") => {
    setPending(true);
    setError("");
    setDesfecho(null);
    try {
      const r = await easydentalRequest<ResultadoDaTela>("/operacoes", "POST", {
        contact_id: contactId,
        operation_id: operacao.id,
        acao,
      });
      if (!r || typeof r.situacao !== "string") throw new Error("invalid_response");
      setDesfecho(
        acao === "liberar"
          ? {
              tipo: "ok",
              texto: t("Operação liberada. Confira na EasyDental antes de tentar de novo."),
            }
          : desfechoDaEscrita(
              t,
              r,
              operacao.operation === "cancelar" || operacao.operation === "confirmar"
                ? operacao.operation
                : "marcar",
            ),
      );
      onRefreshed();
      void pendentes.refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };

  if (data.links.length === 0) return null;
  const semResposta = pendentes.data?.operacoes ?? [];
  const nomeDaOperacao = (o: OperacaoPendente) =>
    o.operation === "cancelar"
      ? t("Cancelamento")
      : o.operation === "confirmar"
        ? t("Confirmação")
        : t("Marcação");
  return (
    <Panel
      title={t("Consultas")}
      description={
        canWrite
          ? t(
              "Lidas da Agendei a cada 10 minutos. Confirmar, cancelar e remarcar valem na EasyDental.",
            )
          : t(
              "Lidas da Agendei a cada 10 minutos. A agenda da EasyDental é a fonte: aqui você só consulta.",
            )
      }
    >
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        <span>
          {t("Última leitura:")}{" "}
          {data.sincronizado_em
            ? new Date(data.sincronizado_em).toLocaleString(tag, {
                timeZone: timezone || undefined,
              })
            : t("Ainda não realizada")}
        </span>
        {canRefresh && (
          <Button variant="outline" disabled={pending} onClick={() => void atualizar()}>
            {t("Atualizar agora")}
          </Button>
        )}
      </div>
      <Notice error={error} loading={pending} />
      {aviso && (
        <p role="status" className="rounded-md border p-3 text-sm">
          {aviso}
        </p>
      )}
      {desfecho && (
        <p
          role={desfecho.tipo === "ok" ? "status" : "alert"}
          className="rounded-md border p-3 text-sm"
        >
          {desfecho.texto}
        </p>
      )}
      {semResposta.length > 0 && (
        <section aria-label={t("Sem resposta da EasyDental")} className="space-y-2">
          <h3 className="text-sm font-semibold">{t("Sem resposta da EasyDental")}</h3>
          <ul className="space-y-2">
            {semResposta.map((o) => (
              <li key={o.id} className="space-y-2 rounded-md border p-3 text-sm">
                <p>
                  {nomeDaOperacao(o)}
                  {o.dia && o.hora ? ` · ${o.dia} ${o.hora}` : ""}
                </p>
                <p className="text-muted-foreground">
                  {t(
                    "Ainda não dá para saber se a EasyDental gravou. Não repita antes de conferir.",
                  )}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void resolver(o, "conferir")}
                  >
                    {t("Conferir na agenda")}
                  </Button>
                  {canManage && o.state === "uncertain" && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() => void resolver(o, "liberar")}
                    >
                      {t("Liberar (não gravou)")}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label={t("Próximas consultas")} className="space-y-2">
        <h3 className="text-sm font-semibold">{t("Próximas consultas")}</h3>
        {data.proximas.length === 0 ? (
          <p className="text-sm">{t("Nenhuma consulta futura.")}</p>
        ) : (
          <ul className="space-y-2">
            {data.proximas.map((c) => (
              <Linha
                key={c.id_agenda_item}
                consulta={c}
                timezone={timezone}
                acoes={
                  canWrite && aberta(c) ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {c.situacao === "pending" && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => void alterar(c, "confirmar")}
                        >
                          {t("Confirmar presença")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => onRemarcar?.(c)}
                      >
                        {t("Remarcar")}
                      </Button>
                      {cancelando === c.id_agenda_item ? (
                        <>
                          <span>{t("Cancelar esta consulta?")}</span>
                          <Button
                            size="sm"
                            disabled={pending}
                            onClick={() => void alterar(c, "cancelar")}
                          >
                            {t("Sim, cancelar")}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={pending}
                            onClick={() => setCancelando(null)}
                          >
                            {t("Voltar")}
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => setCancelando(c.id_agenda_item)}
                        >
                          {t("Cancelar consulta")}
                        </Button>
                      )}
                    </div>
                  ) : undefined
                }
              />
            ))}
          </ul>
        )}
      </section>
      <section aria-label={t("Histórico")} className="space-y-2">
        <h3 className="text-sm font-semibold">{t("Histórico recente")}</h3>
        {data.historico.length === 0 ? (
          <p className="text-sm">{t("Nenhuma consulta passada lida ainda.")}</p>
        ) : (
          <ul className="space-y-2">
            {data.historico.map((c) => (
              <Linha key={c.id_agenda_item} consulta={c} timezone={timezone} />
            ))}
          </ul>
        )}
      </section>
    </Panel>
  );
}
