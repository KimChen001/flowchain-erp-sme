import { Fragment, useEffect, useMemo, useState } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import { motion } from "motion/react";
import { useSearchParams } from "react-router";
import { A, Card, SegmentedControl } from "../../components/ui";
import { Reveal } from "../../components/motion/Motion";
import { listTableCardsRef, tableBodyTextClass } from "../../components/ui/workbenchTable";
import { typography } from "../../components/ui/typography";
import { RefreshButton, listButtonClass, listHeadRowStyle } from "../../components/ui/listLayout";
import { EntityLink } from "../../components/business/EntityLink";
import { ApiError, apiJson } from "../../lib/api-client";
import { useI18n } from "../../i18n/I18n";
import { PageHelp } from "../ai-assistant/PageHelp";
import { ReportDateInput } from "../reports/ReportDateInput";
import { formatCalendarDay } from "../../lib/format";

// Supplier delivery performance per delivery (the lines of one PO with one
// original promised date), measured against that date
// (server/domain/supplier-scorecard.mjs). Shown on the supplier detail page and
// in Reports › Supplier analytics.

type Interval = { low: number; high: number } | null;
type LineRate = { count: number; of: number; rate: number | null; interval: Interval };
type MoneyByCurrency = Array<{ currency: string | null; amount: number }>;
export type ScorecardLine = {
  purchaseOrderId: string; purchaseOrderLineId: string; sku: string; itemName: string; unit: string;
  orderedQuantity: number; receivedQuantity: number; rejectedQuantity: number; acceptedByPromise?: number;
  originalPromisedDate: string | null; currentPromisedDate: string | null; revised: boolean;
  firstReceiptDay: string | null; fullDay: string | null; closed: boolean; closedDay?: string | null; acceptedQuantity: number; receipts: Array<{ receivingDocumentId: string; day: string; accepted: number; rejected: number }>;
  onTime?: boolean; onTimeCurrent?: boolean; early?: boolean; inFull?: boolean | null; inFullPending?: boolean; otif?: boolean | null; otifCurrent?: boolean; daysLate?: number; overdueUndelivered?: boolean;
  currency: string | null; amount: number | null;
};
// One delivery: the lines of one PO with one original promised date, judged together.
export type ScorecardObligation = {
  obligationId: string; purchaseOrderId: string; originalPromisedDate: string; lines: ScorecardLine[];
  onTime: boolean; onTimeCurrent: boolean; early: boolean; inFull: boolean | null; inFullPending: boolean; otif: boolean | null; otifCurrent: boolean;
  daysLate: number; overdueUndelivered: boolean; revised: boolean; lastFirstReceiptDay: string | null; fullDay: string | null;
};
// A PO approved but not sent to the supplier, with nothing received: outside
// every figure, listed apart with its lines promised in the period.
export type NotSentPurchaseOrder = {
  purchaseOrderId: string; orderNumber: string; status: string; promisedDate: string;
  lines: Array<{ purchaseOrderLineId: string; sku: string; itemName: string; unit: string; orderedQuantity: number; originalPromisedDate: string | null; currentPromisedDate: string | null; currency: string | null; amount: number | null }>;
};
type ScorecardInvoice = { supplierInvoiceId: string; invoiceNumber: string; invoiceDate: string; purchaseOrderId: string | null; currency: string | null; varianceAmount: number | null };
export type SupplierScorecardRow = {
  supplierId: string; supplierName: string; sampleSize: number; lineCount: number; sampleStatus: "ok" | "insufficient_sample" | "no_obligations";
  inFullPendingCount: number; overdueUndeliveredCount?: number; waitingCount?: number; originalNotRecordedCount: number; revisedCount: number;
  metrics: {
    onTime: LineRate; onTimeCurrent: LineRate; early: LineRate; inFull: LineRate; otif: LineRate; otifCurrent: LineRate;
    // Quantities are null when the lines are for more than one SKU or unit.
    rejection: { rejectedQuantity: number | null; receivedQuantity: number | null; unit: string | null; mixedUnits: boolean; multipleSkus?: boolean; rate: number | null; interval: Interval };
    // Receipt lines with a rejection: counted, so it holds across SKUs and units.
    rejectedLines?: { count: number; of: number; rate: number | null; interval: Interval };
    averageDelayDays: { value: number | null; lateCount: number };
    priceVariances: { count: number | null; visible: boolean; amounts: MoneyByCurrency };
  };
  orderedValue: MoneyByCurrency; obligations: ScorecardObligation[]; lines: ScorecardLine[]; pendingObligations: ScorecardObligation[]; originalNotRecordedLines: ScorecardLine[]; invoices: ScorecardInvoice[];
  notSentCount?: number; notSentPurchaseOrders?: NotSentPurchaseOrder[];
  // Deliveries left out: received in a warehouse the reader cannot see.
  withheldCount?: number;
};
// promiseBasis "po_date": the original promise is the date on the PO when it was issued or first received.
export type SupplierScorecard = { version: string; asOf: string; timeZone: string; period: { from: string; to: string }; rules: { graceDays: number; earlyDays: number; minimumSample: number; promiseBasis?: string }; limitations: string[]; suppliers: SupplierScorecardRow[] };

