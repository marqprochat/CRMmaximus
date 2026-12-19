"use client";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { easydentalRequest, errorText } from "./_api";
import { desfechoDaEscrita, type DesfechoNaTela, type ResultadoDaTela } from "./_escritas";
import { useLoad } from "./_hooks";
import type {
  ConsultaDoContato,
  ProfissionaisParaVagas,
  VagasConsultadas,
  VinculoDoContato,
} from "./_types";
import { Notice, Panel, Pick } from "./_ui";

/**
 * Consulta de horários livres de um profissional e, com um segundo clique de confirmação, marca
 * (ou remarca, quando vem de uma consulta existente). Abrir a lista custa uma chamada à Agendei,
 * por isso nada carrega sozinho — só o clique em "Ver datas livres" e o clique no dia. Marcar
 * nunca acontece no clique do horário: ele só abre a pergunta "Marcar este horário?".
 */
export function EasyDentalVagas({
  contactId,
  pacientes,
  podeMarcar = false,
  remarcando = null,
  onCancelarRemarcacao,
  onFeito,
}: {
  contactId: string;
  pacientes: VinculoDoContato[];
  /** Papel de agente para cima. Sem ele a tela segue só lendo. */
  podeMarcar?: boolean;
  /** Consulta que será substituída: a nova é marcada e só então a antiga é cancelada. */
  remarcando?: ConsultaDoContato | null;
  onCancelarRemarcacao?: () => void;
  /** Chamado depois de uma escrita que pode ter mudado a agenda (para a lista reler). */
  onFeito?: () => void;
}) {
  const t = useT();
  const tag = useTagDeIdioma();
  const [paciente, setPaciente] = useState("");
  const [profissionalSel, setProfissional] = useState("");
  const [vagas, setVagas] = useState<VagasConsultadas | null>(null);
  const [datas, setDatas] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const [gravando, setGravando] = useState(false);
  const [desfecho, setDesfecho] = useState<DesfechoNaTela | null>(null);

  const loader = useCallback(async () => {
    const r = await easydentalRequest<ProfissionaisParaVagas>(
      `/vagas?contact_id=${encodeURIComponent(contactId)}`,
    );
    if (!r || !Array.isArray(r.profissionais)) throw new Error("invalid_response");
    return r;
  }, [contactId]);
  const lista = useLoad(loader, pacientes.length > 0);
  // Um profissional só: não há o que escolher, e o passo a menos é o que torna a marcação rápida.
  // Com vários, a escolha continua sendo da pessoa — o CRM nunca adivinha em nome de quem marca.
  const unicoProfissional =
    lista.data?.profissionais.length === 1 ? (lista.data.profissionais[0]?.id_integracao ?? "") : "";
  const profissional = profissionalSel || unicoProfissional;

  // Remarcando: o paciente é o da consulta. Um paciente só: é ele. Vários: a pessoa escolhe,
  // para não consultar em nome do errado.
  const idPaciente = remarcando
    ? remarcando.id_paciente
    : pacientes.length === 1
      ? pacientes[0]?.id_paciente
      : Number(paciente);
  const pronto = Number.isInteger(idPaciente) && Number(idPaciente) > 0 && profissional !== "";

  const consultar = async (dia?: string) => {
    if (!pronto) return;
    setPending(true);
    setError("");
    setEscolhido(null);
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
    setEscolhido(null);
    setDesfecho(null);
  };
  const gravar = async () => {
    if (!vagas?.dia || !escolhido || !pronto) return;
    setGravando(true);
    setError("");
    setDesfecho(null);
    try {
      const r = remarcando
        ? await easydentalRequest<ResultadoDaTela>("/consultas", "POST", {
            contact_id: contactId,
            id_agenda_item: remarcando.id_agenda_item,
            acao: "remarcar",
            id_integracao: profissional,
            dia: vagas.dia,
            hora: escolhido,
          })
        : await easydentalRequest<ResultadoDaTela>("/marcar", "POST", {
            contact_id: contactId,
            id_paciente: idPaciente,
            id_integracao: profissional,
            dia: vagas.dia,
            hora: escolhido,
          });
      if (!r || typeof r.situacao !== "string") throw new Error("invalid_response");
      setDesfecho(desfechoDaEscrita(t, r, remarcando ? "remarcar" : "marcar"));
      setEscolhido(null);
      // O horário que acabou de sair da lista não deve continuar parecendo livre.
      if (r.situacao !== "nao_gravou") {
        setVagas(null);
        setDatas([]);
        onFeito?.();
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setGravando(false);
    }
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
      description={
        podeMarcar
          ? t("Escolha um horário livre na EasyDental. O CRM só marca depois que você confirmar.")
          : t(
              "Só mostra os horários livres na EasyDental. Para marcar, use a agenda da EasyDental.",
            )
      }
    >
      <Notice error={lista.error} loading={lista.loading} />
      {remarcando && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
          <span>
            {t("Remarcando a consulta de")}{" "}
            {new Intl.DateTimeFormat(tag, { dateStyle: "short", timeStyle: "short" }).format(
              new Date(remarcando.starts_at),
            )}
            . {t("A antiga só é cancelada depois que a nova estiver gravada.")}
          </span>
          <Button size="sm" variant="outline" onClick={onCancelarRemarcacao}>
            {t("Desistir de remarcar")}
          </Button>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {pacientes.length > 1 && !remarcando && (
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
      <Notice error={error} loading={pending || gravando} />
      {desfecho && (
        <p
          role={desfecho.tipo === "ok" ? "status" : "alert"}
          className="rounded-md border p-3 text-sm"
        >
          {desfecho.texto}
        </p>
      )}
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
                <li key={hora}>
                  {podeMarcar ? (
                    <Button
                      size="sm"
                      variant={escolhido === hora ? "default" : "outline"}
                      disabled={gravando}
                      onClick={() => setEscolhido(hora)}
                    >
                      {hora}
                    </Button>
                  ) : (
                    <span className="rounded-md border px-3 py-1 text-sm">{hora}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {podeMarcar && escolhido && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
              <span>
                {remarcando ? t("Remarcar para") : t("Marcar")} {formatar(vagas.dia)} {t("às")}{" "}
                {escolhido}?
              </span>
              <Button disabled={gravando} onClick={() => void gravar()}>
                {remarcando ? t("Confirmar remarcação") : t("Confirmar marcação")}
              </Button>
              <Button variant="outline" disabled={gravando} onClick={() => setEscolhido(null)}>
                {t("Voltar")}
              </Button>
            </div>
          )}
        </section>
      )}
    </Panel>
  );
}
