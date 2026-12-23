import { A, Card } from "../../../components/ui";
import { useI18n } from "../../../i18n/I18n";
import { useWarehouseNames } from "../../../lib/useWarehouseNames";
import { useReturnsCopy } from "../returnsCopy";
import { useReturnFormat } from "./returnsKit";

// Who did what to a return and when, newest last, and the stock movements it
// made.
export default function ReturnActivity({ rows, movements = [] }: { rows: any[]; movements?: any[] }) {
  const { copy, codeLabel } = useReturnsCopy();
  const { formatDateTime } = useI18n();
  const format = useReturnFormat();
  const warehouseName = useWarehouseNames();
  if (!rows.length && !movements.length) return null;
  return (
    <Card className="p-4" data-testid="return-evidence">
      <h2 className="fc-section-title mb-3" style={{ color: A.label }}>{copy("Activity")}</h2>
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
    </Card>
  );
}
