import { A, FoldCard } from "../../../components/ui";
import { useI18n } from "../../../i18n/I18n";
import { useWarehouseNames } from "../../../lib/useWarehouseNames";
import { useReturnsCopy } from "../returnsCopy";
import { useReturnFormat } from "./returnsKit";

// Who did what to a return and when, newest last, and the stock movements it
// made. One line, the last thing someone did, until it is opened.
export default function ReturnActivity({ rows, movements = [] }: { rows: any[]; movements?: any[] }) {
  const { copy, codeLabel } = useReturnsCopy();
  const { formatDateTime } = useI18n();
  const format = useReturnFormat();
  const warehouseName = useWarehouseNames();
  const last = rows[rows.length - 1] || movements[movements.length - 1];
  if (!last) return null;
  return (
    <FoldCard title={copy("Activity")} line={`${codeLabel(last.action || last.movementType)} · ${formatDateTime(last.occurredAt || last.createdAt)}`} data-testid="return-evidence" toggleTestId="return-evidence-toggle">
      <div className="space-y-3">
        {rows.map((row) => (
          <div key={row.id} className="flex gap-3 border-l-2 border-blue-200 pl-3">
            <div className="w-40 shrink-0 text-xs tabular-nums" style={{ color: A.sub }}>{formatDateTime(row.occurredAt || row.createdAt)}</div>
            <div className="text-sm"><span className="font-medium">{codeLabel(row.action)}</span>{row.actor?.name ? <span style={{ color: A.sub }}> · {row.actor.name}</span> : null}{row.metadata?.reason ? <span style={{ color: A.sub }}> · {row.metadata.reason}</span> : null}</div>
          </div>
        ))}
        {movements.map((row) => (
          <div key={row.id} className="flex gap-3 border-l-2 border-teal-200 pl-3" data-movement-type={row.movementType}>
            <div className="w-40 shrink-0 text-xs tabular-nums" style={{ color: A.sub }}>{formatDateTime(row.occurredAt)}</div>
            <div className="text-sm"><span className="font-medium">{codeLabel(row.movementType)}</span><span style={{ color: A.sub }}> · {Number(row.quantityIn) > 0 ? `+${format.quantity(row.quantityIn)}` : `−${format.quantity(row.quantityOut)}`}{row.warehouseId ? ` · ${warehouseName(row.warehouseId)}` : ""}</span></div>
          </div>
        ))}
      </div>
    </FoldCard>
  );
}
