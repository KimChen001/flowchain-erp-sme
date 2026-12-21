import { unitLabel } from "../../i18n/unitLabels";

// Report rows carry stock units as recorded ("pcs"); a chart's category name
// may end with one, as in "84077 (pcs)" (report-dashboard-visuals.mjs). The
// unit is shown in the interface language; the SKU and the stored unit code
// are not changed.
export function withUnitLabel(name: string, units: string[] | undefined, language: string) {
  for (const unit of units || []) {
    const suffix = ` (${unit})`;
    if (unit && name.endsWith(suffix)) return `${name.slice(0, -suffix.length)} (${unitLabel(unit, language)})`;
  }
  return name;
}
