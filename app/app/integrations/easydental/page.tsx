import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { getEasyDentalConfig } from "@/lib/easydental/store";
import { EasyDentalClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "EasyDental" };

export default async function EasyDentalPage() {
  const auth = await requireRole("agent", { resource: "easydental_config" });
  if (!auth.ok) redirect("/app/inbox");
  // Módulo opcional (ADR-0002): sem instalar, a tela não existe — o mesmo 404 das rotas.
  if (!(await moduloLigado(createAdminClient(), "easydental"))) notFound();
  const config = await getEasyDentalConfig(auth.org.orgId);
  return (
    <EasyDentalClient initialConfig={config} canConfigure={roleAtLeast(auth.org.role, "admin")} />
  );
}
