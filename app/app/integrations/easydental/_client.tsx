"use client";
import { useLayoutEffect, useState } from "react";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import type { EasyDentalSafeConfig } from "@/lib/easydental/store";
import { pinEasyDentalConnection } from "./_api";
import { EasyDentalConfig } from "./_config";

export function EasyDentalClient({
  initialConfig,
  canConfigure,
}: {
  initialConfig: EasyDentalSafeConfig;
  canConfigure: boolean;
}) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const [config, setConfig] = useState(initialConfig);
  useLayoutEffect(() => pinEasyDentalConnection(config.connection_id), [config.connection_id]);
  return (
    <div className="w-full min-w-0 space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("EasyDental")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("Agenda da clínica pela Agendei e dados de gestão pelo PersonalEasy.")}
          </p>
        </div>
        <span className="rounded-md border px-3 py-1 text-sm">
          {config.active
            ? t("Conexão ativa")
            : config.configured
              ? t("Conexão configurada")
              : t("Aguardando configuração")}
        </span>
      </header>
      {config.em_testes && (
        <p
          role="status"
          className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm"
        >
          {t(
            "Esta conexão aponta para o ambiente de TESTES da Agendei. Os dados não são os da clínica real.",
          )}
        </p>
      )}
      {config.configured && (
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
          <span>
            {t("Última sincronização:")}{" "}
            {config.last_sync_at
              ? new Date(config.last_sync_at).toLocaleString(tagDoIdioma, {
                  timeZone: config.timezone || undefined,
                })
              : t("Ainda não realizada")}
          </span>
          {config.last_error && (
            <p role="alert">
              {t("Não foi possível sincronizar. Um administrador pode testar a conexão.")}
            </p>
          )}
        </div>
      )}
      <EasyDentalConfig config={config} canConfigure={canConfigure} onChange={setConfig} />
    </div>
  );
}
