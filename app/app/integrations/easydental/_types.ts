import type { ConsultaDoContato } from "@/lib/easydental/agenda";
import type { ProfissionalParaVagas, VagasConsultadas } from "@/lib/easydental/vagas";

export type { EasyDentalSafeConfig } from "@/lib/easydental/store";
export type { CandidatoPaciente } from "@/lib/easydental/pacientes";
export type { FichasDoContato } from "@/lib/easydental/ficha";
export type { ConsultaDoContato };
export type { ProfissionalParaVagas, VagasConsultadas };

export interface ProfissionaisParaVagas {
  profissionais: ProfissionalParaVagas[];
}

export type Tab = "config" | "pacientes" | "gestao";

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
