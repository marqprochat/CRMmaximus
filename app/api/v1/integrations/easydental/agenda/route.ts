import { randomUUID } from "node:crypto";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { atualizarAgendaDoPaciente } from "@/lib/easydental/agenda";
import { EasyDentalDomainError, checkConnection } from "@/lib/easydental/errors";
import { loadEasyDentalConnection } from "@/lib/easydental/store";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  contatoForaDoAlcance,
  contatoVisivelNaSessao,
  easydentalDesligado,
  easydentalFailure,
  moduloIndisponivel,
} from "../_shared";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Relê na Agendei a agenda de UM paciente já vinculado ao contato e atualiza o
 * espelho local. Só LÊ do outro lado: nada é gravado na EasyDental.
 */
export async function POST(req: Request) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_agenda" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const input = z
      .strictObject({ id_paciente: z.number().int().positive(), contact_id: z.uuid() })
      .parse(await req.json());
    if (!(await contatoVisivelNaSessao(input.contact_id, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const conexao = await loadEasyDentalConnection(auth.org.orgId);
    if (!conexao)
      throw new EasyDentalDomainError(
        "easydental_not_configured",
        422,
        "Configure a EasyDental antes de atualizar a agenda.",
      );
    checkConnection(conexao.id, req.headers.get("X-EasyDental-Connection") ?? undefined, true);
    const db = createAdminClient();
    // Só o paciente deste contato: o id vindo do corpo não abre a agenda de qualquer um.
    const { data: vinculo, error } = await db
      .from("easydental_patient_links")
      .select("id_paciente")
      .eq("organization_id", auth.org.orgId)
      .eq("connection_id", conexao.id)
      .eq("contact_id", input.contact_id)
      .eq("id_paciente", input.id_paciente)
      .maybeSingle();
    if (error || !vinculo) return contatoForaDoAlcance(requestId);
    const resultado = await atualizarAgendaDoPaciente(
      db,
      {
        id: conexao.id,
        organizationId: auth.org.orgId,
        timezone: conexao.timezone,
        agendei: conexao.agendei,
      },
      input.id_paciente,
      { actor: { type: "user", id: auth.user.id, role: auth.org.role } },
    );
    if (resultado.examined > 0 || resultado.falhas > 0)
      await audit({
        action: "easydental.synced",
        organizationId: auth.org.orgId,
        actorUserId: auth.user.id,
        resourceType: "contact",
        resourceId: input.contact_id,
        requestId,
        metadata: {
          scope: "patient",
          examined: resultado.examined,
          failures: resultado.falhas,
          incomplete: resultado.incompleta,
        },
      });
    return ok(resultado, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
