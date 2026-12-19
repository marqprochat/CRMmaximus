import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { fichaDosPacientesDoContato } from "@/lib/easydental/ficha";
import {
  contatoForaDoAlcance,
  contatoVisivelNaSessao,
  easydentalDesligado,
  easydentalFailure,
  moduloIndisponivel,
} from "../_shared";

export const dynamic = "force-dynamic";

/**
 * O que a EasyDental sabe dos pacientes ligados a este contato (nome, nascimento,
 * CPF mascarado, convênio). Só lê: nada é gravado, nem lá nem aqui — o cuidado
 * é o mesmo da procura por telefone, porque é a mesma chamada à Agendei.
 */
export async function GET(req: Request) {
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_ficha" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const contactId = z.uuid().parse(new URL(req.url).searchParams.get("contact_id"));
    if (!(await contatoVisivelNaSessao(contactId, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const ficha = await fichaDosPacientesDoContato(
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
    return ok(ficha, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
