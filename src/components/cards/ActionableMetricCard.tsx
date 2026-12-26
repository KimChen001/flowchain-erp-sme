import type React from "react";
import { Link } from "react-router";
import { A, Card } from "../ui";
import { useWorkspaceCopy } from "../../i18n/useWorkspaceCopy";
import { useI18n } from "../../i18n/I18n";

// A number and its name, in one row with the others (.fc-metric in theme.css
// lays the row out). What the number counts is on hover and read out, not
// drawn: with an icon, an arrow and a line of explanation, five cards filled
// the first screen (owner 12/26). `icon` is no longer drawn.
export function ActionableMetricCard({
  label,
  value,
  description,
  to,
  color,
  state,
}: {
  label: string;
  value: string;
  description: string;
  to: string;
  icon?: React.ElementType;
  color?: string;
  state?: Record<string, unknown>;
}) {
  const copy = useWorkspaceCopy();
  const { formatNumber } = useI18n();
  // A bare count reads with the workspace's digit grouping: 5760 → 5,760.
  // Amounts and labels arrive formatted and pass through.
  value = /^-?\d{4,}$/.test(value) ? formatNumber(Number(value)) : value;
  return (
    <Link
      to={to}
      state={state}
      title={copy(description)}
      className="fc-metric group block rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
      aria-label={`${copy(label)}: ${value}, ${copy(description)}`}
    >
      <Card className="fc-metric-card h-full px-3.5 py-2.5" data-testid="metric-card">
        {/* A long value (a currency total) steps down a size when its card is
            narrow (two cards to a row on a phone) and wraps rather than run
            past the card; short values keep the KPI size. */}
        <div className="@container min-w-0">
          <div className={`fc-kpi-value [overflow-wrap:anywhere] ${value.length > 9 ? "@max-[200px]:text-[18px] @max-[200px]:leading-6 @max-[135px]:text-[16px] @max-[135px]:leading-5" : ""}`} style={{ color: color === A.red && /[1-9]/.test(value) ? A.red : A.label }}>{value}</div>
          <div className="fc-label" style={{ color: A.sub }}>{copy(label)}</div>
        </div>
      </Card>
    </Link>
  );
}
