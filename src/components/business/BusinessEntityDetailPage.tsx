import { useEffect, useMemo, useState } from "react";
import { useDetailCrumb } from "../navigation/detailCrumb";
import { listAddress } from "../navigation/usePlaceMemory";
import { ArrowLeft } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router";
import type { AppRouteDefinition } from "../../app/routeRegistry";
import { apiJson } from "../../lib/api-client";
import { DocumentNumber, isDocumentNumberType, useDocumentNumber } from "../../lib/documentNumbers";
import { formatDateTimeInTimeZone, formatLocaleAmount } from "../../lib/format";
import { paymentTermLabel } from "../../modules/master-data/masterDataFormat";
import { useI18n } from "../../i18n/I18n";
import { DELIVERY_NOTES } from "../../modules/sales/deliveryData";
import { SIGN_RECEIPTS } from "../../modules/sales/receiptData";
import { INVENTORY_ADJUSTMENTS } from "../../modules/inventory/adjustmentData";
import { A, Card, SectionHeader } from "../ui";
import { StatusChip, backLinkClass, listButtonClass, statusToneOf } from "../ui/listLayout";
import { useRouteAvailability } from "../../app/routeAvailability";
import { BusinessEntityLink } from "./BusinessEntityLink";
import { businessEntityCopy } from "./businessEntityCopy";
import { PaymentTermUsers } from "./PaymentTermUsers";
import { CustomerBalanceFacts, CustomerActions, CustomerRelatedRecords, useCustomerOwed, type CustomerSummary } from "./CustomerRelatedRecords";
import { businessEntityRouteRegistry, type BusinessEntityType } from "./businessEntityRoutes";
import { LoadingRecord } from "../ui/loading";

type RecordValue = Record<string, unknown>;

// Field labels as [English, Chinese]. Display only; record keys and values are never translated.
const LABELS: Record<string, [string, string]> = {
  id: ["System ID", "系统 ID"], pr: ["Purchase request", "采购申请编号"], po: ["PO number", "PO 编号"], grn: ["GRN number", "GRN 编号"],
  invoice: ["Invoice number", "发票编号"], invoiceNumber: ["Invoice number", "发票编号"], matchId: ["Match number", "匹配号"],
  statementNo: ["Statement number", "对账单号"], settlementNo: ["Settlement number", "结算单号"], supplier: ["Supplier", "供应商"],
  supplierCode: ["Supplier code", "供应商编号"], code: ["Code", "编号"], name: ["Name", "名称"], type: ["Type", "类型"],
  created: ["Created", "创建日期"], createdAt: ["Created", "创建时间"], updatedAt: ["Last updated", "最近更新时间"],
  createdDate: ["Created", "创建日期"], confirmedDate: ["Confirmed", "确认日期"], settlementDate: ["Settlement date", "结算日期"],
  invoiceDate: ["Invoice date", "发票日期"], dueDate: ["Due date", "到期日期"], periodStart: ["Period start", "对账开始"],
  periodEnd: ["Period end", "对账结束"], currency: ["Currency", "币种"], defaultCurrency: ["Default currency", "默认币种"],
  status: ["Status", "状态"], matchStatus: ["Match status", "匹配状态"], settlementStatus: ["Settlement status", "结算状态"],
  owner: ["Owner", "负责人"], requester: ["Requester", "申请人"], buyer: ["Buyer", "采购负责人"],
  amount: ["Amount", "金额"], subtotal: ["Subtotal", "税前金额"], tax: ["Tax", "税额"], total: ["Total", "含税金额"],
  poAmount: ["PO amount", "PO 金额"], grnAmount: ["GRN amount", "GRN 金额"], invoiceAmount: ["Invoice amount", "发票金额"],
  orderedQuantity: ["Ordered quantity", "订购数量"], receivedQuantity: ["Received quantity", "收货数量"], invoiceQuantity: ["Invoiced quantity", "发票数量"],
  poUnitPrice: ["PO unit price", "PO 单价"], invoiceUnitPrice: ["Invoice unit price", "发票单价"], priceVariance: ["Price variance", "价格差异"],
  quantityVariance: ["Quantity variance", "数量差异"], taxVariance: ["Tax variance", "税额差异"], freightVariance: ["Freight variance", "运费差异"],
  totalVariance: ["Total variance", "总差异"], toleranceRule: ["Tolerance rule", "容差规则"], comments: ["Comments", "备注"], notes: ["Comments", "备注"],
  relatedPo: ["PO", "PO"], relatedGrn: ["GRN", "GRN"], reconciliationStatement: ["Statement", "对账单"], invoiceAmountTotal: ["Invoice amount", "发票金额"],
  creditAmount: ["Credit amount", "贷项金额"], adjustmentAmount: ["Adjustment amount", "调整金额"], actualSettlementAmount: ["Settled amount", "实际结算金额"],
  totalInvoiceAmount: ["Invoice amount", "发票金额"], totalPayableAmount: ["Payable amount", "应付金额"], totalPaidAmount: ["Paid amount", "已付金额"],
  totalAdjustmentAmount: ["Adjustment amount", "调整金额"], totalVarianceAmount: ["Variance amount", "差异金额"], openBalance: ["Open balance", "期初/未结余额"],
  dueAmount: ["Amount due", "到期应付"], overdueAmount: ["Overdue amount", "逾期金额"],
  label: ["Name", "名称"], rate: ["Rate", "税率"], taxType: ["Tax type", "税种"], region: ["Region", "地区"],
  isDefault: ["Default", "默认"], days: ["Days", "天数"], contact: ["Contact", "联系人"], phone: ["Phone", "电话"],
  email: ["Email", "邮箱"], address: ["Address", "地址"], paymentTerms: ["Payment terms", "付款条款"], paymentTermsId: ["Payment terms", "付款条款"], creditStatus: ["Credit status", "信用状态"],
  country: ["Country", "国家/地区"],
};

