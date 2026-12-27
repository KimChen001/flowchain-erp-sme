import { ChartColumn, ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { A } from "../../../components/ui";

// What stands out on the open report, in the report's own figures
// (src/modules/reports/reportInsights.ts). Said by the assistant when it is
// opened there, never as cards on the report (owner, 2026-12-22).
export type ReportFinding = { id: string; attention: boolean; text: string; path?: string };

/** Short enough to read at a glance; what needs attention comes first. */
export const REPORT_FINDING_LIMIT = 3;
export const openingFindings = (findings: ReportFinding[]) => [...findings].sort((a, b) => Number(b.attention) - Number(a.attention)).slice(0, REPORT_FINDING_LIMIT);

/** One line; pressing it opens the records behind the figure. */
export function ReportFindingRow({ finding, onOpen }: { finding: ReportFinding; onOpen?: () => void }) {
  const row = "flex min-h-11 w-full items-center gap-2.5 px-3 py-2.5 text-left text-[13px] leading-snug";
  const content = <>
    <ChartColumn size={15} className="shrink-0" style={{ color: finding.attention ? "#B45309" : A.blue }} aria-hidden />
    <span className="min-w-0 flex-1">{finding.text}</span>
  </>;
  if (!finding.path) return <div data-testid="ai-report-finding" className={row} style={{ color: A.label }}>{content}</div>;
  return (
    <Link to={finding.path} onClick={onOpen} data-testid="ai-report-finding" className={`${row} hover:bg-slate-50`} style={{ color: A.label }}>
      {content}
      <ChevronRight size={14} className="shrink-0" style={{ color: A.gray1 }} aria-hidden />
    </Link>
  );
}
