import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, CheckCircle2 } from "lucide-react";
import { Link } from "react-router";
import { A, Card, Field, useConfirm } from "../../components/ui";
import { fieldControlStyle } from "../../components/ui/formLayout";
import { StatusChip, listButtonClass, listHeadRowStyle, listRowStyle, statusToneOf, RetryButton } from "../../components/ui/listLayout";
import { tableBodyTextClass, tdClass } from "../../components/ui/workbenchTable";
import { typography } from "../../components/ui/typography";
import { Reveal } from "../../components/motion/Motion";
import { ApiError } from "../../lib/api-client";
import { procurementApi } from "./procurementApi";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { QuoteVsHistory, priceHistoryKey, usePriceHistory } from "./PriceHistoryFacts";
import { RfqSupplierMessageButton } from "./RfqSupplierMessageButton";
import { betterPriceLines } from "./rfqBetterPrice";
import { useDocumentNumber } from "../../lib/documentNumbers";
import { useDetailCrumb } from "../../components/navigation/detailCrumb";
import { compareQuote } from "../../../shared/price-history.mjs";
import { rfqBetterPriceText, rfqStillValidText } from "../../../shared/rfq-supplier-messages.mjs";
import { belowRecordedMinimum, daysAfterNeeded, lowestQuotedTotal, quoteExpired, rfqLineMarkers, rfqMarkerKey, rfqPriceGaps, savingsAgainstLastPaid } from "../../../shared/rfq-line-markers.mjs";
import { recordedMinimumKey, useRecordedMinimums } from "./rfqRecordedMinimums";
import { formatCalendarDay, formatDateTimeInTimeZone } from "../../lib/format";
import { quoteDeliveryDay, rfqMoney, rfqQuantity } from "./rfqFormat";
import { RfqPurchaseOrderAction } from "./RfqPurchaseOrderAction";
import { backLinkClass } from "./BackToListLink";
import { procurementErrorText } from "./procurementErrors";
import { RFQ_AWARD_CODES } from "./rfqRefusals";
import { RFQ_CHANGED_EVENT } from "../purchasing/orderChanged";
import { useSupplierScorecard, type SupplierScorecardRow } from "../srm/supplierPerformance";
import type {
  RfqAwardDecision,
  RfqAwardSavings,
  RfqComparisonEligibility,
  RfqComparisonLine,
  RfqComparisonResponse,
  RfqSupplierComparison,
} from "./procurementTypes";
import { LoadingRecord } from "../../components/ui/loading";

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
  invited_internal: ["已邀请", "Invited"],
  response_recorded: ["已记录响应", "Response recorded"],
  declined: ["不报价", "Will not quote"],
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