// Internal bookkeeping fields that are not business information.
// The row version and tenant are bookkeeping, not business information.
// Status is beside the name, and comments are under the fields.
const HIDDEN_KEYS = new Set(["lines", "history", "invoices", "sourceType", "parentId", "recordId", "version", "tenantId", "status", "comments", "notes"]);

// Stored codes shown as labels. The stored value itself is never changed.
const VALUE_LABELS: Record<string, [string, string]> = {
  active: ["Active", "启用"], inactive: ["Inactive", "停用"], draft: ["Draft", "草稿"], archived: ["Archived", "已归档"],
  sales_tax: ["Sales tax", "销售税"], vat: ["VAT", "增值税"], exempt: ["Exempt", "免税"], warehouse: ["Warehouse", "仓库"], bin: ["Location", "库位"],
};
// Terms a record has no value for were never agreed, so say so instead of "—".
const NOT_RECORDED_KEYS = new Set(["paymentTerms", "paymentTermsId"]);
const CODE_KEYS = new Set(["status", "matchStatus", "settlementStatus", "taxType", "type", "creditStatus"]);

const COPY = {
  yes: ["Yes", "是"], no: ["No", "否"], notRecorded: ["Not recorded", "未记录"], loading: ["Loading {label}…", "正在读取 {label}…"], notFound: ["{label} {id} was not found", "未找到 {label} {id}"],
  notFoundHint: ["This number does not exist, so it is shown as missing instead of as a link.", "该编号不存在，已按缺失对象处理，没有伪装为可用链接。"],
  related: ["Related records", "关联业务对象"], back: ["Back to {label} {id}", "返回 {label} {id}"], stockHere: ["Stock here", "查看库存"],
  lines: ["Lines", "行级明细"], history: ["History", "操作历史"], historyUpdate: ["Status updated", "业务状态更新"], system: ["System", "系统"],
} satisfies Record<string, [string, string]>;

const MONEY_KEYS = /amount|subtotal|tax|total|balance|price|spend/i;
// Whole words only: "count" must not match discountAmount or accountBalance.
const NON_MONEY_WORDS = new Set(["rate", "percent", "percentage", "ratio", "quantity", "qty", "count"]);
const keyWords = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s_-]+/).map((word) => word.toLowerCase());
const NON_MONEY_KEYS = { test: (key: string) => keyWords(key).some((word) => NON_MONEY_WORDS.has(word)) };
type FormatContext = { locale: string; currency: string; zh: boolean; timezone?: string };

function formatValue(key: string, value: unknown, { locale, currency, zh, timezone }: FormatContext) {
  if (value == null || value === "") return NOT_RECORDED_KEYS.has(key) ? COPY.notRecorded[zh ? 1 : 0] : "—";
  if (typeof value === "boolean") return (value ? COPY.yes : COPY.no)[zh ? 1 : 0];
  // A tax rate is stored as a fraction (0.0825); show it as a percent without losing digits.
  if (key === "rate" && typeof value === "number") return value.toLocaleString(locale, { style: "percent", maximumFractionDigits: 4 });
  if (typeof value === "string" && CODE_KEYS.has(key) && VALUE_LABELS[value]) return VALUE_LABELS[value][zh ? 1 : 0];
  // Money shows a symbol only when the record carries its own currency.
  if (typeof value === "number") return MONEY_KEYS.test(key) && !NON_MONEY_KEYS.test(key)
    ? formatLocaleAmount(value, currency, locale, { maximumFractionDigits: 2 })
    : value.toLocaleString(locale, { maximumFractionDigits: 6 });
  if (Array.isArray(value)) return value.join(zh ? "、" : ", ") || "—";
  if (typeof value === "object") return JSON.stringify(value);
  // Stored timestamps ("2026-11-08T06:02:35.150Z") read as dates and times.
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return formatDateTimeInTimeZone(value, locale, timezone);
  if (typeof value === "string" && NOT_RECORDED_KEYS.has(key)) return paymentTermLabel(value, zh ? "zh-CN" : "en-US");
  return String(value);
}

