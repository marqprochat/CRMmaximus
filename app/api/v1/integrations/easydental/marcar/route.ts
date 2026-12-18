import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { marcarConsulta } from "@/lib/easydental/escritas";
import {
  chaveDaIntencao,
  contatoForaDoAlcance,
  contatoVisivelNaSessao,
  contextoDeEscrita,
  easydentalDesligado,
  easydentalFailure,
  moduloIndisponivel,
} from "../_shared";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Marca uma consulta na Agendei, para um paciente já vinculado ao contato.
 *
 * Escreve do outro lado, então: o suporte temporário (só leitura) não passa, o recibo durável
 * é aberto antes de enviar e a resposta diz `confirmado`, `nao_gravou` ou `incerto`. Repetir o
 * mesmo `Idempotency-Key` devolve o mesmo resultado e NUNCA envia de novo.
 */
export async function POST(req: Request) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_marcar" });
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
        dia: z.iso.date(),
        hora: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
        observacao: z.string().trim().max(500).optional(),
      })
      .parse(await req.json());
    if (!(await contatoVisivelNaSessao(input.contact_id, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const resultado = await marcarConsulta(contextoDeEscrita(req, auth, requestId), input, {
      chave: chaveDaIntencao(req),
    });
    return ok(resultado, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
