"use client";
import { useCallback, useLayoutEffect, useState } from "react";
import Link from "next/link";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import type { EasyDentalSafeConfig } from "@/lib/easydental/store";
import { pinEasyDentalConnection } from "./_api";
import { EasyDentalConfig } from "./_config";
import { ContactPicker, type ContactChoice } from "./_contacts";
import { EasyDentalGestao } from "./_gestao";
import { EasyDentalPatients } from "./_patients";
import type { Tab } from "./_types";
import { Panel } from "./_ui";

export function EasyDentalClient({
  initialConfig,
  canConfigure,
  canManage = false,
  initialTab = "config",
  initialContactId,
}: {
  initialConfig: EasyDentalSafeConfig;
  canConfigure: boolean;
  canManage?: boolean;
  initialTab?: Tab;
  initialContactId?: string;
}) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const [config, setConfig] = useState(initialConfig);
  useLayoutEffect(() => pinEasyDentalConnection(config.connection_id), [config.connection_id]);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [contact, setContact] = useState<ContactChoice | null>(null);
  const selectContact = useCallback((value: ContactChoice | null) => setContact(value), []);
  // Gestão: só gerente, e só com a chave do PersonalEasy salva (sem ela a aba não teria o que ler).
  const mostrarGestao = canManage && Boolean(config.personaleasy_last4);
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
      <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
        <TabsList>
          <TabsTrigger value="config">{t("Configuração")}</TabsTrigger>
          <TabsTrigger value="pacientes">{t("Pacientes")}</TabsTrigger>
          {mostrarGestao && <TabsTrigger value="gestao">{t("Gestão")}</TabsTrigger>}
        </TabsList>
      </Tabs>
      <section hidden={tab !== "config"} className="min-w-0 space-y-6">
        <EasyDentalConfig config={config} canConfigure={canConfigure} onChange={setConfig} />
      </section>
      {mostrarGestao && (
        <section hidden={tab !== "gestao"} className="min-w-0 space-y-6">
          <EasyDentalGestao />
        </section>
      )}
      <section hidden={tab !== "pacientes"} className="min-w-0 space-y-6">
        {!config.configured ? (
          <Panel title={t("Conexão necessária")}>
            <p className="text-sm">
              {t(
                "Um administrador precisa salvar e testar o token na aba Configuração para acessar estes recursos.",
              )}
            </p>
          </Panel>
        ) : (
          <>
            <Panel
              title={t("Contexto do atendimento")}
              description={t(
                "Escolha o contato. O vínculo com o paciente da EasyDental é sempre explícito.",
              )}
            >
              <ContactPicker
                selected={contact}
                onSelect={selectContact}
                {...(initialContactId ? { initialContactId } : {})}
              />
              {contact && (
                <Link className="text-sm underline" href={`/app/contacts/${contact.id}`}>
                  {t("Voltar à ficha do contato")}
                </Link>
              )}
            </Panel>
            <EasyDentalPatients config={config} contact={contact} canManage={canManage} />
          </>
        )}
      </section>
    </div>
  );
}
