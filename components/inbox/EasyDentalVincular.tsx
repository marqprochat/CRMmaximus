"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { easydentalRequest, errorText } from "@/app/app/integrations/easydental/_api";
import type { CandidatoPaciente, VinculoDoContato } from "@/app/app/integrations/easydental/_types";

type Busca = { nome: string } | { cpf: string };

/** O que a pessoa digitou: onze números (com ou sem pontuação) é CPF; o resto é nome. */
export function lerBusca(texto: string): Busca | null {
  const limpo = texto.trim();
  if (/^[\d.\-\s]+$/.test(limpo)) {
    const cpf = limpo.replace(/\D/g, "");
    return cpf.length === 11 ? { cpf } : null;
  }
  return limpo.length >= 3 ? { nome: limpo } : null;
}

/**
 * VINCULAR O PACIENTE SEM SAIR DA CONVERSA. Ao abrir, já procura pelo telefone do
 * contato; quem está cadastrado com outro número é achado por nome ou CPF — e aí o
 * vínculo pede uma segunda confirmação, porque nada além da pessoa garante que é ele.
 */
export function EasyDentalVincular({
  open,
  onOpenChange,
  contactId,
  vinculados,
  podeAlterar,
  onMudou,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contactId: string;
  vinculados: VinculoDoContato[];
  /** Falso no suporte somente-leitura: a tela mostra, mas não vincula nem desvincula. */
  podeAlterar: boolean;
  onMudou: () => void;
}) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("Vincular paciente da EasyDental")}</DialogTitle>
          <DialogDescription>
            {t("Nada é cadastrado nem alterado na EasyDental.")}
          </DialogDescription>
        </DialogHeader>
        {/* Só monta com o diálogo aberto: fechar descarta a busca e o que foi digitado. */}
        <Corpo
          contactId={contactId}
          vinculados={vinculados}
          podeAlterar={podeAlterar}
          onMudou={onMudou}
        />
      </DialogContent>
    </Dialog>
  );
}