// English source copy with its Chinese translation.
const COPY: Record<string, [string, string]> = {
  performance: ["Performance", "绩效"],
  details: ["Details", "资料"],
  title: ["Supplier performance", "供应商绩效"],
  subtitle: ["How well deliveries kept to the date first on the PO.", "交付是否赶上采购订单上最初的日期。"],
  basisNote: ["It may be the buyer's need date, not one the supplier confirmed.", "该日期可能是采购方的需求日期，供应商未必确认过。"],
  from: ["From", "开始日期"], to: ["To", "结束日期"], graceDays: ["Grace days", "宽限天数"],
  last30: ["30 days", "30 天"], last90: ["90 days", "90 天"], last180: ["180 days", "180 天"], last365: ["12 months", "12 个月"],
  graceNote: ["{n} grace days", "宽限 {n} 天"], graceNoteOne: ["1 grace day", "宽限 1 天"], changeDates: ["Change the dates or grace days", "修改日期或宽限天数"],
  loading: ["Loading supplier performance…", "正在加载供应商绩效…"],
  loadFailed: ["Could not load supplier performance.", "无法加载供应商绩效。"], retry: ["Retry", "重试"],
  periodInvalid: ["Enter the period as calendar dates, starting on or before its end.", "请按日历日期输入统计期，开始日期不得晚于结束日期。"],
  periodTooLong: ["The period can cover at most {n} days. Choose a shorter range.", "统计期最多 {n} 天，请选择更短的范围。"],
  graceInvalid: ["Grace days must be a whole number from 0 to {n}.", "宽限天数必须是 0 到 {n} 之间的整数。"],
  supplier: ["Supplier", "供应商"], lines: ["Deliveries", "交付次数"],
  onTime: ["On time", "准时率"], onTimeOriginal: ["On time vs the date on the PO", "按采购订单日期准时率"], onTimeCurrentFull: ["On time vs current date", "按当前日期准时率"],
  overdueCount: ["{n} overdue with a line not received", "{n} 次交付逾期，有行未到货"], overdueCountOne: ["1 overdue with a line not received", "1 次交付逾期，有行未到货"],
  inFull: ["In full", "足量率"], otif: ["OTIF", "OTIF"], otifOriginal: ["OTIF vs the date on the PO", "按采购订单日期 OTIF"], otifCurrentFull: ["OTIF vs current date", "按当前日期 OTIF"], pendingCount: ["{n} not in full yet", "{n} 次交付尚未足量"], early: ["Early", "过早到货"], rejection: ["Rejection rate", "拒收率"],
  averageDelay: ["Average delay", "平均延迟"], priceVariances: ["Price variances", "价格差异"],
  insufficient: ["Fewer than 5 deliveries", "交付少于 5 次"], noDeliveries: ["No deliveries due in this period with a date on the PO", "本期没有按采购订单日期应交付的记录"],
  // Enough deliveries, but fewer than 5 of them settled for this figure.
  fewerSettled: ["Fewer than 5 settled deliveries", "已判定的交付少于 5 次"],
  waiting: ["No deliveries judged yet; {n} waiting for lines not yet due", "暂无已判定的交付；{n} 次交付仍有行未到期"],
  days: ["{n} days", "{n} 天"], daysOne: ["1 day", "1 天"], lateLines: ["{n} late", "迟到 {n} 次"],
  interval: ["From {n} deliveries, the true rate is likely between {low} and {high} (95% range).", "按 {n} 次交付估计，真实比率大致在 {low} 到 {high} 之间（95% 区间）。"],
  hidden: ["Hidden", "无权查看"], mixedUnits: ["Mixed units", "单位不同"], multipleSkus: ["Multiple SKUs", "多个 SKU"],
  rejectedLines: ["{count} of {of} receipt lines with a rejection", "{of} 个收货行中有 {count} 个有拒收"],
  withheld: ["{n} deliveries received in warehouses you cannot see are left out of every figure.", "有 {n} 次交付在你无权查看的仓库收货，未计入任何指标。"],
  withheldOne: ["1 delivery received in a warehouse you cannot see is left out of every figure.", "有 1 次交付在你无权查看的仓库收货，未计入任何指标。"],
  notRecorded: ["{n} received lines have no original promise recorded and are not counted.", "有 {n} 个已收货订单行没有记录原始承诺交期，未计入统计。"],
  notRecordedOne: ["1 received line has no original promise recorded and is not counted.", "有 1 个已收货订单行没有记录原始承诺交期，未计入统计。"],
  pending: ["{n} deliveries still have a line open with a shortfall: not in full yet, and left out of the in-full rate until every line is fully received or closed.", "有 {n} 次交付仍有订单行未收齐且未关闭：尚未足量，在各行收齐或关闭前不计入足量率。"],
  pendingOne: ["1 delivery still has a line open with a shortfall: not in full yet, and left out of the in-full rate until every line is fully received or closed.", "有 1 次交付仍有订单行未收齐且未关闭：尚未足量，在各行收齐或关闭前不计入足量率。"],
  revisedNote: ["{n} lines had their promised date revised after the PO was issued.", "有 {n} 个订单行在下达后修改过承诺交期。"],
  revisedNoteOne: ["1 line had its promised date revised after the PO was issued.", "有 1 个订单行在下达后修改过承诺交期。"],
  hiddenInvoices: ["Price variances are hidden: you cannot view supplier invoices.", "价格差异已隐藏：你没有查看采购发票的权限。"],
  warehouseScoped: ["Only receipts in your warehouses are counted.", "仅统计你有权限的仓库的收货。"],
  definition: [
    "Each figure counts deliveries: the lines of one PO that share an original promised date, the date on the PO when it was issued to the supplier or first received. That date may be the buyer's need date rather than a date the supplier confirmed, and only POs the supplier actually got count: issued to the supplier, or with a posted receipt. A PO approved but not sent, with nothing received, is left out of every figure and listed as not sent to the supplier. A delivery counts when its original promised date falls in the period and every line has a posted receipt, or that date plus the grace days has passed; a delivery with a line not yet due and not received waits. A line ordered at zero, or closed with nothing received before it was due, is left out. A delivery past its original promised date plus the grace days with a line not received is overdue: late, not OTIF, and not in full yet.\nOn time: every line's first receipt arrived by the original promised date plus the grace days; a partial first receipt counts. When the last line's first receipt is more than 3 days early, the delivery counts as early, not as a failure.\nIn full: every line's accepted quantity eventually reached its ordered quantity. A delivery with a line still open with a shortfall is not in full yet; it is listed as pending and left out of the in-full rate until every line is fully received or closed.\nOTIF: every line's accepted quantity reached its ordered quantity by the original promised date plus the grace days; a delivery still short inside that window is undecided and left out of the OTIF rate.\nRejection rate: rejected ÷ received quantity over the lines of these deliveries. When the lines are for more than one SKU or use different units, whose quantities cannot be added, it is the share of receipt lines (one PO line on one receipt) with a quantity rejected.\nAverage delay: mean days from the original promised date to the last line's first receipt, over the late deliveries; for a line not received, to today, or to the day it was closed.\nPrice variances: supplier invoices dated in the period with a price variance.\n\"vs current date\" repeats on time and OTIF against each line's current expected date, with the same grace days; a line not yet due against its current date counts as on time against it, and a line closed with nothing received counts as late. The current date moves when a supplier revises, so the gap shows how much the revisions hide.\nFewer than 5 deliveries is an insufficient sample, and a rate whose own settled deliveries number fewer than 5 is not shown. Ranges are Wilson 95% intervals over deliveries.",
    "统计单位是交付：同一采购订单中原始承诺交期相同的各行。原始承诺交期是采购订单下达给供应商或首次收货时订单上的日期，可能是采购方的需求日期，而非供应商确认的日期；只统计供应商实际收到的采购订单：已下达，或已有过账收货；已批准但未下达且没有收货的采购订单不计入任何指标，单独列为未下达。原始承诺交期在统计期内、且每一行都已过账收货或已超过该日期加宽限天数的交付计入统计；仍有行未到期且未收货的交付暂不判定。订购数量为 0 的行，以及到期前关闭且未收货的行不计入。超过原始承诺交期加宽限天数仍有行未收货的交付为逾期：记为迟到、非 OTIF，并列为尚未足量。\n准时：每一行第一次收货都在原始承诺交期加宽限天数之内到货，部分到货也算；最后一行的第一次收货提前超过 3 天记为过早到货，不算违约。\n足量：每一行累计合格收货最终达到订购数量；仍有行未收齐且未关闭的交付记为尚未足量，列为待定，在各行收齐或关闭前不计入足量率。\nOTIF：截至原始承诺交期加宽限天数，每一行累计合格收货都已达到订购数量；仍在该期限内且尚未收齐的交付暂不判定，不计入 OTIF。\n拒收率：这些交付各行的拒收数量 ÷ 收货数量。各行涉及多个 SKU 或单位不同、数量无法相加时，改为有拒收的收货行（一张收货单上的一个订单行）占全部收货行的比例。\n平均延迟：迟到交付从原始承诺交期到最后一行第一次收货的平均天数；有行未收货的算到今天，已关闭的算到关闭当天。\n价格差异：统计期内开具且存在价格差异的采购发票张数。\n“按当前日期”用每一行的当前预计交期和相同宽限天数重复准时和 OTIF 判断；按当前日期尚未到期的行视为准时，未收货即关闭的行视为迟到。供应商改期时当前日期会随之变化，两者的差距就是改期掩盖的延迟。\n少于 5 次交付为样本不足；某项指标自身已判定的交付少于 5 次时也不显示比率。区间为按交付计算的 Wilson 95% 置信区间。",
  ],
  drilldown: ["Deliveries behind {metric}", "{metric} 对应的交付"], showAll: ["Show all {n} deliveries", "显示全部 {n} 次交付"],
  deliveryLines: ["{n} lines", "{n} 行"], deliveryLinesOne: ["1 line", "1 行"],
  // The rate against the current date, said only where a revised date changes it.
  againstCurrent: ["vs current date {rate} ({share})", "按当前日期 {rate}（{share}）"],
  insufficientNote: ["Fewer than 5 deliveries, so no percentages.", "交付少于 5 次，不显示百分比。"],
  dueOn: ["Due {date}", "应于 {date} 交付"], arrivedOn: ["arrived {date}", "{date} 到货"], notArrived: ["not received", "未到货"], fullOn: ["in full on {date}", "{date} 足量"],
  daysLate: ["{n} days late", "迟到 {n} 天"], daysLateOne: ["1 day late", "迟到 1 天"], revisedTo: ["Revised to {date}", "已改为 {date}"],
  quantityOf: ["{accepted} of {ordered}", "{accepted} / {ordered}"], rejectedQuantity: ["{n} rejected", "拒收 {n}"],
  resultOnTime: ["On time", "准时"], resultLate: ["Late", "迟到"], resultEarly: ["Early", "过早"],
  inFullYes: ["In full", "足量"], inFullNo: ["Short", "不足量"], inFullNotYet: ["Not in full yet", "尚未足量"], otifYes: ["OTIF", "OTIF"], otifNo: ["Not OTIF", "未达 OTIF"],
  noDrilldown: ["No deliveries for this figure.", "该指标没有对应的交付。"],
  noSuppliers: ["No supplier deliveries in this period.", "本期没有供应商交付记录。"],
  notSentTitle: ["Not sent to supplier", "未下达"],
  notSentNote: ["Approved but not issued to the supplier, with nothing received: not counted in any figure.", "已批准但尚未下达，且没有收货：不计入任何指标。"],
  view: ["View lines", "查看订单行"],
};

