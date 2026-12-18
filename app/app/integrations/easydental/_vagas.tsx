"use client";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { easydentalRequest, errorText } from "./_api";
import { useLoad } from "./_hooks";
import type { ProfissionaisParaVagas, VagasConsultadas, VinculoDoContato } from "./_types";
import { Notice, Panel, Pick } from "./_ui";

/**
 * Consulta de horários livres de um profissional. Só LÊ: marcar é outra etapa, e a recepção
 * marca na própria Agendei. Abrir a lista custa uma chamada à Agendei, por isso nada carrega
 * sozinho — só o clique em "Ver datas livres" e o clique no dia.
 */
export function EasyDentalVagas({
  contactId,
  pacientes,
}: {
  contactId: string;
  pacientes: VinculoDoContato[];
}) {
  const t = useT();
  const tag = useTagDeIdioma();
  const [paciente, setPaciente] = useState("");
  const [profissional, setProfissional] = useState("");
  const [vagas, setVagas] = useState<VagasConsultadas | null>(null);
  const [datas, setDatas] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const loader = useCallback(async () => {
    const r = await easydentalRequest<ProfissionaisParaVagas>(
      `/vagas?contact_id=${encodeURIComponent(contactId)}`,
    );
    if (!r || !Array.isArray(r.profissionais)) throw new Error("invalid_response");
    return r;
  }, [contactId]);
  const lista = useLoad(loader, pacientes.length > 0);

  // Um paciente só: é ele. Vários: a pessoa escolhe, para não consultar em nome do errado.
  const idPaciente = pacientes.length === 1 ? pacientes[0]?.id_paciente : Number(paciente);
  const pronto = Number.isInteger(idPaciente) && Number(idPaciente) > 0 && profissional !== "";

  const consultar = async (dia?: string) => {
    if (!pronto) return;
    setPending(true);
    setError("");
    try {
      const r = await easydentalRequest<VagasConsultadas>("/vagas", "POST", {
        contact_id: contactId,
        id_paciente: idPaciente,
        id_integracao: profissional,
        ...(dia ? { dia } : {}),
      });
      if (!r || !Array.isArray(r.datas) || !Array.isArray(r.horarios))
        throw new Error("invalid_response");
      // A consulta de um dia traz só os horários: a lista de datas fica como estava.
      if (!dia) setDatas(r.datas);
      setVagas(r);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };
  const limpar = () => {
    setVagas(null);
    setDatas([]);
    setError("");
  };
  const formatar = (dia: string) =>
    new Intl.DateTimeFormat(tag, { dateStyle: "full", timeZone: "UTC" }).format(
      new Date(`${dia}T12:00:00Z`),
    );

  if (pacientes.length === 0) return null;
  const profissionais = lista.data?.profissionais ?? [];
  return (
    <Panel
      title={t("Vagas livres")}
      description={t(
        "Só mostra os horários livres na EasyDental. Para marcar, use a agenda da EasyDental.",
      )}
    >
      <Notice error={lista.error} loading={lista.loading} />
      <div className="grid gap-3 sm:grid-cols-2">
        {pacientes.length > 1 && (
          <Pick
            label={t("Paciente da consulta")}
            placeholder={t("Selecione…")}
            value={paciente}
            options={pacientes.map((p) => ({
              value: String(p.id_paciente),
              label: `${t("Paciente nº")} ${p.id_paciente}`,
            }))}
            onChange={(e) => {
              setPaciente(e.target.value);
              limpar();
            }}
          />
        )}
        <Pick
          label={t("Profissional")}
          placeholder={t("Selecione…")}
          value={profissional}
          options={profissionais.map((p) => ({
            value: p.id_integracao,
            label:
              [p.nomes.join(", "), p.unidades.join(", ")].filter(Boolean).join(" · ") ||
              p.id_integracao,
          }))}
          onChange={(e) => {
            setProfissional(e.target.value);
            limpar();
          }}
        />
      </div>
      <Button variant="outline" disabled={pending || !pronto} onClick={() => void consultar()}>
        {t("Ver datas livres")}
      </Button>
      <Notice error={error} loading={pending} />
      {vagas && datas.length === 0 && !pending && !error && (
        <p className="text-sm">{t("Nenhuma data livre nos próximos 30 dias.")}</p>
      )}
      {datas.length > 0 && (
        <section aria-label={t("Datas livres")} className="space-y-2">
          <h3 className="text-sm font-semibold">{t("Escolha um dia para ver os horários:")}</h3>
          <ul className="flex flex-wrap gap-2">
            {datas.map((dia) => (
              <li key={dia}>
                <Button
                  size="sm"
                  variant={vagas?.dia === dia ? "default" : "outline"}
                  disabled={pending}
                  onClick={() => void consultar(dia)}
                >
                  {new Intl.DateTimeFormat(tag, {
                    day: "2-digit",
                    month: "2-digit",
                    weekday: "short",
                    timeZone: "UTC",
                  }).format(new Date(`${dia}T12:00:00Z`))}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {vagas?.dia && !pending && (
        <section aria-label={t("Horários livres")} className="space-y-2">
          <h3 className="text-sm font-semibold">
            {t("Horários livres em")} {formatar(vagas.dia)}
          </h3>
          {vagas.horarios.length === 0 ? (
            <p className="text-sm">{t("Nenhum horário livre neste dia.")}</p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {vagas.horarios.map((hora) => (
                <li key={hora} className="rounded-md border px-3 py-1 text-sm">
                  {hora}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </Panel>
  );
}