function Corpo({
  contactId,
  vinculados,
  podeAlterar,
  onMudou,
}: {
  contactId: string;
  vinculados: VinculoDoContato[];
  podeAlterar: boolean;
  onMudou: () => void;
}) {
  const t = useT();
  const [texto, setTexto] = useState("");
  const [achados, setAchados] = useState<{
    lista: CandidatoPaciente[];
    busca: Busca | null;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  const [confirmando, setConfirmando] = useState<number | null>(null);
  const [desvinculando, setDesvinculando] = useState<number | null>(null);
  // Só a busca mais recente escreve na tela (a do telefone pode responder depois).
  const geracao = useRef(0);

  const procurar = useCallback(
    async (busca: Busca | null) => {
      const atual = ++geracao.current;
      setPending(true);
      setError("");
      setConfirmando(null);
      setAchados(null);
      try {
        const r = busca
          ? await easydentalRequest<{ candidatos: CandidatoPaciente[] }>("/pacientes", "POST", {
              contact_id: contactId,
              ...busca,
            })
          : await easydentalRequest<{ candidatos: CandidatoPaciente[] }>(
              `/pacientes?contact_id=${encodeURIComponent(contactId)}`,
            );
        if (!r || !Array.isArray(r.candidatos)) throw new Error("invalid_response");
        if (atual === geracao.current) setAchados({ lista: r.candidatos, busca });
      } catch (e) {
        if (atual === geracao.current) setError(errorText(e));
      } finally {
        if (atual === geracao.current) setPending(false);
      }
    },
    [contactId],
  );

  useEffect(() => {
    let ativo = true;
    queueMicrotask(() => {
      if (ativo) void procurar(null);
    });
    return () => {
      ativo = false;
    };
  }, [procurar]);

  const vincular = async (idPaciente: number) => {
    setPending(true);
    setError("");
    setAviso("");
    try {
      const r = await easydentalRequest<{ agenda_pendente: boolean }>("/links", "POST", {
        id_paciente: idPaciente,
        contact_id: contactId,
        ...(achados?.busca ? { busca: achados.busca } : {}),
      });
      setAviso(
        r.agenda_pendente
          ? t("Paciente vinculado. A agenda dele ainda não foi lida por completo.")
          : t("Paciente vinculado."),
      );
      setConfirmando(null);
      onMudou();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };

  const desvincular = async (idPaciente: number) => {
    setPending(true);
    setError("");
    setAviso("");
    try {
      await easydentalRequest<{ unlinked: boolean }>(
        `/links?contact_id=${encodeURIComponent(contactId)}&id_paciente=${idPaciente}`,
        "DELETE",
      );
      setDesvinculando(null);
      setAviso(t("Paciente desvinculado."));
      onMudou();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };

  const busca = lerBusca(texto);
  const nomeDe = (id: number) => achados?.lista.find((c) => c.id_paciente === id)?.nome;

  return (
    <div className="space-y-4 text-sm">
      {vinculados.length > 0 && (
        <section aria-label={t("Ligados a este contato")} className="space-y-2">
          <h3 className="text-xs font-semibold">{t("Ligados a este contato")}</h3>
          <ul className="space-y-2">
            {vinculados.map((v) => (
              <li
                key={v.id_paciente}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3"
              >
                <span>{nomeDe(v.id_paciente) || `${t("Paciente nº")} ${v.id_paciente}`}</span>
                {desvinculando === v.id_paciente ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-xs">
                      {t("As consultas dele saem da ficha deste contato.")}
                    </span>
                    <Button
                      size="sm"
                      disabled={pending}
                      onClick={() => void desvincular(v.id_paciente)}
                    >
                      {t("Sim, desvincular")}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setDesvinculando(null)}>
                      {t("Voltar")}
                    </Button>
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending || !podeAlterar}
                    onClick={() => setDesvinculando(v.id_paciente)}
                  >
                    {t("Desvincular")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (busca) void procurar(busca);
        }}
      >
        <label className="min-w-0 grow space-y-1">
          <span className="text-xs font-semibold">{t("Procurar por nome ou CPF")}</span>
          <Input value={texto} maxLength={100} onChange={(e) => setTexto(e.target.value)} />
        </label>
        <Button type="submit" disabled={pending || !busca}>
          {t("Buscar")}
        </Button>
      </form>

      {pending && (
        <p role="status" className="text-xs text-muted-foreground">
          {t("Lendo na EasyDental…")}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-md border p-3">
          {error}
        </p>
      )}
      {aviso && (
        <p role="status" className="rounded-md border p-3">
          {aviso}
        </p>
      )}

      {achados && (
        <section aria-label={t("Pacientes encontrados")} className="space-y-2">
          <h3 className="text-xs font-semibold">
            {achados.busca ? t("Resultado da busca") : t("Pelo telefone deste contato")}
          </h3>
          {achados.lista.length === 0 && (
            <p>
              {achados.busca
                ? t("Nenhum paciente encontrado. Confira o que foi digitado.")
                : t("Nenhum paciente com este telefone. Procure por nome ou CPF.")}
            </p>
          )}
          <ul className="space-y-2">
            {achados.lista.map((c) => {
              const ligadoAqui = vinculados.some((v) => v.id_paciente === c.id_paciente);
              const deOutro = !!c.vinculado_ao_contato && c.vinculado_ao_contato !== contactId;
              const nome = c.nome ?? `${t("Paciente nº")} ${c.id_paciente}`;
              return (
                <li
                  key={c.id_paciente}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3"
                >
                  <div>
                    <p className="font-medium">{nome}</p>
                    <p className="text-xs text-muted-foreground">
                      {[
                        c.nascimento ? `${t("Nascimento:")} ${c.nascimento}` : null,
                        c.cpf_mascarado ? `${t("CPF:")} ${c.cpf_mascarado}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {deOutro && (
                      <p className="text-xs text-destructive">
                        {t("Já está ligado a outro contato.")}
                      </p>
                    )}
                  </div>
                  {confirmando === c.id_paciente ? (
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-xs">
                        {t("O telefone não confere. É esta a pessoa?")}
                      </span>
                      <Button
                        size="sm"
                        disabled={pending}
                        onClick={() => void vincular(c.id_paciente)}
                      >
                        {t("Sim, vincular")}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setConfirmando(null)}>
                        {t("Voltar")}
                      </Button>
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      disabled={pending || !podeAlterar || ligadoAqui || deOutro}
                      onClick={() =>
                        achados.busca ? setConfirmando(c.id_paciente) : void vincular(c.id_paciente)
                      }
                    >
                      {ligadoAqui ? t("Já vinculado") : t("Vincular")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