// What stands in the way of comparing the quotes; nothing when they can be.
const AVAILABILITY_COPY = {
  no_eligible_responses: [["暂无可比较的有效报价", "No eligible quotations to compare"], ["还没有哪份已提交的报价覆盖了全部行。", "No submitted quote covers every line yet."]],
  single_eligible_response: [["当前只有 1 个有效报价，无法进行横向比较", "Only one eligible quotation is available"], ["仍可查看该供应商的报价条款。", "You can still review this supplier's quotation terms."]],
  multi_currency_unconverted: [["多币种，未折算", "Multiple currencies, not converted"], ["报价币种不同且未换算，总额不能直接比较。", "The quotes are in different currencies and are not converted, so their totals cannot be compared directly."]],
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
  const { locale, timezone, workspaceToday } = useI18n();
  return {
    expired: (response?: RfqComparisonResponse) => quoteExpired(response?.latestRevision?.validUntil, workspaceToday),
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

// The server's notes that the page already shows where they matter: each
// quote's own reason under its eligibility, its line coverage, the currencies
// in the banner, the order of the suppliers above their list. Only a note not
// listed here gets the card at the end of the page, as sent.
const NOTES_ON_THE_PAGE: ReadonlySet<string> = new Set([
  "Comparison does not rank, score, recommend, approve, or create a purchase order. A separate reviewed command records the formal Award Decision.",
  "Commercial authority comes only from the maximum revisionNumber for each SupplierQuotation.",
  "Non-eligible responses remain visible but are excluded from active comparison availability.",
  "At least one quotation has no authoritative revision and exposes no commercial facts.",
  "At least one latest revision does not cover every target RFQ line.",
  "Currency conversion is unavailable; amounts in different currencies are not normalized.",
]);

function eligibilityChip(eligibility: RfqComparisonEligibility, language: string) {
  const eligible = eligibility === "eligible";
  return <StatusChip label={localLabel(ELIGIBILITY_LABELS, eligibility, language, eligibility)} tone={eligible ? "info" : eligibility === "authority_missing" ? "warning" : "neutral"} />;
}

// One line under the title, only when something stands in the way.
function Availability({ comparison }: { comparison: RfqSupplierComparison }) {
  const { language } = useI18n();
  const availability = comparison.comparisonAvailability;
  if (availability === "side_by_side_available") return null;
  const [[titleZh, titleEn], known] = AVAILABILITY_COPY[availability];
  const [descriptionZh, descriptionEn] = availability !== "no_eligible_responses" ? known
    : comparison.participationSummary.participantCount === 0 ? ["当前询价单尚无供应商参与记录。", "This RFQ has no suppliers yet."]
      : comparison.summary.quotationCount === 0 ? ["还没有录入报价。", "No quote is recorded yet."] : known;
  return <p className="mt-3 text-[13px]" style={{ color: A.sub }} data-testid="rfq-comparison-availability"><span className="font-medium" style={{ color: A.label }}>{language === "en-US" ? `${titleEn}.` : `${titleZh}。`}</span> {language === "en-US" ? descriptionEn : descriptionZh}</p>;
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
  return <span className="inline-flex rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-700" data-testid={testId}>{label}</span>;
}

// What a quote asks over the lowest one: "+£0.02 (10%)".
function OverLowest({ gap, money, testId }: { gap?: { amount: string; percent: number | null }; money: (value: string) => string; testId: string }) {
  const { locale } = useI18n();
  if (!gap) return null;
  const share = gap.percent === null ? "" : ` (${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(gap.percent)}%)`;
  return <span className="text-xs tabular-nums" style={{ color: A.sub }} data-testid={testId}>{`+${money(gap.amount)}${share}`}</span>;
}

// The quoted delivery against the day the buyer needs it. Only a late one is
// in color.
function AgainstNeed({ days, tr, testId }: { days: number | null; tr: Tr; testId: string }) {
  if (days === null) return null;
  const count = Math.abs(days);
  const text = days === 0 ? tr("正好在需求日期", "On the day needed")
    : days < 0 ? tr(`比需求日期早 ${count} 天`, count === 1 ? "1 day before needed" : `${count} days before needed`)
      : tr(`比需求日期晚 ${count} 天`, count === 1 ? "1 day after needed" : `${count} days after needed`);
  return <div className="text-xs" style={{ color: days > 0 ? A.danger : A.sub }} data-testid={testId}>{text}</div>;
}

// The supplier's minimum order quantity from its price list, under a quoted
// line, marked when the quote is for less (same unit only). A fact beside
// the quote: nothing is left out or scored for it.
function RecordedMinimum({ minimum, quotedQuantity, sameUnit, quantity, tr, testId }: { minimum?: number; quotedQuantity: string | null; sameUnit: boolean; quantity: (value: string | null | undefined) => string; tr: Tr; testId: string }) {
  if (!minimum) return null;
  const below = sameUnit && belowRecordedMinimum(quotedQuantity, minimum);
  return <div style={{ color: A.sub }} data-testid={testId}>{tr("价目表最小起订量", "MOQ in price list")}: <span className="tabular-nums">{quantity(String(minimum))}</span>{below && <span className="ml-1.5 inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800" data-testid={`${testId}-below`}>{tr("低于起订量", "Below MOQ")}</span>}</div>;
}

// Every quote side by side: a column for each supplier, what it quoted in all,
// its terms, then each line. A row that would be empty for everyone, or say
// the same for everyone, is left out. The buyer chooses in the column itself.
function QuoteTable({ comparison, priceHistory, canAsk, canChoose, chosenId, awardedId, onChoose }: {
  comparison: RfqSupplierComparison;
  priceHistory: ComparisonHistory;
  canAsk: boolean;
  canChoose: boolean;
  chosenId: string;
  awardedId: string;
  onChoose: (supplierId: string) => void;
}) {
  const { language } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const { date, dateOnly, exactAmount, expired, quantity } = useComparisonFormat();
  // Once its order is made, or the RFQ is cancelled, the date no longer matters.
  const undecided = comparison.rfqStatus === "open" || comparison.rfqStatus === "collecting_quotes";
  const { history, historyKeyOf } = priceHistory;
  const scorecard = useSupplierScorecard({ from: "", to: "", graceDays: 0 });
  const recordOf = (supplierId: string) => scorecard.data?.suppliers.find((row) => row.supplierId === supplierId);
  // The lowest unit price and the earliest delivery on each line, among
  // eligible quotes in one currency; ties share the marker.
  const markers = rfqLineMarkers(comparison);
  const gaps = rfqPriceGaps(comparison);
  const minimums = useRecordedMinimums(comparison.lines.flatMap((line) => [line.itemId, ...comparison.responses.map((response) => quotedLineOf(response, line.rfqLineId)?.itemId)]));
  const { responses, lines } = comparison;
  // Invited suppliers without a quote are named under the table, so a missing
  // quote reads as missing rather than as a supplier left out.
  const noQuote = comparison.nonResponseParticipants;
  const severalLines = lines.length > 1;
  const lowestTotals = (severalLines && lowestQuotedTotal(comparison)?.supplierIds) || [];
  const unmatched = responses.flatMap((response) => (response.latestRevision?.lines || []).filter((line) => line.lineAuthorityState !== "exact_target_rfq_line").map((line) => ({ response, line })));
  const tint = (response: RfqComparisonResponse) => ([chosenId, awardedId].includes(response.supplierId) ? "bg-blue-50/60" : "");
  const facts: Array<{ key: string; label: string; cell: (response: RfqComparisonResponse) => ReactNode } | false> = [
    { key: "total", label: tr("报价总额", "Quoted total"), cell: (response) => <>
      <div className="flex flex-wrap items-center gap-x-1.5"><span className="text-[15px] font-semibold tabular-nums" style={{ color: A.label }}>{exactAmount(response.latestRevision?.quotedAmount, response.latestRevision?.currency)}</span>{lowestTotals.includes(response.supplierId) && <QuoteMarker label={tr("最低总额", "Lowest total")} testId={`rfq-comparison-lowest-total-${response.supplierId}`} />}{severalLines && <OverLowest gap={gaps.totals.get(response.supplierId)} money={(value) => exactAmount(value, response.latestRevision?.currency)} testId={`rfq-comparison-over-total-${response.supplierId}`} />}</div>
      {canAsk && <AskSupplier kind="better-price" comparison={comparison} response={response} priceHistory={priceHistory} />}
    </> },
    responses.some((response) => response.comparisonEligibility !== "eligible" || response.eligibilityReasons.length > 0) && { key: "eligibility", label: tr("比较资格", "Eligibility"), cell: (response) => <>
      {eligibilityChip(response.comparisonEligibility, language)}
      {response.eligibilityReasons.length > 0 && <div className="mt-1 text-[11px]" style={{ color: A.sub }}>{response.eligibilityReasons.map((reason) => localLabel(ELIGIBILITY_REASON_LABELS, reason, language, reason)).join(" · ")}</div>}
    </> },
    responses.some((response) => response.coverage.state !== "complete") && { key: "coverage", label: tr("行项目覆盖", "Line coverage"), cell: (response) => <>
      <span className="tabular-nums">{response.coverage.matchedLineCount} / {response.coverage.requiredLineCount}</span>
      {response.coverage.state !== "complete" && <span className="ml-1.5" style={{ color: A.sub }}>{response.coverage.state === "not_applicable" ? tr("无目标行项目", "No target lines") : tr("覆盖不完整", "Incomplete")}</span>}
    </> },
    // Each line shows its own delivery date; the quote's own only when it says another.
    responses.some(({ latestRevision: revision }) => revision?.deliveryDate && revision.lines.some((line) => line.deliveryDate && line.deliveryDate.slice(0, 10) !== revision.deliveryDate?.slice(0, 10))) && { key: "delivery", label: tr("交付日期", "Delivery date"), cell: (response) => dateOnly(quoteDeliveryDay(response.latestRevision)) },
    responses.some((response) => response.latestRevision?.paymentTerms) && { key: "terms", label: tr("付款条款", "Payment terms"), cell: (response) => response.latestRevision?.paymentTerms || "—" },
    responses.some((response) => response.latestRevision?.validUntil) && { key: "valid", label: tr("有效期", "Valid until"), cell: (response) => undecided && expired(response) ? <>
      <span style={{ color: A.danger }} data-testid={`rfq-comparison-expired-${response.supplierId}`}>{tr(`${dateOnly(response.latestRevision?.validUntil)} 已过期`, `Expired ${dateOnly(response.latestRevision?.validUntil)}`)}</span>
      {canAsk && <AskSupplier kind="still-valid" comparison={comparison} response={response} priceHistory={priceHistory} />}
    </> : dateOnly(response.latestRevision?.validUntil) },
    { key: "revision", label: tr("报价修订", "Quote revision"), cell: ({ supplierId, latestRevision: revision }) => <div data-testid={`rfq-comparison-revision-${supplierId}`}>
      {revision ? <span className="tabular-nums">{revision.revisionNumber}{revision.submittedAt && <span style={{ color: A.sub }}> · {date(revision.submittedAt)}</span>}</span> : tr("缺少报价修订", "Quote revision missing")}
      {revision?.status && revision.status !== "submitted" && <div className="mt-1"><StatusChip label={localLabel(REVISION_STATUS_LABELS, revision.status, language, revision.statusRaw || tr("未知", "Unknown"))} tone={statusToneOf(revision.status)} /></div>}
    </div> },
  ];
  const rows = facts.filter((row): row is Exclude<typeof row, false> => Boolean(row));
  const rowCount = rows.length + lines.length;
  const sideClass = "sticky left-0 z-10 bg-white bg-clip-padding px-4 py-3";
  const sideWidth = "w-24 whitespace-normal break-words sm:w-36";
  // Two quotes fit a half window; on a phone the next one shows at the edge.
  const quoteWidth = "max-w-[170px] whitespace-normal sm:max-w-[215px]";
  return (
    <Card className="overflow-hidden" data-testid="rfq-comparison-line-matrix">
      {responses.length > 0 && (
        <div className="overflow-x-auto">
          <table className={`w-full min-w-max text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>
              <th className={`${sideClass} align-bottom ${typography.tableHeader}`} style={{ color: A.gray1 }}><div className={`${sideWidth} font-normal normal-case`}>{responses.length > 1 ? tr("排列顺序不代表优劣。", "The order is not a ranking.") : ""}</div></th>
              {responses.map((response) => <th className={`px-4 py-4 align-top ${typography.tableHeader} transition-colors ${tint(response)}`} style={{ color: A.gray1 }} data-testid={`rfq-comparison-response-${response.supplierId}`} key={response.supplierId}>
                <div className={`${quoteWidth} normal-case`}>
                  <div className="text-[15px] font-semibold" style={{ color: A.label }} title={response.supplierId}>{response.supplierName || response.supplierId}</div>
                  {scorecard.data && <SupplierRecord row={recordOf(response.supplierId)} tr={tr} />}
                  {awardedId === response.supplierId && <div className="mt-2"><StatusChip label={tr("已授标", "Awarded")} tone="success" /></div>}
                  {canChoose && canBeAwarded(response) && <button type="button" aria-pressed={chosenId === response.supplierId} className={`mt-3 ${chosenId === response.supplierId ? listButtonClass.primary : listButtonClass.outline}`} data-testid={`rfq-comparison-choose-${response.supplierId}`} onClick={() => onChoose(chosenId === response.supplierId ? "" : response.supplierId)}>{chosenId === response.supplierId ? tr("已选择", "Chosen") : tr("选择", "Choose")}</button>}
                </div>
              </th>)}
            </tr></thead>
            <tbody>
              {rows.map((row, index) => <tr className="align-top" style={listRowStyle(index, rowCount)} data-testid={`rfq-comparison-${row.key}`} key={row.key}>
                <th scope="row" className={`${sideClass} text-left font-normal`} style={{ color: A.sub }}><div className={sideWidth}>{row.label}</div></th>
                {responses.map((response) => <td className={`${tdClass} transition-colors ${tint(response)}`} key={response.supplierId}><div className={quoteWidth}>{row.cell(response)}</div></td>)}
              </tr>)}
              {lines.map((line, index) => <tr className="align-top" style={listRowStyle(rows.length + index, rowCount)} data-testid={`rfq-comparison-line-${line.rfqLineId}`} key={line.rfqLineId}>
                <th scope="row" className={`${sideClass} text-left font-normal`}><div className={sideWidth}><div className="font-medium" style={{ color: A.label }}>{line.itemName || line.sku || line.itemId || line.rfqLineId}</div>{line.itemName && line.sku && <div className="mt-1" style={{ color: A.sub }}>{line.sku}</div>}<div className="mt-1 tabular-nums" style={{ color: A.sub }}>{quantity(line.requestedQuantity)} {unitLabel(line.unit, language, Number(line.requestedQuantity))}</div>{line.requiredDate && <div className="mt-1" style={{ color: A.sub }}>{tr("需求日期", "Need by")} {dateOnly(line.requiredDate)}</div>}</div></th>
                {responses.map((response) => {
                  const quotedLine = quotedLineOf(response, line.rfqLineId);
                  const historyKey = historyKeyOf(line, response);
                  const marks = markers.get(rfqMarkerKey(line.rfqLineId, response.supplierId));
                  const currency = response.latestRevision?.currency;
                  const otherQuantity = Number(quotedLine?.quantity) !== Number(line.requestedQuantity);
                  return <td className={`${tdClass} transition-colors ${tint(response)}`} data-testid={`rfq-comparison-cell-${line.rfqLineId}-${response.supplierId}`} key={response.supplierId}>{quotedLine ? <div className={`${quoteWidth} space-y-1`}>
                    <div className="flex flex-wrap items-center gap-x-1.5"><span className="font-medium tabular-nums" style={{ color: A.label }}>{exactAmount(quotedLine.unitPrice, currency)}</span>{marks?.lowestPrice && <QuoteMarker label={tr("最低单价", "Lowest price")} testId={`rfq-comparison-lowest-${line.rfqLineId}-${response.supplierId}`} />}<OverLowest gap={gaps.lines.get(rfqMarkerKey(line.rfqLineId, response.supplierId))} money={(value) => exactAmount(value, currency)} testId={`rfq-comparison-over-${line.rfqLineId}-${response.supplierId}`} /></div>
                    {(severalLines || otherQuantity) && <div className="tabular-nums" style={{ color: A.sub }}>{[otherQuantity && `${quantity(quotedLine.quantity)} ${unitLabel(quotedLine.unit, language, Number(quotedLine.quantity))}`, severalLines && tr(`合计 ${exactAmount(quotedLine.amount, currency)}`, `${exactAmount(quotedLine.amount, currency)} in all`)].filter(Boolean).join(" · ")}</div>}
                    <div className="flex flex-wrap items-center gap-x-1.5" style={{ color: A.sub }}><span>{tr("交期", "Delivery")} {dateOnly(quotedLine.deliveryDate || response.latestRevision?.deliveryDate)}</span>{marks?.earliestDelivery && <QuoteMarker label={tr("最早交期", "Earliest delivery")} testId={`rfq-comparison-earliest-${line.rfqLineId}-${response.supplierId}`} />}</div>
                    <AgainstNeed days={daysAfterNeeded(quotedLine.deliveryDate || response.latestRevision?.deliveryDate, line.requiredDate)} tr={tr} testId={`rfq-comparison-need-${line.rfqLineId}-${response.supplierId}`} />
                    <RecordedMinimum minimum={minimums.get(recordedMinimumKey(quotedLine.itemId || line.itemId || "", response.supplierId))} quotedQuantity={quotedLine.quantity} sameUnit={!quotedLine.unit || !line.unit || quotedLine.unit === line.unit} quantity={quantity} tr={tr} testId={`rfq-comparison-moq-${line.rfqLineId}-${response.supplierId}`} />
                    {historyKey && <div><QuoteVsHistory unitPrice={quotedLine.unitPrice} history={history.histories.get(historyKey)} state={history.state} testId={`rfq-comparison-history-${line.rfqLineId}-${response.supplierId}`} /></div>}
                  </div> : <span style={{ color: A.sub }}>{tr("未覆盖", "Not covered")}</span>}</td>;
                })}
              </tr>)}
            </tbody>
          </table>
        </div>
      )}
      {noQuote.length > 0 && <div className={`flex flex-wrap gap-x-6 gap-y-1 px-4 py-3 text-xs ${responses.length ? "border-t" : ""}`} data-testid="rfq-comparison-non-response">
        <span style={{ color: A.sub }}>{tr("尚无报价", "No quote yet")}</span>
        {noQuote.map((participant) => <span data-testid={`rfq-comparison-non-response-${participant.supplierId}`} key={participant.supplierId}>
          <span className="font-medium" style={{ color: A.label }}>{participant.supplierName || tr("未提供名称", "Name not provided")}</span>
          <span className="ml-1.5" style={{ color: A.sub }}>{localLabel(PARTICIPATION_STATUS_LABELS, participant.status || "", language, participant.statusRaw || tr("状态不可识别", "Unrecognized status"))}{participant.status === "invited_internal" && participant.invitedAt ? ` ${date(participant.invitedAt)}` : ""}</span>
        </span>)}
      </div>}
      {unmatched.length > 0 && <div className="border-t px-4 py-3 text-xs" style={{ color: A.sub }}>{unmatched.map(({ response, line }) => <div key={`${response.supplierId}:${line.revisionLineId}`} className="mt-1 first:mt-0" title={line.revisionLineId}>{response.supplierName || response.supplierId} · {line.sku || line.itemName || tr("报价行", "Quote line")} · {tr("未能对应到询价单行", "Not matched to an RFQ line")}</div>)}</div>}
    </Card>
  );
}

// Until the award, a drafted note that a person copies and sends: a request
// for a better price, or whether an expired quote still stands. It says what
// this supplier quoted, and for a better price what it was last ordered from
// at when that was less; nothing about any other supplier.
function AskSupplier({ kind, comparison, response, priceHistory }: { kind: "better-price" | "still-valid"; comparison: RfqSupplierComparison; response: RfqComparisonResponse; priceHistory: ComparisonHistory }) {
  const { language } = useI18n();
  const { dateOnly, exactAmount, quantity } = useComparisonFormat();
  const rfqNumber = useDocumentNumber("rfq", comparison.rfqId, comparison.rfqNumber);
  const { history, historyKeyOf } = priceHistory;
  const lines = betterPriceLines({
    comparison, response,
    historyOf: (line) => history.state === "loaded" ? history.histories.get(historyKeyOf(line, response)) : null,
    money: exactAmount, quantity, unit: (unit, count) => unitLabel(unit, language, Number(count)),
  });
  if (!lines.length) return null;
  const about = { language, supplierName: response.supplierName || "", rfqNumber, title: comparison.rfqTitle || "", lines };
  return (
    <div className="mt-2">
      {kind === "better-price"
        ? <RfqSupplierMessageButton label={language === "en-US" ? "Ask for a better price" : "请对方再优惠"} testId={`rfq-ask-better-price-${response.supplierId}`} text={rfqBetterPriceText(about)} />
        : <RfqSupplierMessageButton label={language === "en-US" ? "Ask if it still stands" : "问对方是否仍有效"} testId={`rfq-ask-still-valid-${response.supplierId}`} text={rfqStillValidText({ ...about, validUntil: dateOnly(response.latestRevision?.validUntil) })} />}
    </div>
  );
}

// What the server accepts for an award (rfq-award-decision-service.mjs).
const canBeAwarded = (response: RfqComparisonResponse) => response.comparisonEligibility === "eligible" && Boolean(response.latestRevision);

function AwardDecisionPanel({ comparison, award, selected, onAward, orderAction, priceHistory }: { comparison: RfqSupplierComparison; award: RfqAwardDecision | null; selected?: RfqComparisonResponse; onAward: (award: RfqAwardDecision) => void; orderAction?: ReactNode; priceHistory: ComparisonHistory }) {
  const { language } = useI18n();
  const tr = (zh: string, en: string) => language === "en-US" ? en : zh;
  const { date, dateOnly, exactAmount, expired } = useComparisonFormat();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  // What is wrong with the reason, and why the award was refused.
  const [reasonProblem, setReasonProblem] = useState("");
  const [refusal, setRefusal] = useState<{ text: string; changed: boolean } | null>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const confirmDialog = useConfirm();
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

  if (award) return <Card className="p-5" data-testid="rfq-award-decision"><div className="flex flex-wrap items-start gap-3"><CheckCircle2 className="mt-0.5 text-teal-700" size={18} /><div className="min-w-0 flex-1"><h2 className="fc-section-title" style={{ color: A.label }}>{tr("已记录授标", "Award recorded")}</h2><p className="mt-1 text-xs text-slate-700">{awardSupplier?.supplierName || award.supplierId} · {tr(`报价修订 ${award.quotationRevisionNumber}`, `Quote revision ${award.quotationRevisionNumber}`)} · {exactAmount(award.quotedAmount, award.currency)}</p>{award.savings ? recordedSavings(award.savings) : savingsLine(awardSupplier?.latestRevision?.revisionId === award.quotationRevisionId ? awardSupplier : undefined)}<p className="mt-2 text-xs text-slate-600">{award.decisionReason}</p><p className="mt-2 text-[11px] text-slate-500">{tr("人工决定，不可修改", "Recorded by a person; cannot be changed")} · {date(award.decidedAt)}</p></div>{orderAction}</div></Card>;

  const submit = async () => {
    if (!selected?.latestRevision) return;
    setRefusal(null);
    if (!reason.trim()) { setReasonProblem(RFQ_AWARD_CODES.RFQ_AWARD_REASON_REQUIRED[language === "en-US" ? 0 : 1]); reasonRef.current?.focus(); return; }
    const confirmed = await confirmDialog.confirm({
      title: tr("记录这项授标？", "Record this award?"),
      description: `${selected.supplierName || selected.supplierId} · ${tr("报价修订", "Quotation revision")} ${selected.latestRevision.revisionNumber}. ${tr("记录后不能修改。", "The award record cannot be changed afterwards.")}`,
      confirmLabel: tr("记录授标", "Record award"),
      cancelLabel: tr("返回", "Go back"),
    });
    if (!confirmed) return;
    setBusy(true);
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
      setRefusal({ text: procurementErrorText(next, language, ["The award was not recorded. Try again.", "授标未记录，请重试。"], RFQ_AWARD_CODES), changed: (next as { status?: unknown } | null)?.status === 409 });
    } finally { setBusy(false); }
  };

  if (!selected) return null;
  return <Card className="p-5" data-testid="rfq-award-decision">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h2 className="fc-section-title" style={{ color: A.label }}>{tr(`授标给 ${selected.supplierName || selected.supplierId}`, `Award to ${selected.supplierName || selected.supplierId}`)}</h2>
      <span className="text-[15px] font-semibold tabular-nums" style={{ color: A.label }}>{exactAmount(selected.latestRevision?.quotedAmount, selected.latestRevision?.currency)}</span>
    </div>
    {savingsLine(selected)}
    {expired(selected) && <p className="mt-2 text-xs" style={{ color: A.danger }} data-testid="rfq-award-expired">{tr(`这份报价 ${dateOnly(selected.latestRevision?.validUntil)} 已过期，授标前请先向供应商确认价格。`, `This quote expired on ${dateOnly(selected.latestRevision?.validUntil)}. Check the price with the supplier before you award it.`)}</p>}
    {lowestTotal && !lowestTotal.supplierIds.includes(selected.supplierId) && <p className="mt-2 text-xs text-slate-700" data-testid="rfq-award-not-lowest">{tr(`这不是最低报价总额：${lowestNames} 报价 ${exactAmount(lowestTotal.amount, lowestTotal.currency)}。请在理由中说明选择此报价的原因（如交期、质量或条款）。`, `This is not the lowest quoted total: ${lowestNames} quoted ${exactAmount(lowestTotal.amount, lowestTotal.currency)}. Say in the reason why you chose this quote (for example delivery, quality or terms).`)}</p>}
    <div className="mt-4"><Field label={tr("决定理由", "Decision reason")} required error={reasonProblem}><textarea ref={reasonRef} rows={2} maxLength={2000} value={reason} onChange={(event) => { setReason(event.target.value); setReasonProblem(""); }} style={fieldControlStyle} placeholder={tr("如价格、交期、质量", "For example price, delivery or quality")}/></Field></div>
    {refusal && <div role="alert" data-testid="rfq-award-refusal" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-rose-700">{refusal.text}{refusal.changed && <button type="button" className={listButtonClass.secondary} onClick={() => window.dispatchEvent(new Event(RFQ_CHANGED_EVENT))}>{tr("刷新", "Refresh")}</button>}</div>}
    {confirmDialog.element}
    <button type="button" data-testid="record-rfq-award" disabled={busy} onClick={() => void submit()} className={`mt-4 ${listButtonClass.primary} disabled:cursor-not-allowed`}>{busy ? tr("正在记录…", "Recording…") : tr("记录授标", "Record award")}</button>
  </Card>;
}

type LinkedOrders = { id: string; number: string | null; ids?: string[] };

function LoadedComparison({ comparison, award, canAward, canCreateOrder, linkedPo, onAward }: { comparison: RfqSupplierComparison; award: RfqAwardDecision | null; canAward: boolean; canCreateOrder: boolean; linkedPo: LinkedOrders | null; onAward: (award: RfqAwardDecision) => void }) {
  const { language } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const { date } = useComparisonFormat();
  const awardPanel = useRef<HTMLDivElement>(null);
  const otherNotes = comparison.limitations.filter((note) => !NOTES_ON_THE_PAGE.has(note));
  // The RFQ's document number is shown; its id stays in links and calls.
  const rfqNumber = useDocumentNumber("rfq", comparison.rfqId, comparison.rfqNumber);
  // The breadcrumb names the page, not the last part of its address.
  useDetailCrumb(tr("报价比较", "Quote comparison"));
  const priceHistory = useComparisonHistory(comparison);
  const collecting = !award && comparison.rfqStatus === "collecting_quotes";
  const [chosenId, setChosenId] = useState("");
  const chosen = collecting && canAward ? comparison.responses.find((response) => response.supplierId === chosenId && canBeAwarded(response)) : undefined;
  // The award opens under the quotes it is chosen from; once recorded, it
  // comes first, and the page goes there with it.
  const justAwarded = useRef(false);
  const recordAward = (result: RfqAwardDecision) => { justAwarded.current = true; setChosenId(""); onAward(result); };
  useEffect(() => {
    if (!award || !justAwarded.current) return;
    justAwarded.current = false;
    awardPanel.current?.scrollIntoView({ block: "start" });
  }, [award]);
  // Opened below the fold, it is brought into view once it has its height.
  const choosing = Boolean(chosen);
  useEffect(() => {
    if (!choosing) return;
    const timer = window.setTimeout(() => awardPanel.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 260);
    return () => window.clearTimeout(timer);
  }, [choosing]);
  const awardSection = <div ref={awardPanel} className="scroll-mt-16 scroll-mb-4"><AwardDecisionPanel comparison={comparison} award={award} selected={chosen} onAward={recordAward} priceHistory={priceHistory} orderAction={<RfqPurchaseOrderAction rfqId={comparison.rfqId} rfqNumber={rfqNumber} status={comparison.rfqStatus} awarded={Boolean(award)} canCreate={canCreateOrder} linkedPoId={linkedPo?.id} linkedPoNumber={linkedPo?.number} linkedPoIds={linkedPo?.ids} linkClassName={listButtonClass.outline} />} /></div>;
  const invited = comparison.participationSummary.participantCount;
  const quoted = comparison.responses.filter((response) => ["submitted", "shortlisted", "not_selected"].includes(response.latestRevision?.status || "")).length;
  return (
    <div className="space-y-4" data-testid="canonical-rfq-comparison">
      <Link className={backLinkClass} to={`/app/procurement/rfq/${encodeURIComponent(comparison.rfqId)}`}><ArrowLeft size={13} />{tr(`返回 ${rfqNumber}`, `Back to ${rfqNumber}`)}</Link>
      <Card className="p-5">
        <div className="flex flex-wrap items-center gap-2"><h1 className="fc-page-title">{comparison.rfqTitle || rfqNumber}</h1><StatusChip label={localLabel(RFQ_STATUS_LABELS, comparison.rfqStatus || "", language, comparison.rfqStatusRaw || tr("状态未知", "Unknown status"))} tone={statusToneOf(comparison.rfqStatus)} testId="rfq-comparison-status" /></div>
        <p className="mt-1 text-[13px]" style={{ color: A.sub }}>{tr("比较报价", "Compare quotes")} · <span className="tabular-nums">{rfqNumber}</span>{invited > 0 && <> · {tr(`${invited} 家中 ${quoted} 家已报价`, `${quoted} of ${invited} ${invited === 1 ? "supplier" : "suppliers"} quoted`)}</>}</p>
        <Availability comparison={comparison} />
      </Card>

      {award && awardSection}
      {(comparison.responses.length > 0 || comparison.nonResponseParticipants.length > 0) && <QuoteTable comparison={comparison} priceHistory={priceHistory} canAsk={collecting} canChoose={collecting && canAward} chosenId={chosen?.supplierId || ""} awardedId={award?.supplierId || ""} onChoose={setChosenId} />}
      {collecting && !canAward && comparison.summary.eligibleResponseCount > 0 && <p className="px-1 text-xs" style={{ color: A.sub }} data-testid="rfq-award-not-permitted">{tr("你的角色可以查看比价，但不能记录授标。", "Your role can see the comparison but cannot record an award.")}</p>}
      {!award && <Reveal open={choosing}>{awardSection}</Reveal>}

      {otherNotes.length > 0 && <Card className="p-4" data-testid="rfq-comparison-limitations">
        <h2 className="fc-section-title" style={{ color: A.label }}>{tr("关于此比较", "About this comparison")}</h2>
        <ul className="mt-3 space-y-2 text-xs" style={{ color: A.sub }}>{otherNotes.map((note) => <li key={note}>{note}</li>)}</ul>
      </Card>}

    </div>
  );
}

export function CanonicalRfqComparisonPage({ documentId, effectivePermissionCodes, authorizationLoadState }: { documentId: string; effectivePermissionCodes: Set<string>; authorizationLoadState: "loading" | "ready" | "failed" }) {
  const { language } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const [comparison, setComparison] = useState<RfqSupplierComparison | null>(null);
  const [award, setAward] = useState<RfqAwardDecision | null>(null);
  // The purchase orders a closed RFQ's award made, from the RFQ's own read.
  const [linkedPo, setLinkedPo] = useState<LinkedOrders | null>(null);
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
          setLinkedPo(record.linkedPo ? { id: record.linkedPo, number: record.poNumber || null, ids: record.linkedPurchaseOrderIds } : null);
        } catch { setLinkedPo(null); }
      }
      setState("loaded");
    } catch (error) {
      setState(failureState(error));
    }
  }, [documentId]);

  useEffect(() => { void load(); }, [load]);
  // Awarded or ordered in the assistant beside this page: read it again.
  useEffect(() => {
    const reread = () => { void load(); };
    window.addEventListener(RFQ_CHANGED_EVENT, reread);
    return () => window.removeEventListener(RFQ_CHANGED_EVENT, reread);
  }, [load]);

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
  const back = <Link className={backLinkClass} to={documentId ? `/app/procurement/rfq/${encodeURIComponent(documentId)}` : "/app/procurement/rfq"}><ArrowLeft size={13} />{tr("返回询价单", "Back to RFQ")}</Link>;
  if (state === "loading") return <LoadingRecord back={back} label={tr("正在读取供应商报价比较…", "Loading supplier quotation comparison…")} />;
  return <div className="space-y-4" data-testid="canonical-rfq-comparison-state">{back}<Card className="py-16 text-center"><div className="text-sm font-semibold" style={{ color: A.label }}>{messages[state]}</div>{state !== "malformed" && <RetryButton onClick={() => void load()} label={tr("重试", "Retry")} />}</Card></div>;
}
