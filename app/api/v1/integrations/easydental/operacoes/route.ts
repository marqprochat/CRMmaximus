import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  conferirOperacao,
  liberarOperacao,
  operacoesPendentesDoContato,
} from "@/lib/easydental/escritas";
import {
  contatoForaDoAlcance,
  contatoVisivelNaSessao,
  contextoDeEscrita,
  easydentalDesligado,
  easydentalFailure,
  moduloIndisponivel,
} from "../_shared";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** As operações do contato que ficaram sem resposta (`sent`/`uncertain`). Só lê. */
export async function GET(req: Request) {
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_operacoes" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const contactId = z.uuid().parse(new URL(req.url).searchParams.get("contact_id"));
    if (!(await contatoVisivelNaSessao(contactId, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const operacoes = await operacoesPendentesDoContato(
      contextoDeEscrita(req, auth, requestId),
      contactId,
    );
    return ok({ operacoes }, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}

/**
 * `conferir`: lê a agenda e fecha o recibo se achar prova (qualquer agente). `liberar`: a gestão
 * viu na EasyDental que nada foi gravado e libera o alvo para uma nova tentativa (gestão).
 * Nenhuma das duas reenvia a operação.
 */
export async function POST(req: Request) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_operacoes" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const input = z
      .strictObject({
        contact_id: z.uuid(),
        operation_id: z.uuid(),
        acao: z.enum(["conferir", "liberar"]),
      })
      .parse(await req.json());
    if (!(await contatoVisivelNaSessao(input.contact_id, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const ctx = contextoDeEscrita(req, auth, requestId);
    const alvo = { contact_id: input.contact_id, operation_id: input.operation_id };
    return ok(
      input.acao === "conferir"
        ? await conferirOperacao(ctx, alvo)
        : await liberarOperacao(ctx, alvo),
      { requestId },
    );
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
