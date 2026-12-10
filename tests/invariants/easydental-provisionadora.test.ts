/** ADR-0002: as tabelas da EasyDental só nascem quando o dono instala o módulo. */
import { moldeDeProvisionadora } from "./molde-de-provisionadora";
const TABELAS = [
  "easydental_connections",
  "easydental_credentials",
  "easydental_prestadores",
  "easydental_patient_links",
  "easydental_appointment_links",
  "easydental_operations",
  "easydental_reservas",
];
moldeDeProvisionadora({ modulo: "easydental", tabelas: TABELAS, protecaoPropria: TABELAS });
