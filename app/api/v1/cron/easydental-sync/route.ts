/**
 * GET/POST /api/v1/cron/easydental-sync — o robô do módulo opcional `easydental`.
 *
 * A Agendei não tem webhook: a cada 10 minutos (agendado em
 * `docker/scheduler/entrypoint.sh`) uma conexão ativa por vez relê a agenda
 * (7 dias atrás até 90 à frente, em janelas de até 30 dias por prestador). É de
 * 10 em 10, e não de 5 como o Amigo, porque a Agendei exige uma chamada por
 * prestador. Só LÊ: nada é gravado na EasyDental.
 *
 * ANTI-MORTE: a fila anda por `last_attempt_at`, então a conexão que falha vai
 * para o fim e tenta de novo na próxima volta, sem tirar a vez das outras; a
 * falha fica em `last_error`, que a tela de configuração mostra com o próximo
 * passo ("teste a conexão"), e vai ao log com a organização.
 *
 * Módulo desligado na instalação: a rodada sai antes de tocar em qualquer tabela.
 * Rodada que não mexeu em nada não audita (CLAUDE.md, seção de audit log).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { reconciliarPendentes } from "@/lib/easydental/escritas";
import { syncEasyDental } from "@/lib/easydental/sync";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { STATUS_OPERANTE, ehOperante } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Um pouco menos que o intervalo do agendamento, para a conexão não perder a vez por segundos. */
const INTERVALO_MIN_MS = 540_000;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }
  const db = createAdminClient();
  if (!(await moduloLigado(db, "easydental")))
    return ok({ pulado: "modulo_desligado" }, { requestId });

  const { data, error } = await db
    .from("easydental_connections")
    .select(
      "organization_id,organizations!easydental_connections_organization_id_fkey!inner(status)",
    )
    .eq("active", true)
    .eq("organizations.status", STATUS_OPERANTE)
    .or(
      `last_attempt_at.is.null,last_attempt_at.lt.${new Date(Date.now() - INTERVALO_MIN_MS).toISOString()}`,
    )
    .order("last_attempt_at", { nullsFirst: true })
    .limit(1);
  if (error) {
    logger.error("[easydental-sync] leitura das conexões falhou", {
      codigo: error.code,
      requestId,
    });
    return fail("internal_error", "Failed to read EasyDental connections.", 500, { requestId });
  }

  let examined = 0;
  let ignored = 0;
  let failed = 0;
  let reconciled = 0;
  const inicio = Date.now();
  for (const row of data ?? []) {
    const org = Array.isArray(row.organizations) ? row.organizations[0] : row.organizations;
    if (!ehOperante(org?.status)) continue;
    try {
      const result = await syncEasyDental(row.organization_id, requestId);
      examined += result.examined;
      ignored += result.ignored;
      if (result.examined > 0)
        void audit({
          action: "easydental.synced",
          organizationId: row.organization_id,
          bypassedRls: true,
          requestId,
          metadata: { examined: result.examined, ignored: result.ignored },
        });
    } catch {
      failed++;
      logger.warn("[easydental-sync] sincronização falhou; a conexão volta ao fim da fila", {
        organization_id: row.organization_id,
        requestId,
      });
    }
    // Escrita que ficou sem resposta (marcar, confirmar, cancelar): só CONFERE na agenda e fecha
    // com prova. Nunca reenvia. Roda mesmo se o sync falhou, e respeita o teto de tempo do cron.
    try {
      const rodada = await reconciliarPendentes(
        row.organization_id,
        requestId,
        new Date(),
        inicio + 50_000,
      );
      reconciled += rodada.confirmadas;
    } catch {
      logger.warn("[easydental-sync] conferência das escritas pendentes falhou", {
        organization_id: row.organization_id,
        requestId,
      });
    }
  }
  return ok({ examined, ignored, failed, reconciled }, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
