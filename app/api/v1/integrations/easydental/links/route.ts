import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { consultasDoContato } from "@/lib/easydental/agenda";
import { checkConnection } from "@/lib/easydental/errors";
import { desvincularPaciente, vincularPaciente } from "@/lib/easydental/pacientes";
import { getEasyDentalConfig } from "@/lib/easydental/store";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  contatoForaDoAlcance,
  contatoVisivelNaSessao,
  easydentalDesligado,
  easydentalFailure,
  moduloIndisponivel,
} from "../_shared";

export const dynamic = "force-dynamic";

/** Pacientes ligados ao contato + as consultas deles, lidas do espelho local (sem chamar a Agendei). */
export async function GET(req: Request) {
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_links" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const contactId = z.uuid().parse(new URL(req.url).searchParams.get("contact_id"));
    if (!(await contatoVisivelNaSessao(contactId, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const config = await getEasyDentalConfig(auth.org.orgId);
    if (!config.connection_id)
      return ok({ links: [], proximas: [], historico: [], sincronizado_em: null }, { requestId });
    checkConnection(
      config.connection_id,
      req.headers.get("X-EasyDental-Connection") ?? undefined,
      true,
    );
    const db = createAdminClient();
    const consultas = await consultasDoContato(db, auth.org.orgId, config.connection_id, contactId);
    const { data: links, error } = await db
      .from("easydental_patient_links")
      .select("id_paciente,lead_id")
      .eq("organization_id", auth.org.orgId)
      .eq("connection_id", config.connection_id)
      .eq("contact_id", contactId)
      .limit(50);
    if (error) throw new Error("links");
    return ok(
      {
        links: links ?? [],
        proximas: consultas.proximas,
        historico: consultas.historico,
        sincronizado_em: config.last_sync_at,
      },
      { requestId },
    );
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}

/** Desfaz o vínculo paciente ↔ contato. Não apaga nada na EasyDental. */
export async function DELETE(req: Request) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_links" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const params = new URL(req.url).searchParams;
    const input = z
      .strictObject({
        id_paciente: z.coerce.number().int().positive(),
        contact_id: z.uuid(),
      })
      .parse({ id_paciente: params.get("id_paciente"), contact_id: params.get("contact_id") });
    if (!(await contatoVisivelNaSessao(input.contact_id, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const result = await desvincularPaciente(
      {
        organizationId: auth.org.orgId,
        userId: auth.user.id,
        role: auth.org.role,
        requestId,
        ...(req.headers.get("X-EasyDental-Connection")
          ? { expectedConnectionId: req.headers.get("X-EasyDental-Connection") as string }
          : {}),
      },
      input,
    );
    return ok(result, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}

export async function POST(req: Request) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_links" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const input = z
      .strictObject({
        id_paciente: z.number().int().positive(),
        contact_id: z.uuid(),
        lead_id: z.uuid().optional(),
        // Número digitado sem conferência: só a gestão (o domínio recusa o resto).
        manual: z.boolean().optional(),
        // Achado por nome ou CPF: o domínio refaz a busca antes de vincular.
        busca: z
          .strictObject({
            nome: z.string().trim().max(100).optional(),
            cpf: z.string().trim().max(14).optional(),
          })
          .optional(),
      })
      .parse(await req.json());
    if (!(await contatoVisivelNaSessao(input.contact_id, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const result = await vincularPaciente(
      {
        organizationId: auth.org.orgId,
        userId: auth.user.id,
        role: auth.org.role,
        requestId,
        ...(req.headers.get("X-EasyDental-Connection")
          ? { expectedConnectionId: req.headers.get("X-EasyDental-Connection") as string }
          : {}),
      },
      input,
    );
    return ok(result, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
