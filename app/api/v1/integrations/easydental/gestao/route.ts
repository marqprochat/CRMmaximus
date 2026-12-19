import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { consultarGestao } from "@/lib/easydental/personaleasy/gestao";
import { easydentalDesligado, easydentalFailure, moduloIndisponivel } from "../_shared";

export const dynamic = "force-dynamic";
// A primeira chamada ao PersonalEasy (Render) pode levar dezenas de segundos com a instância dormindo.
export const maxDuration = 60;

const query = z.object({
  relatorio: z.enum(["unidades", "agendamentos", "producao"]),
  dt_inicio: z.string().max(10).optional(),
  dt_termino: z.string().max(10).optional(),
  nm_unidade: z.string().max(100).optional(),
  nm_prestador: z.string().max(100).optional(),
});

/**
 * Relatórios de gestão lidos ao vivo do PersonalEasy. Só lê e NÃO persiste nada: por isso não
 * há `requireSupportWrite` (o suporte temporário, que só lê, pode ver) nem linha de auditoria
 * de mutação. Gerente ou administrador; o serviço confere o papel de novo.
 */
export async function GET(req: Request) {
  const requestId = randomUUID();
  const auth = await requireRole("manager", { requestId, resource: "easydental_gestao" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const params = query.parse(Object.fromEntries(new URL(req.url).searchParams));
    const conexao = req.headers.get("X-EasyDental-Connection");
    const tabela = await consultarGestao(
      {
        organizationId: auth.org.orgId,
        role: auth.org.role,
        ...(conexao ? { expectedConnectionId: conexao } : {}),
      },
      params,
    );
    return ok(tabela, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
