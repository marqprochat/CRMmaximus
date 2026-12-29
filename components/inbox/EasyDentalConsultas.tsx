"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/hooks/i18n/useT";
import { EasyDentalAgenda } from "@/app/app/integrations/easydental/_agenda";
import { EasyDentalVagas } from "@/app/app/integrations/easydental/_vagas";
import type { ConsultaDoContato, LinksDoContato } from "@/app/app/integrations/easydental/_types";

/**
 * Confirmar, cancelar e remarcar sem sair da conversa. São os MESMOS blocos da tela da
 * integração: as regras (confirmação em dois cliques, operação sem resposta) moram lá.
 */
export function EasyDentalConsultas({
  open,
  onOpenChange,
  contactId,
  links,
  timezone,
  podeEscrever,
  podeGerir,
  onMudou,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contactId: string;
  links: LinksDoContato;
  timezone: string;
  podeEscrever: boolean;
  podeGerir: boolean;
  onMudou: () => void;
}) {
  const t = useT();
  const [remarcando, setRemarcando] = useState<ConsultaDoContato | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) setRemarcando(null);
        onOpenChange(v);
      }}
    >
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("Consultas na EasyDental")}</DialogTitle>
          <DialogDescription>
            {t("Confirmar, cancelar e remarcar valem na EasyDental.")}
          </DialogDescription>
        </DialogHeader>
        {remarcando && (
          <EasyDentalVagas
            contactId={contactId}
            pacientes={links.links}
            podeMarcar={podeEscrever}
            remarcando={remarcando}
            onCancelarRemarcacao={() => setRemarcando(null)}
            onFeito={() => {
              setRemarcando(null);
              onMudou();
            }}
          />
        )}
        <EasyDentalAgenda
          contactId={contactId}
          data={links}
          timezone={timezone}
          canRefresh={podeEscrever}
          canWrite={podeEscrever}
          canManage={podeGerir}
          onRefreshed={onMudou}
          onRemarcar={setRemarcando}
        />
      </DialogContent>
    </Dialog>
  );
}
