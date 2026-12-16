import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { getEasyDentalConfig } from "@/lib/easydental/store";
import { EasyDentalClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "EasyDental" };

export default async function EasyDentalPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const contact = z.uuid().safeParse(params.contact);
  const auth = await requireRole("agent", { resource: "easydental_config" });
  if (!auth.ok) redirect("/app/inbox");
  // Módulo opcional (ADR-0002): sem instalar, a tela não existe — o mesmo 404 das rotas.
  if (!(await moduloLigado(createAdminClient(), "easydental"))) notFound();
  const config = await getEasyDentalConfig(auth.org.orgId);
  return (
    <EasyDentalClient
      initialConfig={config}
      canConfigure={roleAtLeast(auth.org.role, "admin")}
      canManage={roleAtLeast(auth.org.role, "manager")}
      // Vindo da ficha do contato, a tela já abre em Pacientes, com o contato escolhido.
      initialTab={contact.success || params.tab === "pacientes" ? "pacientes" : "config"}
      {...(contact.success ? { initialContactId: contact.data } : {})}
    />
  );
}
