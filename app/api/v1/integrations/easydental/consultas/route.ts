import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { alterarConfirmacao, remarcarConsulta } from "@/lib/easydental/escritas";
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

const base = {
  contact_id: z.uuid(),
  id_agenda_item: z.number().int().positive(),
};

const corpo = z.discriminatedUnion("acao", [
  z.strictObject({ ...base, acao: z.literal("confirmar") }),
  z.strictObject({ ...base, acao: z.literal("cancelar") }),
  z.strictObject({
    ...base,
    acao: z.literal("remarcar"),
    dia: z.iso.date(),
    hora: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    id_integracao: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{1,64}$/)
      .optional(),
    observacao: z.string().trim().max(500).optional(),
  }),
]);

/**
 * Confirma, cancela ou remarca uma consulta que já está na agenda do contato. Cada ação passa
 * pelo recibo durável (nunca reenvia) e a remarcação só cancela a consulta antiga depois de a
 * nova estar confirmada.
 */
export async function POST(req: Request) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_consultas" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const input = corpo.parse(await req.json());
    if (!(await contatoVisivelNaSessao(input.contact_id, auth.org.orgId)))
      return contatoForaDoAlcance(requestId);
    const ctx = contextoDeEscrita(req, auth, requestId);
    const chave = chaveDaIntencao(req);
    if (input.acao === "remarcar") {
      const { acao: _acao, ...resto } = input;
      return ok(await remarcarConsulta(ctx, resto, { chave }), { requestId });
    }
    return ok(
      await alterarConfirmacao(
        ctx,
        {
          contact_id: input.contact_id,
          id_agenda_item: input.id_agenda_item,
          confirmar: input.acao === "confirmar",
        },
        { chave },
      ),
      { requestId },
    );
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
