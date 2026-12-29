"use client";

import { useCallback, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import {
  EasyDentalUiError,
  easydentalRequest,
  errorText,
  pinEasyDentalConnection,
} from "@/app/app/integrations/easydental/_api";
import { useLoad } from "@/app/app/integrations/easydental/_hooks";
import { EasyDentalVagas } from "@/app/app/integrations/easydental/_vagas";
import { EasyDentalConsultas } from "./EasyDentalConsultas";
import { EasyDentalVincular } from "./EasyDentalVincular";
import type {
  ConsultaDoContato,
  EasyDentalSafeConfig,
  FichasDoContato,
  LinksDoContato,
} from "@/app/app/integrations/easydental/_types";

/**
 * O MÓDULO "EASYDENTAL" DA LATERAL DO INBOX — a agenda do paciente ao lado da conversa.
 *
 * Responde, sem sair do Inbox: este paciente está agendado? Que dia, e em que
 * unidade? E deixa marcar a próxima consulta ali mesmo (o mesmo fluxo de vagas da
 * tela da integração: o CRM só grava depois que a pessoa confirma).
 *
 * O módulo é OPCIONAL (ADR-0002): com a EasyDental desligada ou sem conexão, o
 * bloco não desenha NADA — nem título —, e a lateral de quem não usa continua
 * igual. As consultas vêm do espelho local (sem chamar a Agendei); só o botão
 * "Dados do paciente" lê ao vivo, e só quando a pessoa pede.
 */

type Leitura =
  { estado: "indisponivel" } | { estado: "pronto"; links: LinksDoContato; timezone: string };

const ABERTA = new Set(["pending", "confirmed"]);
const aberta = (c: ConsultaDoContato) => c.situacao !== null && ABERTA.has(c.situacao);

function idadeEm(nascimento: string | null, agora: Date): number | null {
  if (!nascimento) return null;
  const n = new Date(nascimento);
  if (Number.isNaN(n.getTime())) return null;
  let anos = agora.getUTCFullYear() - n.getUTCFullYear();
  const antes =
    agora.getUTCMonth() < n.getUTCMonth() ||
    (agora.getUTCMonth() === n.getUTCMonth() && agora.getUTCDate() < n.getUTCDate());
  if (antes) anos -= 1;
  return anos >= 0 && anos < 150 ? anos : null;
}

export function EasyDentalNoPainel({
  contactId,
  podeMarcar,
  podeGerir = false,
}: {
  contactId: string;
  /** Papel de agente para cima e fora do modo suporte somente-leitura. */
  podeMarcar: boolean;
  /** Gestão: libera operação que ficou sem resposta. */
  podeGerir?: boolean;
}) {
  const t = useT();
  // O mesmo hook de idioma que o resto da lateral usa (e que os testes dela já substituem):
  // o `code` do locale do date-fns ("pt-BR", "es"…) é a etiqueta que o `Intl` quer.
  const tag = useLocaleDeData()?.code ?? "pt-BR";
  const [marcando, setMarcando] = useState(false);
  const [vinculando, setVinculando] = useState(false);
  const [gerindo, setGerindo] = useState(false);
  const [ficha, setFicha] = useState<{
    carregando: boolean;
    erro: string;
    dados: FichasDoContato | null;
  } | null>(null);

  const loader = useCallback(async (): Promise<Leitura> => {
    try {
      const config = await easydentalRequest<EasyDentalSafeConfig>("");
      // Sem conexão ativa não há o que mostrar: o bloco some, como o módulo desligado.
      if (!config?.configured || !config.active || !config.connection_id)
        return { estado: "indisponivel" };
      // As leituras e escritas só valem na conexão que esta tela viu.
      pinEasyDentalConnection(config.connection_id);
      const links = await easydentalRequest<LinksDoContato>(
        `/links?contact_id=${encodeURIComponent(contactId)}`,
      );
      if (!links || !Array.isArray(links.links) || !Array.isArray(links.proximas))
        throw new Error("invalid_response");
      return { estado: "pronto", links, timezone: config.timezone };
    } catch (e) {
      // 404 = módulo desligado; 403 = papel sem acesso. Nenhum dos dois é erro para quem olha.
      // Falha sem resposta do servidor (rede, resposta torta) também some: a lateral de quem
      // não usa a EasyDental não pode ganhar um aviso de erro por uma integração que não é dela.
      if (
        !(e instanceof EasyDentalUiError) ||
        e.status === undefined ||
        e.status === 404 ||
        e.status === 403
      )
        return { estado: "indisponivel" };
      throw e;
    }
  }, [contactId]);
  const leitura = useLoad(loader);

  const verFicha = async () => {
    setFicha({ carregando: true, erro: "", dados: null });
    try {
      const dados = await easydentalRequest<FichasDoContato>(
        `/ficha?contact_id=${encodeURIComponent(contactId)}`,
      );
      if (!dados || !Array.isArray(dados.pacientes)) throw new Error("invalid_response");
      setFicha({ carregando: false, erro: "", dados });
    } catch (e) {
      setFicha({ carregando: false, erro: errorText(e), dados: null });
    }
  };

  // Primeira leitura: nada na tela (nem título), para a lateral de quem não usa a
  // EasyDental não piscar um bloco que depois some. Só a PRIMEIRA: numa releitura
  // (depois de marcar) os dados anteriores ficam, senão o bloco desmontaria no meio
  // do aviso de "consulta marcada".
  if (!leitura.error && !leitura.data) return null;
  if (leitura.data?.estado === "indisponivel") return null;

  const titulo = <h3 className="text-xs font-semibold text-text">{t("EasyDental")}</h3>;
  if (leitura.error || !leitura.data)
    return (
      <section data-testid="inbox-easydental">
        {titulo}
        <Card className="mt-2 space-y-2 p-3 text-xs">
          <p role="alert">{leitura.error || t("Não foi possível ler a EasyDental agora.")}</p>
          <Button size="sm" variant="outline" onClick={() => void leitura.refresh()}>
            {t("Tentar de novo")}
          </Button>
        </Card>
      </section>
    );

  const { links, timezone } = leitura.data;
  const quando = (iso: string) =>
    new Intl.DateTimeFormat(tag, {
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: timezone || undefined,
    }).format(new Date(iso));
  const situacaoDe: Record<NonNullable<ConsultaDoContato["situacao"]>, string> = {
    pending: t("Aguardando confirmação"),
    confirmed: t("Confirmada"),
    cancelled: t("Cancelada"),
    completed: t("Concluída"),
    no_show: t("Faltou"),
  };
  const abertas = links.proximas.filter(aberta);
  const ultima = links.historico[0] ?? null;
  const detalhe = (c: ConsultaDoContato) =>
    [c.unidade, c.prestador].filter(Boolean).join(" · ") || t("Consulta EasyDental");

  return (
    <section data-testid="inbox-easydental">
      {titulo}
      <Card className="mt-2 space-y-3 p-3 text-sm">
        {links.links.length === 0 ? (
          <>
            <p className="text-xs text-muted-foreground">
              {t("Nenhum paciente da EasyDental ligado a este contato.")}
            </p>
            <Button size="sm" onClick={() => setVinculando(true)}>
              {t("Vincular paciente")}
            </Button>
          </>
        ) : (
          <>
            {abertas.length > 0 ? (
              <ul className="space-y-2" aria-label={t("Consultas marcadas")}>
                {abertas.slice(0, 3).map((c) => (
                  <li key={c.id_agenda_item} className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">{t("Agendado")}</Badge>
                      <span className="font-medium">{quando(c.starts_at)}</span>
                    </div>
                    <p className="text-xs">{detalhe(c)}</p>
                    {c.situacao && (
                      <p className="text-xs text-muted-foreground">{situacaoDe[c.situacao]}</p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="space-y-0.5">
                <p className="font-medium">{t("Sem consulta marcada")}</p>
                {ultima && (
                  <p className="text-xs text-muted-foreground">
                    {t("Última consulta")}: {quando(ultima.starts_at)} · {detalhe(ultima)}
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant={marcando ? "secondary" : "default"}
                aria-expanded={marcando}
                onClick={() => setMarcando((v) => !v)}
              >
                {marcando ? t("Fechar") : t("Marcar próxima consulta")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={ficha?.carregando}
                onClick={() => void verFicha()}
              >
                {t("Dados do paciente")}
              </Button>
            </div>

            {marcando && (
              <EasyDentalVagas
                contactId={contactId}
                pacientes={links.links}
                podeMarcar={podeMarcar}
                onFeito={() => void leitura.refresh()}
              />
            )}

            {ficha?.carregando && (
              <p className="text-xs text-muted-foreground" role="status">
                {t("Lendo na EasyDental…")}
              </p>
            )}
            {ficha?.erro && (
              <p className="text-xs" role="alert">
                {ficha.erro}
              </p>
            )}
            {ficha?.dados && (
              <div className="space-y-2" data-testid="inbox-easydental-ficha">
                {ficha.dados.pacientes.map((p) => {
                  const idade = idadeEm(p.nascimento, new Date());
                  return (
                    <dl key={p.id_paciente} className="space-y-0.5 rounded-md border p-2 text-xs">
                      <dt className="font-medium">
                        {p.nome || `${t("Paciente nº")} ${p.id_paciente}`}
                      </dt>
                      {p.nascimento && (
                        <dd>
                          {t("Nascimento")}:{" "}
                          {new Intl.DateTimeFormat(tag, {
                            dateStyle: "short",
                            timeZone: "UTC",
                          }).format(new Date(p.nascimento))}
                          {idade !== null && ` (${idade} ${t("anos")})`}
                        </dd>
                      )}
                      {p.cpf_mascarado && (
                        <dd>
                          {t("CPF")}: {p.cpf_mascarado}
                        </dd>
                      )}
                      <dd>
                        {t("Convênio")}:{" "}
                        {!p.convenios_lidos
                          ? t("não foi possível ler agora")
                          : p.convenios.length > 0
                            ? p.convenios.join(", ")
                            : t("sem convênio")}
                      </dd>
                    </dl>
                  );
                })}
                {ficha.dados.nao_encontrados.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Paciente ligado à mão, com outro telefone: a EasyDental não o devolveu pelo telefone deste contato.",
                    )}
                  </p>
                )}
                {ficha.dados.pacientes.length === 0 && ficha.dados.nao_encontrados.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    {t("A EasyDental não devolveu dados para este contato.")}
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setGerindo(true)}>
                {t("Confirmar, cancelar ou remarcar")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setVinculando(true)}>
                {t("Trocar ou vincular paciente")}
              </Button>
            </div>
          </>
        )}
      </Card>
      <EasyDentalVincular
        open={vinculando}
        onOpenChange={setVinculando}
        contactId={contactId}
        vinculados={links.links}
        podeAlterar={podeMarcar}
        onMudou={() => {
          // Os dados lidos eram de outro conjunto de pacientes.
          setFicha(null);
          setMarcando(false);
          void leitura.refresh();
        }}
      />
      <EasyDentalConsultas
        open={gerindo}
        onOpenChange={setGerindo}
        contactId={contactId}
        links={links}
        timezone={timezone}
        podeEscrever={podeMarcar}
        podeGerir={podeGerir}
        onMudou={() => void leitura.refresh()}
      />
    </section>
  );
}
