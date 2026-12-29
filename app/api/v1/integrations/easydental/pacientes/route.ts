import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { buscarPacientesDoContato, buscarPacientesPorDados } from "@/lib/easydental/pacientes";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  contatoForaDoAlcance,
  contatoVisivelNaSessao,
  contextoDeEscrita,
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

/**
 * Procura por nome ou CPF (paciente cadastrado com outro telefone). Também só lê; é
 * POST porque CPF e nome não podem ir na URL, que fica em log de servidor e de proxy.
 */
export async function POST(req: Request) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_pacientes" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const input = z
      .strictObject({
        contact_id: z.uuid(),
        nome: z.string().trim().max(100).optional(),
        cpf: z.string().trim().max(14).optional(),
      })
      .parse(await req.json());
    if (!(await contatoVisivelNaSessao(input.contact_id, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const candidatos = await buscarPacientesPorDados(
      contextoDeEscrita(req, auth, requestId),
      input.contact_id,
      { nome: input.nome, cpf: input.cpf },
    );
    return ok({ candidatos }, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
