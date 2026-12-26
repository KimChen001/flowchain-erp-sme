import { A, Chip } from "../../components/ui";
import {
  listTableCardsRef,
  tableBodyTextClass,
  tableMinSmClass,
  tableScrollClass,
  tdNameClass,
  tdNowrapClass,
  tdNumericClass,
  thClass,
} from "../../components/ui/workbenchTable";
import type { PaymentTerm, TaxCode, WarehouseBin } from "../../types/scm";
import type { MasterDataTableTab } from "./Page";
import { BusinessEntityLink } from "../../components/business/BusinessEntityLink";
import { RecordCell, StatusChip, listRowClass, listRowStyle } from "../../components/ui/listLayout";
import { dueDateRule, NOT_PROVIDED, orNotProvided, formatPercent, taxTypeLabel, useMasterDataCopy } from "./masterDataCopy";

function statusStyle(status: string) {
  if (["启用", "已认证", "可用"].includes(status)) return { color: A.green, bg: "#f0faf4" };
  if (["停用", "冻结", "高"].includes(status)) return { color: A.red, bg: "#fff1f0" };
  return { color: A.orange, bg: "#fff8f0" };
}

// A record in use is the usual case, so only one that is not says so.
function OffChip({ status }: { status: string }) {
  const { copy } = useMasterDataCopy();
  return status === "启用" ? null : <span className="ml-2"><StatusChip label={copy(status)} tone="neutral" /></span>;
}

function BoolText({ value }: { value: boolean }) {
  const { copy } = useMasterDataCopy();
  return <span style={{ color: value ? A.green : A.gray2 }}>{copy(value ? "Yes" : "No")}</span>;
}

function HeaderRow({ labels }: { labels: string[] }) {
  const { copy } = useMasterDataCopy();
  return (
    <thead><tr style={{ borderBottom: "0.5px solid rgba(0,0,0,0.06)" }}>
      {labels.map((label) => <th key={label} className={thClass} style={{ color: A.gray1 }}>{copy(label)}</th>)}
    </tr></thead>
  );
}