// A message with a count n of 1 takes its "One" form when it has one ("1 day",
// not "1 days").
function useCopy() {
  const { language } = useI18n();
  return (key: string, values: Record<string, string | number> = {}) => {
    const one = `${key}One`;
    const entry = String(values.n) === "1" && COPY[one] ? COPY[one] : COPY[key];
    const template = entry ? entry[language === "en-US" ? 0 : 1] : key;
    return Object.entries(values).reduce((result, [name, value]) => result.replace(`{${name}}`, String(value)), template);
  };
}

function useFormat() {
  const { locale } = useI18n();
  return useMemo(() => {
    const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1, minimumFractionDigits: 0 });
    const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
    return {
      percent: (value: number | null) => (value === null ? "—" : percent.format(value)),
      number: (value: number | null | undefined) => (value === null || value === undefined ? "—" : number.format(value)),
      day: (value: string | null) => (value ? date.format(new Date(`${value}T12:00:00Z`)) : "—"),
      // Money stays in its document currency; with no currency, a plain number.
      money: (amount: number | null, currency: string | null) => {
        if (amount === null) return "—";
        if (!currency || !/^[A-Z]{3}$/.test(currency)) return number.format(amount);
        return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount);
      },
    };
  }, [locale]);
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const shiftDay = (day: string, days: number) => isoDay(new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000));
const PRESETS = [["last30", 30], ["last90", 90], ["last180", 180], ["last365", 365]] as const;