function syncRecord(entityType: BusinessEntityType, id: string): RecordValue | null {
  const candidates: Partial<Record<BusinessEntityType, RecordValue[]>> = {
    delivery_note: DELIVERY_NOTES as unknown as RecordValue[],
    sign_receipt: SIGN_RECEIPTS as unknown as RecordValue[],
    inventory_adjustment: INVENTORY_ADJUSTMENTS as unknown as RecordValue[],
  };
  const keys: Partial<Record<BusinessEntityType, string[]>> = {
    rfq: ["id"], purchase_order: ["po", "id"], receiving_doc: ["grn", "id"], supplier_invoice: ["invoiceNumber", "id"],
    three_way_match: ["matchId", "id"], reconciliation_statement: ["statementNo", "id"], settlement_document: ["settlementNo", "id"],
    supplier: ["code", "name"], item: ["sku", "id"], customer: ["code", "name"], delivery_note: ["deliveryNo", "id"],
    sign_receipt: ["receiptNo", "id"], inventory_adjustment: ["adjustmentNo", "id"], credit_memo: ["creditMemoNo", "id"],
  };
  return candidates[entityType]?.find((row) => (keys[entityType] || ["id"]).some((key) => String(row[key] || "") === id)) || null;
}

function relatedLinks(entityType: BusinessEntityType, record: RecordValue) {
  const links: Array<{ type: BusinessEntityType; id: string; label: string }> = [];
  const add = (type: BusinessEntityType, id: unknown, label: string) => { if (typeof id === "string" && id && id !== "—") links.push({ type, id, label }); };
  add("supplier", record.supplierCode || record.supplier, businessEntityRouteRegistry.supplier.label);
  add("purchase_order", record.relatedPo || record.po, businessEntityRouteRegistry.purchase_order.label);
  add("receiving_doc", record.relatedGrn || record.grn, businessEntityRouteRegistry.receiving_doc.label);
  add("supplier_invoice", record.invoiceNumber || record.invoice, businessEntityRouteRegistry.supplier_invoice.label);
  add("reconciliation_statement", record.reconciliationStatement, "对账单");
  return links.filter((link, index, rows) => rows.findIndex((candidate) => candidate.type === link.type && candidate.id === link.id) === index);
}

