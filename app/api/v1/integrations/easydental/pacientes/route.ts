import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { buscarPacientesDoContato } from "@/lib/easydental/pacientes";
import {
  contatoForaDoAlcance,
  contatoVisivelNaSessao,
  easydentalDesligado,
  easydentalFailure,
  moduloIndisponivel,
} from "../_shared";

export const dynamic = "force-dynamic";

/** Candidatos na Agendei pelo telefone do contato. Só lê: nada é gravado, nem lá nem aqui. */
export async function GET(req: Request) {
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_pacientes" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const contactId = z.uuid().parse(new URL(req.url).searchParams.get("contact_id"));
    if (!(await contatoVisivelNaSessao(contactId, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const candidatos = await buscarPacientesDoContato(
      {
        organizationId: auth.org.orgId,
        userId: auth.user.id,
        role: auth.org.role,
        requestId,
        ...(req.headers.get("X-EasyDental-Connection")
          ? { expectedConnectionId: req.headers.get("X-EasyDental-Connection") as string }
          : {}),
      },
      contactId,
    );
    return ok({ candidatos }, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