// The scorecard's own error codes, in the reader's language; any other error
// reads as "could not load", with its code in the tooltip.
const SCORECARD_ERRORS: Record<string, string> = { SCORECARD_PERIOD_INVALID: "periodInvalid", SCORECARD_PERIOD_TOO_LONG: "periodTooLong", SCORECARD_GRACE_DAYS_INVALID: "graceInvalid" };
type ScorecardFailure = { key: string; n: string } | { code: string };
function scorecardFailure(reason: unknown): ScorecardFailure {
  if (reason instanceof ApiError && reason.code && SCORECARD_ERRORS[reason.code]) return { key: SCORECARD_ERRORS[reason.code], n: String(reason.details.find((item) => item.maxDays !== undefined)?.maxDays ?? "") };
  const failure = reason as { code?: unknown; status?: unknown } | null;
  return { code: typeof failure?.code === "string" ? failure.code : typeof failure?.status === "number" ? `HTTP ${failure.status}` : "" };
}
function ScorecardError({ failure, onRetry }: { failure: ScorecardFailure; onRetry: () => void }) {
  const tr = useCopy();
  return <><span title={"code" in failure ? failure.code || undefined : undefined}>{tr("loadFailed")}</span> {"key" in failure ? tr(failure.key, { n: failure.n }) : null} <button type="button" className="ml-2 underline" onClick={onRetry}>{tr("retry")}</button></>;
}