// Items and suppliers have their own workbenches (ItemMasterWorkbench and the
// supplier pages), so this component only renders the remaining reference
// tables.
export default function MasterDataTables({
  tab,
  warehouses,
  taxCodes,
  paymentTerms,
}: {
  tab: Exclude<MasterDataTableTab, "items" | "suppliers">;
  warehouses: WarehouseBin[];
  taxCodes: TaxCode[];
  paymentTerms: PaymentTerm[];
}) {
  const { copy, language, locale } = useMasterDataCopy();

  if (tab === "warehouses") {
    // A column no warehouse has a value for is left out, and "Available"
    // shows only when some warehouse is not, so a short list is not mostly
    // dashes. Every dash is the same muted grey.
    const has = (pick: (item: WarehouseBin) => unknown) => warehouses.some((item) => { const value = pick(item); return value !== null && value !== undefined && value !== "" && value !== 0; });
    const columns: Array<{ label: string; show: boolean; cell: (item: WarehouseBin) => React.ReactNode; className?: string }> = [
      { label: "Warehouse", show: true, className: tdNameClass, cell: (item) => <RecordCell under={[item.warehouseCode]}><BusinessEntityLink entityType="warehouse" entityId={item.warehouseId || item.warehouseCode}>{item.warehouseName || item.warehouseCode}</BusinessEntityLink></RecordCell> },
      { label: "Zone", show: has((item) => item.zone), cell: (item) => orNotProvided(item.zone) },
      { label: "Bin", show: has((item) => item.bin), cell: (item) => item.bin ? <BusinessEntityLink entityType="bin" entityId={item.bin}>{item.bin}</BusinessEntityLink> : NOT_PROVIDED },
      { label: "Capacity", show: has((item) => item.capacity), className: tdNumericClass, cell: (item) => item.capacity ? item.capacity.toLocaleString(locale) : NOT_PROVIDED },
      { label: "Utilization", show: has((item) => item.capacity), className: tdNumericClass, cell: (item) => item.capacity ? <span style={{ color: item.utilization > 0.85 ? A.red : A.label }}>{formatPercent(item.utilization, locale)}</span> : NOT_PROVIDED },
      { label: "Temperature requirement", show: has((item) => item.temperatureRequirement), cell: (item) => orNotProvided(item.temperatureRequirement) },
      { label: "QA status", show: true, cell: (item) => { const style = statusStyle(item.qaStatus); return <Chip label={item.qaStatus} color={style.color} bg={style.bg} />; } },
      { label: "Available", show: warehouses.some((item) => !item.available), cell: (item) => <BoolText value={item.available} /> },
      { label: "Owner", show: has((item) => item.owner), cell: (item) => orNotProvided(item.owner) },
    ];
    const shown = columns.filter((column) => column.show);
    return (
      <div className={tableScrollClass} ref={listTableCardsRef}>
        <table className={shown.length > 7 ? tableMinSmClass : `w-full text-left ${tableBodyTextClass}`}>
          <HeaderRow labels={shown.map((column) => column.label)} />
          <tbody>{warehouses.map((item, index) => (
            <tr key={`${item.warehouseCode}-${item.bin}`} style={{ borderBottom: index < warehouses.length - 1 ? "0.5px solid rgba(0,0,0,0.04)" : "none" }}>
              {shown.map((column) => <td key={column.label} className={column.className || tdNowrapClass} style={column.className ? undefined : { color: A.sub }}>{column.cell(item)}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
    );
  }

  if (tab === "tax-codes") {
    return (
      <div className={tableScrollClass} ref={listTableCardsRef}>
        <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
          <HeaderRow labels={["Tax code", "Tax rate", "Tax type", "Region"]} />
          <tbody>{taxCodes.map((item, index) => (
              <tr key={item.code} className={listRowClass} style={listRowStyle(index, taxCodes.length)}>
                <td className={`${tdNameClass} w-full max-w-0`}>
                  <RecordCell title={[item.name, item.code, item.description].filter(Boolean).join(" · ")} under={[item.code, item.description]}>
                    <BusinessEntityLink entityType="tax_code" entityId={item.code}>{item.name || item.code}</BusinessEntityLink>
                    {item.isDefault && <span className="ml-2"><StatusChip label={copy("Default")} tone="info" /></span>}
                    <OffChip status={item.status} />
                  </RecordCell>
                </td>
                <td className={tdNumericClass} style={{ color: A.sub }}>{formatPercent(item.rate, locale)}</td>
                <td className={tdNowrapClass} style={{ color: A.sub }}>{taxTypeLabel(item.type, language)}</td>
                <td className={tdNowrapClass} style={{ color: A.sub }}>{orNotProvided(item.region)}</td>
              </tr>
          ))}</tbody>
        </table>
      </div>
    );
  }

  return (
    <div className={tableScrollClass} ref={listTableCardsRef}>
      <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
        <HeaderRow labels={["Payment term", "Net days", "Discount rule", "Due date rule"]} />
        <tbody>{paymentTerms.map((item, index) => (
            <tr key={item.code} className={listRowClass} style={listRowStyle(index, paymentTerms.length)}>
              <td className={`${tdNameClass} w-full max-w-0`}>
                <RecordCell title={[item.name, item.code, item.description].filter(Boolean).join(" · ")} under={[item.code, item.description]}>
                  <BusinessEntityLink entityType="payment_term" entityId={item.code}>{item.name || item.code}</BusinessEntityLink>
                  <OffChip status={item.status} />
                </RecordCell>
              </td>
              <td className={tdNumericClass} style={{ color: A.sub }}>{item.netDays}</td>
              <td className={tdNowrapClass} style={{ color: A.sub }}>{orNotProvided(item.discountRule)}</td>
              <td className={tdNowrapClass} style={{ color: A.sub }}>{item.dueDateRule || dueDateRule(item.netDays, language)}</td>
            </tr>
        ))}</tbody>
      </table>
    </div>
  );
}
