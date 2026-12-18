"use client";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { easydentalRequest, errorText } from "./_api";
import { EasyDentalAgenda } from "./_agenda";
import type { ContactChoice } from "./_contacts";
import { useLoad } from "./_hooks";
import { EasyDentalVagas } from "./_vagas";
import type {
  CandidatoPaciente,
  ConsultaDoContato,
  EasyDentalSafeConfig,
  LinksDoContato,
} from "./_types";
import { Field, Notice, Panel } from "./_ui";

export function EasyDentalPatients({
  config,
  contact,
  canManage,
}: {
  config: EasyDentalSafeConfig;
  contact: ContactChoice | null;
  canManage: boolean;
}) {
  const t = useT();
  const contactId = contact?.id;
  const loader = useCallback(async () => {
    const r = await easydentalRequest<LinksDoContato>(
      `/links?contact_id=${encodeURIComponent(contactId ?? "")}`,
    );
    if (!r || !Array.isArray(r.links) || !Array.isArray(r.proximas))
      throw new Error("invalid_response");
    return r;
  }, [contactId]);
  const links = useLoad(loader, !!contactId);
  const [candidatos, setCandidatos] = useState<CandidatoPaciente[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  const [manual, setManual] = useState("");
  const [remarcando, setRemarcando] = useState<ConsultaDoContato | null>(null);

  if (!contact || !contactId)
    return (
      <Panel title={t("Pacientes")}>
        <p className="text-sm">
          {t("Escolha um contato acima para ver os pacientes da EasyDental ligados a ele.")}
        </p>
      </Panel>
    );

  const procurar = async () => {
    setPending(true);
    setError("");
    setAviso("");
    try {
      const r = await easydentalRequest<{ candidatos: CandidatoPaciente[] }>(
        `/pacientes?contact_id=${encodeURIComponent(contactId)}`,
      );
      setCandidatos(r.candidatos);
    } catch (e) {
      setCandidatos(null);
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };
  const vincular = async (idPaciente: number, viaGestao: boolean) => {
    setPending(true);
    setError("");
    setAviso("");
    try {
      const r = await easydentalRequest<{ agenda_pendente: boolean }>("/links", "POST", {
        id_paciente: idPaciente,
        contact_id: contactId,
        ...(viaGestao ? { manual: true } : {}),
      });
      if (r.agenda_pendente)
        setAviso(
          t(
            "Paciente vinculado. A agenda dele ainda não foi lida por completo: use Atualizar agora.",
          ),
        );
      setCandidatos(null);
      setManual("");
      await links.refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };

  const desvincular = async (idPaciente: number) => {
    // Desfazer o vínculo tira as consultas da ficha deste contato: confirma antes.
    if (
      !window.confirm(
        t(
          "Desvincular este paciente do contato? As consultas dele saem da ficha do contato. Nada é apagado na EasyDental.",
        ),
      )
    )
      return;
    setPending(true);
    setError("");
    setAviso("");
    try {
      await easydentalRequest<{ unlinked: boolean }>(
        `/links?contact_id=${encodeURIComponent(contactId)}&id_paciente=${idPaciente}`,
        "DELETE",
      );
      setCandidatos(null);
      await links.refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };

  const vinculados = links.data?.links ?? [];
  const manualId = Number(manual);
  return (
    <div className="space-y-6">
      <Panel
        title={t("Pacientes ligados a este contato")}
        description={t("O vínculo é feito por uma pessoa: o CRM nunca adivinha quem é o paciente.")}
      >
        <Notice error={links.error} loading={links.loading} />
        {!links.loading && !links.error && vinculados.length === 0 && (
          <p className="text-sm">{t("Nenhum paciente vinculado a este contato ainda.")}</p>
        )}
        <ul className="space-y-2">
          {vinculados.map((v) => (
            <li
              key={v.id_paciente}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm"
            >
              <span>
                {t("Paciente nº")} {v.id_paciente}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => void desvincular(v.id_paciente)}
              >
                {t("Desvincular")}
              </Button>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel
        title={t("Procurar paciente na EasyDental")}
        description={t(
          "A busca usa o telefone cadastrado neste contato. Nada é cadastrado na EasyDental.",
        )}
      >
        <Button variant="outline" disabled={pending} onClick={() => void procurar()}>
          {t("Procurar pelo telefone do contato")}
        </Button>
        <Notice error={error} loading={pending} />
        {aviso && (
          <p role="status" className="rounded-md border p-3 text-sm">
            {aviso}
          </p>
        )}
        {candidatos?.length === 0 && (
          <p className="text-sm">
            {t(
              "Nenhum paciente com este telefone na EasyDental. Se o paciente existe com outro número, peça à gestão o vínculo manual.",
            )}
          </p>
        )}
        <ul className="space-y-2">
          {candidatos?.map((c) => {
            const jaNesteContato = vinculados.some((v) => v.id_paciente === c.id_paciente);
            const deOutro = !!c.vinculado_ao_contato && c.vinculado_ao_contato !== contactId;
            return (
              <li
                key={c.id_paciente}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm"
              >
                <div>
                  <p className="font-medium">{c.nome ?? t("Sem nome")}</p>
                  <p className="text-muted-foreground">
                    {[
                      c.nascimento ? `${t("Nascimento:")} ${c.nascimento}` : null,
                      c.cpf_mascarado ? `${t("CPF:")} ${c.cpf_mascarado}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {deOutro && (
                    <p className="text-destructive">{t("Já está ligado a outro contato.")}</p>
                  )}
                </div>
                <Button
                  disabled={pending || jaNesteContato || deOutro}
                  onClick={() => void vincular(c.id_paciente, false)}
                >
                  {jaNesteContato ? t("Já vinculado") : t("Vincular a este contato")}
                </Button>
              </li>
            );
          })}
        </ul>
      </Panel>
      {canManage && (
        <Panel
          title={t("Vínculo manual (gestão)")}
          description={t(
            "Para o paciente que não aparece pelo telefone. Confira o número no cadastro da EasyDental antes de vincular: o CRM não valida este número.",
          )}
        >
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (Number.isInteger(manualId) && manualId > 0) void vincular(manualId, true);
            }}
          >
            <div className="min-w-0 grow">
              <Field label={t("Número do paciente na EasyDental")}>
                <Input
                  inputMode="numeric"
                  value={manual}
                  onChange={(e) => setManual(e.target.value.replace(/\D/g, ""))}
                />
              </Field>
            </div>
            <Button variant="outline" disabled={pending || !(manualId > 0)}>
              {t("Vincular manualmente")}
            </Button>
          </form>
        </Panel>
      )}
      {links.data && links.data.links.length > 0 && (
        <EasyDentalVagas
          contactId={contactId}
          pacientes={links.data.links}
          // A tela só abre para agente ou acima (page.tsx); a rota revalida o papel de novo.
          podeMarcar
          remarcando={remarcando}
          onCancelarRemarcacao={() => setRemarcando(null)}
          onFeito={() => {
            setRemarcando(null);
            void links.refresh();
          }}
        />
      )}
      {links.data && (
        <EasyDentalAgenda
          contactId={contactId}
          data={links.data}
          timezone={config.timezone}
          canRefresh
          canWrite
          canManage={canManage}
          onRefreshed={() => void links.refresh()}
          onRemarcar={setRemarcando}
        />
      )}
    </div>
  );
}