export function useSupplierScorecard(query: { supplierId?: string; from: string; to: string; graceDays: number }) {
  const [data, setData] = useState<SupplierScorecard | null>(null);
  const [error, setError] = useState<ScorecardFailure | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const params = new URLSearchParams();
    if (query.supplierId) params.set("supplierId", query.supplierId);
    if (query.from) params.set("from", query.from);
    if (query.to) params.set("to", query.to);
    params.set("graceDays", String(query.graceDays));
    setLoading(true);
    setError(null);
    apiJson<SupplierScorecard>(`/api/reports/supplier-scorecard?${params}`)
      .then((value) => { if (alive) setData(value); })
      .catch((reason) => { if (alive) setError(scorecardFailure(reason)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [query.supplierId, query.from, query.to, query.graceDays, tick]);
  return { data, error, loading, reload: () => setTick((value) => value + 1) };
}

// In the supplier report the page's own date filter sets the period (both read
// the link's from and to), so the table asks for the grace days only.
function GraceDays({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const tr = useCopy();
  return (
    <label className="flex items-center gap-2 text-xs" style={{ color: A.sub }}>
      {tr("graceDays")}
      <select aria-label={tr("graceDays")} value={value} onChange={(event) => onChange(Number(event.target.value))} className="h-9 rounded-lg bg-slate-50 px-2 text-xs">
        {[0, 1, 2, 3, 5, 7].map((days) => <option key={days} value={days}>{days}</option>)}
      </select>
    </label>
  );
}

// How the figures work out is the assistant's to explain (owner, 2026-12-22):
// the page keeps one line, and unfolds the definition only where the
// assistant does not answer.
function Definition({ supplierName }: { supplierName?: string }) {
  const tr = useCopy();
  const { t: text } = useI18n();
  return (
    <PageHelp
      part
      page="supplier_performance"
      question={supplierName ? text("ai.v2.page.supplier_performance.askItem", { supplier: supplierName }) : undefined}
      testId="supplier-performance-definition"
      notes={tr("definition").split("\n").map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
    />
  );
}

type MetricKey = "onTime" | "early" | "inFull" | "otif" | "rejection" | "averageDelay" | "priceVariances" | "notSent" | "all";
// What a delivery is to a figure, lowest first: under a rate the deliveries
// that missed it come before those that made it. Null leaves it out.
const DELIVERY_ORDER: Record<Exclude<MetricKey, "priceVariances" | "notSent">, (delivery: ScorecardObligation) => number | null> = {
  all: () => 0,
  onTime: (delivery) => (delivery.onTime ? 1 : 0),
  inFull: (delivery) => (delivery.inFull ? 2 : delivery.inFullPending ? 1 : 0),
  otif: (delivery) => (delivery.otif === true ? 2 : delivery.otif === false ? 0 : 1),
  early: (delivery) => (delivery.early ? 0 : null),
  rejection: (delivery) => (delivery.lines.some((line) => line.rejectedQuantity > 0) ? 0 : null),
  averageDelay: (delivery) => (delivery.onTime ? null : 0),
};
function deliveriesBehind(row: SupplierScorecardRow, metric: keyof typeof DELIVERY_ORDER) {
  const order = DELIVERY_ORDER[metric];
  return (row.obligations || []).filter((delivery) => order(delivery) !== null).sort((a, b) => Number(order(a)) - Number(order(b)));
}

// Fewer than 5 deliveries in all is an insufficient sample. With enough
// deliveries, a rate can still lack 5 settled ones of its own (in full waits
// for open shortfalls, OTIF for deliveries still inside their window).
function rateText(metric: LineRate | { rate: number | null }, sampleStatus: string, format: ReturnType<typeof useFormat>, tr: ReturnType<typeof useCopy>) {
  if (sampleStatus !== "ok") return tr("insufficient");
  if (metric.rate === null) return tr("fewerSettled");
  return format.percent(metric.rate);
}

// The quantity rate for one SKU in one unit; otherwise the share of receipt
// lines with a rejection, which needs no adding (design audit L9-04).
function rejectionText(row: SupplierScorecardRow, format: ReturnType<typeof useFormat>, tr: ReturnType<typeof useCopy>) {
  const rejection = row.metrics.rejection;
  const lines = row.metrics.rejectedLines;
  if (row.sampleStatus !== "ok") return tr("insufficient");
  if (rejection.multipleSkus || rejection.mixedUnits) return lines && lines.rate !== null ? format.percent(lines.rate) : tr(rejection.multipleSkus ? "multipleSkus" : "mixedUnits");
  return format.percent(rejection.rate);
}

const small = "text-[12px] leading-[18px]";
const behindLine = "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,220px)_120px_88px]";

// One delivery: its PO, when it was due and arrived, what became of it, and
// its lines. A line says when it arrived only where the lines differ.
function DeliveryItem({ delivery, metric }: { delivery: ScorecardObligation; metric: MetricKey }) {
  const tr = useCopy();
  const format = useFormat();
  const together = delivery.lines.every((line) => line.firstReceiptDay === delivery.lines[0]?.firstReceiptDay);
  const arrived = (day: string | null) => (day ? tr("arrivedOn", { date: format.day(day) }) : tr("notArrived"));
  const outcome: Array<[string, boolean]> = [
    delivery.onTime ? [tr(delivery.early ? "resultEarly" : "resultOnTime"), false] : [delivery.daysLate ? tr("daysLate", { n: delivery.daysLate }) : tr("resultLate"), true],
    delivery.inFullPending ? [tr("inFullNotYet"), true] : [tr(delivery.inFull ? "inFullYes" : "inFullNo"), !delivery.inFull],
  ];
  if (metric === "otif" && delivery.otif !== null) outcome.push([tr(delivery.otif ? "otifYes" : "otifNo"), !delivery.otif]);
  return (
    <li className="py-2.5" data-testid={`supplier-performance-delivery-${delivery.obligationId}`}>
      <div className={`flex flex-wrap items-baseline gap-x-3 ${small}`}>
        <span className="text-[13px] font-semibold"><EntityLink kind="purchase_order" id={delivery.purchaseOrderId} /></span>
        <span style={{ color: A.sub }}>{[tr("dueOn", { date: format.day(delivery.originalPromisedDate) }), together ? arrived(delivery.lines[0]?.firstReceiptDay ?? null) : ""].filter(Boolean).join(" · ")}</span>
        <span className="ml-auto">{outcome.map(([word, missed], index) => <span key={word} style={{ color: missed ? A.orange : A.sub }}>{index ? " · " : ""}{word}</span>)}</span>
      </div>
      {delivery.lines.map((line) => (
        <div key={line.purchaseOrderLineId} className={`mt-1 ${behindLine} ${small}`} style={{ color: A.sub }} data-testid={`supplier-performance-line-${line.purchaseOrderLineId}`}>
          <span className="truncate" title={line.itemName || undefined}>{line.sku}{line.itemName ? ` · ${line.itemName}` : ""}</span>
          <span className="max-sm:order-3 max-sm:col-span-2 empty:hidden sm:empty:block">
            {line.revised && <span style={{ color: A.orange }}>{tr("revisedTo", { date: format.day(line.currentPromisedDate) })}</span>}
            {!together && <span>{line.revised ? " · " : ""}{arrived(line.firstReceiptDay)}{line.daysLate ? ` · ${tr("daysLate", { n: line.daysLate })}` : ""}</span>}
            {line.fullDay && line.fullDay !== line.firstReceiptDay && <span>{line.revised || !together ? " · " : ""}{tr("fullOn", { date: format.day(line.fullDay) })}</span>}
          </span>
          <span className="text-right tabular-nums">{tr("quantityOf", { accepted: format.number(line.acceptedQuantity), ordered: `${format.number(line.orderedQuantity)}${line.unit ? ` ${line.unit}` : ""}` })}{line.rejectedQuantity > 0 && <span className="block" style={{ color: A.orange }}>{tr("rejectedQuantity", { n: format.number(line.rejectedQuantity) })}</span>}</span>
          <span className="text-right tabular-nums max-sm:hidden">{format.money(line.amount, line.currency)}</span>
        </div>
      ))}
    </li>
  );
}

// What is behind one figure, under its line: the deliveries, the invoices with
// a variance, or the POs not sent.
const FIRST_DELIVERIES = 6;
function Drilldown({ row, metric, name }: { row: SupplierScorecardRow; metric: MetricKey; name: string }) {
  const tr = useCopy();
  const format = useFormat();
  const [every, setEvery] = useState(false);
  const list = "divide-y divide-slate-100";
  const deliveries = metric === "priceVariances" || metric === "notSent" ? [] : deliveriesBehind(row, metric);
  const shown = every ? deliveries : deliveries.slice(0, FIRST_DELIVERIES);
  const rate = (metric === "onTime" || metric === "inFull" || metric === "otif" || metric === "early") && row.sampleStatus === "ok" ? row.metrics[metric] : null;
  const range = rate?.rate !== null && rate?.interval ? tr("interval", { n: rate.of, low: format.percent(rate.interval.low), high: format.percent(rate.interval.high) }) : "";
  const orders = metric === "notSent" ? row.notSentPurchaseOrders || [] : [];
  const invoices = metric === "priceVariances" ? row.invoices : [];
  return (
    <div role="region" aria-label={metric === "all" || metric === "notSent" ? name : tr("drilldown", { metric: name })} className="px-3 pb-3" data-testid="supplier-performance-drilldown" data-metric={metric}>
      {range && <p className={small} style={{ color: A.sub }} data-testid="supplier-performance-range">{range}</p>}
      {metric === "inFull" && row.inFullPendingCount > 0 && <p className={small} style={{ color: A.sub }}>{tr("pending", { n: row.inFullPendingCount })}</p>}
      {metric === "notSent" && <p className={small} style={{ color: A.sub }}>{tr("notSentNote")}</p>}
      {!deliveries.length && !orders.length && !invoices.length && <p className={small} style={{ color: A.sub }}>{tr("noDrilldown")}</p>}
      {shown.length > 0 && <ul className={list}>{shown.map((delivery) => <DeliveryItem key={delivery.obligationId} delivery={delivery} metric={metric} />)}</ul>}
      {deliveries.length > shown.length && <button type="button" onClick={() => setEvery(true)} className="mt-1 min-h-8 text-xs font-semibold" style={{ color: A.blue }} data-testid="supplier-performance-show-all">{tr("showAll", { n: deliveries.length })}</button>}
      {orders.length > 0 && <ul className={list}>{orders.map((order) => (
        <li key={order.purchaseOrderId} className="py-2.5">
          <div className={`flex flex-wrap items-baseline gap-x-3 ${small}`}><span className="text-[13px] font-semibold"><EntityLink kind="purchase_order" id={order.purchaseOrderId} number={order.orderNumber} /></span><span style={{ color: A.sub }}>{tr("dueOn", { date: format.day(order.promisedDate) })}</span></div>
          {order.lines.map((line) => (
            <div key={line.purchaseOrderLineId} className={`mt-1 ${behindLine} ${small}`} style={{ color: A.sub }} data-testid={`supplier-performance-not-sent-${line.purchaseOrderLineId}`}>
              <span className="truncate" title={line.itemName || undefined}>{line.sku}{line.itemName ? ` · ${line.itemName}` : ""}</span>
              <span className="max-sm:hidden">{line.currentPromisedDate && line.currentPromisedDate !== line.originalPromisedDate ? tr("revisedTo", { date: format.day(line.currentPromisedDate) }) : ""}</span>
              <span className="text-right tabular-nums">{format.number(line.orderedQuantity)} {line.unit}</span>
              <span className="text-right tabular-nums max-sm:hidden">{format.money(line.amount, line.currency)}</span>
            </div>
          ))}
        </li>
      ))}</ul>}
      {invoices.length > 0 && <ul className={list}>{invoices.map((invoice) => (
        <li key={invoice.supplierInvoiceId} className={`flex flex-wrap items-baseline gap-x-3 py-2.5 ${small}`} style={{ color: A.sub }}>
          <span className="text-[13px] font-semibold"><EntityLink kind="supplier_invoice" id={invoice.supplierInvoiceId}>{invoice.invoiceNumber}</EntityLink></span>
          <span>{format.day(invoice.invoiceDate)}</span>
          {invoice.purchaseOrderId && <EntityLink kind="purchase_order" id={invoice.purchaseOrderId} />}
          <span className="ml-auto font-semibold tabular-nums" style={{ color: A.label }}>{format.money(invoice.varianceAmount, invoice.currency)}</span>
        </li>
      ))}</ul>}
    </div>
  );
}

function Notes({ row, limitations }: { row: SupplierScorecardRow; limitations: string[] }) {
  const tr = useCopy();
  const notes = [
    row.revisedCount ? tr("revisedNote", { n: row.revisedCount }) : "",
    row.originalNotRecordedCount ? tr("notRecorded", { n: row.originalNotRecordedCount }) : "",
    limitations.includes("price_variances_hidden_by_permission") ? tr("hiddenInvoices") : "",
    limitations.includes("receipts_limited_to_your_warehouses") ? tr("warehouseScoped") : "",
    row.withheldCount ? tr("withheld", { n: row.withheldCount }) : "",
  ].filter(Boolean);
  if (!notes.length) return null;
  return <ul className="mt-2 space-y-0.5 px-3 text-[12px] leading-[18px]" style={{ color: A.sub }}>{notes.map((note) => <li key={note}>{note}</li>)}</ul>;
}

// A rate as a thin bar. The mark is the rate against the current date, where a
// revised date makes it another one.
function RateBar({ rate, current }: { rate: number; current?: number | null }) {
  const mark = current === null || current === undefined || current === rate ? null : current * 100;
  return (
    <span className="fc-figure-bar" aria-hidden="true">
      <motion.span className="block h-full origin-left rounded-full" style={{ width: `${rate * 100}%`, background: A.blue }} initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.5, ease: [0.2, 0.8, 0.2, 1] }} />
      {mark !== null && <span className="absolute -top-[3px] h-3 w-0.5 rounded-full" style={{ left: `calc(${mark}% - ${mark > 50 ? 2 : 0}px)`, background: "#475569" }} />}
    </span>
  );
}

// One supplier's figures, one to a line; a line opens what is behind it.
function SupplierFigures({ row, limitations }: { row: SupplierScorecardRow; limitations: string[] }) {
  const tr = useCopy();
  const format = useFormat();
  const [open, setOpen] = useState<MetricKey | null>(null);
  const m = row.metrics;
  const ok = row.sampleStatus === "ok";
  const none = row.sampleStatus === "no_obligations";
  type Figure = { metric: MetricKey; testId: string; label: string; value: string; detail?: string; rate?: number | null; current?: number | null };
  // A rate without enough deliveries is a dash: the line above, or its own
  // detail, says why.
  const rate = (metric: "onTime" | "inFull" | "otif" | "early", testId: string, label: string, details: string[] = [], current?: LineRate): Figure => {
    const figure = m[metric];
    const moved = ok && current && current.rate !== null && current.rate !== figure.rate;
    return {
      metric, testId, label, rate: ok ? figure.rate : null, current: moved ? current.rate : null,
      value: ok ? format.percent(figure.rate) : "—",
      detail: [`${figure.count}/${figure.of}`, ok && figure.rate === null ? tr("fewerSettled") : "", ...details, moved ? tr("againstCurrent", { rate: format.percent(current.rate), share: `${current.count}/${current.of}` }) : ""].filter(Boolean).join(" · "),
    };
  };
  const rejectionAdded = m.rejection.rejectedQuantity !== null && m.rejection.receivedQuantity !== null;
  const rejectionDetail = rejectionAdded
    ? `${format.number(m.rejection.rejectedQuantity)} / ${format.number(m.rejection.receivedQuantity)}${m.rejection.unit ? ` ${m.rejection.unit}` : ""}`
    : m.rejectedLines ? tr("rejectedLines", { count: format.number(m.rejectedLines.count), of: format.number(m.rejectedLines.of) }) : undefined;
  const figures: Figure[] = none ? [] : [
    rate("onTime", "on-time", tr("onTimeOriginal"), [row.overdueUndeliveredCount ? tr("overdueCount", { n: row.overdueUndeliveredCount }) : ""], m.onTimeCurrent),
    rate("otif", "otif", tr("otifOriginal"), [], m.otifCurrent),
    rate("inFull", "in-full", tr("inFull"), [row.inFullPendingCount ? tr("pendingCount", { n: row.inFullPendingCount }) : ""]),
    rate("early", "early", tr("early")),
    { metric: "rejection", testId: "rejection", label: tr("rejection"), value: ok ? rejectionText(row, format, tr) : "—", detail: rejectionDetail },
    { metric: "averageDelay", testId: "delay", label: tr("averageDelay"), value: m.averageDelayDays.value === null ? "—" : tr("days", { n: format.number(m.averageDelayDays.value) }), detail: tr("lateLines", { n: m.averageDelayDays.lateCount }) },
    { metric: "priceVariances", testId: "price-variances", label: tr("priceVariances"), value: m.priceVariances.visible ? format.number(m.priceVariances.count) : tr("hidden"), detail: m.priceVariances.amounts.map((item) => format.money(item.amount, item.currency)).join(" · ") || undefined },
    { metric: "all", testId: "lines", label: tr("lines"), value: format.number(row.sampleSize), detail: [tr("deliveryLines", { n: format.number(row.lineCount) }), ...row.orderedValue.map((item) => format.money(item.amount, item.currency))].join(" · ") },
  ];
  if (row.notSentCount) figures.push({ metric: "notSent", testId: "not-sent", label: tr("notSentTitle"), value: format.number(row.notSentCount) });
  return (
    <div className="@container">
      {none && <p className="py-6 text-center text-xs" style={{ color: A.sub }} data-testid="supplier-performance-none">{row.waitingCount ? tr("waiting", { n: row.waitingCount }) : tr("noDeliveries")}</p>}
      {row.sampleStatus === "insufficient_sample" && <p className="px-3 pb-1 text-xs" style={{ color: A.sub }} data-testid="supplier-performance-insufficient">{tr("insufficientNote")}</p>}
      {figures.length > 0 && <ul className="fc-task-list" data-testid="supplier-performance-figures">
        {figures.map(({ metric, testId, label, value, detail, rate: filled, current }) => (
          <li key={metric} className="fc-task">
            <button type="button" className="fc-figure-line" aria-expanded={open === metric} onClick={() => setOpen(open === metric ? null : metric)} data-testid={`supplier-performance-${testId}`}>
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold leading-5" style={{ color: A.label }}>{label}</span>
                {detail && <span className="block text-[12px] leading-[18px] tabular-nums" style={{ color: A.sub }}>{detail}</span>}
              </span>
              {filled === null || filled === undefined ? <span className="fc-figure-gap" /> : <RateBar rate={filled} current={current} />}
              <span className="whitespace-nowrap text-right text-[15px] font-semibold tabular-nums" style={{ color: value === "—" ? A.gray2 : A.label }}>{value}</span>
              <ChevronDown size={16} className="fc-figure-more" aria-hidden="true" />
            </button>
            <Reveal open={open === metric}><Drilldown row={row} metric={metric} name={label} /></Reveal>
          </li>
        ))}
      </ul>}
      <Notes row={row} limitations={limitations} />
    </div>
  );
}

function usePeriod() {
  const [period, setPeriod] = useState({ from: "", to: "", graceDays: 0 });
  return [period, setPeriod] as const;
}

type Period = { from: string; to: string; graceDays: number };

// On Reports › Supplier analytics the period and grace days live in the page
// URL, shared with the supplier dashboard below the table, so the table and
// the dashboard's on-time figures always measure the same lines. Without
// dates both use the scorecard's default, the last 90 days.
function useUrlPeriod() {
  const [params, setParams] = useSearchParams();
  const grace = Number(params.get("graceDays") || 0);
  const period: Period = { from: params.get("from") || "", to: params.get("to") || "", graceDays: Number.isInteger(grace) && grace >= 0 ? grace : 0 };
  const setPeriod = (next: Period) => {
    const updated = new URLSearchParams(params);
    const values: Array<[string, string]> = [["from", next.from], ["to", next.to], ["graceDays", next.graceDays ? String(next.graceDays) : ""]];
    for (const [key, value] of values) {
      if (value) updated.set(key, value);
      else updated.delete(key);
    }
    setParams(updated, { replace: true });
  };
  return [period, setPeriod] as const;
}

// The tab's period: the usual ones on a switch, and the dates themselves on a
// button that opens them with the grace days.
function PeriodSwitch({ period, data, onChange, onReload }: { period: Period; data: SupplierScorecard | null; onChange: (next: Period) => void; onReload: () => void }) {
  const tr = useCopy();
  const { language, locale } = useI18n();
  const [editing, setEditing] = useState(false);
  const today = data?.asOf || isoDay(new Date());
  const from = period.from || data?.period.from || "";
  const to = period.to || data?.period.to || "";
  const preset = to === today ? PRESETS.find(([, days]) => from === shiftDay(today, -(days - 1))) : undefined;
  const label = "block text-[12px] leading-[18px]";
  return (
    <div data-testid="supplier-performance-period">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
        <SegmentedControl value={preset ? String(preset[1]) : ""} options={PRESETS.map(([key, days]) => ({ value: String(days), label: tr(key) }))} onChange={(days) => onChange({ from: shiftDay(today, -(Number(days) - 1)), to: today, graceDays: period.graceDays })} />
        {data && <button type="button" className={listButtonClass.secondary} title={tr("changeDates")} aria-expanded={editing} onClick={() => setEditing((value) => !value)} data-testid="supplier-performance-scope">
          <CalendarDays size={14} aria-hidden="true" />
          {[`${formatCalendarDay(data.period.from, locale)} – ${formatCalendarDay(data.period.to, locale)}`, data.rules.graceDays ? tr("graceNote", { n: data.rules.graceDays }) : ""].filter(Boolean).join(" · ")}
          <ChevronDown size={14} aria-hidden="true" className={`transition-[rotate] duration-200 ${editing ? "rotate-180" : ""}`} />
        </button>}
        <span className="ml-auto"><RefreshButton onClick={onReload} /></span>
      </div>
      <Reveal open={editing}>
        <div className="flex flex-wrap items-end gap-3 pt-3 text-xs">
          {(["from", "to"] as const).map((field) => (
            <label key={field} className="w-32" style={{ color: A.sub }}>
              <span className={label}>{tr(field)}</span>
              <ReportDateInput label={tr(field)} value={field === "from" ? from : to} language={language} className="mt-1 h-9 w-full" onChange={(value) => onChange({ from: field === "from" ? value : from, to: field === "to" ? value : to, graceDays: period.graceDays })} />
            </label>
          ))}
          <GraceDays value={period.graceDays} onChange={(graceDays) => onChange({ from: period.from, to: period.to, graceDays })} />
        </div>
      </Reveal>
    </div>
  );
}

// The Performance tab of the supplier detail page; the tab is its title.
export function SupplierPerformancePanel({ supplierId }: { supplierId: string }) {
  const tr = useCopy();
  const [period, setPeriod] = usePeriod();
  const { data, error, loading, reload } = useSupplierScorecard({ supplierId, ...period });
  const row = data?.suppliers.find((item) => item.supplierId === supplierId);
  return (
    <Card className="p-3 sm:p-4" role="region" aria-label={tr("title")} data-testid="supplier-performance-panel">
      <PeriodSwitch period={period} data={data} onChange={setPeriod} onReload={reload} />
      <p className="mt-3 px-3 text-xs" style={{ color: A.sub }}>{tr("subtitle")}{data?.rules.promiseBasis === "po_date" && <span data-testid="supplier-performance-basis"> {tr("basisNote")}</span>}</p>
      <div className={`mt-2 transition-opacity duration-200 ${loading && row ? "opacity-60" : ""}`} aria-busy={loading}>
        {error ? <div role="alert" className="rounded-lg bg-red-50 p-3 text-xs text-red-800"><ScorecardError failure={error} onRetry={reload} /></div>
          : row ? <SupplierFigures row={row} limitations={data?.limitations || []} />
          : <p className="py-6 text-center text-xs" style={{ color: A.sub }}>{tr(loading ? "loading" : "noDeliveries")}</p>}
      </div>
      <div className="mt-1 flex flex-wrap px-3"><Definition supplierName={row?.supplierName} /></div>
    </Card>
  );
}

// Reports › Supplier analytics: one row per supplier.
export function SupplierPerformanceTable(_: { datesFromPage?: boolean } = {}) {
  const tr = useCopy();
  const { locale } = useI18n();
  const format = useFormat();
  const [period, setPeriod] = useUrlPeriod();
  const { data, error, loading, reload } = useSupplierScorecard(period);
  const [open, setOpen] = useState<string | null>(null);
  const cell = (row: SupplierScorecardRow, value: string) => (row.sampleStatus === "ok" ? value : tr("insufficient"));
  return (
    <Card className="p-4" data-testid="supplier-performance-table">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-x-4"><h2 className="text-sm font-semibold">{tr("title")}</h2><Definition /></div>
          <p className="mt-1 text-xs" style={{ color: A.sub }}>{tr("subtitle")}{data?.rules.promiseBasis === "po_date" && <span data-testid="supplier-performance-basis"> {tr("basisNote")}</span>}</p>
        </div>
        <div className="flex items-center gap-2"><GraceDays value={period.graceDays} onChange={(graceDays) => setPeriod({ ...period, graceDays })} /><RefreshButton onClick={reload} /></div>
      </div>
      {loading ? <p className="py-6 text-center text-xs" style={{ color: A.sub }}>{tr("loading")}</p>
        : error ? <div role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-xs text-red-800"><ScorecardError failure={error} onRetry={reload} /></div>
        : !data?.suppliers.length ? <p className="py-6 text-center text-xs" style={{ color: A.sub }}>{tr("noSuppliers")}</p>
        : (
          <div className="mt-3 overflow-x-auto" ref={listTableCardsRef}>
            <table className={`w-full min-w-[980px] ${tableBodyTextClass}`}>
              <thead><tr style={listHeadRowStyle}>{[tr("supplier"), tr("lines"), tr("onTimeOriginal"), tr("onTimeCurrentFull"), tr("inFull"), tr("otifOriginal"), tr("otifCurrentFull"), tr("early"), tr("rejection"), tr("averageDelay"), tr("priceVariances"), ""].map((header, index) => <th key={`${header}-${index}`} className={`p-2 text-left ${typography.tableHeader}`} style={{ color: A.gray1 }}>{header}</th>)}</tr></thead>
              <tbody>
                {data.suppliers.map((row) => (
                  <Fragment key={row.supplierId}>
                    <tr className="border-t" data-testid={`supplier-performance-row-${row.supplierId}`}>
                      <td className="whitespace-nowrap p-2"><EntityLink kind="supplier" id={row.supplierId}>{row.supplierName}</EntityLink></td>
                      <td className="p-2 tabular-nums">{row.sampleSize}</td>
                      {row.sampleStatus === "ok" ? <>
                        <td className="p-2 tabular-nums">{cell(row, format.percent(row.metrics.onTime.rate))}</td>
                        <td className="p-2 tabular-nums">{cell(row, format.percent(row.metrics.onTimeCurrent.rate))}</td>
                        <td className="p-2 tabular-nums">{rateText(row.metrics.inFull, row.sampleStatus, format, tr)}</td>
                        <td className="p-2 tabular-nums">{rateText(row.metrics.otif, row.sampleStatus, format, tr)}</td>
                        <td className="p-2 tabular-nums">{cell(row, format.percent(row.metrics.otifCurrent.rate))}</td>
                        <td className="p-2 tabular-nums">{cell(row, format.percent(row.metrics.early.rate))}</td>
                        <td className="p-2 tabular-nums">{rejectionText(row, format, tr)}</td>
                      </> : <td colSpan={7} className="p-2" style={{ color: A.gray2 }}>{tr("insufficient")}</td>}
                      <td className="whitespace-nowrap p-2 tabular-nums">{row.metrics.averageDelayDays.value === null ? "—" : tr("days", { n: format.number(row.metrics.averageDelayDays.value) })}</td>
                      <td className="p-2 tabular-nums">{row.metrics.priceVariances.visible ? format.number(row.metrics.priceVariances.count) : tr("hidden")}</td>
                      <td className="whitespace-nowrap p-2"><button type="button" onClick={() => setOpen(open === row.supplierId ? null : row.supplierId)} style={{ color: A.blue }} aria-expanded={open === row.supplierId}>{tr("view")}</button></td>
                    </tr>
                    {open === row.supplierId && <tr><td colSpan={12} className="p-2"><SupplierFigures row={row} limitations={data.limitations} /></td></tr>}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </Card>
  );
}

export function supplierPerformanceTabLabel(language: string, tab: "details" | "performance") {
  return COPY[tab][language === "en-US" ? 0 : 1];
}
