import { useId, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Link, useLocation } from "react-router";
import { A } from "../ui";
import { RetryButton, StatusChip, statusToneOf } from "../ui/listLayout";
import { mostSeriousTone } from "../ui/statusTones";
import { Reveal } from "../motion/Motion";
import { BusinessEntityLink } from "../business/BusinessEntityLink";
import { businessEntityRouteRegistry, type BusinessEntityType } from "../business/businessEntityRoutes";
import { useBackLabel } from "../navigation/backLabel";
import type { CanonicalFocusTarget } from "../../lib/evidenceLinks";
import { useI18n } from "../../i18n/I18n";
import { documentStatusLabel, statusCodeLabel } from "../../i18n/statusLabels";
import { workspaceCopy } from "../../i18n/workspaceCopy";
import { EVIDENCE_ROWS_SHOWN, evidenceRows, foldsEvidence } from "./evidenceRecords";

export type EvidenceGraphNode = {
  id: string;
  type: string;
  label: string;
  moduleId?: string;
  status?: string;
  riskLevel?: string;
  riskLabel?: string;
  summary?: string;
  route?: string;
  dataLimitations?: string[];
};

export type EvidenceGraphResponse = {
  anchor?: EvidenceGraphNode;
  nodes?: EvidenceGraphNode[];
  riskSignals?: Array<{ type?: string; label?: string; severity?: string; summary?: string; affectedNodes?: string[] }>;
  dataLimitations?: string[];
};

export type EvidenceReturnContext = {
  sourceModule: string;
  sourceEntityType?: string;
  sourceEntityId?: string;
  sourceLabel?: string;
  sourceRoute?: string;
  returnLabel?: string;
  originIntent?: string;
};

export type EvidenceNavigate = (
  moduleId: string,
  focusTarget?: CanonicalFocusTarget | null,
  options?: {
    returnTo?: string;
    entityLabel?: string;
    source?: string;
    returnContext?: EvidenceReturnContext | null;
  }
) => void;

const typeLabels: Record<string, string> = {
  sales_order: "销售订单",
  inventory_item: "库存",
  item: "物料",
  purchase_request: "采购申请",
  rfq: "询价单",
  purchase_order: "采购订单",
  receiving_doc: "收货单",
  supplier: "供应商",
  supplier_invoice: "采购发票",
  exception_case: "异常工单",
  shipment: "发货单",
  customer_invoice: "销售发票",
};

const limitationLabels: Record<string, string> = {
  missing_inventory_allocation: "当前工作区缺少完整库存分配记录",
  missing_purchase_order_links: "当前工作区缺少完整采购订单关联",
  missing_receiving_records: "当前工作区缺少完整收货记录",
  missing_supplier_risk_records: "当前工作区缺少完整供应商风险记录",
  missing_supplier_records: "当前工作区缺少完整供应商资料",
  missing_daily_demand_history: "当前工作区缺少完整日需求历史",
  record_not_found: "未找到对应业务记录。",
  warehouse_runtime_not_connected: "仓库运行时关系尚未接入证据图",
  bin_runtime_not_connected: "库位运行时关系尚未接入证据图",
  receipt_runtime_has_no_records: "当前工作区暂无可关联的收货记录",
  invoice_runtime_has_no_records: "当前工作区暂无可关联的发票记录",
  // business-read-context-service: a reader limited to some warehouses.
  inventory_scoped_to_reader_warehouses: "库存仅包含你可查看的仓库",
  shipments_scoped_to_reader_warehouses: "其他仓库的发货单未列出",
};

// English display copy for this panel. Record labels and summaries from the API
// go through the shared workspace copy; stored values are never rewritten.
const english: Record<string, string> = {
  "销售订单": "Sales order", "库存": "Stock", "物料": "Item", "采购申请": "Purchase request", "询价单": "RFQ", "采购订单": "Purchase order",
  "收货单": "Receipt", "供应商": "Supplier", "采购发票": "Supplier invoice", "异常工单": "Exception case", "业务记录": "Business record",
  "当前工作区缺少完整库存分配记录": "This workspace has incomplete inventory allocation records.",
  "当前工作区缺少完整采购订单关联": "This workspace has incomplete purchase order links.",
  "当前工作区缺少完整收货记录": "This workspace has incomplete receiving records.",
  "当前工作区缺少完整供应商风险记录": "This workspace has incomplete supplier risk records.",
  "当前工作区缺少完整供应商资料": "This workspace has incomplete supplier records.",
  "当前工作区缺少完整日需求历史": "This workspace has incomplete daily demand history.",
  "未找到对应业务记录。": "No matching business record was found.",
  "仓库运行时关系尚未接入证据图": "Warehouse relationships are not in the evidence graph yet.",
  "库位运行时关系尚未接入证据图": "Location relationships are not in the evidence graph yet.",
  "当前工作区暂无可关联的收货记录": "No receiving records in this workspace can be linked.",
  "当前工作区暂无可关联的发票记录": "No invoice records in this workspace can be linked.",
  "库存仅包含你可查看的仓库": "Inventory covers only the warehouses you can see.",
  "其他仓库的发货单未列出": "Shipments from other warehouses are not listed.",
  "发货单": "Shipment", "销售发票": "Customer invoice",
  "需复核": "Needs review", "没有关联的记录。": "No linked records.",
  "正在读取证据链...": "Loading evidence...", "低库存": "Low stock", "接近安全库存": "Near safety stock", "缺货": "Out of stock", "阻塞": "Blocked", "异常": "Exception",
};