export function BusinessEntityDetailPage({ route }: { route: AppRouteDefinition }) {
  const location = useLocation();
  const id = decodeURIComponent(location.pathname.split("/").filter(Boolean).at(-1) || "");
  const entityType = route.entityType as BusinessEntityType;
  const [params] = useSearchParams();
  const { locale, language, timezone } = useI18n();
  const zh = language === "zh-CN";
  const text = (key: keyof typeof COPY, vars: Record<string, string> = {}) =>
    Object.entries(vars).reduce((out, [name, value]) => out.replaceAll(`{${name}}`, value), COPY[key][zh ? 1 : 0]);
  const fieldLabel = (key: string) => LABELS[key]?.[zh ? 1 : 0] || key;
  const [record, setRecord] = useState<RecordValue | null>(() => syncRecord(entityType, id));
  const masterDetailEndpoints: Partial<Record<BusinessEntityType, { url: string; key: string }>> = {
    item: { url: `/api/master-data/items/${encodeURIComponent(id)}`, key: "item" },
    supplier: { url: `/api/master-data/suppliers/${encodeURIComponent(id)}`, key: "supplier" },
    customer: { url: `/api/master-data/customers/${encodeURIComponent(id)}`, key: "customer" },
    warehouse: { url: `/api/master-data/warehouses/${encodeURIComponent(id)}`, key: "warehouse" },
    bin: { url: `/api/master-data/bins/${encodeURIComponent(id)}`, key: "warehouse" },
    payment_term: { url: `/api/master-data/payment-terms/${encodeURIComponent(id)}`, key: "paymentTerm" },
    tax_code: { url: `/api/master-data/tax-codes/${encodeURIComponent(id)}`, key: "taxCode" },
  };
  const [loading, setLoading] = useState(entityType === "purchase_request" || entityType === "sales_order" || Boolean(masterDetailEndpoints[entityType]));

  useEffect(() => {
    let active = true;
    if (entityType === "purchase_request") {
      apiJson<RecordValue[]>("/api/purchase-requests").then((payload) => {
        if (active) setRecord(payload.find((row) => String(row.pr || row.id) === id) || null);
      }).finally(() => { if (active) setLoading(false); });
    } else if (entityType === "sales_order") {
      // One order by its id or number, however old: the list holds only the newest.
      apiJson<{ order: RecordValue }>(`/api/sales-demand/orders/${encodeURIComponent(id)}`).then((payload) => {
        if (active) setRecord(payload.order || null);
      }).catch(() => { if (active) setRecord(null); }).finally(() => { if (active) setLoading(false); });
    } else if (masterDetailEndpoints[entityType]) {
      const endpoint = masterDetailEndpoints[entityType]!;
      apiJson<RecordValue>(endpoint.url).then((payload) => {
        if (active) setRecord((payload[endpoint.key] as RecordValue) || null);
      }).catch(() => { if (active) setRecord(null); }).finally(() => { if (active) setLoading(false); });
    } else {
      setRecord(syncRecord(entityType, id));
      setLoading(false);
    }
    return () => { active = false; };
  }, [entityType, id]);

  const routeInfo = businessEntityRouteRegistry[entityType];
  const requestedReturnTo = params.get("returnTo") || "";
  const returnTo = requestedReturnTo.startsWith("/app/") ? requestedReturnTo : listAddress(routeInfo.listPath);
  const returnLabel = businessEntityCopy(params.get("returnLabel") || routeInfo.returnLabel, language);
  const entityLabel = businessEntityCopy(routeInfo.label, language);
  const lines = useMemo(() => Array.isArray(record?.lines) ? record?.lines as RecordValue[] : [], [record]);
  const history = useMemo(() => Array.isArray(record?.history) ? record?.history as RecordValue[] : [], [record]);
  // The internal id is left out when the record has a code or a name to go by.
  // A field without a value is left out, except terms, which say so.
  const fields = useMemo(() => record ? Object.entries(record).filter(([key, value]) => !HIDDEN_KEYS.has(key) && typeof value !== "object" && (NOT_RECORDED_KEYS.has(key) || (value != null && value !== "" && value !== false)) && !(key === "id" && [record.code, record.customerCode, record.supplierCode, record.sku, record.name, record.warehouseName, record.label].some((named) => typeof named === "string" && named.trim()))) : [], [record]);
  const links = useMemo(() => record ? relatedLinks(entityType, record) : [], [entityType, record]);
  const recordCurrency = String(record?.currency || record?.defaultCurrency || "");
  // A purchase request, RFQ or purchase order is named by its document number; the id stays in the address.
  const shownId = useDocumentNumber(isDocumentNumberType(entityType) ? entityType : null, id, typeof record?.number === "string" ? record.number : null) || id;
  // A master record (customer, warehouse, tax code) is named by its name, with
  // its code beside the type; the id stays in the address.
  const nameOf = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : "";
  const recordName = isDocumentNumberType(entityType) ? "" : nameOf(record?.name) || nameOf(record?.customerName) || nameOf(record?.supplierName) || nameOf(record?.itemName) || nameOf(record?.warehouseName) || nameOf(record?.label);
  const recordCode = nameOf(record?.code) || nameOf(record?.customerCode) || nameOf(record?.supplierCode) || nameOf(record?.sku) || (entityType === "payment_term" || entityType === "tax_code" ? nameOf(record?.id) : "");
  const heading = recordName || shownId;
  useDetailCrumb(record ? heading : null);
  // A customer's page also shows its orders, invoices and balance, and starts
  // a new order for it (CustomerRelatedRecords).
  const customer: CustomerSummary | null = entityType === "customer" && record
    ? { id: String(record.id || id), code: recordCode, name: recordName, status: String(record.status || "active") }
    : null;
  const owed = useCustomerOwed(customer);
  const canOpenRoute = useRouteAvailability();
  // What the heading already says is not said again as a field.
  const facts = fields.filter(([key, value]) => ![heading, recordCode].includes(String(value)) && !(key === "type" && (entityType === "warehouse" || entityType === "bin")));
  const remark = nameOf(record?.comments) || nameOf(record?.notes);

  const back = <Link to={returnTo} className={backLinkClass}><ArrowLeft size={13} />{returnLabel}</Link>;
  if (loading) return <LoadingRecord back={back} label={text("loading", { label: entityLabel })} testId="business-entity-loading" />;
  if (!record) return <Card className="p-8" data-testid="business-entity-detail"><Link to={returnTo} className="text-sm text-blue-600 hover:underline">← {returnLabel}</Link><h2 className="mt-5 text-lg font-semibold">{text("notFound", { label: entityLabel, id: shownId })}</h2><p className="mt-2 text-sm" style={{ color: A.gray1 }}>{text("notFoundHint")}</p></Card>;

  const status = String(record.status || record.matchStatus || record.settlementStatus || "active");
  const format = { locale, currency: recordCurrency, zh, timezone };
  return (
    <div className="space-y-4" data-testid="business-entity-detail" data-entity-type={entityType}>
      {back}
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h1 className="fc-page-title tabular-nums" style={{ color: A.label }}>{heading}</h1>
              <StatusChip label={formatValue("status", status, format)} tone={statusToneOf(status)} />
            </div>
            <div className="mt-1 text-xs" style={{ color: A.sub }}>{entityLabel}{recordName && recordCode && recordCode !== heading ? ` · ${recordCode}` : ""}</div>
          </div>
          {entityType === "warehouse" && canOpenRoute("inventory:stock") && <Link to={`/app/inventory/stock?warehouseId=${encodeURIComponent(String(record.id || id))}`} className={listButtonClass.secondary}>{text("stockHere")}</Link>}
        </div>
        {customer && <CustomerActions customer={customer} />}
        {(customer || facts.length > 0) && (
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-[repeat(auto-fill,minmax(136px,1fr))]">
            {customer && <CustomerBalanceFacts customer={customer} owed={owed} />}
            {facts.map(([key, value]) => (
              <div key={key} className="min-w-0">
                <dt className="fc-caption font-medium" style={{ color: A.gray2 }}>{fieldLabel(key)}</dt>
                <dd className="mt-1 break-words text-xs font-semibold" style={{ color: A.label }}>{formatValue(key, value, format)}</dd>
              </div>
            ))}
          </dl>
        )}
        {remark && <p className="mt-4 text-xs leading-5" style={{ color: A.sub }}>{remark}</p>}
      </Card>

      {customer && <CustomerRelatedRecords customer={customer} owed={owed} />}

      {links.length > 0 && <Card className="p-5"><SectionHeader title={text("related")} /><div className="flex flex-wrap gap-2">{links.map((link) => <BusinessEntityLink key={`${link.type}-${link.id}`} entityType={link.type} entityId={link.id} returnLabel={text("back", { label: entityLabel, id: shownId })} className="inline-flex rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs">{businessEntityCopy(link.label, language)} · {isDocumentNumberType(link.type) ? <DocumentNumber type={link.type} id={link.id} /> : link.id}</BusinessEntityLink>)}</div></Card>}

      {entityType === "payment_term" && record && <PaymentTermUsers code={id} name={nameOf(record.name) || nameOf(record.label)} />}

      {lines.length > 0 && <Card><div className="px-5 pt-5"><SectionHeader title={text("lines")} /></div><div className="overflow-x-auto"><table className="w-full min-w-[900px] text-xs"><thead><tr style={{ borderBottom: `1px solid ${A.border}` }}>{Object.keys(lines[0]).slice(0, 10).map((key) => <th key={key} className="px-4 py-3 text-left font-semibold whitespace-nowrap" style={{ color: A.gray1 }}>{fieldLabel(key)}</th>)}</tr></thead><tbody>{lines.map((line, index) => <tr key={String(line.lineId || index)} style={{ borderBottom: `1px solid ${A.border}` }}>{Object.keys(lines[0]).slice(0, 10).map((key) => <td key={key} className="px-4 py-3 whitespace-nowrap" style={{ color: A.label }}>{formatValue(key, line[key], { locale, currency: String(line.currency || recordCurrency), zh, timezone })}</td>)}</tr>)}</tbody></table></div></Card>}

      {history.length > 0 && (
        <Card className="p-5">
          <SectionHeader title={text("history")} />
          <ol className="space-y-3 text-xs">
            {history.map((item, index) => (
              <li key={index}>
                <div className="font-semibold" style={{ color: A.label }}>{String(item.action || text("historyUpdate"))}</div>
                <div className="mt-0.5" style={{ color: A.sub }}>{String(item.time || item.date || "—")} · {String(item.operator || record.owner || text("system"))}</div>
              </li>
            ))}
          </ol>
        </Card>
      )}
      {/* "Back to …" is said once, above the record. */}
    </div>
  );
}
