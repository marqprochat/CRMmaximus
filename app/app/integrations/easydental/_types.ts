import type { ConsultaDoContato } from "@/lib/easydental/agenda";

export type { EasyDentalSafeConfig } from "@/lib/easydental/store";
export type { CandidatoPaciente } from "@/lib/easydental/pacientes";
export type { ConsultaDoContato };

export type Tab = "config" | "pacientes";

export interface VinculoDoContato {
  id_paciente: number;
  lead_id: string | null;
}

export interface LinksDoContato {
  links: VinculoDoContato[];
  proximas: ConsultaDoContato[];
  historico: ConsultaDoContato[];
  sincronizado_em: string | null;
}
