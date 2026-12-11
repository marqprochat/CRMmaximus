import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { AMBIENTES } from "@/lib/easydental/ambientes";
import { checkConnection } from "@/lib/easydental/errors";
import {
  disconnectEasyDental,
  getEasyDentalConfig,
  saveEasyDentalConfig,
} from "@/lib/easydental/store";
import { audit } from "@/lib/audit";
import { ok } from "@/lib/api/wrappers";
import { easydentalDesligado, easydentalFailure, moduloIndisponivel } from "./_shared";

export const dynamic = "force-dynamic";
const semEspaco = (max: number) => z.string().trim().min(1).max(max).regex(/^\S+$/);
const configInput = z.strictObject({
  ambiente: z.enum(AMBIENTES).optional(),
  bearer: semEspaco(8192).optional(),
  parceiro: semEspaco(64).optional(),
  personaleasy_api_key: semEspaco(512).optional(),
  personaleasy_client_id: semEspaco(64).optional(),
  active: z.boolean().optional(),
  timezone: z.string().min(1).max(100).optional(),
});

export async function GET() {
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "easydental_config" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    return ok(await getEasyDentalConfig(auth.org.orgId), { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
export async function PUT(req: Request) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "easydental_config" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const input = configInput.parse(await req.json());
    const current = await getEasyDentalConfig(auth.org.orgId);
    // Trocar a credencial cria conexão nova; qualquer outra alteração vale só para a conexão que a tela viu.
    if (current.connection_id && input.bearer === undefined)
      checkConnection(
        current.connection_id,
        req.headers.get("X-EasyDental-Connection") ?? undefined,
        true,
      );
    const result = await saveEasyDentalConfig(auth.org.orgId, auth.user.id, input);
    await audit({
      action: "easydental.configured",
      organizationId: auth.org.orgId,
      actorUserId: auth.user.id,
      resourceType: "easydental_connection",
      resourceId: result.connection_id,
      requestId,
      metadata: {
        active: result.active,
        ambiente: result.ambiente,
        credential_replaced: input.bearer !== undefined,
        personaleasy_replaced: input.personaleasy_api_key !== undefined,
      },
    });
    return ok(result, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
export async function DELETE(req: Request) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "easydental_config" });
  if (!auth.ok) return auth.response;
  if (await easydentalDesligado()) return moduloIndisponivel(requestId);
  try {
    const current = await getEasyDentalConfig(auth.org.orgId);
    if (current.connection_id)
      checkConnection(
        current.connection_id,
        req.headers.get("X-EasyDental-Connection") ?? undefined,
        true,
      );
    await disconnectEasyDental(auth.org.orgId);
    await audit({
      action: "easydental.disconnected",
      organizationId: auth.org.orgId,
      actorUserId: auth.user.id,
      resourceType: "easydental_connection",
      requestId,
    });
    return ok({ disconnected: true }, { requestId });
  } catch (error) {
    return easydentalFailure(error, requestId);
  }
}
