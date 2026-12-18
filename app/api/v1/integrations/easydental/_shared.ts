import { ZodError } from "zod";
import { fail } from "@/lib/api/wrappers";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { EasyDentalDomainError, EasyDentalError } from "@/lib/easydental/errors";

export function easydentalFailure(error: unknown, requestId: string) {
  if (error instanceof EasyDentalDomainError || error instanceof EasyDentalError)
    return fail(error.code, error.message, error.status, { requestId });
  if (error instanceof ZodError || error instanceof SyntaxError)
    return fail("easydental_invalid_input", "Confira os campos informados.", 422, { requestId });
  // Do not reflect database errors, provider response bodies or credentials.
  return fail(
    "easydental_unavailable",
    "Não foi possível concluir a operação EasyDental. Confira a configuração e tente atualizar os dados.",
    503,
    { requestId },
  );
}

/** O módulo `easydental` desligado na instalação: a rota não existe para ninguém (o padrão do Amigo e de cadências). */
export async function easydentalDesligado(): Promise<boolean> {
  return !(await moduloLigado(createAdminClient(), "easydental"));
}

export function moduloIndisponivel(requestId: string) {
  return fail("not_found", "Módulo indisponível.", 404, { requestId });
}

/**
 * O contato vindo do corpo/da query passa pela MESMA porta que o resto do produto
 * usa para mostrar uma ficha: a leitura pela sessão de quem chama, sob a RLS de
 * `contacts`. O domínio lê com o client de serviço; sem esta conferência, o id do
 * contato seria aceito só por estar na organização certa.
 */
export async function contatoVisivelNaSessao(contactId: string, orgId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("contacts")
    .select("id")
    .eq("organization_id", orgId)
    .eq("id", contactId)
    .eq("is_anonymized", false)
    .maybeSingle();
  return !error && !!data;
}

export function contatoForaDoAlcance(requestId: string) {
  return fail("forbidden", "Este contato não está disponível para você.", 403, { requestId });
}

/** O contexto da sessão para as operações de paciente: quem, em que organização e em que conexão a tela estava. */
export function contextoDeEscrita(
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

/**
 * A chave da INTENÇÃO (`Idempotency-Key`). Ela é o que impede o mesmo clique, repetido, de
 * enviar duas vezes: o recibo da operação responde pela chave. Sem o cabeçalho (ou com um valor
 * fora do formato), cada chamada é uma intenção nova.
 */
export function chaveDaIntencao(req: Request): string | undefined {
  const valor = req.headers.get("Idempotency-Key")?.trim();
  return valor && /^[A-Za-z0-9._:-]{8,100}$/.test(valor) ? valor : undefined;
}
