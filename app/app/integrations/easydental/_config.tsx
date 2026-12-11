"use client";
import { useRef, useState } from "react";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FUSOS_OFERECIDOS } from "@/lib/tempo/fusos";
import type { Ambiente } from "@/lib/easydental/ambientes";
import type { EasyDentalSafeConfig } from "@/lib/easydental/store";
import { easydentalRequest, errorText } from "./_api";
import { Field, Notice, Panel, Pick } from "./_ui";

export function EasyDentalConfig({
  config,
  canConfigure,
  onChange,
}: {
  config: EasyDentalSafeConfig;
  canConfigure: boolean;
  onChange: (value: EasyDentalSafeConfig) => void;
}) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const [ambiente, setAmbiente] = useState<Ambiente | "">(config.ambiente ?? "");
  const [bearer, setBearer] = useState("");
  const [parceiro, setParceiro] = useState("");
  const [peKey, setPeKey] = useState("");
  const [peClient, setPeClient] = useState("");
  const [timezone, setTimezone] = useState(config.timezone);
  const [active, setActive] = useState(config.active);
  const [tested, setTested] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [disconnect, setDisconnect] = useState(false);
  const lock = useRef(false);

  const digitouAgendei = !!(bearer.trim() || parceiro.trim());
  const digitouPe = !!(peKey.trim() || peClient.trim());
  const agendeiCompleta = !!(bearer.trim() && parceiro.trim() && ambiente);
  const peCompleta = !!(peKey.trim() && peClient.trim());
  const credenciais = () => ({
    ...(agendeiCompleta ? { ambiente, bearer: bearer.trim(), parceiro: parceiro.trim() } : {}),
    ...(peCompleta
      ? { personaleasy_api_key: peKey.trim(), personaleasy_client_id: peClient.trim() }
      : {}),
  });
  const incompleta = (digitouAgendei && !agendeiCompleta) || (digitouPe && !peCompleta);
  const touch = () => {
    setTested(false);
    setMessage("");
  };

  const run = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
      lock.current = false;
    }
  };
  const test = () =>
    run(async () => {
      setTested(false);
      const r = await easydentalRequest<{
        valid: boolean;
        ambiente: string;
        prestadores: number;
        personaleasy: boolean;
      }>("/test", "POST", credenciais());
      if (r.valid !== true) throw new Error("invalid");
      setTested(true);
      setMessage(t("Conexão validada. Salve para guardar a credencial."));
    });
  const save = () =>
    run(async () => {
      const result = await easydentalRequest<EasyDentalSafeConfig>("", "PUT", {
        ...credenciais(),
        ...(agendeiCompleta ? {} : { active }),
        timezone,
      });
      onChange(result);
      setBearer("");
      setParceiro("");
      setPeKey("");
      setPeClient("");
      setTested(false);
      setAmbiente(result.ambiente ?? "");
      setActive(result.active);
      setMessage(
        result.active
          ? t("Configuração salva. A conexão está ativa.")
          : t("Configuração salva. Confira o fuso e ative a conexão em uma ação separada."),
      );
    });
  const remove = () =>
    run(async () => {
      await easydentalRequest("", "DELETE");
      onChange({
        ...config,
        configured: false,
        active: false,
        connection_id: null,
        token_last4: null,
        parceiro_last4: null,
        personaleasy_last4: null,
        validated_at: null,
        personaleasy_validated_at: null,
      });
      setActive(false);
      setDisconnect(false);
      setMessage(t("Conexão removida. O histórico foi preservado."));
    });

  return (
    <Panel
      title={t("Conexão da clínica")}
      description={t(
        "Conecte a EasyDental para consultar pacientes e operar a agenda da sua clínica.",
      )}
    >
      {!config.configured && (
        <div className="rounded-md border border-dashed p-5">
          <h2 className="font-medium">{t("Conecte sua clínica quando estiver pronto")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(
              "A integração é opcional. Peça à EasyDental o token e o identificador do parceiro e configure por aqui.",
            )}
          </p>
        </div>
      )}
      {config.configured && (
        <dl className="grid gap-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-muted-foreground">{t("Ambiente")}</dt>
            <dd>
              {config.ambiente === "tst"
                ? t("Testes")
                : config.ambiente === "hom"
                  ? t("Homologação")
                  : t("Produção")}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("Token salvo")}</dt>
            <dd>•••• {config.token_last4}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("Parceiro")}</dt>
            <dd>•••• {config.parceiro_last4}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("PersonalEasy")}</dt>
            <dd>
              {config.personaleasy_last4
                ? `•••• ${config.personaleasy_last4}`
                : t("Não configurado")}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("Validado em")}</dt>
            <dd>
              {config.validated_at
                ? new Date(config.validated_at).toLocaleString(tagDoIdioma, {
                    timeZone: config.timezone || undefined,
                  })
                : t("Ainda não validado")}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("Situação")}</dt>
            <dd>{config.active ? t("Conexão ativa") : t("Conexão salva, ainda inativa")}</dd>
          </div>
        </dl>
      )}
      {!canConfigure ? (
        <p className="text-sm text-muted-foreground">
          {t("Um administrador configura a conexão com a EasyDental.")}
        </p>
      ) : (
        <>
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <fieldset className="space-y-3 rounded-lg border p-4">
              <legend className="px-2 font-semibold">{t("Agendei (agenda)")}</legend>
              <div className="grid gap-4 lg:grid-cols-2">
                <Pick
                  label={t("Ambiente")}
                  value={ambiente}
                  disabled={pending}
                  placeholder={t("Selecione…")}
                  onChange={(e) => {
                    setAmbiente(e.target.value as Ambiente | "");
                    touch();
                  }}
                  options={[
                    { value: "tst", label: t("Testes") },
                    { value: "hom", label: t("Homologação") },
                    { value: "prod", label: t("Produção (ainda indisponível)"), disabled: true },
                  ]}
                />
                <Field label={t("Identificador do parceiro")}>
                  <Input
                    autoComplete="off"
                    value={parceiro}
                    disabled={pending}
                    placeholder={
                      config.configured
                        ? t("Deixe em branco para manter o salvo")
                        : t("Cole o identificador do parceiro")
                    }
                    onChange={(e) => {
                      setParceiro(e.target.value);
                      touch();
                    }}
                  />
                </Field>
                <Field label={t("Token de acesso")}>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={bearer}
                    disabled={pending}
                    placeholder={
                      config.configured
                        ? t("Deixe em branco para manter o token salvo")
                        : t("Cole o token de acesso")
                    }
                    onChange={(e) => {
                      setBearer(e.target.value);
                      setActive(false);
                      touch();
                    }}
                  />
                </Field>
              </div>
            </fieldset>
            <fieldset className="space-y-3 rounded-lg border p-4">
              <legend className="px-2 font-semibold">{t("PersonalEasy (gestão, opcional)")}</legend>
              <div className="grid gap-4 lg:grid-cols-2">
                <Field label={t("ID do cliente")}>
                  <Input
                    autoComplete="off"
                    value={peClient}
                    disabled={pending}
                    placeholder={
                      config.personaleasy_last4 ? t("Deixe em branco para manter o salvo") : ""
                    }
                    onChange={(e) => {
                      setPeClient(e.target.value);
                      touch();
                    }}
                  />
                </Field>
                <Field label={t("Chave de API")}>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={peKey}
                    disabled={pending}
                    placeholder={
                      config.personaleasy_last4
                        ? t("Deixe em branco para manter a chave salva")
                        : ""
                    }
                    onChange={(e) => {
                      setPeKey(e.target.value);
                      touch();
                    }}
                  />
                </Field>
              </div>
            </fieldset>
            <div className="grid gap-4 lg:grid-cols-2">
              <Pick
                label={t("Fuso da clínica")}
                value={timezone}
                disabled={pending}
                onChange={(e) => setTimezone(e.target.value)}
                options={[
                  ...FUSOS_OFERECIDOS,
                  ...(timezone && !FUSOS_OFERECIDOS.some((f) => f.codigo === timezone)
                    ? [{ codigo: timezone, rotulo: timezone }]
                    : []),
                ].map((f) => ({ value: f.codigo, label: f.rotulo }))}
              />
              <div className="flex items-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void test()}
                  disabled={pending || incompleta || (!config.configured && !agendeiCompleta)}
                >
                  {t("Testar conexão")}
                </Button>
              </div>
            </div>
            <label className="flex items-start gap-3 rounded-md border p-4 text-sm">
              <input
                type="checkbox"
                className="mt-1 size-4 accent-primary"
                checked={active}
                disabled={pending || agendeiCompleta || !config.configured || !config.validated_at}
                onChange={(e) => setActive(e.target.checked)}
              />
              <span>
                <span className="font-medium">{t("Ativar a conexão com a EasyDental")}</span>
                <span className="mt-1 block text-muted-foreground">
                  {t(
                    "Salve a credencial primeiro. Depois confira o fuso e ative em uma ação separada.",
                  )}
                </span>
              </span>
            </label>
            <Notice error={error} loading={pending} />
            {message && (
              <p role="status" className="text-sm">
                {message}
              </p>
            )}
            <Button
              disabled={
                pending ||
                incompleta ||
                ((agendeiCompleta || peCompleta) && !tested) ||
                (!config.configured && !agendeiCompleta)
              }
            >
              {t("Salvar configuração")}
            </Button>
          </form>
          {config.configured && (
            <div className="border-t pt-4">
              {!disconnect ? (
                <Button variant="outline" onClick={() => setDisconnect(true)}>
                  {t("Desconectar EasyDental")}
                </Button>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <p className="text-sm">
                    {t("Desconectar impede novas operações e preserva o histórico.")}
                  </p>
                  <Button variant="destructive" disabled={pending} onClick={() => void remove()}>
                    {t("Confirmar desconexão")}
                  </Button>
                  <Button variant="ghost" disabled={pending} onClick={() => setDisconnect(false)}>
                    {t("Manter conexão")}
                  </Button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
