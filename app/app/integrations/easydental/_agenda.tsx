"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { easydentalRequest, errorText } from "./_api";
import { Notice, Panel } from "./_ui";
import type { ConsultaDoContato, LinksDoContato } from "./_types";

type Situacao = NonNullable<ConsultaDoContato["situacao"]>;

function Linha({ consulta, timezone }: { consulta: ConsultaDoContato; timezone: string }) {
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
    </li>
  );
}

export function EasyDentalAgenda({
  contactId,
  data,
  timezone,
  canRefresh,
  onRefreshed,
}: {
  contactId: string;
  data: LinksDoContato;
  timezone: string;
  canRefresh: boolean;
  onRefreshed: () => void;
}) {
  const t = useT();
  const tag = useTagDeIdioma();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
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
  if (data.links.length === 0) return null;
  return (
    <Panel
      title={t("Consultas")}
      description={t(
        "Lidas da Agendei a cada 10 minutos. A agenda da EasyDental é a fonte: aqui você só consulta.",
      )}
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
      <section aria-label={t("Próximas consultas")} className="space-y-2">
        <h3 className="text-sm font-semibold">{t("Próximas consultas")}</h3>
        {data.proximas.length === 0 ? (
          <p className="text-sm">{t("Nenhuma consulta futura.")}</p>
        ) : (
          <ul className="space-y-2">
            {data.proximas.map((c) => (
              <Linha key={c.id_agenda_item} consulta={c} timezone={timezone} />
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
