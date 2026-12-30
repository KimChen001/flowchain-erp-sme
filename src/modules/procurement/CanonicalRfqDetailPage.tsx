import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Ban, ChevronDown, FilePlus2, Play, Scale, TriangleAlert } from "lucide-react";
import { Link } from "react-router";
import { A, Card, FoldList, useConfirm } from "../../components/ui";
import { RecordNotes } from "../../components/record/RecordNotes";
import { RowMenu, StatusChip, listHeadRowStyle, listRowClass, listRowStyle, rowActionClass, rowMenuItemClass, statusToneOf, RetryButton } from "../../components/ui/listLayout";
import { listTableCardsRef, tableBodyTextClass, tableScrollClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { ApiError } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
import { listButtonClass } from "../../components/ui/listLayout";
import { Reveal } from "../../components/motion/Motion";
import { procurementApi } from "./procurementApi";
import { RfqSupplierResponseDialog } from "./RfqSupplierResponseDialog";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { formatCalendarDay, formatDateTimeInTimeZone, instantDayInTimeZone } from "../../lib/format";
import { useWarehouseNames } from "../../lib/useWarehouseNames";
import { useDetailCrumb } from "../../components/navigation/detailCrumb";
import { BackToListLink } from "./BackToListLink";
import { BusinessEntityLink } from "../../components/business/BusinessEntityLink";
import { OverviewFieldGrid } from "../../components/document/DocumentShell";
import { quoteDeliveryDay, rfqMoney, rfqQuantity } from "./rfqFormat";
import { quoteExpired } from "../../../shared/rfq-line-markers.mjs";
import { RFQ_CHANGED_EVENT } from "../purchasing/orderChanged";
import { RfqDueDate, RfqInviteSupplier, rfqChangeError } from "./RfqChange";
import { RfqPurchaseOrderAction, rfqOrderReady } from "./RfqPurchaseOrderAction";
import { RfqSupplierMessageButton } from "./RfqSupplierMessageButton";
import { rfqDeclineText, rfqRequestNote } from "../../../shared/rfq-supplier-messages.mjs";
import type { ProcurementQuotationRevision, ProcurementRfqDocument, ProcurementRfqQuotation, RfqAwardDecision } from "./procurementTypes";
import { LoadingRecord } from "../../components/ui/loading";
import { ItemCell } from "../../components/business/ItemCell";

type ReadState = "loading" | "loaded" | "notFound" | "unauthenticated" | "forbidden" | "error" | "network" | "malformed";

type Labels = Record<string, readonly [string, string]>;
type Tr = (zh: string, en: string) => string;

const RFQ_STATUS_LABELS: Labels = {
  draft: ["草稿", "Draft"],
  open: ["未结", "Open"],
  collecting_quotes: ["收集报价", "Collecting quotes"],
  closed: ["已关闭", "Closed"],
  cancelled: ["已取消", "Cancelled"],
};

const QUOTATION_STATUS_LABELS: Labels = {
  draft: ["草稿", "Draft"],
  incomplete: ["不完整", "Incomplete"],
  submitted: ["已提交", "Submitted"],
  shortlisted: ["已入围", "Shortlisted"],
  not_selected: ["未中选", "Not selected"],
  withdrawn: ["已撤回", "Withdrawn"],
};

const PARTICIPATION_STATUS_LABELS: Labels = {
  planned: ["计划参与", "Planned"],
  invited_internal: ["已邀请", "Invited"],
  response_recorded: ["已记录响应", "Response recorded"],
  declined: ["不报价", "Will not quote"],
  withdrawn: ["已撤回", "Withdrawn"],
  closed: ["已关闭", "Closed"],
};

const RESPONSE_STATE_LABELS: Labels = {
  response_recorded: ["已记录响应", "Response recorded"],
  no_response: ["暂无响应", "No response"],
  declined: ["不报价", "Will not quote"],
  withdrawn: ["已撤回", "Withdrawn"],
};

// Where a supplier stands, in the shared tones: how far its quote is, or that
// none came. One that declined, withdrew or was closed is said even with a
// quote on record; "Planned" is what a draft RFQ's suppliers are.
function SupplierState({ supplier, quotation, rfqStatus, awarded }: { awarded: boolean; supplier: ProcurementRfqDocument["suppliers"]["knownParticipants"][number]; quotation: ProcurementRfqQuotation | null; rfqStatus?: string | null }) {
  const { language } = useI18n();
  const out = ["declined", "withdrawn", "closed"].includes(supplier.status || "");
  const chips: Array<[string, string | null | undefined]> = [];
  if (out || (!quotation && rfqStatus === "draft")) chips.push([statusLabel(supplier.status, PARTICIPATION_STATUS_LABELS, language), supplier.status]);
  if (!quotation && !chips.length) chips.push([statusLabel(supplier.responseState, RESPONSE_STATE_LABELS, language), supplier.responseState]);
  // A submitted quote is "Quoted", as the count above the list says, and the one chosen is "Awarded".
  if (quotation?.authorityState === "revision_authoritative") chips.push(awarded ? [language === "en-US" ? "Awarded" : "已授标", "awarded"] : quotation.status === "submitted" ? [language === "en-US" ? "Quoted" : "已报价", "response_recorded"] : [statusLabel(quotation.status, QUOTATION_STATUS_LABELS, language), quotation.status]);
  return (
    <span className="inline-flex flex-wrap gap-1" data-testid={`rfq-participant-states-${supplier.supplierId}`}>
      {chips.filter(([label], index) => chips.findIndex(([other]) => other === label) === index).map(([label, code]) => <StatusChip key={label} label={label} tone={code === "awarded" ? "success" : statusToneOf(code)} />)}
      {quotation && quotation.authorityState !== "revision_authoritative" && <StatusChip label={language === "en-US" ? "Quote revision missing" : "缺少报价修订"} tone="warning" />}
    </span>
  );
}

// How a quotation revision was recorded, when it was not typed in by a buyer:
// every quote is recorded that way, so saying it on each one says nothing.
const REVISION_SOURCE_LABELS: Labels = {
  local_demo_scenario: ["演练场景", "Walkthrough scenario"],
  local_walkthrough_scenario: ["演练场景", "Walkthrough scenario"],
};

// The server's notes on how RFQs work, not on this RFQ's records. The page
// leaves them out; what a buyer may ask is in the handbook the assistant
// reads. The keys are the server's text (db-procurement-read-repository.mjs),
// word for word.
const NOTES_ON_HOW_RFQS_WORK: ReadonlySet<string> = new Set([
  "当前读取 contract 没有 RFQ owner/requester 的独立权限字段。",
  "RFQ Supplier Participation 仅表达内部采购参与事实；invited_internal 不证明邮件送达、Supplier Portal 身份或外部登录。",
  "报价 latest authority 仅由最大 revisionNumber 决定；模型不维护 isLatest 标志或 current revision 指针。",
  "Supplier Response 与 Append Revision HTTP 写入仅可通过内部授权命令内核；当前 RFQ 页面仍保持只读。",
]);

// The notes about this RFQ's own records, in plain business language,
// [Chinese, English]. A note not listed is shown as sent.
const LIMITATION_LABELS: Labels = {
  // The notes the read model adds for some RFQs only (design audit L16).
  "RFQ 状态不是当前状态目录的 canonical 值，已按不可用状态返回。": [
    "该询价单的状态不是 FlowChain 当前使用的状态，按不可用显示。",
    "This RFQ's status is not one FlowChain uses now, so it shows as unavailable.",
  ],
  "存在报价但缺少 RFQ Supplier Participation 的兼容记录；参与事实仍需后续内部命令补齐。": [
    "有供应商报了价，但没有记录邀请该供应商参与。",
    "A supplier has a quote, but no invitation to this RFQ is recorded for it.",
  ],
  "存在没有 Revision 的兼容报价聚合；其旧表头商业字段不是当前报价权威，已按不可用返回。": [
    "有报价没有修订记录，其价格不作为当前报价显示。",
    "A quote has no revision on record, so its prices are not shown as the current quote."
  ],
};

function failureState(error: unknown): Exclude<ReadState, "loading" | "loaded" | "malformed"> {
  if (error instanceof ApiError) {
    if (error.status === 404) return "notFound";
    if (error.status === 401) return "unauthenticated";
    if (error.status === 403) return "forbidden";
    return "error";
  }
  return error instanceof TypeError ? "network" : "error";
}

function statusLabel(value: string | null | undefined, labels: Labels, language: string) {
  const label = value ? labels[value] : null;
  return label ? label[language === "en-US" ? 1 : 0] : language === "en-US" ? "Not provided" : "未提供";
}

// Quantities and amounts in the workspace number format, every digit of an
// exact decimal kept; no currency is assumed when none is sent.
const number = rfqQuantity;
const money = rfqMoney;

const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

// Dates in the workspace locale: a calendar day (due, required, delivery,
// valid until) as that day ("Nov 5, 2026"); a recorded time (submitted) in
// the workspace timezone ("Oct 30, 2026, 8:30 AM"). Other text is shown as is.
function useRfqDates() {
  const { locale, timezone } = useI18n();
  const day = (value?: string | null) => (value ? formatCalendarDay(value, locale) : "—");
  const when = (value?: string | null) => (!value ? "—" : CALENDAR_DAY.test(value) ? day(value) : formatDateTimeInTimeZone(value, locale, timezone));
  return { day, when };
}

function RevisionSummary({ revision, currency }: { revision: ProcurementQuotationRevision; currency: string }) {
  const { language, locale } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const { when } = useRfqDates();
  const source = revision.source && revision.source !== "internal_recording" ? REVISION_SOURCE_LABELS[revision.source]?.[language === "en-US" ? 1 : 0] || revision.source : "";
  return (
    <li className="py-2" data-testid={`rfq-revision-${revision.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{tr(`报价修订 ${revision.revisionNumber}`, `Quote revision ${revision.revisionNumber}`)} · {revision.isLatest ? tr("当前版本", "Current") : tr("历史版本", "Earlier")}</span>
        {!revision.isLatest && <span>{statusLabel(revision.status, QUOTATION_STATUS_LABELS, language)} · <span className="whitespace-nowrap tabular-nums">{money(revision.quotedAmount, revision.currency || currency, locale)}</span></span>}
      </div>
      {(!revision.isLatest || source) && <div className="mt-1 text-[11px]" style={{ color: A.sub }}>
        {!revision.isLatest && <span className="whitespace-nowrap">{when(revision.submittedAt || revision.createdAt)}</span>}{!revision.isLatest && source && " · "}{source}
      </div>}
      {!revision.isLatest && revision.lines.map((line) => (
        <div key={line.id} className="mt-1 text-[11px]" style={{ color: A.sub }} data-testid={`rfq-revision-line-${line.id}`}>
          {line.sku || line.itemName || line.itemId || line.id} · {number(line.quantity, locale)} {unitLabel(line.unit, language, Number(line.quantity))} · {money(line.unitPrice, revision.currency || currency, locale)}
        </div>
      ))}
    </li>
  );
}

// One invited supplier, one line: where it stands, when it can deliver and
// what it asks. A supplier without a quote has its next step on the line; one
// with a quote opens in place to its lines, terms and earlier revisions.
function SupplierRow({ supplier, quotation, awarded, rfqStatus, currency, index, count, record, invite, revise, answer }: {
  supplier: ProcurementRfqDocument["suppliers"]["knownParticipants"][number];
  quotation: ProcurementRfqQuotation | null;
  rfqStatus?: string | null;
  currency: string;
  index: number;
  count: number;
  /** Whether this supplier's quote was chosen. */
  awarded: boolean;
  /** Records this supplier's first quote. */
  record: ReactNode;
  /** The note to send this supplier: its invitation, or that it was not chosen. */
  invite: ReactNode;
  /** Adds a revision to this supplier's quote. */
  revise: ReactNode;
  /** Records that this supplier will not quote, or asks it again. */
  answer: ReactNode;
}) {
  const { language, locale, workspaceToday } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const { day, when } = useRfqDates();
  const [open, setOpen] = useState(false);
  const name = supplier.supplierName || quotation?.supplierName || tr("未提供名称", "Name not provided");
  const rowProps = { className: `${listRowClass}${quotation ? " cursor-pointer" : ""}`, style: open ? undefined : listRowStyle(index, count), "data-testid": `rfq-participant-${supplier.supplierId}` };
  const first = <td className="px-4 py-3"><div className="font-medium" style={{ color: A.label }}>{name}</div>{quotation?.submittedAt && <div className="text-xs" style={{ color: A.sub }}>{when(quotation.submittedAt)}</div>}{supplier.declineReason && <div className="text-xs" style={{ color: A.sub }} data-testid={`rfq-decline-reason-${supplier.supplierId}`}>{supplier.declineReason}</div>}</td>;
  const state = <SupplierState supplier={supplier} quotation={quotation} rfqStatus={rfqStatus} awarded={awarded} />;
  if (!quotation) return (
    <tr {...rowProps}>
      {first}
      <td colSpan={2} className="px-4 py-2">{(invite || record) && <div className="flex flex-wrap justify-end gap-2">{invite}{record}</div>}</td>
      <td className="px-4 py-3"><span className="flex items-center justify-between gap-2">{state}{answer}</span></td>
    </tr>
  );
  const hasAuthority = quotation.authorityState === "revision_authoritative";
  const amount = (value: string | number | null | undefined) => money(value, quotation.currency || currency, locale);
  const only = quotation.lines.length === 1 ? quotation.lines[0] : null;
  // Its order made or the RFQ cancelled, the date no longer matters.
  const expired = ["open", "collecting_quotes"].includes(rfqStatus || "") && quoteExpired(quotation.validity, workspaceToday);
  // What the supplier gave: a term left blank is left out.
  const terms = ([
    [tr("付款", "Payment"), quotation.paymentTerms],
    [tr("有效期", "Valid until"), !expired && quotation.validity && day(quotation.validity)],
  ] as const).filter(([, value]) => value);
  return <>
    <tr {...rowProps} onClick={(event) => { if (!(event.target as HTMLElement).closest("a,button") && !window.getSelection()?.toString()) setOpen(!open); }}>
      {first}
      <td className="whitespace-nowrap px-4 py-3">{hasAuthority && quoteDeliveryDay(quotation) ? day(quoteDeliveryDay(quotation)) : "—"}</td>
      <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">
        <div className="font-medium">{hasAuthority ? amount(quotation.quotedAmount) : tr("不可用", "Unavailable")}</div>
        {hasAuthority && only && <div className="text-xs" style={{ color: A.sub }}>{amount(only.unitPrice)} / {unitLabel(only.unit, language, 1)}</div>}
        {expired && quotation.validity && <div className="text-xs" style={{ color: A.danger }} data-testid={`rfq-quote-expired-${supplier.supplierId}`}>{tr(`${day(quotation.validity)} 已过期`, `Expired ${day(quotation.validity)}`)}</div>}
      </td>
      <td className="px-4 py-3">
        <span className="flex items-center justify-between gap-2">
        {state}
        <button type="button" className="-my-1 rounded-md p-1 hover:bg-slate-100 max-sm:p-2" aria-expanded={open} aria-label={open ? tr(`收起 ${name} 的报价`, `Close ${name}'s quote`) : tr(`展开 ${name} 的报价`, `Open ${name}'s quote`)} data-testid={`rfq-quote-open-${supplier.supplierId}`} onClick={() => setOpen(!open)}>
          <ChevronDown size={14} aria-hidden="true" className={`transition-[rotate] duration-200 ${open ? "rotate-180" : ""}`} style={{ color: A.gray1 }} />
        </button>
        </span>
      </td>
    </tr>
    <tr data-testid={`rfq-quotation-${quotation.id}`} style={open ? listRowStyle(index, count) : undefined}>
      <td colSpan={4} className="!p-0">
        <Reveal open={open}>
          <div className="px-4 pb-4 text-xs" style={{ color: A.label }}>
            {quotation.lines.length > 0
              ? <ul className="divide-y divide-slate-100">{quotation.lines.map((line) => <li key={line.id} className="flex items-baseline justify-between gap-4 py-1.5" data-testid={`rfq-quotation-line-${line.id}`}><span className="min-w-0">{line.sku || line.itemName || line.itemId || line.id} · {number(line.quantity, locale)} {unitLabel(line.unit, language, Number(line.quantity))}</span><span className="whitespace-nowrap tabular-nums">{amount(line.unitPrice)}</span></li>)}</ul>
              : <p className="py-1.5" style={{ color: A.sub }}>{tr("尚无可用的报价条款", "No quotation terms recorded")}</p>}
            {terms.length > 0 && <p className="mt-1" style={{ color: A.sub }}>{terms.map(([label, value], position) => <span key={label}>{position ? " · " : ""}{label}: <span className="whitespace-nowrap">{value}</span></span>)}</p>}
            {(quotation.revisions.length > 1 || quotation.revisions.some((revision) => revision.source && revision.source !== "internal_recording")) && <ul className="mt-2 divide-y divide-slate-100 border-t border-slate-100">{quotation.revisions.map((revision) => <RevisionSummary key={revision.id} revision={revision} currency={currency} />)}</ul>}
            {(revise || invite) && <div className="mt-3 flex flex-wrap gap-2">{revise}{invite}</div>}
          </div>
        </Reveal>
      </td>
    </tr>
  </>;
}

const CANCELLABLE_RFQ = ["draft", "open", "collecting_quotes"];

function LoadedRfq({ record, award, canCompare, canCreate, canRevise, canTransition, notice, onReload, onSuccessReload, onTransitioned, onChanged }: { record: ProcurementRfqDocument; award: RfqAwardDecision | null; canCompare: boolean; canCreate: boolean; canRevise: boolean; canTransition: boolean; notice: string | null; onReload: () => Promise<void>; onSuccessReload: () => Promise<void>; onTransitioned: (action: "open" | "cancel") => Promise<void>; onChanged: (notice: string) => Promise<void> }) {
  const { language, locale, timezone, workspaceToday } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  // Open a draft RFQ, or cancel one that is not closed (design audit L1-01,
  // A7): before this the desktop had no way to move an RFQ, so a request with
  // an RFQ could never be ordered.
  const confirmDialog = useConfirm();
  const [busy, setBusy] = useState<"open" | "cancel" | null>(null);
  const [transitionError, setTransitionError] = useState("");
  const canOpen = canTransition && record.status === "draft";
  const canCancel = canTransition && CANCELLABLE_RFQ.includes(record.status || "");
  // Comparing quotes is the next step while they are being collected; once
  // the award is recorded, creating its purchase order is (sourcing step 1,
  // the same permission as opening and cancelling).
  const orderIsNext = rfqOrderReady(record.status, Boolean(award), canTransition);
  const compareIsNext = !canOpen && (record.status === "open" || record.status === "collecting_quotes") && !orderIsNext;
  const transition = async (action: "open" | "cancel") => {
    const number = record.number || record.id || "";
    const sure = action === "open"
      ? await confirmDialog.confirm({ title: tr(`开启询价单 ${number}？`, `Open RFQ ${number}?`), description: tr("受邀供应商会在 FlowChain 中标记为已邀请，之后可以录入报价。系统不会向供应商发送任何内容。", "Its invited suppliers are marked invited in FlowChain, and their quotes can then be recorded. Nothing is sent to the suppliers."), confirmLabel: tr("开启询价", "Open RFQ") })
      : await confirmDialog.confirm({ title: tr(`取消询价单 ${number}？`, `Cancel RFQ ${number}?`), description: tr("已录入的报价会保留在记录中。取消后，对应的采购申请可以生成采购订单。", "Its recorded quotes stay on record. Its purchase request can then be turned into a purchase order."), confirmLabel: tr("取消询价单", "Cancel RFQ"), cancelLabel: tr("保留询价单", "Keep RFQ"), tone: "danger" });
    if (!sure) return;
    setBusy(action);
    setTransitionError("");
    try {
      const version = Number(record.version ?? 0);
      await procurementApi.transitionRfq(record.id || "", action, { expectedVersion: version, idempotencyKey: `desktop.rfq.${action}:${record.id}:v${version}` });
      await onTransitioned(action);
    } catch (error) {
      setTransitionError(apiErrorText(error, language, ["The RFQ could not be updated. Reload it and try again.", "询价单更新失败，请重新加载后再试。"]));
    } finally {
      setBusy(null);
    }
  };
  // Until its award, the due date and the suppliers can still change.
  const canChange = canCancel && !award;
  const overdue = !award && record.status !== "draft" && CANCELLABLE_RFQ.includes(record.status || "") && Boolean(record.dueDate && workspaceToday && record.dueDate < workspaceToday);
  const recordAnswer = async (supplierId: string, name: string, answer: "decline" | "reopen") => {
    const reason = answer === "decline"
      ? await confirmDialog.prompt({ title: tr(`${name} 不报价？`, `${name} will not quote?`), description: tr("询价单不再等待该供应商，之后可以重新询价。", "The RFQ stops waiting for this supplier. You can ask it again later."), confirmLabel: tr("记为不报价", "Record"), field: { label: tr("原因（可选）", "Reason (optional)"), required: false, multiline: false, maxLength: 500 } })
      : "";
    if (reason === null) return;
    setTransitionError("");
    try {
      const version = Number(record.version ?? 0);
      await procurementApi.recordRfqSupplierAnswer(record.id || "", supplierId, answer, { expectedVersion: version, idempotencyKey: `desktop.rfq.${answer}:${record.id}:${supplierId}:v${version}`, ...(reason ? { reason } : {}) });
      await onChanged(answer === "decline" ? tr(`已记录 ${name} 不报价。`, `Recorded that ${name} will not quote.`) : tr(`${name} 可以再次报价。`, `${name} can quote again.`));
    } catch (error) {
      setTransitionError(rfqChangeError(error, language));
    }
  };
  const { day, when } = useRfqDates();
  const warehouseName = useWarehouseNames();
  // Document numbers are shown; the ids stay in links and calls.
  const rfqNumber = record.number || record.id || "";
  // The breadcrumb names the RFQ by its number, not the id in the address.
  useDetailCrumb(rfqNumber);
  const [editor, setEditor] = useState<{ supplier: typeof record.suppliers.knownParticipants[number]; mode: "initial" | "append" } | null>(null);
  const quotationFor = (supplierId: string) => record.quotations.find((quotation) => quotation.supplierId === supplierId) || null;
  // The chosen supplier comes first once there is an award; the others keep their order.
  const participants = [...record.suppliers.knownParticipants].sort((a, b) => Number(b.supplierId === award?.supplierId) - Number(a.supplierId === award?.supplierId));
  const responseWorkflowOpen = ["open", "collecting_quotes"].includes(record.status || "");
  const invitationLines = record.lines.map((line) => ({
    label: [line.sku, line.itemName].filter(Boolean).join(" · ") || line.itemId || "",
    quantity: line.quantity === null || line.quantity === undefined ? "" : number(line.quantity, locale),
    unit: line.unit ? unitLabel(line.unit, language, Number(line.quantity)) : "",
    needBy: line.requiredDate ? day(line.requiredDate) : "",
  }));
  // An invitation, or a reminder once the reply date is a day away or past.
  const requestNoteFor = (supplier: typeof record.suppliers.knownParticipants[number]) => rfqRequestNote({
    language, supplierName: supplier.supplierName || "", rfqNumber, title: record.title || "", lines: invitationLines,
    dueDay: record.dueDate || "", askedDay: instantDayInTimeZone(supplier.invitedAt, timezone), today: workspaceToday, formatDay: day,
  });
  const declineFor = (supplierName: string) => rfqDeclineText({ language, supplierName, rfqNumber, title: record.title || "" });
  const invitationOpen = !award && ["draft", "open", "collecting_quotes"].includes(record.status || "");
  const invitableNow = (supplier: typeof record.suppliers.knownParticipants[number]) => invitationOpen && !quotationFor(supplier.supplierId) && !["declined", "withdrawn", "closed"].includes(supplier.status || "");
  const declinableNow = (supplier: typeof record.suppliers.knownParticipants[number]) => Boolean(award && quotationFor(supplier.supplierId) && award.supplierId !== supplier.supplierId);
  const recordNotes = record.limitations.filter((note) => !NOTES_ON_HOW_RFQS_WORK.has(note));
  const openEditor = (supplier: typeof record.suppliers.knownParticipants[number]) => {
    const quotation = quotationFor(supplier.supplierId);
    if (!responseWorkflowOpen || ["declined", "withdrawn", "closed"].includes(supplier.status || "")) return;
    if (quotation) {
      if (!quotation.latestRevision || !canRevise) return;
      setEditor({ supplier, mode: "append" });
    } else if (canCreate) {
      setEditor({ supplier, mode: "initial" });
    }
  };
  return (
    <div className="space-y-4" data-testid="canonical-rfq-detail">
      {confirmDialog.element}
      <BackToListLink list="rfq" />
      {notice && <div className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs text-teal-800" data-testid="rfq-response-notice">{notice}{record.status === "cancelled" && record.linkedPr ? <> <Link to={`/app/procurement/requests/${encodeURIComponent(record.linkedPr)}`} className="font-semibold underline" data-testid="rfq-request-link">{tr("打开采购申请", "Open the purchase request")}</Link></> : null}</div>}
      {transitionError && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700" role="alert" data-testid="rfq-transition-error">{transitionError}</div>}
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            {/* The status beside the title, as on every detail page (design audit U-17). */}
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="fc-page-title">{record.title || rfqNumber}</h1>
              <StatusChip label={statusLabel(record.status, RFQ_STATUS_LABELS, language)} tone={statusToneOf(record.status)} testId="rfq-status" />
            </div>
            {/* What the record is, under its title, as DocumentShell writes it. */}
            <div className="mt-1 text-[13px] tabular-nums" style={{ color: A.sub }}>{rfqNumber}</div>
            {record.description && <p className="mt-2 text-sm" style={{ color: A.sub }}>{record.description}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canOpen && <button type="button" disabled={busy !== null} onClick={() => void transition("open")} className={listButtonClass.primary} data-testid="rfq-open-button"><Play size={14} />{tr("开启询价", "Open RFQ")}</button>}
            <RfqPurchaseOrderAction rfqId={record.id || ""} rfqNumber={rfqNumber} status={record.status} awarded={Boolean(award)} canCreate={canTransition} linkedPoId={record.linkedPo} linkedPoNumber={record.poNumber} linkedPoIds={record.linkedPurchaseOrderIds} />
            {canCompare && <Link
              className={compareIsNext ? listButtonClass.primary : listButtonClass.secondary}
              data-testid="rfq-comparison-link"
              to={`/app/procurement/rfq/${encodeURIComponent(record.id || "")}/comparison`}
            >
              <Scale size={13} />{tr("比较供应商报价", "Compare supplier quotations")}
            </Link>}
            {canCancel && <RowMenu label={tr("更多", "More")} testId="rfq-more">
              <button type="button" disabled={busy !== null} onClick={() => void transition("cancel")} className={`${rowMenuItemClass} text-red-700`} data-testid="rfq-cancel-button"><Ban size={14} />{tr("取消询价单", "Cancel RFQ")}</button>
            </RowMenu>}
          </div>
          {!responseWorkflowOpen && !["closed", "cancelled"].includes(record.status || "") && <span className="text-xs" style={{ color: A.sub }} data-testid="rfq-response-closed-note">{record.status === "draft" ? tr("打开询价单后才能录入供应商报价。", "Open the RFQ to record supplier quotes.") : tr("当前询价单状态不允许录入新的供应商响应。", "The current RFQ status does not allow new supplier responses.")}</span>}
        </div>
        <OverviewFieldGrid className="mt-5" fields={([
            [tr("截止日期", "Due date"), <RfqDueDate record={record} overdue={overdue} editable={canChange} onChanged={onChanged} />],
            // The request opens from here (design audit U-18); its order, from the button above.
            [tr("来源采购申请", "Source PR"), record.linkedPr ? <BusinessEntityLink entityType="purchase_request" entityId={record.linkedPr} number={record.prNumber || undefined} /> : "—"],
            [tr("创建时间", "Created at"), when(record.createdAt)],
            // A target price already shows the currency.
            ...(record.currency && record.lines.every((line) => !line.targetUnitPrice) ? [[tr("币种", "Currency"), record.currency]] : []),
          ] as Array<[string, ReactNode]>).map(([label, value]) => ({ label, value }))} />
      </Card>

      <Card className="overflow-hidden" data-testid="rfq-lines">
        {record.lines.length === 0 ? <div className="p-8 text-center text-xs" style={{ color: A.sub }}>{tr("当前询价单没有行项目。", "This RFQ has no line items.")}</div> : (
          <div className={tableScrollClass} ref={listTableCardsRef}><table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>{([[tr("物料", "Item")], [tr("数量", "Quantity"), "right"], [tr("目标单价", "Target price"), "right"], [tr("需求日期", "Need by")], [tr("交付地点", "Delivery location")]] as const).map(([label, align]) => <th key={label} className={align === "right" ? thRightClass : thClass} style={{ color: A.gray1 }}>{label}</th>)}</tr></thead>
            <tbody>{record.lines.map((line, index) => <tr key={line.id} className={`${listRowClass} align-top`} style={listRowStyle(index, record.lines.length)} data-testid={`rfq-line-${line.id}`}>
              <td className="px-4 py-3"><ItemCell sku={line.sku || line.itemId} name={line.itemName} itemId={line.itemId} /></td>
              <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{number(line.quantity, locale)}{line.unit ? ` ${unitLabel(line.unit, language)}` : ""}</td>
              <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{money(line.targetUnitPrice, record.currency, locale)}</td>
              <td className="whitespace-nowrap px-4 py-3">{line.requiredDate ? day(line.requiredDate) : "—"}</td>
              <td className="px-4 py-3">{warehouseName(line.deliveryLocation) || "—"}</td>
            </tr>)}</tbody>
          </table></div>
        )}
      </Card>

      <Card className="overflow-hidden" data-testid="rfq-suppliers">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b p-4">
          <h2 className="fc-section-title" style={{ color: A.label }}>{tr("供应商与报价", "Suppliers and quotes")}</h2>
          <span className="text-xs" style={{ color: A.sub }}>{[
            tr(`${record.suppliers.invitedInternalCount} 家已邀请`, `${record.suppliers.invitedInternalCount} invited`),
            tr(`${record.suppliers.responseRecordedCount} 家已报价`, `${record.suppliers.responseRecordedCount} quoted`),
            ...(record.suppliers.noResponseCount ? [tr(`${record.suppliers.noResponseCount} 家尚无响应`, `${record.suppliers.noResponseCount} awaiting response`)] : []),
          ].join(" · ")}</span>
        </div>
        {record.suppliers.knownParticipants.length === 0 ? <div className="p-8 text-center text-xs" style={{ color: A.sub }}>{tr("当前询价单没有供应商参与记录。", "This RFQ has no supplier participation records.")}</div> : (
          <div className={tableScrollClass} ref={listTableCardsRef}><table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>{([[tr("供应商", "Supplier")], [tr("交期", "Delivery")], [tr("报价总额", "Quoted total"), "right"], [tr("状态", "Status")]] as const).map(([label, align]) => <th key={label} className={align === "right" ? thRightClass : thClass} style={{ color: A.gray1 }}>{label}</th>)}</tr></thead>
            <tbody>{participants.map((supplier, index) => {
              const quotation = quotationFor(supplier.supplierId);
              const disabledByStatus = !responseWorkflowOpen || ["declined", "withdrawn", "closed"].includes(supplier.status || "");
              const supplierName = supplier.supplierName || "";
              const action = !disabledByStatus && (quotation ? canRevise : canCreate) && <button type="button" data-testid={`rfq-response-action-${supplier.supplierId}`} className={`${rowActionClass.primary} shrink-0 gap-1`} onClick={() => openEditor(supplier)}><FilePlus2 size={13} />{quotation ? tr("新增报价修订", "Add quote revision") : tr("录入报价", "Record quotation")}</button>;
              const request = invitableNow(supplier) ? requestNoteFor(supplier) : null;
              return <SupplierRow
                key={supplier.supplierId}
                supplier={supplier}
                quotation={quotation}
                rfqStatus={record.status}
                awarded={award?.supplierId === supplier.supplierId}
                currency={record.currency || ""}
                index={index}
                count={record.suppliers.knownParticipants.length}
                record={action}
                revise={action}
                invite={request
                  ? <RfqSupplierMessageButton label={request.kind === "reminder" ? tr("复制催报价邮件", "Copy reminder") : tr("复制邀请邮件", "Copy invitation")} text={request.text} testId={`rfq-copy-${request.kind}-${supplier.supplierId}`} />
                  : declinableNow(supplier) ? <RfqSupplierMessageButton label={tr("复制未中选通知", "Copy decline note")} text={declineFor(supplierName)} testId={`rfq-copy-decline-${supplier.supplierId}`} /> : null}
                answer={canChange && record.status !== "draft" && ["planned", "invited_internal", "declined"].includes(supplier.status || "") && <RowMenu label={tr(`${supplierName} 的更多操作`, `More for ${supplierName}`)} testId={`rfq-supplier-more-${supplier.supplierId}`}>
                  {supplier.status === "declined"
                    ? <button type="button" className={rowMenuItemClass} data-testid={`rfq-supplier-reopen-${supplier.supplierId}`} onClick={() => void recordAnswer(supplier.supplierId, supplierName, "reopen")}>{tr("重新询价", "Ask again")}</button>
                    : <button type="button" className={rowMenuItemClass} data-testid={`rfq-supplier-decline-${supplier.supplierId}`} onClick={() => void recordAnswer(supplier.supplierId, supplierName, "decline")}>{tr("不报价", "Will not quote")}</button>}
                </RowMenu>}
              />;
            })}</tbody>
          </table></div>
        )}
        {canChange && <RfqInviteSupplier record={record} onChanged={onChanged} />}
      </Card>

      <FoldList><RecordNotes type="rfq" id={record.id} /></FoldList>

      {recordNotes.length > 0 && <Card className="p-4" data-testid="rfq-data-limitations">
        <div className="flex items-center gap-2"><TriangleAlert size={16} className="text-amber-600" /><h2 className="fc-section-title" style={{ color: A.label }}>{tr("记录说明", "About these records")}</h2></div>
        <ul className="mt-3 space-y-2 text-xs" style={{ color: A.sub }}>{recordNotes.map((note) => <li key={note}>{LIMITATION_LABELS[note]?.[language === "en-US" ? 1 : 0] || note}</li>)}</ul>
      </Card>}

      {editor && <RfqSupplierResponseDialog key={`${editor.mode}:${editor.supplier.supplierId}:${record.updatedAt || ""}`} open={Boolean(editor)} record={record} participant={editor.supplier} mode={editor.mode} canCreate={canCreate} canRevise={canRevise} onClose={() => setEditor(null)} onReload={onReload} onSuccess={onSuccessReload} />}
    </div>
  );
}

export function CanonicalRfqDetailPage({ documentId, effectivePermissionCodes, authorizationLoadState }: { documentId: string; effectivePermissionCodes: Set<string>; authorizationLoadState: "loading" | "ready" | "failed" }) {
  const { language } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const [record, setRecord] = useState<ProcurementRfqDocument | null>(null);
  // The recorded award (GET .../award-decision, as the comparison page reads
  // it): it offers "Create purchase order" and marks the chosen supplier, also
  // once the order has closed the RFQ.
  const [award, setAward] = useState<RfqAwardDecision | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [state, setState] = useState<ReadState>(documentId.trim() ? "loading" : "malformed");

  // `quiet` reads again behind the page, so a change made in place stays in view.
  const load = useCallback(async (quiet = false) => {
    if (!documentId.trim()) {
      setState("malformed");
      return;
    }
    if (!quiet) {
      setState("loading");
      setRecord(null);
      setAward(null);
    }
    try {
      const loaded = await procurementApi.getRfqDocument(documentId);
      setRecord(loaded);
      if (loaded.status === "collecting_quotes" || loaded.status === "closed") {
        try { setAward(await procurementApi.getRfqAwardDecision(loaded.id || documentId)); } catch { setAward(null); }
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
  useEffect(() => { setSuccessNotice(null); }, [documentId]);

  // Opening and cancelling need the RFQ commands' permission (procurement.purchase_order.revise).
  const canTransition = authorizationLoadState === "ready" && effectivePermissionCodes.has("procurement.purchase_order.revise");
  const transitioned = async (action: "open" | "cancel") => {
    setSuccessNotice(action === "open"
      ? tr("询价单已开启。受邀供应商在 FlowChain 中标记为已邀请，系统不会向他们发送任何内容。", "RFQ opened. Its invited suppliers are marked invited in FlowChain; nothing is sent to them.")
      : tr("询价单已取消，对应的采购申请现在可以生成采购订单。", "RFQ cancelled. Its purchase request can now be turned into a purchase order."));
    await load();
  };
  if (state === "loaded" && record) return <LoadedRfq record={record} award={award} canCompare={authorizationLoadState === "ready" && effectivePermissionCodes.has("procurement.prices.read")} canCreate={authorizationLoadState === "ready" && effectivePermissionCodes.has("procurement.rfq_response.create")} canRevise={authorizationLoadState === "ready" && effectivePermissionCodes.has("procurement.rfq_response.revise")} canTransition={canTransition} notice={successNotice} onReload={async () => { setSuccessNotice(null); await load(); }} onSuccessReload={async () => { setSuccessNotice(tr("报价已保存，已显示最新结果。", "Quotation saved. The latest result is shown.")); await load(); }} onTransitioned={transitioned} onChanged={async (notice) => { await load(true); setSuccessNotice(notice); }} />;

  const messages: Record<Exclude<ReadState, "loading" | "loaded">, string> = {
    malformed: tr("询价单链接缺少有效编号。", "The RFQ link has no valid ID."),
    notFound: tr("当前工作区中找不到该询价单，或该记录不可见。", "This RFQ was not found in the current workspace or is not visible to you."),
    unauthenticated: tr("登录状态已失效，询价单加载失败。", "Your session has expired. Sign in to view this RFQ."),
    forbidden: tr("当前用户没有查看该询价单的权限。", "You do not have permission to view this RFQ."),
    error: tr("询价单加载失败，请稍后重试。", "The RFQ is temporarily unavailable. Try again later."),
    network: tr("无法连接到询价单服务，请检查网络后重试。", "The RFQ service could not be reached. Check your connection and try again."),
  };

  if (state === "loading") return <LoadingRecord back={<BackToListLink list="rfq" />} label={tr("正在读取询价单…", "Loading RFQ…")} />;
  return (
    <div className="space-y-4" data-testid="canonical-rfq-detail-state">
      <BackToListLink list="rfq" />
      <Card className="py-16 text-center">
        <div className="text-sm font-semibold" style={{ color: A.label }}>{messages[state]}</div>
        {state !== "malformed" && <RetryButton onClick={() => void load()} label={tr("重试", "Retry")} />}
      </Card>
    </div>
  );
}
