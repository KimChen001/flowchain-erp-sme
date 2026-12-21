import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, CheckCircle2, CircleAlert, Scale, ShieldCheck, TriangleAlert } from "lucide-react";
import { Link } from "react-router";
import { A, Card, useConfirm } from "../../components/ui";
import { fieldControlStyle, fieldLabelClass, fieldLabelStyle } from "../../components/ui/formLayout";
import { StatusChip, listButtonClass, listHeadRowStyle, listRowClass, listRowStyle, rowActionClass, statusToneOf, RetryButton } from "../../components/ui/listLayout";
import { listTableCardsRef, tableBodyTextClass, tableScrollClass, tdClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { typography } from "../../components/ui/typography";
import { ApiError } from "../../lib/api-client";
import { procurementApi } from "./procurementApi";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { QuoteVsHistory, priceHistoryKey, usePriceHistory, usePriceFactText } from "./PriceHistoryFacts";
import { usePriceHistoryCopy } from "./priceHistoryCopy";
import { useDocumentNumber } from "../../lib/documentNumbers";
import { useDetailCrumb } from "../../components/navigation/detailCrumb";
import { compareQuote } from "../../../shared/price-history.mjs";
import { belowRecordedMinimum, lowestQuotedTotal, rfqLineMarkers, rfqMarkerKey, savingsAgainstLastPaid } from "../../../shared/rfq-line-markers.mjs";
import { recordedMinimumKey, useRecordedMinimums } from "./rfqRecordedMinimums";
import { formatCalendarDay, formatDateTimeInTimeZone } from "../../lib/format";
import { rfqMoney, rfqQuantity } from "./rfqFormat";
import { RfqNoOrderNote } from "./RfqNoOrderNote";
import { RfqPurchaseOrderAction } from "./RfqPurchaseOrderAction";
import { backLinkClass } from "./BackToListLink";
import { OverviewFieldGrid } from "../../components/document/DocumentShell";
import { procurementErrorText } from "./procurementErrors";
import { useSupplierScorecard, type SupplierScorecardRow } from "../srm/supplierPerformance";
import type {
  RfqAwardDecision,
  RfqAwardSavings,
  RfqComparisonEligibility,
  RfqComparisonLine,
  RfqComparisonResponse,
  RfqSupplierComparison,
} from "./procurementTypes";

type ReadState = "loading" | "loaded" | "notFound" | "unauthenticated" | "forbidden" | "invalid" | "error" | "network" | "malformed";
type Tr = (zh: string, en: string) => string;

const RFQ_STATUS_LABELS: Record<string, readonly [string, string]> = {
  draft: ["草稿", "Draft"],
  open: ["未结", "Open"],
  collecting_quotes: ["收集报价", "Collecting quotes"],
  closed: ["已关闭", "Closed"],
  cancelled: ["已取消", "Cancelled"],
};

const REVISION_STATUS_LABELS: Record<string, readonly [string, string]> = {
  draft: ["草稿", "Draft"],
  incomplete: ["信息不完整", "Incomplete"],
  submitted: ["已提交", "Submitted"],
  shortlisted: ["已入围", "Shortlisted"],
  not_selected: ["历史未中选", "Previously not selected"],
  withdrawn: ["已撤回", "Withdrawn"],
};

const PARTICIPATION_STATUS_LABELS: Record<string, readonly [string, string]> = {
  planned: ["计划参与", "Planned"],
  invited_internal: ["已内部邀请", "Invited internally"],
  response_recorded: ["已记录响应", "Response recorded"],
  declined: ["已拒绝", "Declined"],
  withdrawn: ["已撤回", "Withdrawn"],
  closed: ["已关闭", "Closed"],
};

const ELIGIBILITY_LABELS: Record<RfqComparisonEligibility, readonly [string, string]> = {
  eligible: ["可比较", "Eligible"],
  not_ready: ["尚未形成有效提交", "Not ready"],
  historical_only: ["历史报价", "Historical quotation"],
  withdrawn: ["已撤回", "Withdrawn"],
  incomplete_coverage: ["行项目覆盖不完整", "Incomplete line coverage"],
  authority_missing: ["缺少报价修订", "Quote revision missing"],
  unknown_status: ["状态无法确认", "Unknown status"],
};

const AVAILABILITY_COPY = {
  no_eligible_responses: [["暂无可比较的有效报价", "No eligible quotations to compare"], ["当前没有满足完整提交与行项目覆盖要求的报价。", "No quotation currently meets the complete submission and line coverage requirements."]],
  single_eligible_response: [["当前只有 1 个有效报价，无法进行横向比较", "Only one eligible quotation is available"], ["仍可查看该供应商的报价条款。", "You can still review this supplier's quotation terms."]],
  side_by_side_available: [["可进行并列比价", "Side-by-side comparison available"], ["已有多份同币种有效报价，页面仅作事实并列展示。", "Multiple eligible quotations share one currency. This page presents facts without ranking them."]],
  multi_currency_unconverted: [["多币种，未折算", "Multiple currencies, not converted"], ["报价币种不同，当前未进行汇率换算，因此总金额不能直接横向比较。", "Quotation currencies differ. Totals cannot be compared directly because no exchange-rate conversion is applied."]],
} as const;

function localLabel(labels: Record<string, readonly [string, string]>, key: string, language: string, fallback: string) {
  const label = labels[key];
  return label ? label[language === "en-US" ? 1 : 0] : fallback;
}

function failureState(error: unknown): Exclude<ReadState, "loading" | "loaded" | "malformed"> {
  if (error instanceof ApiError) {
    if (error.status === 404) return "notFound";
    if (error.status === 401) return "unauthenticated";
    if (error.status === 403) return "forbidden";
    if (error.status === 422) return "invalid";
    return "error";
  }
  return error instanceof TypeError ? "network" : "error";
}

// Dates and amounts in the workspace locale: a calendar day (delivery, valid
// until) as that day, a recorded time in the workspace timezone, and an
// amount in the one money format of the purchasing pages.
function useComparisonFormat() {
  const { locale, timezone } = useI18n();
  return {
    dateOnly: (value?: string | null) => (value ? formatCalendarDay(value.slice(0, 10), locale) : "—"),
    date: (value?: string | null) => (value ? formatDateTimeInTimeZone(value, locale, timezone) : "—"),
    exactAmount: (value: string | null | undefined, currency?: string | null) => rfqMoney(value, currency, locale),
    quantity: (value: string | null | undefined) => rfqQuantity(value, locale),
  };
}

// Why a quotation cannot be compared, by the server's reason code.
const ELIGIBILITY_REASON_LABELS: Record<string, readonly [string, string]> = {
  authoritative_revision_missing: ["无报价修订", "No quote revision"],
  revision_status_unknown: ["状态无法确认", "Status unknown"],
  revision_status_draft: ["报价为草稿", "The quote is a draft"],
  revision_status_incomplete: ["报价信息不完整", "The quote is incomplete"],
  revision_status_not_selected: ["此前未中选", "Not selected earlier"],
  revision_status_withdrawn: ["报价已撤回", "The quote was withdrawn"],
  rfq_line_coverage_partial: ["只覆盖部分询价单行", "Covers only some RFQ lines"],
  rfq_line_coverage_none: ["未覆盖任何询价单行", "Covers no RFQ line"],
};

// The server's notes (keyed by its text) in plain business language; null for
// a note the page already says. A note not listed is shown as sent.
const LIMITATION_LABELS: Record<string, readonly [string, string] | null> = {
  "Comparison does not rank, score, recommend, approve, or create a purchase order. A separate reviewed command records the formal Award Decision.": null,
  "Commercial authority comes only from the maximum revisionNumber for each SupplierQuotation.": null,
  "Non-eligible responses remain visible but are excluded from active comparison availability.": null,
  "At least one quotation has no authoritative revision and exposes no commercial facts.": ["至少有一份报价没有报价修订，因此不显示其价格。", "At least one quotation has no quote revision, so its prices are not shown."],
  "At least one latest revision does not cover every target RFQ line.": ["至少有一份最新报价修订未覆盖全部询价单行。", "At least one latest quote revision does not cover every RFQ line."],
  "Currency conversion is unavailable; amounts in different currencies are not normalized.": ["不同币种的金额不做换算。", "Amounts in different currencies are not converted."],
};

function eligibilityChip(eligibility: RfqComparisonEligibility, language: string) {
  const eligible = eligibility === "eligible";
  return <StatusChip label={localLabel(ELIGIBILITY_LABELS, eligibility, language, eligibility)} tone={eligible ? "info" : eligibility === "authority_missing" ? "warning" : "neutral"} />;
}

function Availability({ comparison }: { comparison: RfqSupplierComparison }) {
  const { language } = useI18n();
  const [[titleZh, titleEn], [descriptionZh, descriptionEn]] = AVAILABILITY_COPY[comparison.comparisonAvailability];
  const title = language === "en-US" ? titleEn : titleZh;
  const description = language === "en-US" ? descriptionEn : descriptionZh;
  const multiCurrency = comparison.comparisonAvailability === "multi_currency_unconverted";
  return (
    <Card className={`p-4 ${multiCurrency ? "border-amber-300 bg-amber-50" : ""}`} data-testid="rfq-comparison-availability">
      <div className="flex items-start gap-3">
        {multiCurrency ? <TriangleAlert className="mt-0.5 text-amber-600" size={18} /> : <Scale className="mt-0.5 text-blue-600" size={18} />}
        <div>
          <h2 className="fc-section-title" style={{ color: A.label }}>{title}</h2>
          <p className="mt-1 text-xs" style={{ color: A.sub }}>{description}</p>
        </div>
      </div>
    </Card>
  );
}

function ResponseSummary({ responses }: { responses: RfqComparisonResponse[] }) {
  const { language } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const { date, exactAmount } = useComparisonFormat();
  return (
    <Card className="overflow-hidden" data-testid="rfq-comparison-responses">
      <div className="border-b p-4">
        <h2 className="fc-section-title" style={{ color: A.label }}>{tr("供应商响应摘要", "Supplier response summary")}</h2>
        <p className="mt-1 text-xs" style={{ color: A.sub }}>{tr("供应商按编号排列，不按价格排序。", "Suppliers are listed by supplier ID, not by price.")}</p>
      </div>
      {responses.length === 0 ? <div className="p-8 text-center text-xs" style={{ color: A.sub }}>{tr("当前询价单尚无报价记录。", "This RFQ has no quotation records.")}</div> : (
        <div className={tableScrollClass} ref={listTableCardsRef}>
          <table className={`w-full min-w-[1100px] text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>{[tr("供应商", "Supplier"), tr("报价修订", "Quote revision"), tr("状态", "Status"), tr("比较资格", "Eligibility"), tr("原币总额", "Original-currency total"), tr("提交时间", "Submitted"), tr("行项目覆盖", "Line coverage")].map((label) => <th className={label === tr("原币总额", "Original-currency total") || label === tr("原币报价", "Original-currency quote") ? thRightClass : thClass} style={{ color: A.gray1 }} key={label}>{label}</th>)}</tr></thead>
            <tbody>{responses.map((response, index) => {
              const revision = response.latestRevision;
              return <tr className={`${listRowClass} align-top`} style={listRowStyle(index, responses.length)} data-testid={`rfq-comparison-response-${response.supplierId}`} key={`${response.supplierId}:${response.quotationId}`}>
                <td className={tdClass}><div className="font-medium">{response.supplierName || tr("未提供名称", "Name not provided")}</div><div className="mt-1" style={{ color: A.sub }}>{response.supplierId}</div></td>
                <td className={tdClass} data-testid={`rfq-comparison-revision-${response.supplierId}`}>{revision ? tr(`报价修订 ${revision.revisionNumber}`, `Quote revision ${revision.revisionNumber}`) : tr("缺少报价修订", "Quote revision missing")}</td>
                <td className={tdClass}>{revision?.status ? <StatusChip label={localLabel(REVISION_STATUS_LABELS, revision.status, language, revision.statusRaw || tr("未知", "Unknown"))} tone={statusToneOf(revision.status)} /> : tr("不可用", "Unavailable")}</td>
                <td className={`px-4 py-3 ${response.comparisonEligibility === "eligible" ? "" : "bg-slate-50/70 text-slate-500"}`}>{eligibilityChip(response.comparisonEligibility, language)}{response.eligibilityReasons.length > 0 && <div className="mt-2 text-[11px]" style={{ color: A.sub }}>{response.eligibilityReasons.map((reason) => localLabel(ELIGIBILITY_REASON_LABELS, reason, language, reason)).join(" · ")}</div>}</td>
                <td className="px-4 py-3 text-right font-medium tabular-nums">{exactAmount(revision?.quotedAmount, revision?.currency)}</td>
                <td className={tdClass}>{date(revision?.submittedAt)}</td>
                <td className={tdClass}><div>{response.coverage.matchedLineCount} / {response.coverage.requiredLineCount}</div><div className="mt-1" style={{ color: A.sub }}>{response.coverage.state === "complete" ? tr("完整覆盖", "Complete") : response.coverage.state === "not_applicable" ? tr("无目标行项目", "No target lines") : tr("覆盖不完整", "Incomplete")}</div></td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

const quotedLineOf = (response: RfqComparisonResponse, rfqLineId: string) =>
  response.latestRevision?.lines.find((candidate) => candidate.rfqLineId === rfqLineId && candidate.lineAuthorityState === "exact_target_rfq_line");

// Each quoted price beside the item's own PO history in the same currency
// and unit, read once for every cell and shared with the award panel. Facts
// only: display order and the ranking authority do not change.
function useComparisonHistory(comparison: RfqSupplierComparison) {
  const historyKeyOf = (line: RfqComparisonLine, response: RfqComparisonResponse) => {
    const quoted = quotedLineOf(response, line.rfqLineId);
    return quoted ? priceHistoryKey({ itemId: quoted.itemId || line.itemId, unit: quoted.unit || line.unit, currency: response.latestRevision?.currency }) : "";
  };
  const history = usePriceHistory(comparison.lines.flatMap((line) => comparison.responses.map((response) => historyKeyOf(line, response))));
  return { history, historyKeyOf };
}
type ComparisonHistory = ReturnType<typeof useComparisonHistory>;

// Each quoting supplier's delivery record over the scorecard's default
// period (the 90 days to today, no grace days), as the supplier page shows
// it: on time and OTIF need 5 deliveries. Facts beside the quote; there is no
// total score. A reader who cannot open the scorecard sees nothing here.
function SupplierRecord({ row, tr }: { row?: SupplierScorecardRow; tr: Tr }) {
  const percent = (rate: number | null) => (rate === null ? "—" : `${Math.round(rate * 100)}%`);
  const text = !row || row.sampleStatus === "no_obligations"
    ? tr("近 90 天无到期交货", "No deliveries due in the last 90 days")
    : row.sampleStatus === "insufficient_sample"
      ? tr(`近 90 天 ${row.sampleSize} 次交货，不足 5 次，不计比率`, `${row.sampleSize} deliveries due in the last 90 days: fewer than 5, no rate`)
      : tr(
          `准时 ${percent(row.metrics.onTime.rate)} · 准时足量 ${percent(row.metrics.otif.rate)}（近 90 天 ${row.sampleSize} 次交货）`,
          `On time ${percent(row.metrics.onTime.rate)} · OTIF ${percent(row.metrics.otif.rate)} (${row.sampleSize} deliveries, last 90 days)`,
        );
  return <div className="mt-1 font-normal normal-case" style={{ color: A.sub }} data-testid="rfq-supplier-record">{text}</div>;
}

// A fact beside a quoted line, such as the lowest unit price on that line.
function QuoteMarker({ label, testId }: { label: string; testId: string }) {
  return <span className="ml-1.5 inline-flex rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-700" data-testid={testId}>{label}</span>;
}

// The supplier's minimum order quantity from its price list, under a quoted
// line, marked when the quote is for less (same unit only). A fact beside
// the quote: nothing is left out or scored for it.
function RecordedMinimum({ minimum, quotedQuantity, sameUnit, quantity, tr, testId }: { minimum?: number; quotedQuantity: string | null; sameUnit: boolean; quantity: (value: string | null | undefined) => string; tr: Tr; testId: string }) {
  if (!minimum) return null;
  const below = sameUnit && belowRecordedMinimum(quotedQuantity, minimum);
  return <div style={{ color: A.sub }} data-testid={testId}>{tr("价目表最小起订量", "MOQ in price list")}: <span className="tabular-nums">{quantity(String(minimum))}</span>{below && <span className="ml-1.5 inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800" data-testid={`${testId}-below`}>{tr("低于起订量", "Below MOQ")}</span>}</div>;
}

function LineMatrix({ comparison, priceHistory }: { comparison: RfqSupplierComparison; priceHistory: ComparisonHistory }) {
  const { language } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const { dateOnly, exactAmount, quantity } = useComparisonFormat();
  const { history, historyKeyOf } = priceHistory;
  const scorecard = useSupplierScorecard({ from: "", to: "", graceDays: 0 });
  const recordOf = (supplierId: string) => scorecard.data?.suppliers.find((row) => row.supplierId === supplierId);
  // The lowest unit price and the earliest delivery on each line, among
  // eligible quotes in one currency; ties share the marker.
  const markers = rfqLineMarkers(comparison);
  const minimums = useRecordedMinimums(comparison.lines.flatMap((line) => [line.itemId, ...comparison.responses.map((response) => quotedLineOf(response, line.rfqLineId)?.itemId)]));
  // Invited suppliers without a quote get their own column, so a missing
  // quote reads as missing rather than as a supplier left out.
  const noQuote = comparison.nonResponseParticipants;
  const noQuoteLabel = (status: string | null) => status === "declined" ? tr("已拒绝报价", "Declined to quote") : status === "withdrawn" ? tr("已退出", "Withdrew") : tr("未收到报价", "No quote received");
  return (
    <Card className="overflow-hidden" data-testid="rfq-comparison-line-matrix">
      <div className="border-b p-4"><h2 className="fc-section-title" style={{ color: A.label }}>{tr("行项目并列展示", "Line-by-line comparison")}</h2><p className="mt-1 text-xs" style={{ color: A.sub }}>{tr("金额按报价记录显示，不重新计算。", "Amounts are shown as quoted, not recalculated.")}{markers.size > 0 && <> {tr("“最低单价”和“最早交期”只在同币种的有效报价之间标出事实，不代表推荐。", "\u201cLowest price\u201d and \u201cEarliest delivery\u201d mark facts among eligible quotes in one currency; they are not a recommendation.")}</>}</p></div>
      {comparison.lines.length === 0 ? <div className="p-8 text-center text-xs" style={{ color: A.sub }}>{tr("当前询价单没有行项目。", "This RFQ has no line items.")}</div> : (
        <div className="overflow-x-auto">
          <table className={`w-full min-w-max text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}><th className={`sticky left-0 z-10 min-w-[260px] bg-white px-4 py-3 ${typography.tableHeader}`} style={{ color: A.gray1 }}>{tr("询价单行项目", "RFQ line item")}</th>{comparison.responses.map((response) => <th className={`min-w-[230px] px-4 py-3 align-top ${typography.tableHeader}`} style={{ color: A.gray1 }} key={response.supplierId}><div>{response.supplierName || response.supplierId}</div><div className="mt-1 font-normal">{response.supplierId}</div>{scorecard.data && <SupplierRecord row={recordOf(response.supplierId)} tr={tr} />}<CopySupplierNote comparison={comparison} response={response} history={history} historyKeyOf={historyKeyOf} /></th>)}{noQuote.map((participant) => <th className={`min-w-[180px] bg-slate-50 px-4 py-3 align-top ${typography.tableHeader}`} style={{ color: A.gray1 }} data-testid={`rfq-comparison-no-quote-head-${participant.supplierId}`} key={`no-quote-${participant.supplierId}`}><div>{participant.supplierName || participant.supplierId}</div><div className="mt-1 font-normal">{participant.supplierId}</div><div className="mt-1 font-normal">{noQuoteLabel(participant.status)}</div></th>)}</tr></thead>
            <tbody>{comparison.lines.map((line, index) => <tr className={`${listRowClass} align-top`} style={listRowStyle(index, comparison.lines.length)} data-testid={`rfq-comparison-line-${line.rfqLineId}`} key={line.rfqLineId}>
              <td className="sticky left-0 z-10 bg-white px-4 py-3"><div className="font-medium">{line.itemName || line.sku || line.itemId || line.rfqLineId}</div><div className="mt-1" style={{ color: A.sub }} title={line.rfqLineId}>{line.sku || "—"}</div><div className="mt-2 tabular-nums">{tr("需求", "Required")}: {quantity(line.requestedQuantity)} {unitLabel(line.unit, language, Number(line.requestedQuantity))}</div></td>
              {comparison.responses.map((response) => {
                const quotedLine = quotedLineOf(response, line.rfqLineId);
                const historyKey = historyKeyOf(line, response);
                const marks = markers.get(rfqMarkerKey(line.rfqLineId, response.supplierId));
                return <td className={tdClass} data-testid={`rfq-comparison-cell-${line.rfqLineId}-${response.supplierId}`} key={response.supplierId}>{quotedLine ? <div className="space-y-1"><div>{tr("数量", "Quantity")}: <span className="tabular-nums">{quantity(quotedLine.quantity)}</span> {unitLabel(quotedLine.unit, language, Number(quotedLine.quantity))}</div><div>{tr("单价", "Unit price")}: <span className="tabular-nums">{exactAmount(quotedLine.unitPrice, response.latestRevision?.currency)}</span>{marks?.lowestPrice && <QuoteMarker label={tr("最低单价", "Lowest price")} testId={`rfq-comparison-lowest-${line.rfqLineId}-${response.supplierId}`} />}</div><div>{tr("行金额", "Line total")}: <span className="tabular-nums">{exactAmount(quotedLine.amount, response.latestRevision?.currency)}</span></div><div style={{ color: A.sub }}>{tr("交期", "Delivery")}: {dateOnly(quotedLine.deliveryDate || response.latestRevision?.deliveryDate)}{marks?.earliestDelivery && <QuoteMarker label={tr("最早交期", "Earliest delivery")} testId={`rfq-comparison-earliest-${line.rfqLineId}-${response.supplierId}`} />}</div><RecordedMinimum minimum={minimums.get(recordedMinimumKey(quotedLine.itemId || line.itemId || "", response.supplierId))} quotedQuantity={quotedLine.quantity} sameUnit={!quotedLine.unit || !line.unit || quotedLine.unit === line.unit} quantity={quantity} tr={tr} testId={`rfq-comparison-moq-${line.rfqLineId}-${response.supplierId}`} />{historyKey && <QuoteVsHistory unitPrice={quotedLine.unitPrice} history={history.histories.get(historyKey)} state={history.state} testId={`rfq-comparison-history-${line.rfqLineId}-${response.supplierId}`} />}</div> : <span style={{ color: A.sub }}>{tr("未覆盖", "Not covered")}</span>}</td>;
              })}
              {noQuote.map((participant) => <td className={`${tdClass} bg-slate-50/70`} data-testid={`rfq-comparison-no-quote-${line.rfqLineId}-${participant.supplierId}`} key={`no-quote-${participant.supplierId}`}><span style={{ color: A.sub }}>{noQuoteLabel(participant.status)}</span></td>)}
            </tr>)}</tbody>
          </table>
        </div>
      )}
      {comparison.responses.some((response) => response.latestRevision?.lines.some((line) => line.lineAuthorityState !== "exact_target_rfq_line")) && <div className="border-t p-4 text-xs" style={{ color: A.sub }}><div className="font-semibold text-slate-700">{tr("未对应到询价单行的报价行", "Quote lines not matched to an RFQ line")}</div>{comparison.responses.flatMap((response) => (response.latestRevision?.lines || []).filter((line) => line.lineAuthorityState !== "exact_target_rfq_line").map((line) => <div key={`${response.supplierId}:${line.revisionLineId}`} className="mt-1" title={line.revisionLineId}>{response.supplierName || response.supplierId} · {line.sku || line.itemName || tr("报价行", "Quote line")} · {tr("未能对应到询价单行", "Not matched to an RFQ line")}</div>))}</div>}
    </Card>
  );
}

// Drafts a plain note to one supplier with the facts beside its quoted prices
// and copies it for a person to send. Nothing is sent from FlowChain.
function CopySupplierNote({ comparison, response, history, historyKeyOf }: {
  comparison: RfqSupplierComparison;
  response: RfqComparisonResponse;
  history: ReturnType<typeof usePriceHistory>;
  historyKeyOf: (line: RfqComparisonLine, response: RfqComparisonResponse) => string;
}) {
  const copy = usePriceHistoryCopy();
  const text = usePriceFactText();
  const rfqNumber = useDocumentNumber("rfq", comparison.rfqId, comparison.rfqNumber);
  const [status, setStatus] = useState<"" | "copied" | "failed">("");
  if (history.state !== "loaded") return null;
  const lines = comparison.lines.flatMap((line) => {
    const quoted = quotedLineOf(response, line.rfqLineId);
    const key = historyKeyOf(line, response);
    if (!quoted || !key) return [];
    const result = compareQuote({ unitPrice: quoted.unitPrice, history: history.histories.get(key) });
    if (result.status !== "compared") return [];
    const currency = response.latestRevision?.currency;
    return [copy("noteLine", {
      item: line.sku || line.itemName || line.rfqLineId,
      quote: text.price(quoted.unitPrice, currency),
      unit: quoted.unit || line.unit || "—",
      last: text.price(result.lastPo.unitPrice, result.lastPo.currency),
      po: result.lastPo.orderNumber,
      date: text.date(result.lastPo),
      average: result.average?.unitPrice ? copy("noteAverage", { n: result.average.n, price: text.price(result.average.unitPrice, result.lastPo.currency) }) : "",
    })];
  });
  if (!lines.length) return null;
  const note = copy("noteTemplate", { supplier: response.supplierName || response.supplierId, rfq: rfqNumber, lines: lines.join("\n") });
  const copyNote = async () => {
    try {
      await navigator.clipboard.writeText(note);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  };
  return (
    <div className="mt-2 font-normal">
      <button type="button" className={rowActionClass.neutral} data-testid={`rfq-comparison-copy-note-${response.supplierId}`} data-note={note} onClick={() => void copyNote()}>{copy("copyNote")}</button>
      {status && <div className="mt-1 text-[11px]" role="status" style={{ color: A.sub }}>{copy(status === "copied" ? "noteCopied" : "noteCopyFailed")}</div>}
    </div>
  );
}

function AwardDecisionPanel({ comparison, award, canAward, onAward, orderAction, priceHistory }: { comparison: RfqSupplierComparison; award: RfqAwardDecision | null; canAward: boolean; onAward: (award: RfqAwardDecision) => void; orderAction?: ReactNode; priceHistory: ComparisonHistory }) {
  const { language } = useI18n();
  const tr = (zh: string, en: string) => language === "en-US" ? en : zh;
  const { date, exactAmount } = useComparisonFormat();
  const eligible = comparison.responses.filter((response) => response.comparisonEligibility === "eligible" && response.latestRevision);
  const [supplierId, setSupplierId] = useState("");
  const [reason, setReason] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const confirmDialog = useConfirm();
  const selected = eligible.find((response) => response.supplierId === supplierId);
  const awardSupplier = comparison.responses.find((response) => response.supplierId === award?.supplierId);
  // The lowest quoted total among eligible quotes in one currency, so a
  // choice of another quote comes with its reason.
  const lowestTotal = lowestQuotedTotal(comparison);
  const lowestNames = (lowestTotal?.supplierIds || []).map((id) => comparison.responses.find((response) => response.supplierId === id)?.supplierName || id).join(", ");
  // Savings against the last price paid: (last PO unit price - quoted unit
  // price) x quoted quantity, on lines with an earlier PO in the same
  // currency and unit.
  // One sentence for a savings figure: saves, costs more, the same, or nothing to compare.
  const savingsText = (savings: { amount: string | null; comparedLineCount: number; notComparedLineCount: number }, currency?: string | null) => {
    const lines = savings.comparedLineCount + savings.notComparedLineCount;
    const counted = tr(`（${savings.comparedLineCount}/${lines} 行有历史采购价）`, ` (${savings.comparedLineCount} of ${lines} ${lines === 1 ? "line has" : "lines have"} an earlier PO price)`);
    if (!savings.amount) return tr("没有可比较的历史采购价。", "No earlier PO price to compare with.");
    if (/^-?0\.0000$/.test(savings.amount)) return tr(`与上次采购价相同${counted}。`, `Same as the last price paid${counted}.`);
    if (savings.amount.startsWith("-")) return tr(`比上次采购价多花 ${exactAmount(savings.amount.slice(1), currency)}${counted}。`, `Costs ${exactAmount(savings.amount.slice(1), currency)} more than the last price paid${counted}.`);
    return tr(`比上次采购价节省 ${exactAmount(savings.amount, currency)}${counted}。`, `Saves ${exactAmount(savings.amount, currency)} against the last price paid${counted}.`);
  };
  // The savings record kept with the award, as it was on the day of the award.
  const recordedSavings = (savings: RfqAwardSavings) => (
    <p className="mt-2 text-xs text-slate-700" data-testid="rfq-award-savings-recorded">
      {tr("授标时记录：", "Recorded at award: ")}{savingsText(savings, savings.currency)}
    </p>
  );
  const savingsLine = (response?: RfqComparisonResponse) => {
    if (!response?.latestRevision || priceHistory.history.state !== "loaded") return null;
    const savings = savingsAgainstLastPaid(comparison.lines.flatMap((line) => {
      const quoted = quotedLineOf(response, line.rfqLineId);
      if (!quoted) return [];
      const key = priceHistory.historyKeyOf(line, response);
      const result = key ? compareQuote({ unitPrice: quoted.unitPrice, history: priceHistory.history.histories.get(key) }) : null;
      return [{ quantity: quoted.quantity, unitPrice: quoted.unitPrice, lastPaidUnitPrice: result?.status === "compared" ? result.lastPo.unitPrice : null }];
    }));
    return <p className="mt-2 text-xs text-slate-700" data-testid="rfq-award-savings">{savingsText(savings, response.latestRevision.currency)}</p>;
  };

  if (award) return <Card className="border-teal-200 bg-teal-50 p-4" data-testid="rfq-award-decision"><div className="flex flex-wrap items-start gap-3"><CheckCircle2 className="mt-0.5 text-teal-700" size={18} /><div className="min-w-0 flex-1"><h2 className="fc-section-title" style={{ color: A.label }}>{tr("正式授标决定已记录", "Formal award decision recorded")}</h2><p className="mt-1 text-xs text-slate-700">{awardSupplier?.supplierName || award.supplierId} · {tr(`报价修订 ${award.quotationRevisionNumber}`, `Quote revision ${award.quotationRevisionNumber}`)} · {exactAmount(award.quotedAmount, award.currency)}</p>{award.savings ? recordedSavings(award.savings) : savingsLine(awardSupplier?.latestRevision?.revisionId === award.quotationRevisionId ? awardSupplier : undefined)}<p className="mt-2 text-xs text-slate-600">{award.decisionReason}</p><p className="mt-2 text-[11px] text-slate-500">{tr("人工决定，不可修改", "Recorded by a person; cannot be changed")} · {date(award.decidedAt)}</p></div>{orderAction}</div></Card>;

  const unavailable = comparison.rfqStatus !== "collecting_quotes" || eligible.length === 0;
  const submit = async () => {
    if (!selected?.latestRevision || !reviewed || !reason.trim()) return;
    const confirmed = await confirmDialog.confirm({
      title: tr("记录这项正式授标决定？", "Record this formal award decision?"),
      description: `${selected.supplierName || selected.supplierId} · ${tr("报价修订", "Quotation revision")} ${selected.latestRevision.revisionNumber}. ${tr("记录后不能修改。", "The award record cannot be changed afterwards.")}`,
      confirmLabel: tr("记录授标", "Record award"),
      cancelLabel: tr("返回", "Go back"),
    });
    if (!confirmed) return;
    setBusy(true); setError("");
    try {
      const result = await procurementApi.createRfqAwardDecision(comparison.rfqId, {
        supplierId: selected.supplierId,
        quotationId: selected.quotationId,
        quotationRevisionId: selected.latestRevision.revisionId,
        expectedQuotationRevisionNumber: selected.latestRevision.revisionNumber,
        decisionReason: reason.trim(),
        idempotencyKey: globalThis.crypto.randomUUID(),
      });
      onAward(result);
    } catch (next) {
      setError(procurementErrorText(next, language, ["The award decision could not be recorded.", "授标决定无法记录。"]));
    } finally { setBusy(false); }
  };

  return <Card className="p-4" data-testid="rfq-award-decision"><div className="flex items-start gap-3"><ShieldCheck className="mt-0.5 text-blue-600" size={18} /><div className="min-w-0 flex-1"><h2 className="fc-section-title" style={{ color: A.label }}>{tr("人工复核授标", "Reviewed award decision")}</h2><p className="mt-1 text-xs text-slate-500">{tr("选择一份符合条件的最新报价修订。系统不会排名或推荐供应商，也不会自动创建采购订单。", "Select one eligible latest quote revision. FlowChain does not rank or recommend suppliers, and it does not create a purchase order automatically.")}</p>
    {!canAward ? <p className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">{tr("当前角色可以查看比价，但没有记录正式授标决定的权限。", "Your role can review the comparison but cannot record a formal award decision.")}</p> : unavailable ? <p className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">{comparison.rfqStatus !== "collecting_quotes" ? tr("只有处于收集报价状态的询价单可以授标。", "An award can be recorded only while the RFQ is collecting quotes.") : tr("当前没有符合授标要求的完整报价。", "No complete eligible quotation is available for award.")}</p> : <div className="mt-4 space-y-3">
      <fieldset className="space-y-2"><legend className={fieldLabelClass} style={fieldLabelStyle}>{tr("选择供应商报价", "Select supplier quotation")}</legend>{eligible.map((response) => <label key={response.supplierId} className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-xs ${supplierId === response.supplierId ? "border-blue-500 bg-blue-50" : "border-slate-200"}`}><input className="mt-0.5" type="radio" name="rfq-award-supplier" value={response.supplierId} checked={supplierId === response.supplierId} onChange={() => { setSupplierId(response.supplierId); setReviewed(false); }} /><span><strong>{response.supplierName || response.supplierId}</strong><span className="mt-1 block text-slate-600">{tr(`报价修订 ${response.latestRevision?.revisionNumber ?? "—"}`, `Quote revision ${response.latestRevision?.revisionNumber ?? "—"}`)} · {exactAmount(response.latestRevision?.quotedAmount, response.latestRevision?.currency)}</span></span></label>)}</fieldset>
      {selected && lowestTotal && !lowestTotal.supplierIds.includes(selected.supplierId) && <p className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800" data-testid="rfq-award-not-lowest">{tr(`这不是最低报价总额：${lowestNames} 报价 ${exactAmount(lowestTotal.amount, lowestTotal.currency)}。请在理由中说明选择此报价的原因（如交期、质量或条款）。`, `This is not the lowest quoted total: ${lowestNames} quoted ${exactAmount(lowestTotal.amount, lowestTotal.currency)}. Say in the reason why you chose this quote (for example delivery, quality or terms).`)}</p>}
      {selected && savingsLine(selected)}
      <label className={fieldLabelClass} style={fieldLabelStyle}>{tr("决定理由", "Decision reason")}<textarea rows={3} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} className="font-normal" style={fieldControlStyle} placeholder={tr("说明价格、交期、质量或业务判断依据", "Describe the price, lead time, quality, or business basis")}/></label>
      <label className="flex items-start gap-2 text-xs"><input className="mt-0.5" type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} /><span>{tr("我已复核所选供应商、报价金额及具体报价修订，并理解授标记录不可修改。", "I reviewed the supplier, quoted amount, and quote revision, and understand that the award record cannot be changed.")}</span></label>
      {error && <p className="rounded-lg bg-red-50 p-2 text-xs text-red-700" role="alert">{error}</p>}
      {confirmDialog.element}
      <button type="button" data-testid="record-rfq-award" disabled={busy || !selected || !reviewed || !reason.trim()} onClick={() => void submit()} className={`${listButtonClass.primary} disabled:cursor-not-allowed`}>{busy ? tr("正在记录…", "Recording…") : tr("记录正式授标决定", "Record formal award decision")}</button>
    </div>}
  </div></div></Card>;
}

function LoadedComparison({ comparison, award, canAward, canCreateOrder, linkedPo, onAward }: { comparison: RfqSupplierComparison; award: RfqAwardDecision | null; canAward: boolean; canCreateOrder: boolean; linkedPo: { id: string; number: string | null } | null; onAward: (award: RfqAwardDecision) => void }) {
  const { language } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const { date, dateOnly, exactAmount } = useComparisonFormat();
  const serverNotes = comparison.limitations.flatMap((limitation) => {
    const label = LIMITATION_LABELS[limitation];
    return label === null ? [] : [label ? label[language === "en-US" ? 1 : 0] : limitation];
  });
  const noParticipants = comparison.participationSummary.participantCount === 0;
  const noQuotations = comparison.summary.quotationCount === 0;
  // The RFQ's document number is shown; its id stays in links and calls.
  const rfqNumber = useDocumentNumber("rfq", comparison.rfqId, comparison.rfqNumber);
  // The breadcrumb names the page, not the last part of its address.
  useDetailCrumb(tr("报价比较", "Quote comparison"));
  const priceHistory = useComparisonHistory(comparison);
  return (
    <div className="space-y-4" data-testid="canonical-rfq-comparison">
      <Link className={backLinkClass} to={`/app/procurement/rfq/${encodeURIComponent(comparison.rfqId)}`}><ArrowLeft size={13} />{tr(`返回 ${rfqNumber}`, `Back to ${rfqNumber}`)}</Link>
      <RfqNoOrderNote />
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h1 className="fc-page-title">{comparison.rfqTitle || rfqNumber}</h1><StatusChip label={localLabel(RFQ_STATUS_LABELS, comparison.rfqStatus || "", language, comparison.rfqStatusRaw || tr("状态未知", "Unknown status"))} tone={statusToneOf(comparison.rfqStatus)} testId="rfq-comparison-status" /></div><div className="mt-1 text-xs" style={{ color: A.sub }}>{tr("只读供应商报价比较", "Supplier quotation comparison")} · <span className="font-semibold tabular-nums" style={{ color: A.blue }}>{rfqNumber}</span></div><p className="mt-2 text-xs" style={{ color: A.sub }}>{tr("本页不排名、不推荐供应商。正式授标须由有权限的人另行决定，授标本身不会生成采购订单。", "This page does not rank or recommend suppliers. A formal award requires a separate authorized human decision and does not create a purchase order.")}</p></div>
          <span className="inline-flex items-center gap-1 text-xs font-medium" style={{ color: A.sub }}><ShieldCheck size={13} aria-hidden="true" />{tr("只读比较", "Read-only comparison")}</span>
        </div>
        <OverviewFieldGrid className="mt-5" fields={[[tr("询价单编号", "RFQ number"), rfqNumber], [tr("询价单币种", "RFQ currency"), comparison.rfqCurrency || "—"], [tr("有效报价", "Eligible quotations"), String(comparison.summary.eligibleResponseCount)], [tr("有报价修订的响应", "Responses with a quote revision"), String(comparison.summary.authoritativeResponseCount)], [tr("参与供应商", "Participating suppliers"), String(comparison.participationSummary.participantCount)], [tr("全部报价记录", "All quotation records"), String(comparison.summary.quotationCount)], [tr("显示顺序", "Display order"), tr("按供应商编号", "By supplier ID")], [tr("生成时间", "Generated at"), date(comparison.generatedAt)]].map(([label, value]) => ({ label, value }))} />
      </Card>

      <Availability comparison={comparison} />
      <AwardDecisionPanel comparison={comparison} award={award} canAward={canAward} onAward={onAward} priceHistory={priceHistory} orderAction={<RfqPurchaseOrderAction rfqId={comparison.rfqId} rfqNumber={rfqNumber} status={comparison.rfqStatus} awarded={Boolean(award)} canCreate={canCreateOrder} linkedPoId={linkedPo?.id} linkedPoNumber={linkedPo?.number} linkClassName={listButtonClass.outline} />} />

      {(noParticipants || noQuotations || comparison.comparisonAvailability === "no_eligible_responses") && <Card className="p-4" data-testid="rfq-comparison-empty-context"><div className="flex items-start gap-2"><CircleAlert className="mt-0.5 text-slate-500" size={16} /><p className="text-xs" style={{ color: A.sub }}>{noParticipants ? tr("当前询价单尚无供应商参与记录。", "This RFQ has no supplier participation records.") : noQuotations ? tr("已有参与记录，但尚无报价。", "Suppliers are participating, but no quotations have been recorded.") : tr("现有报价均为草稿、不完整、已撤回、历史记录或缺少完整行项目覆盖。", "All current quotations are drafts, incomplete, withdrawn, historical, or missing complete line coverage.")}</p></div></Card>}

      <Card className="p-4" data-testid="rfq-comparison-participation-summary">
        <h2 className="fc-section-title" style={{ color: A.label }}>{tr("供应商参与摘要", "Supplier participation summary")}</h2>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">{[[tr("参与总数", "Total"), comparison.participationSummary.participantCount], [tr("计划参与", "Planned"), comparison.participationSummary.plannedCount], [tr("内部邀请", "Invited"), comparison.participationSummary.invitedInternalCount], [tr("已记录响应", "Responses"), comparison.participationSummary.responseRecordedCount], [tr("尚无报价", "No quotation"), comparison.participationSummary.noResponseCount], [tr("已拒绝", "Declined"), comparison.participationSummary.declinedCount], [tr("已撤回", "Withdrawn"), comparison.participationSummary.withdrawnCount], [tr("已关闭", "Closed"), comparison.participationSummary.closedCount]].map(([label, value]) => <div className="rounded-lg bg-slate-50 p-3" key={label}><div className="text-[11px]" style={{ color: A.sub }}>{label}</div><div className="mt-1 text-lg font-semibold tabular-nums">{value}</div></div>)}</div>
      </Card>

      <ResponseSummary responses={comparison.responses} />
      <LineMatrix comparison={comparison} priceHistory={priceHistory} />

      <Card className="overflow-hidden" data-testid="rfq-comparison-commercial-terms">
        <div className="border-b p-4"><h2 className="fc-section-title" style={{ color: A.label }}>{tr("商业条款", "Commercial terms")}</h2></div>
        {comparison.responses.length === 0 ? <div className="p-8 text-center text-xs" style={{ color: A.sub }}>{tr("当前没有可展示的供应商商业条款。", "No supplier commercial terms are available.")}</div> : <div className={tableScrollClass} ref={listTableCardsRef}><table className={`w-full min-w-[900px] text-left ${tableBodyTextClass}`}><thead><tr style={listHeadRowStyle}>{[tr("供应商", "Supplier"), tr("付款条款", "Payment terms"), tr("有效期", "Valid until"), tr("交付日期", "Delivery date"), tr("原币报价", "Original-currency quote"), tr("资格", "Eligibility")].map((label) => <th className={label === tr("原币总额", "Original-currency total") || label === tr("原币报价", "Original-currency quote") ? thRightClass : thClass} style={{ color: A.gray1 }} key={label}>{label}</th>)}</tr></thead><tbody>{comparison.responses.map((response, index) => <tr className={listRowClass} style={listRowStyle(index, comparison.responses.length)} key={response.supplierId}><td className="px-4 py-3 font-medium">{response.supplierName || response.supplierId}</td><td className={tdClass}>{response.latestRevision?.paymentTerms || "—"}</td><td className={tdClass}>{dateOnly(response.latestRevision?.validUntil)}</td><td className={tdClass}>{dateOnly(response.latestRevision?.deliveryDate)}</td><td className="px-4 py-3 text-right tabular-nums">{exactAmount(response.latestRevision?.quotedAmount, response.latestRevision?.currency)}</td><td className={tdClass}>{eligibilityChip(response.comparisonEligibility, language)}</td></tr>)}</tbody></table></div>}
      </Card>

      <Card className="p-4" data-testid="rfq-comparison-non-response">
        <h2 className="fc-section-title" style={{ color: A.label }}>{tr("已参与但尚无报价", "Participating without a quotation")}</h2>
        <p className="mt-1 text-xs" style={{ color: A.sub }}>{tr("这些供应商已参与，但尚未录入报价。", "These suppliers are participating but have no quotation recorded yet.")}</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{comparison.nonResponseParticipants.map((participant) => <div className="rounded-lg border p-3 text-xs" data-testid={`rfq-comparison-non-response-${participant.supplierId}`} key={participant.supplierId}><div className="font-medium">{participant.supplierName || tr("未提供名称", "Name not provided")}</div><div className="mt-1" style={{ color: A.sub }}>{participant.supplierId}</div><div className="mt-2"><StatusChip label={localLabel(PARTICIPATION_STATUS_LABELS, participant.status || "", language, participant.statusRaw || tr("状态不可识别", "Unrecognized status"))} tone={statusToneOf(participant.status)} /></div><div className="mt-1" style={{ color: A.sub }}>{tr("内部邀请时间", "Internal invitation")}: {date(participant.invitedAt)}</div><div className="mt-1" style={{ color: A.sub }}>{tr("响应状态：尚无报价记录", "Response status: no quotation recorded")}</div></div>)}{comparison.nonResponseParticipants.length === 0 && <div className="rounded-lg bg-slate-50 p-4 text-xs" style={{ color: A.sub }}>{tr("每个参与的供应商都已有报价记录。", "Every participating supplier has a quotation record.")}</div>}</div>
      </Card>

      <Card className="p-4" data-testid="rfq-comparison-limitations">
        <div className="flex items-center gap-2"><ShieldCheck size={16} className="text-blue-600" /><h2 className="fc-section-title" style={{ color: A.label }}>{tr("关于此比较", "About this comparison")}</h2></div>
        <ul className="mt-3 space-y-2 text-xs" style={{ color: A.sub }}><li>· {tr("每份报价以最新的报价修订为准。", "Each quotation is read from its latest quote revision.")}</li><li>· {tr("不符合比较条件的报价仍会显示，但不参与比较。", "Quotations that are not eligible stay visible but are not compared.")}</li><li>· {tr("参与记录是内部采购记录，不代表邮件已送达、供应商已登录或已在线提交。", "Participation is an internal purchasing record; it does not show that an email was delivered or that the supplier signed in or submitted online.")}</li><li>· {tr("本页不排名、不推荐供应商；授标须由有权限的用户明确确认，采购订单也只在有人确认后才会生成。", "This page does not rank or recommend suppliers. An authorized user must confirm an award, and a purchase order is created only when someone confirms it.")}</li>{serverNotes.map((note) => <li key={note}>· {note}</li>)}</ul>
      </Card>

    </div>
  );
}

export function CanonicalRfqComparisonPage({ documentId, effectivePermissionCodes, authorizationLoadState }: { documentId: string; effectivePermissionCodes: Set<string>; authorizationLoadState: "loading" | "ready" | "failed" }) {
  const { language } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const [comparison, setComparison] = useState<RfqSupplierComparison | null>(null);
  const [award, setAward] = useState<RfqAwardDecision | null>(null);
  // The purchase order a closed RFQ's award made, from the RFQ's own read.
  const [linkedPo, setLinkedPo] = useState<{ id: string; number: string | null } | null>(null);
  const [state, setState] = useState<ReadState>(documentId.trim() ? "loading" : "malformed");

  const load = useCallback(async () => {
    if (!documentId.trim()) { setState("malformed"); return; }
    setState("loading");
    setComparison(null);
    setAward(null);
    setLinkedPo(null);
    try {
      const nextComparison = await procurementApi.getRfqSupplierComparison(documentId);
      setComparison(nextComparison);
      let nextAward: RfqAwardDecision | null = null;
      try { nextAward = await procurementApi.getRfqAwardDecision(documentId); } catch { nextAward = null; }
      setAward(nextAward);
      if (nextAward && nextComparison.rfqStatus === "closed") {
        try {
          const record = await procurementApi.getRfqDocument(documentId);
          setLinkedPo(record.linkedPo ? { id: record.linkedPo, number: record.poNumber || null } : null);
        } catch { setLinkedPo(null); }
      }
      setState("loaded");
    } catch (error) {
      setState(failureState(error));
    }
  }, [documentId]);

  useEffect(() => { void load(); }, [load]);

  if (state === "loaded" && comparison) return <LoadedComparison comparison={comparison} award={award} canAward={authorizationLoadState === "ready" && effectivePermissionCodes.has("procurement.rfq_award.create")} canCreateOrder={authorizationLoadState === "ready" && effectivePermissionCodes.has("procurement.purchase_order.revise")} linkedPo={linkedPo} onAward={setAward} />;

  const messages: Record<Exclude<ReadState, "loading" | "loaded">, string> = {
    malformed: tr("询价单比较链接缺少有效编号。", "The RFQ comparison link has no valid ID."),
    notFound: tr("当前工作区中找不到该询价单，或该记录不可见。", "This RFQ was not found in the current workspace or is not visible to you."),
    unauthenticated: tr("登录状态已失效，供应商报价比较加载失败。", "Your session has expired. Sign in to view the supplier quotation comparison."),
    forbidden: tr("当前用户没有查看供应商价格比较的权限。", "You do not have permission to view supplier price comparisons."),
    invalid: tr("询价单编号格式无效，供应商报价比较加载失败。", "The RFQ ID is invalid."),
    error: tr("供应商报价比较加载失败，请稍后重试。", "The supplier quotation comparison is temporarily unavailable. Try again later."),
    network: tr("无法连接到供应商报价比较服务，请检查网络后重试。", "The supplier quotation comparison service could not be reached. Check your connection and try again."),
  };
  return <div className="space-y-4" data-testid="canonical-rfq-comparison-state"><Link className={backLinkClass} to={documentId ? `/app/procurement/rfq/${encodeURIComponent(documentId)}` : "/app/procurement/rfq"}><ArrowLeft size={13} />{tr("返回询价单", "Back to RFQ")}</Link><Card className="py-16 text-center">{state === "loading" ? <div className="text-sm" style={{ color: A.sub }}>{tr("正在读取供应商报价比较…", "Loading supplier quotation comparison…")}</div> : <><div className="text-sm font-semibold" style={{ color: A.label }}>{messages[state]}</div>{state !== "malformed" && <RetryButton onClick={() => void load()} label={tr("重试", "Retry")} />}</>}</Card></div>;
}
