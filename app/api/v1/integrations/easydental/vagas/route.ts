import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { consultarVagas, profissionaisParaVagas } from "@/lib/easydental/vagas";
import {
  contatoForaDoAlcance,
  contatoVisivelNaSessao,
  easydentalDesligado,
  easydentalFailure,
  moduloIndisponivel,
} from "../_shared";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

function contexto(
  req: Request,
  auth: { org: { orgId: string; role: string }; user: { id: string } },
  requestId: string,
) {
  const conexao = req.headers.get("X-EasyDental-Connection");
  return {
    organizationId: auth.org.orgId,
    userId: auth.user.id,
    role: auth.org.role,
    requestId,
    ...(conexao ? { expectedConnectionId: conexao } : {}),
  };
}

/** Profissionais de quem se pode consultar as vagas. Só lê. */
export async function GET(req: Request) {
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_vagas" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const contactId = z.uuid().parse(new URL(req.url).searchParams.get("contact_id"));
    if (!(await contatoVisivelNaSessao(contactId, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const profissionais = await profissionaisParaVagas(contexto(req, auth, requestId), contactId);
    return ok({ profissionais }, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}

/**
 * Datas (sem `dia`) ou horários de um dia (com `dia`) livres de um profissional. É POST porque
 * a Agendei exige abrir uma reserva para listar, e isso conta como efeito do outro lado: o
 * suporte temporário, que só lê, não passa. Nada é marcado.
 */
export async function POST(req: Request) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_vagas" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const input = z
      .strictObject({
        contact_id: z.uuid(),
        id_paciente: z.number().int().positive(),
        id_integracao: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9-]{1,64}$/),
        dia: z.iso.date().optional(),
      })
      .parse(await req.json());
    if (!(await contatoVisivelNaSessao(input.contact_id, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const vagas = await consultarVagas(contexto(req, auth, requestId), input);
    return ok(vagas, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
