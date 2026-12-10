import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { AMBIENTES } from "@/lib/easydental/ambientes";
import { EasyDentalDomainError } from "@/lib/easydental/errors";
import {
  loadEasyDentalConnection,
  testarAgendei,
  testarPersonalEasy,
} from "@/lib/easydental/store";
import { ok } from "@/lib/api/wrappers";
import { easydentalDesligado, easydentalFailure, moduloIndisponivel } from "../_shared";

export const dynamic = "force-dynamic";
const semEspaco = (max: number) => z.string().trim().min(1).max(max).regex(/^\S+$/);
const testInput = z.strictObject({
  ambiente: z.enum(AMBIENTES).optional(),
  bearer: semEspaco(8192).optional(),
  parceiro: semEspaco(64).optional(),
  personaleasy_api_key: semEspaco(512).optional(),
  personaleasy_client_id: semEspaco(64).optional(),
});

/**
 * "Testar conexão": prova a credencial informada na tela — ou, sem nada digitado,
 * a já salva — SEM gravar. Quem testa é quem pode configurar (admin).
 */
export async function POST(req: Request) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "easydental_config" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const input = testInput.parse(await req.json());
    const saved = await loadEasyDentalConnection(auth.org.orgId);
    const digitouAgendei =
      input.bearer !== undefined || input.parceiro !== undefined || input.ambiente !== undefined;
    const agendei = digitouAgendei
      ? input.bearer && input.parceiro && input.ambiente
        ? { bearer: input.bearer, parceiro: input.parceiro, ambiente: input.ambiente }
        : null
      : (saved?.agendei ?? null);
    if (!agendei)
      throw new EasyDentalDomainError(
        "easydental_not_configured",
        422,
        "Informe o ambiente, o token e o identificador do parceiro para testar a conexão.",
      );
    const agenda = await testarAgendei(agendei);
    const digitouPersonalEasy =
      input.personaleasy_api_key !== undefined || input.personaleasy_client_id !== undefined;
    const personaleasy = digitouPersonalEasy
      ? input.personaleasy_api_key && input.personaleasy_client_id
        ? { apiKey: input.personaleasy_api_key, clientId: input.personaleasy_client_id }
        : null
      : (saved?.personaleasy ?? null);
    if (digitouPersonalEasy && !personaleasy)
      throw new EasyDentalDomainError(
        "easydental_not_configured",
        422,
        "Informe a chave e o ID do cliente do PersonalEasy.",
      );
    if (personaleasy) await testarPersonalEasy(personaleasy);
    return ok(
      {
        valid: true,
        ambiente: agendei.ambiente,
        prestadores: agenda.prestadores,
        personaleasy: personaleasy !== null,
      },
      { requestId },
    );
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