function useEvidenceCopy() {
  const { language } = useI18n();
  return (label: string) => {
    // The evidence graph API phrases an unsummarised risk as "<record> 需要复核。".
    const review = language === "en-US" ? /^(.+) 需要复核。$/.exec(label) : null;
    if (review) return `${review[1]} needs review.`;
    return language === "en-US" ? english[label] || workspaceCopy(label, language) : label;
  };
}

// The record's own link, which comes back to this page with the order still open.
function RecordLink({ node }: { node: EvidenceGraphNode }) {
  const t = useEvidenceCopy();
  const location = useLocation();
  const backLabel = useBackLabel();
  const text = node.label ? t(node.label) : node.id;
  if (node.type in businessEntityRouteRegistry) return <BusinessEntityLink entityType={node.type as BusinessEntityType} entityId={node.id} number={node.label}>{text}</BusinessEntityLink>;
  if (!node.route) return <span style={{ color: A.label }}>{text}</span>;
  const back = new URLSearchParams({ returnTo: `${location.pathname}${location.search}`, returnLabel: backLabel() || "" });
  return <Link to={`${node.route}?${back}`} className="rounded-sm font-semibold text-blue-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">{text}</Link>;
}

// What one order's delivery rests on: a line on where it stands, what is at
// risk if anything is, and the records it is linked to, each a line that opens.
export default function EvidenceGraphPanel({ graph, loading, error, onRetry }: {
  graph: EvidenceGraphResponse | null;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
}) {
  const t = useEvidenceCopy();
  const { t: say, language } = useI18n();
  const stateLabel = (type: string, state: string) => documentStatusLabel(type, state, language) || statusCodeLabel(state, language) || t(state);
  // The order whose whole list was asked for; another order opens folded.
  const [wholeOf, setWholeOf] = useState("");
  const restId = useId();
  if (loading) return <p className="text-xs" role="status" style={{ color: A.sub }}>{t("正在读取证据链...")}</p>;
  if (error || !graph) return error ? (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-xs text-amber-700">
      <span>{t(error)}</span>
      {onRetry && <RetryButton onClick={onRetry} className="" />}
    </div>
  ) : null;
  const { anchor, dataLimitations = [] } = graph;
  const { rows, signals } = evidenceRows(graph);
  const folds = foldsEvidence(rows.length);
  const whole = Boolean(anchor?.id) && wholeOf === anchor?.id;
  const line = ({ key, type, node, state }: (typeof rows)[number]) => (
    <li key={key} className="flex min-h-9 items-center gap-3 py-1.5">
      <span className="w-24 shrink-0" style={{ color: A.sub }}>{t(typeLabels[type] || "业务记录")}</span>
      <span className="min-w-0 flex-1 truncate"><RecordLink node={node} /></span>
      {state && <StatusChip label={stateLabel(type, state)} tone={statusToneOf(state)} />}
    </li>
  );
  return (
    <div className="text-xs leading-5" data-testid="evidence-graph-panel">
      {anchor?.summary && signals.length === 0 && <p style={{ color: A.sub }}>{t(anchor.summary)}</p>}
      {signals.map((signal, index) => (
        <p key={`${signal.label}-${index}`} className={`flex items-start gap-1.5 ${mostSeriousTone(`${signal.severity || ""} ${signal.label || ""}`) === "danger" ? "text-red-700" : "text-amber-700"}`} data-testid="evidence-risk-signal">
          <AlertTriangle size={13} className="mt-1" aria-hidden="true" />
          <span>{[signal.label || "需复核", signal.summary].filter(Boolean).map((part) => t(String(part))).join(" · ")}</span>
        </p>
      ))}
      {rows.length ? (
        <div className="mt-1" data-testid="evidence-records">
          <ul className="divide-y divide-slate-100">{(folds ? rows.slice(0, EVIDENCE_ROWS_SHOWN) : rows).map(line)}</ul>
          {folds && <div id={restId}><Reveal open={whole}><ul className="divide-y divide-slate-100 border-t border-slate-100">{rows.slice(EVIDENCE_ROWS_SHOWN).map(line)}</ul></Reveal></div>}
          {folds && !whole && (
            <button type="button" onClick={() => setWholeOf(anchor?.id || "")} aria-expanded={false} aria-controls={restId} data-testid="evidence-show-all"
              className="min-h-9 rounded-sm font-semibold text-blue-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
              {say("ai.v2.showAll", { count: rows.length })}
            </button>
          )}
        </div>
      ) : <p className="mt-1" style={{ color: A.sub }}>{t("没有关联的记录。")}</p>}
      {dataLimitations.length > 0 && <p className="mt-2 text-[11px]" style={{ color: A.sub }} data-testid="evidence-data-limitations">{dataLimitations.map((code) => t(limitationLabels[code] || code)).join(" ")}</p>}
    </div>
  );
}
