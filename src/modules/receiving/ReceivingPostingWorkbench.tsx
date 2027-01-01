import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Printer } from "lucide-react";
import { RequiredMark, fieldControlStyle, fieldLabelClass, fieldLabelStyle } from "../../components/ui/formLayout";
import { ApiError, apiJson } from "../../lib/api-client";
import { refusalText } from "../../lib/refusalText";
import { usePermissionSet } from "../../lib/usePermissionSet";
import { useRouteAvailability } from "../../app/routeAvailability";
import { A, Card, FoldCard, FoldList, Modal, useConfirm } from "../../components/ui";
import { OverviewFieldGrid, type OverviewField } from "../../components/document/DocumentShell";
import { RowMenu, StatusChip, listButtonClass, rowMenuItemClass, listHeadRowStyle, listRowClass, listRowStyle, statusToneOf, RetryButton } from "../../components/ui/listLayout";
import { tableBodyTextClass, listTableCardsRef, tableScrollClass, tdClass, tdNowrapClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { createSecureClientMutationId } from "../../lib/client-id";
import { useWarehouseNames } from "../../lib/useWarehouseNames";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { useDetailCrumb } from "../../components/navigation/detailCrumb";
import { usePostOnArrival } from "../../components/navigation/postOnArrival";
import { statusCodeLabel } from "../../i18n/statusLabels";
import { RecordBillAction, useMayRecordBill } from "../../components/business/BillingEntryActions";
import { ReturnAction } from "../../components/business/ReturnAction";
import PrintLayoutEditor from "../print-layout/PrintLayoutEditor";
import { adaptReceivingDetailSheet } from "../print-layout/printDataAdapters";
import { formatCalendarDay, formatDecimal, formatInstantDay } from "../business-documents/documentFormat";
import { instantDayInTimeZone } from "../../lib/format";
import { daysBetween } from "../procurement/workQueue";
import { DocumentNumber } from "../../lib/documentNumbers";
import { BackToListLink } from "../procurement/BackToListLink";
import { procurementErrorCode, procurementErrorText } from "../procurement/procurementErrors";
import { LoadingRecord } from "../../components/ui/loading";
import { ItemCell } from "../../components/business/ItemCell";

type Capability = { enabled?: boolean; maturity?: string };
type Detail = {
  receivingDocument: { id: string; documentNumber: string; workflowStatus: string; postingStatus: string; qualityStatus: string; version: number; arrivedAt?: string | null; promisedDay?: string | null; postedAt?: string | null; postedById?: string | null; reversedAt?: string | null; reversedById?: string | null; reversalReason?: string | null; receiver?: string | null; supplier?: { name?: string }; warehouse?: { id?: string; name?: string; code?: string } | null; importedHistory?: boolean };
  // number: the order's document number (shown); id: its internal id (links).
  purchaseOrder: { id: string; number?: string; workflowStatus: string; fulfillmentStatus: string };
  lines: Array<{ id: string; poLineId: string; sku: string; itemName: string; orderedQuantity: string; previouslyReceivedQuantity: string; documentAcceptedQuantity: string; currentlyAppliedQuantity: string; acceptedQuantity: string; rejectedQuantity: string; rejectionReason?: string | null; remainingReceivableQuantity: string; unit?: string; warehouse?: { id?: string; name?: string; code?: string } | null; location?: string; lotSerialCapability: { postingAvailable: boolean; message: string } }>;
  postingSummary: { acceptedQuantity: string; rejectedQuantity: string; lineCount: number };
  capabilities: { posting?: Capability; reversal?: Capability };
  availableActions: { canEditDraft?: boolean; canSubmit?: boolean; canPostDraft?: boolean; canCancel?: boolean; canPost: boolean; canReverse: boolean; canViewReversal: boolean; canRecordInvoice?: boolean; primaryAction: "post" | "reverse" | "view_reversal" | null; blockingReasonCodes: string[] };
  limitations: string[];
};
type Preview = { operation: "post" | "reverse"; allowed: boolean; blockingIssues: Array<{ code: string; message: string }>; warnings: Array<{ code: string; message: string }>; inventoryImpacts: Array<Record<string, string>>; purchaseOrderImpacts: Array<Record<string, string>>; statusImpact: Record<string, string>; factsToCreate: { inventoryMovementCount: number; auditEventCount: number; commandExecutionCount: number }; limitations: string[] };
type Link = { label: string; count: number; targetRouteId: string; targetType: string; targetId?: string; filter?: Record<string, unknown>; enabled: boolean; unavailableReason?: string | null; unavailableReasonCode?: string | null };
type TimelineEvent = { id: string; type: string; event: string; occurredAt: string; label: string; actorId?: string; actorName?: string | null; postedFact: boolean; data?: Record<string, unknown> | null };
type Reconciliation = { status: "matched" | "mismatch" | "unavailable"; reason?: string; entries: Array<{ sku: string; warehouseId?: string | null; locationKey: string; status: string; calculatedQuantity: string; recordedQuantity: string | null; differenceQuantity: string | null }> };
type Navigate = (routeId: string, focus?: { entityType: string; entityId: string } | null, options?: { source?: string; entityLabel?: string }) => void;
type Pair = [string, string];

const newKey = () => createSecureClientMutationId("receiving");
// English source copy with its Chinese translation, for the draft actions.
const DRAFT_COPY: Record<string, Pair> = {
  editDraft: ["Edit draft", "编辑草稿"],
  submitDraft: ["Submit for posting", "提交过账"],
  submitting: ["Submitting…", "正在提交…"],
  submitFailed: ["The receipt could not be submitted.", "收货单提交失败。"],
  draftNote: ["This receipt is a draft. Submit it to post it to inventory.", "该收货单为草稿，提交后方可过账入库。"],
  draftPostNote: ["This receipt is a draft. Post it to add the accepted quantity to stock.", "该收货单为草稿。过账后，合格数量才会计入库存。"],
  // Submitted, not yet posted: the next step is Post receipt, first among the actions.
  readyNote: ["Submitted, not posted yet. Post the receipt to add the accepted quantity to stock.", "已提交，尚未过账。过账后，合格数量才会计入库存。"],
  cancelReceipt: ["Cancel receipt", "取消收货单"],
  cancelTitle: ["Cancel this receipt?", "取消该收货单？"],
  cancelBody: ["Nothing from it will be posted to inventory.", "其中的内容不会过账入库。"],
  cancelReason: ["Why is it cancelled?", "取消原因"],
  keepReceipt: ["Keep receipt", "保留收货单"],
  cancelFailed: ["The receipt could not be cancelled.", "收货单取消失败。"],
  // After an action, with the receipt's number ({doc}).
  posted: ["Posted {doc}", "已过账 {doc}"],
  reversed: ["Reversed {doc}", "已冲销 {doc}"],
  submitted: ["Submitted {doc}", "已提交 {doc}"],
  cancelled: ["Cancelled {doc}", "已取消 {doc}"],
  // A posted receipt that left part of the order open: the receipt form for the rest.
  receiveRest: ["Receive the rest", "收货剩余"],
};

// The command errors by their stable code, in English with the Chinese translation.
const ERROR_COPY: Record<string, Pair> = {
  CAPABILITY_NOT_AVAILABLE: ["Receipt posting is turned off for this workspace. Ask an administrator to turn it on.", "当前工作区未开启收货过账，请联系管理员开启。"],
  AUTHENTICATION_REQUIRED: ["Your session has expired. Sign in again.", "登录已过期，请重新登录。"],
  PERMISSION_DENIED: ["Your role cannot perform this receiving action.", "你的角色无权执行此收货操作。"],
  TENANT_CONTEXT_REQUIRED: ["No workspace is selected for this session. Sign in again.", "当前会话未选择工作区，请重新登录。"],
  ACTOR_NOT_PROVISIONED: ["Your account has not been added to this workspace.", "你的账号尚未加入此工作区。"],
  RECEIVING_NOT_FOUND: ["This receipt is not available in this workspace.", "此工作区中找不到该收货单。"],
  RECEIVING_VALIDATION_FAILED: ["The receipt does not meet the posting rules. Review its status and lines.", "收货单不符合过账规则，请检查其状态和明细。"],
  RECEIVING_OVER_RECEIPT: ["Accepted quantity exceeds the remaining purchase order quantity.", "合格数量超过采购订单的剩余数量。"],
  RECEIVING_ALREADY_POSTED: ["This receipt has already been posted. Data was refreshed.", "该收货单已过账，数据已刷新。"],
  RECEIVING_CONCURRENT_POSTING_CONFLICT: ["The receipt changed while you were reviewing it. Data was refreshed; review the impact again.", "收货单在复核期间发生变化，数据已刷新，请重新复核影响。"],
  RECEIVING_VERSION_CONFLICT: ["The receipt was changed by someone else. Data was refreshed; review again.", "收货单已被他人修改，数据已刷新，请重新复核。"],
  IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD: ["This confirmation was already used for a different request. Start a new review.", "该确认已用于其他请求，请重新开始复核。"],
  RECEIVING_ALREADY_REVERSED: ["This receipt has already been reversed. Data was refreshed.", "该收货单已冲销，数据已刷新。"],
  RECEIVING_REVERSAL_NOT_SAFE: ["Some of these goods have already left stock, so the receipt cannot be reversed.", "部分已收货物已出库，不能冲销该收货单。"],
};

// Review dialog notes by code. In English the server's message is shown,
// since it can name the exact line or movement; in Chinese the code's
// translation, or the server's message when the code is not listed here.
const ISSUE_COPY: Record<string, Pair> = {
  REVERSAL_REASON_REQUIRED_ON_CONFIRM: ["A reversal reason is required when confirming.", "确认冲销前请填写冲销原因。"],
  RECEIVING_REVERSAL_BLOCKED_BY_RETURN: ["A supplier return is based on this receipt, so it cannot be reversed. Cancel the return first, reversing its dispatch if it was posted.", "已有供应商退货基于此收货单，不能冲销。请先取消该退货；如退货已出库，先冲销其出库。"],
  RECEIVING_IMPORTED_HISTORY: ["This receipt was imported with its purchase order and moved no stock, so it cannot be reversed.", "该收货单随采购订单一起导入，没有变动库存，因此不能冲销。"],
  RECEIVING_REVERSAL_BLOCKED_BY_INVOICE: ["A supplier invoice already claims this receipt, so it can no longer be reversed. To correct what was received, resolve it on that supplier invoice first.", "已有采购发票关联此收货单，无法冲销。如需更正收货数量，请先在该采购发票上处理。"],
  RECEIVING_ALREADY_POSTED: ["This receipt has already been posted.", "该收货单已过账。"],
  RECEIVING_ALREADY_REVERSED: ["This receipt has already been reversed.", "该收货单已冲销。"],
  RECEIVING_OVER_RECEIPT: ["Accepted quantity exceeds the remaining purchase order quantity.", "合格数量超过采购订单的剩余数量。"],
  RECEIVING_UNIT_MISMATCH: ["A line is in a unit other than its item's stock unit, and no conversion is recorded, so it cannot be posted.", "有明细的单位不是物料的库存单位，且未记录换算关系，不能过账。"],
  RECEIVING_VALIDATION_FAILED: ["The receipt does not meet the posting rules.", "收货单不符合过账规则，请检查其状态和明细。"],
  RECEIVING_REVERSAL_NOT_SAFE: ["Some of these goods have already left stock, so the receipt cannot be reversed.", "部分已收货物已出库，不能冲销该收货单。"],
};

// The smart links the server names, shown in the interface language. The
// server's label stays the key.
const LINK_COPY: Record<string, Pair> = {
  "Purchase Order": ["Purchase order", "采购订单"],
  Movements: ["Movements", "库存移动"],
  Balances: ["Balances", "库存余额"],
  Audit: ["Audit", "审计记录"],
  Reversal: ["Reversal", "冲销"],
};

// Why a related-records button is off, by the server's code (or, from an
// older server, its English sentence).
const LINK_UNAVAILABLE_COPY: Record<string, Pair> = {
  NO_RECORDS: ["No related records yet.", "暂无相关记录。"],
  "No authoritative records are available.": ["No related records yet.", "暂无相关记录。"],
};

// Movement kinds as the server's timeline names them.
const MOVEMENT_COPY: Record<string, Pair> = {
  "Receipt posting": ["Receipt posting", "收货过账"],
  "Receipt reversal": ["Receipt reversal", "收货冲销"],
  "Inventory movement": ["Inventory movement", "库存移动"],
};

// Receipt audit actions; {doc} is the receipt number.
const AUDIT_COPY: Record<string, Pair> = {
  receiving_draft_created: ["Receipt draft created", "收货草稿已创建"],
  receiving_draft_revised: ["Receipt draft revised", "收货草稿已修改"],
  // "Submitted", as the form's Save and submit button says: posting is its own step.
  receiving_submitted: ["Receipt submitted", "收货单已提交"],
  receiving_cancelled: ["Receipt cancelled", "收货单已取消"],
  receiving_posted: ["Receipt posted to inventory", "收货单已过账入库"],
  receiving_reversed: ["Receipt reversed", "收货单已冲销"],
};

// The receipt page's cards, drawn as Card draws them (rounded-xl, the light
// border and shadow of every other detail page).
const CARD = "rounded-xl border bg-white";
const cardStyle = { borderColor: A.border, boxShadow: "0 1px 2px rgba(15,23,42,0.04)" };

// The receipt header's buttons: the one look of every detail page's actions
// (listLayout.tsx; Cancel and Reverse as danger, design audit U-17).
const HEADER_BUTTON = {
  primary: listButtonClass.primary,
  secondary: `${listButtonClass.secondary} disabled:opacity-50`,
};

// What posting or reversing changes, one line per record: its name, where it
// is, and two figures. The first heading says what the lines are.
function ImpactTable({ head, rows, testId }: { head: [string, string, string]; rows: Array<[string, React.ReactNode, string, string]>; testId?: string }) {
  if (!rows.length) return null;
  return <table className="w-full text-sm">
    <thead><tr className="border-b border-slate-200">{head.map((label, index) => <th key={label} className={`py-2 text-xs font-semibold ${index ? "pl-3 text-right" : "text-left"}`} style={{ color: A.gray1 }}>{label}</th>)}</tr></thead>
    <tbody>{rows.map(([name, place, ...figures], row) => <tr key={`${name}-${row}`} style={listRowStyle(row, rows.length)} data-testid={testId}>
      <td className="py-2 align-top"><div className="font-medium" style={{ color: A.label }}>{name}</div>{place && <div className="text-xs" style={{ color: A.sub }}>{place}</div>}</td>
      {figures.map((figure, index) => <td key={index} className="whitespace-nowrap py-2 pl-3 text-right align-top tabular-nums">{figure}</td>)}
    </tr>)}</tbody>
  </table>;
}

// What the page has to say, one plain line under the buttons.
const NOTE = "mt-2 text-xs text-slate-500";

const RECORD_LINK = "text-xs font-medium text-blue-600 hover:underline max-sm:min-h-9 disabled:cursor-not-allowed disabled:text-slate-400 disabled:no-underline";

// The post / reverse dialog's Cancel, sized like ConfirmDialog's.
const DIALOG_CANCEL = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50";

const text = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value) : "");
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? value as Record<string, unknown> : {});

function errorMessage(error: unknown, language: string, fallback: Pair = ["Receiving data could not be loaded.", "收货数据加载失败。"]) {
  const index = language === "en-US" ? 0 : 1;
  if (!(error instanceof ApiError)) return fallback[index];
  return (ERROR_COPY[error.code || ""] || ISSUE_COPY[error.code || ""])?.[index] || procurementErrorText(error, language, fallback);
}

// The sentence after "The receipt could not be submitted." when the code has none of its own.
const RETRY: Pair = ["Try again in a moment.", "请稍后重试。"];

export default function ReceivingPostingWorkbench({ receivingDocumentId, onNavigate }: { receivingDocumentId: string; onNavigate?: Navigate }) {
  const { language, locale, timezone, t, formatDateTime } = useI18n();
  const languageRef = useRef(language);
  languageRef.current = language;
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  const sayPair = (pair: Pair) => say(pair[0], pair[1]);
  const draftCopy = (key: string) => sayPair(DRAFT_COPY[key]);
  const confirmDialog = useConfirm();
  const mayRecordBill = useMayRecordBill();
  const warehouseName = useWarehouseNames();
  const navigate = useNavigate();
  const permissions = usePermissionSet();
  const canOpenRoute = useRouteAvailability();
  // The receipt form for the order, by the PO page's rule for its Receive button.
  const canStartReceipt = Boolean(permissions?.has("receiving.prepare")) && canOpenRoute("procurement:receiving:new");
  const [detail, setDetail] = useState<Detail | null>(null);
  // Commands use the loaded receipt's id, so a receipt opened by its number (GRN-…) works too (design audit L1-24).
  const docId = detail?.receivingDocument.id || receivingDocumentId;
  const [links, setLinks] = useState<Link[]>([]);
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  // Timeline groups a person opened to read line by line.
  // Until someone opens or closes it, open when a balance does not match.
  const [reconciliationChoice, setReconciliationChoice] = useState<boolean | null>(null);
  const [openEventGroups, setOpenEventGroups] = useState<Set<string>>(() => new Set());
  const [reconciliation, setReconciliation] = useState<Reconciliation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // The failed request's code and status, in the message's tooltip for support.
  const [errorCode, setErrorCode] = useState<string | undefined>();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [actionKey, setActionKey] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [printing, setPrinting] = useState(false);
  // The reconciliation table, when every balance matches, opens on request.

  // Reads the receipt again; returns it, or null when it could not be read.
  const refresh = useCallback(async (): Promise<Detail | null> => {
    if (!receivingDocumentId) return null;
    setLoading(true); setError(""); setErrorCode(undefined);
    try {
      const encoded = encodeURIComponent(receivingDocumentId);
      const [nextDetail, nextLinks, nextEvidence, nextReconciliation] = await Promise.all([
        apiJson<Detail>(`/api/procurement/receiving/${encoded}`),
        apiJson<{ links: Link[] }>(`/api/procurement/receiving/${encoded}/links`),
        apiJson<{ events: TimelineEvent[] }>(`/api/procurement/receiving/${encoded}/evidence`),
        apiJson<Reconciliation>(`/api/procurement/receiving/${encoded}/reconciliation`),
      ]);
      setDetail(nextDetail); setLinks(nextLinks.links); setEvents(nextEvidence.events); setReconciliation(nextReconciliation);
      return nextDetail;
    } catch (nextError) { setError(errorMessage(nextError, languageRef.current)); setErrorCode(procurementErrorCode(nextError)); setDetail(null); return null; }
    finally { setLoading(false); }
  }, [receivingDocumentId]);

  // The order still has quantity to receive after this posted receipt: the
  // way to the receipt form for the rest. Closed or cancelled orders take no
  // more receipts.
  const restToReceive = (next: Detail | null) => Boolean(next && canStartReceipt
    && next.receivingDocument.postingStatus === "posted"
    && next.purchaseOrder.fulfillmentStatus === "partially_received"
    && !["closed", "cancelled"].includes(next.purchaseOrder.workflowStatus));
  const receiveRestPath = (next: Detail) => `/app/procurement/receiving/new?po=${encodeURIComponent(next.purchaseOrder.id)}`;

  useEffect(() => { void refresh(); }, [refresh]);
  useDetailCrumb(detail?.receivingDocument.documentNumber);

  const operation = detail?.availableActions.primaryAction === "reverse" ? "reverse" : "post";
  const capability = operation === "post" ? detail?.capabilities.posting : detail?.capabilities.reversal;
  const reversalBlocked = preview?.operation === "reverse" && !preview.allowed;
  const canOfferAction = Boolean(detail?.availableActions.canPostDraft) || detail?.availableActions.primaryAction === "post" || detail?.availableActions.primaryAction === "reverse";

  async function submitDraft() {
    if (!detail) return;
    setSaving(true); setError("");
    try {
      await apiJson(`/api/procurement/receiving/${encodeURIComponent(docId)}/submit`, { method: "POST", body: JSON.stringify({ idempotencyKey: newKey(), expectedVersion: detail.receivingDocument.version }) });
      toast.success(draftCopy("submitted").replace("{doc}", detail.receivingDocument.documentNumber || receivingDocumentId));
      await refresh();
    } catch (nextError) {
      setError(nextError instanceof ApiError ? `${draftCopy("submitFailed")} ${errorMessage(nextError, language, RETRY)}` : draftCopy("submitFailed"));
      setErrorCode(procurementErrorCode(nextError));
      if (nextError instanceof ApiError && nextError.status === 409) await refresh();
    } finally { setSaving(false); }
  }

  async function cancelReceipt() {
    if (!detail) return;
    const reason = await confirmDialog.prompt({
      title: draftCopy("cancelTitle"),
      description: draftCopy("cancelBody"),
      field: { label: draftCopy("cancelReason") },
      confirmLabel: draftCopy("cancelReceipt"),
      cancelLabel: draftCopy("keepReceipt"),
      tone: "danger",
    });
    if (!reason) return;
    setSaving(true); setError("");
    try {
      await apiJson(`/api/procurement/receiving/${encodeURIComponent(docId)}/cancel`, { method: "POST", body: JSON.stringify({ idempotencyKey: newKey(), expectedVersion: detail.receivingDocument.version, reason }) });
      toast.success(draftCopy("cancelled").replace("{doc}", detail.receivingDocument.documentNumber || receivingDocumentId));
      await refresh();
    } catch (nextError) {
      setError(nextError instanceof ApiError ? `${draftCopy("cancelFailed")} ${errorMessage(nextError, language, RETRY)}` : draftCopy("cancelFailed"));
      setErrorCode(procurementErrorCode(nextError));
      if (nextError instanceof ApiError && nextError.status === 409) await refresh();
    } finally { setSaving(false); }
  }

  // A draft is posted with one button by whoever may do both steps: it is
  // submitted when the posting is confirmed, so Cancel leaves it a draft.
  const postsDraft = Boolean(detail?.availableActions.canPostDraft);
  async function openPreview(nextOperation: "post" | "reverse") {
    setError(""); setReason(""); setActionKey(newKey());
    try { setPreview(await apiJson<Preview>(`/api/procurement/receiving/${encodeURIComponent(docId)}/impact-preview?operation=${nextOperation}${nextOperation === "post" && postsDraft ? "&fromDraft=true" : ""}`)); }
    catch (nextError) { setError(errorMessage(nextError, language, ["The posting review could not be opened.", "无法打开过账复核。"])); setErrorCode(procurementErrorCode(nextError)); }
  }

  async function confirm() {
    if (!detail || !preview || !actionKey || (preview.operation === "reverse" && !reason.trim())) return;
    setSaving(true); setError("");
    let expectedVersion = detail.receivingDocument.version;
    let submittedNow = false;
    try {
      if (preview.operation === "post" && postsDraft) {
        const submitted = await apiJson<{ receivingDocument: { version: number } }>(`/api/procurement/receiving/${encodeURIComponent(docId)}/submit`, { method: "POST", body: JSON.stringify({ idempotencyKey: newKey(), expectedVersion }) });
        expectedVersion = submitted.receivingDocument.version;
        submittedNow = true;
      }
      await apiJson(`/api/procurement/receiving/${encodeURIComponent(docId)}/${preview.operation}`, {
        method: "POST", body: JSON.stringify(preview.operation === "post" ? { idempotencyKey: actionKey, expectedVersion } : { idempotencyKey: actionKey, reason: reason.trim() }),
      });
      const done = preview.operation;
      setPreview(null);
      const next = await refresh();
      // "Posted GRN-…", with the way to receive what the order still expects.
      const doc = next?.receivingDocument.documentNumber || detail.receivingDocument.documentNumber || receivingDocumentId;
      const message = draftCopy(done === "post" ? "posted" : "reversed").replace("{doc}", doc);
      if (done === "post" && next && restToReceive(next)) toast.success(message, { action: { label: draftCopy("receiveRest"), onClick: () => navigate(receiveRestPath(next)) } });
      else toast.success(message);
    } catch (nextError) {
      // The page is read again first: reading it clears the message.
      if (submittedNow || (nextError instanceof ApiError && nextError.status === 409)) { setPreview(null); await refresh(); }
      setError(errorMessage(nextError, language, ["The receiving action could not be completed.", "收货操作未完成。"]));
      setErrorCode(procurementErrorCode(nextError));
    } finally { setSaving(false); }
  }
  // "Save and post" on the form brings the person here to look and confirm.
  usePostOnArrival(Boolean(detail && (postsDraft || detail.availableActions.primaryAction === "post")), () => void openPreview("post"));

  if (loading) return <LoadingRecord back={<BackToListLink list="receiving" />} label={say("Loading receipt…", "正在读取收货单…")} testId="receiving-loading" />;
  if (!detail) return <div className="space-y-3"><BackToListLink list="receiving" /><Card className="py-16 text-center" data-testid="receiving-error" title={errorCode}><div className="text-sm font-semibold" style={{ color: A.label }}>{error || say("This receipt is unavailable.", "该收货单暂时无法查看。")}</div><RetryButton onClick={() => void refresh()} label={say("Retry", "重试")} /></Card></div>;

  const unavailable = say("Unavailable", "不可用");
  // A disabled related-records button says why in the interface language.
  const linkUnavailableText = (link: Link) => {
    const pair = LINK_UNAVAILABLE_COPY[link.unavailableReasonCode || ""] || LINK_UNAVAILABLE_COPY[link.unavailableReason || ""];
    return pair ? sayPair(pair) : language === "en-US" ? link.unavailableReason || undefined : sayPair(LINK_UNAVAILABLE_COPY.NO_RECORDS);
  };
  // Quantities are recorded as decimal strings; they are shown in the
  // workspace number format, with only the fraction digits that are not zero.
  const qty = (value?: string | null) => formatDecimal(value, locale);
  // Instants in the workspace locale and timezone.
  const stamp = (value?: string | null) => value && Number.isFinite(new Date(value).getTime()) ? formatDateTime(value) : "—";
  // Status codes stay stored as codes; only their label follows the language.
  const statusText = (code?: string | null) => code ? statusCodeLabel(code, language) || code.replaceAll("_", " ") : unavailable;
  const chip = (code?: string | null) => <StatusChip label={statusText(code)} tone={statusToneOf(code)} />;
  const issueText = (issue: { code: string; message: string }) => ISSUE_COPY[issue.code] ? (language === "en-US" ? issue.message || ISSUE_COPY[issue.code][0] : ISSUE_COPY[issue.code][1]) : refusalText(issue, language);
  // The timeline says what happened and who did it. Command bookkeeping
  // repeats the change log, and notes are shown once below, so both stay out.
  const shownEvents = events.filter((event) => event.type !== "human_activity" && event.type !== "limitation");
  // The receipt's creation is a recorded fact, not a posting: it reads
  // "Recorded" even though the server counts it among the facts.
  const eventKind = (event: TimelineEvent) =>
    event.type === "audit" ? say("Change", "变更") : event.postedFact && event.event !== "receiving_created" ? say("Posted", "已过账") : say("Recorded", "已记录");
  // The kind of fact and who did it. Posted changes are the usual case and
  // say so by their figures, so only the others are marked.
  const eventNote = (event: TimelineEvent) => {
    const kind = eventKind(event);
    const note = [kind === say("Posted", "已过账") ? "" : kind, event.actorName].filter(Boolean).join(" · ");
    return note ? <div className="text-[11px] text-slate-500">{note}</div> : null;
  };
  const grn = detail.receivingDocument;
  // A PO line named by its item and its position on this receipt, not its id.
  const poLineName = (poLineId?: string) => {
    const position = detail.lines.findIndex((line) => line.poLineId === poLineId);
    if (position < 0) return say("Purchase order line", "采购订单行");
    const line = detail.lines[position];
    return [line.sku, say(`Line ${position + 1}`, `第 ${position + 1} 行`)].filter(Boolean).join(" · ");
  };
  const documentNumber = grn.documentNumber || grn.id;
  // The timeline's fixed wording in the interface language; the recorded
  // values (numbers, SKUs, reasons) are shown as recorded. An event this page
  // does not know keeps the server's label.
  const eventLabel = (event: TimelineEvent) => {
    const data = record(event.data);
    if (event.event === "receiving_created") return say("Receipt created", "收货单已创建");
    if (event.event === "inventory_movement_created") {
      const [kind, sku, quantity, ...rest] = event.label.split(" · ");
      const pair = MOVEMENT_COPY[kind];
      return pair && sku && quantity && !rest.length ? `${sayPair(pair)} · ${sku} · ${qty(quantity)}` : event.label;
    }
    if (event.event === "inventory_balance_changed") {
      const sku = text(data.sku), before = text(record(data.before).onHandQuantity), after = text(record(data.after).onHandQuantity);
      if (before && after) return say(`On hand ${sku}: ${qty(before)} → ${qty(after)}`, `在手库存 ${sku}：${qty(before)} → ${qty(after)}`);
    }
    if (event.event === "purchase_order_line_received_changed") {
      const sku = detail.lines.find((line) => line.poLineId === text(data.purchaseOrderLineId))?.sku;
      const before = text(data.receivedBefore), after = text(data.receivedAfter);
      if (before && after) return say(`PO received${sku ? ` ${sku}` : ""}: ${qty(before)} → ${qty(after)}`, `采购订单已收${sku ? ` ${sku}` : ""}：${qty(before)} → ${qty(after)}`);
    }
    if (event.event === "purchase_order_workflow_changed") return say(`PO status: ${statusText(text(data.before))} → ${statusText(text(data.after))}`, `采购订单状态：${statusText(text(data.before))} → ${statusText(text(data.after))}`);
    if (event.event === "purchase_order_fulfillment_changed") return say(`PO fulfillment: ${statusText(text(data.before))} → ${statusText(text(data.after))}`, `订单履约：${statusText(text(data.before))} → ${statusText(text(data.after))}`);
    if (event.type === "audit" && AUDIT_COPY[event.event]) {
      const summary = sayPair(AUDIT_COPY[event.event]);
      const recordedReason = text(data.reason).trim();
      return recordedReason ? `${summary}${say(": ", "：")}${recordedReason}` : summary;
    }
    return event.label;
  };
  // One receipt posts a movement, a balance change and a PO quantity change
  // for every line, all at the same moment. More than three of a kind read as
  // one entry ("On hand updated for 18 items") that opens to the lines.
  const EVENT_GROUP_AFTER = 3;
  const eventGroupKey = (event: TimelineEvent) =>
    [event.event, event.event === "inventory_movement_created" ? event.label.split(" · ")[0] : "", stamp(event.occurredAt), eventKind(event)].join("|");
  // Consecutive events of one kind at one moment form a group; the group's
  // key adds its position, so two runs of the same kind stay apart.
  const eventGroups = shownEvents.reduce<Array<{ kind: string; key: string; events: TimelineEvent[] }>>((groups, event) => {
    const kind = eventGroupKey(event);
    const last = groups[groups.length - 1];
    if (last && last.kind === kind) last.events.push(event);
    else groups.push({ kind, key: `${kind}#${groups.length}`, events: [event] });
    return groups;
  }, []);
  const eventGroupLabel = (group: TimelineEvent[]) => {
    const first = group[0];
    const count = group.length;
    if (first.event === "inventory_movement_created") {
      const kind = first.label.split(" · ")[0];
      const name = MOVEMENT_COPY[kind] ? sayPair(MOVEMENT_COPY[kind]) : kind;
      return say(`${name} · ${count} lines`, `${name} · ${count} 行`);
    }
    if (first.event === "inventory_balance_changed") return say(`On hand updated for ${count} items`, `${count} 个物料的在手库存已更新`);
    if (first.event === "purchase_order_line_received_changed") return say(`PO received quantity updated on ${count} lines`, `采购订单 ${count} 行的已收数量已更新`);
    return say(`${eventLabel(first)} and ${count - 1} more`, `${eventLabel(first)} 等 ${count} 条`);
  };
  const toggleEventGroup = (key: string) => setOpenEventGroups((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  // The balance key lower-cases the location; show the location as the
  // receipt line recorded it when the line can be found.
  const recordedLocation = (sku: string, locationKey: string) =>
    detail.lines.find((line) => line.sku === sku && String(line.location || "").trim().toLowerCase() === locationKey)?.location || locationKey || "—";
  const reconciliationReason = reconciliation?.reason || say("Reconciliation is unavailable.", "暂无库存核对结果。");
  // Before posting, the workflow (draft, ready to post, cancelled) and the
  // posting status both count. Once posted or reversed, the posting status
  // is the receipt's one status, as on the receipt list: the workflow still
  // reads "ready to post" there and would contradict it.
  const settled = grn.postingStatus === "posted" || grn.postingStatus === "reversed";
  // The receipt's status sits beside its number, as on a PO (design audit
  // U-17): the posting status once posted or reversed, else the workflow,
  // which says "Draft" or "Ready to post".
  const headerStatus = settled ? grn.postingStatus : grn.workflowStatus;
  // Columns that would hold the same nothing on every line are left out:
  // received before, rejected, nothing left open, and a posted quantity equal
  // to the accepted one.
  const some = (value: unknown) => /[1-9]/.test(String(value ?? ""));
  const showBefore = detail.lines.some((line) => some(line.previouslyReceivedQuantity));
  const showRejected = detail.lines.some((line) => some(line.rejectedQuantity));
  const showPosted = grn.postingStatus === "posted" && detail.lines.some((line) => Number(line.currentlyAppliedQuantity || 0) !== Number(line.documentAcceptedQuantity || 0));
  const showOpen = detail.lines.some((line) => some(line.remainingReceivableQuantity));
  // The lines' warehouse column shows only when a line is stored somewhere
  // other than the receipt's warehouse, which the header already names. One
  // location for every line stands beside that warehouse, not on each line.
  const warehouseKey = (warehouse?: { id?: string; name?: string; code?: string } | null) => warehouse ? warehouse.id || warehouse.code || warehouse.name || "" : "";
  const showLineWarehouse = detail.lines.some((line) => warehouseKey(line.warehouse) !== warehouseKey(grn.warehouse));
  const locations = [...new Set(detail.lines.map((line) => (line.location || "").trim()))];
  const oneLocation = !showLineWarehouse && grn.warehouse?.name && locations.length === 1 ? locations[0] : "";
  const showLocation = !oneLocation && locations.some(Boolean);
  // An imported receipt has the day it arrived, and no time or posting of its own.
  const arrivedDay = grn.importedHistory ? String(grn.arrivedAt || "").slice(0, 10) : instantDayInTimeZone(grn.arrivedAt, timezone);
  const arrived = grn.importedHistory ? (arrivedDay ? formatCalendarDay(arrivedDay, locale) : "") : arrivedDay ? stamp(grn.arrivedAt) : "";
  const daysLate = arrivedDay && grn.promisedDay ? Math.max(0, daysBetween(grn.promisedDay, arrivedDay)) : 0;
  const settledAt = grn.importedHistory || !(grn.reversedAt || grn.postedAt) ? "" : stamp(grn.reversedAt || grn.postedAt);
  // What the lines say is not added up here, and the posting time is left out
  // when it is the time the goods arrived.
  const facts: OverviewField[] = [
    { label: say("Warehouse", "仓库"), value: grn.warehouse?.name ? [grn.warehouse.name, oneLocation].filter(Boolean).join(" / ") : grn.importedHistory ? "—" : unavailable, testId: "receipt-warehouse" },
    { label: say("Receiver", "收货人"), value: grn.receiver || "—" },
    ...(arrived || !settledAt ? [{
      label: grn.importedHistory ? say("Received on", "收货日期") : say("Arrived", "到货时间"), value: arrived || "—", testId: "receipt-arrived",
      helper: daysLate > 0 ? <span className="font-medium text-red-700" data-testid="receipt-late">{say(daysLate === 1 ? "1 day late" : `${daysLate} days late`, `逾期 ${daysLate} 天`)}</span> : undefined,
    }] : []),
    ...(settledAt && (grn.postingStatus === "reversed" || settledAt !== arrived) ? [{ label: grn.postingStatus === "reversed" ? say("Reversed", "冲销时间") : say("Posted", "过账时间"), value: settledAt, testId: "receipt-settled" }] : []),
  ];
  const reconciliationEntries = reconciliation?.entries || [];
  const allBalancesMatch = reconciliation?.status === "matched" && reconciliationEntries.length > 0 && reconciliationEntries.every((entry) => entry.status === "matched");
  // A posted receipt counts only the receipts posted before it, and what was
  // still open right after it; one not posted (or reversed) shows everything
  // posted so far and what is open now (receiptLineProgress on the server).
  const lineColumns: Array<[string, boolean]> = [
    [say("Item", "物料"), false], [say("Ordered", "订购"), true], ...(showBefore ? [[say("Received before", "此前已收"), true] as [string, boolean]] : []),
    [say("Accepted", "本单合格"), true], ...(showPosted ? [[say("Posted qty", "已过账数量"), true] as [string, boolean]] : []), ...(showRejected ? [[say("Rejected", "拒收"), true] as [string, boolean]] : []),
    ...(showOpen ? [[grn.postingStatus === "posted" ? say("Open after", "本单后未收") : say("Open", "未收"), true] as [string, boolean]] : []), ...(showLineWarehouse ? [[say("Warehouse", "仓库"), false] as [string, boolean]] : []), ...(showLocation ? [[say("Location", "库位"), false] as [string, boolean]] : []),
  ];
  // One imported with its order moved no stock, and one not posted has not
  // yet: neither has a balance to check.
  const showReconciliation = !grn.importedHistory && (reconciliationEntries.length > 0 || grn.postingStatus === "posted");
  const reconciliationOpen = reconciliationChoice ?? !allBalancesMatch;
  // Every balance matching its movements is said in one line; the table
  // opens on request. Any difference shows the table at once.
  const matchedSummary = reconciliationEntries.length === 1
    ? say("The balance matches its movements.", "该库存余额与库存移动一致。")
    : say(`All ${reconciliationEntries.length} balances match their movements.`, `全部 ${reconciliationEntries.length} 个库存余额与库存移动一致。`);
  const reconciliationColumns: Array<[string, boolean]> = [
    ["SKU", false], [say("From movements", "按库存移动计算"), true],
    [say("Recorded balance", "账面余额"), true], [say("Difference", "差异"), true], [say("Status", "状态"), false],
  ];
  // The records it made open from the line that is about them.
  const recordLinks = (labels: string[]) => {
    const shown = links.filter((link) => labels.includes(link.label) && link.count > 0);
    return shown.length ? <nav className="mt-3 flex flex-wrap gap-x-4 gap-y-1" aria-label={say("Related records", "关联记录")}>{shown.map((link) => <button key={link.label} type="button" disabled={!link.enabled} title={link.enabled ? undefined : linkUnavailableText(link)} onClick={() => onNavigate?.(link.targetRouteId, { entityType: link.targetType, entityId: link.targetId || receivingDocumentId }, { source: 'receiving-smart-link', entityLabel: link.label })} className={RECORD_LINK}>{LINK_COPY[link.label] ? sayPair(LINK_COPY[link.label]) : link.label} · {link.count}</button>)}</nav> : null;
  };
  // The timeline closed: its newest event.
  // The timeline's one line says what someone last did (posted, reversed),
  // before the stock and order lines the system wrote at the same moment.
  const lastEvent = [...shownEvents].reverse().find((event) => event.type === "audit") || shownEvents[shownEvents.length - 1];
  const reconciliationTable = <div id="receiving-reconciliation-table" className={`-mx-5 border-t border-slate-100 ${tableScrollClass}`} ref={listTableCardsRef}><table className={`w-full min-w-[600px] ${tableBodyTextClass}`}>
        <thead><tr style={listHeadRowStyle}>{reconciliationColumns.map(([label, numeric]) => <th key={label} className={numeric ? thRightClass : thClass} style={{ color: A.gray1 }}>{label}</th>)}</tr></thead>
        <tbody>{reconciliationEntries.map((entry, index) => <tr key={`${entry.sku}-${entry.warehouseId || ''}-${entry.locationKey}`} className={listRowClass} style={listRowStyle(index, reconciliationEntries.length)}>
          <td className={tdNowrapClass}><div className="font-medium tabular-nums">{entry.sku}</div><div className="text-xs" style={{ color: A.sub }}>{warehouseName(entry.warehouseId) || say("No warehouse", "未指定仓库")} · {recordedLocation(entry.sku, entry.locationKey)}</div></td>
          <td className={tdNumericRightClass}>{qty(entry.calculatedQuantity)}</td>
          <td className={tdNumericRightClass}>{entry.recordedQuantity == null ? unavailable : qty(entry.recordedQuantity)}</td>
          <td className={`${tdNumericRightClass} ${entry.differenceQuantity != null && /[1-9]/.test(entry.differenceQuantity) ? 'text-red-700' : ''}`}>{qty(entry.differenceQuantity)}</td>
          <td className={tdNowrapClass}>{chip(entry.status)}</td>
        </tr>)}</tbody>
      </table></div>;
  const actionButton = canOfferAction && <button data-testid="receiving-primary-action" onClick={() => void openPreview(operation)} className={operation === "post" ? HEADER_BUTTON.primary : `${rowMenuItemClass} text-red-700`}>{operation === "post" ? say("Post receipt", "过账入库") : say("Reverse receipt", "冲销收货")}</button>;
  // The next step first and the one blue button (Submit for a draft, Post once
  // submitted, then what is left to receive, then the invoice).
  const rest = restToReceive(detail);
  const canRecordInvoice = mayRecordBill && detail.availableActions.canRecordInvoice;
  const hasButton = Boolean(detail.availableActions.canSubmit || detail.availableActions.canEditDraft || (operation === "post" && canOfferAction) || rest || canRecordInvoice);
  const buttons = <>
    {detail.availableActions.canSubmit && !postsDraft && <button data-testid="receiving-submit-draft" disabled={saving} onClick={() => void submitDraft()} className={HEADER_BUTTON.primary}>{saving ? draftCopy("submitting") : draftCopy("submitDraft")}</button>}
    {operation === "post" && actionButton}
    {detail.availableActions.canEditDraft && <a data-testid="receiving-edit-draft" href={`/app/procurement/receiving/${encodeURIComponent(docId)}/edit`} className={HEADER_BUTTON.secondary}>{draftCopy("editDraft")}</a>}
    {rest && <button type="button" data-testid="receiving-receive-rest" onClick={() => navigate(receiveRestPath(detail))} className={HEADER_BUTTON.primary}>{draftCopy("receiveRest")}</button>}
    {/* Next once all has arrived, and gone once what arrived is invoiced. */}
    {canRecordInvoice && <RecordBillAction receiptId={grn.id} primary={!rest} />}
  </>;
  // The rest waits behind the dots, which stand beside the number when there
  // is no button; cancelling or reversing the receipt comes last, in red.
  const menu = <RowMenu label={say("More", "更多")} testId="receiving-more">
    <button data-testid="receiving-print-sheet" aria-label={say(`Print receive sheet ${grn.documentNumber}`, `打印入库单 ${grn.documentNumber}`)} onClick={() => setPrinting(true)} className={rowMenuItemClass}><Printer size={13} />{say("Print receive sheet", "打印入库单")}</button>
    {/* Someone else may post it: then it is only submitted. */}
    {postsDraft && detail.availableActions.canSubmit && <button data-testid="receiving-submit-draft" disabled={saving} onClick={() => void submitDraft()} className={rowMenuItemClass}>{draftCopy("submitDraft")}</button>}
    {detail.availableActions.canViewReversal && <button onClick={() => { const link = links.find((item) => item.label === 'Reversal'); if (link?.enabled) onNavigate?.(link.targetRouteId, { entityType: link.targetType, entityId: link.targetId || receivingDocumentId }, { source: 'receiving-smart-link' }); }} className={rowMenuItemClass}>{say("View reversal", "查看冲销")}</button>}
    {grn.postingStatus === 'posted' && <ReturnAction receiptId={grn.id} />}
    {detail.availableActions.canCancel && <button data-testid="receiving-cancel" disabled={saving} onClick={() => void cancelReceipt()} className={`${rowMenuItemClass} text-red-700`}>{draftCopy("cancelReceipt")}</button>}
    {operation === "reverse" && actionButton}
  </RowMenu>;
  return <div className="space-y-4" data-testid="receiving-workbench">
    <BackToListLink list="receiving" />
    {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700" role="alert" title={errorCode}>{error}</div>}
    <section className={`${CARD} fc-record-head p-5`} style={cardStyle}>
      <div className="flex flex-wrap items-center gap-2"><h1 className="fc-page-title">{grn.documentNumber}</h1><StatusChip label={statusText(headerStatus)} tone={statusToneOf(headerStatus)} testId="receipt-status" />{!hasButton && menu && <span className="ml-auto">{menu}</span>}</div>
      <p className="mt-1 text-xs" style={{ color: A.sub }}>{grn.supplier?.name || say("Unknown supplier", "未知供应商")} · <span className="inline-block">{say("Purchase order", "采购订单")} <a className="whitespace-nowrap font-semibold text-blue-600 hover:underline" href={`/app/procurement/orders/${encodeURIComponent(detail.purchaseOrder.id)}`}><DocumentNumber type="purchase_order" id={detail.purchaseOrder.id} number={detail.purchaseOrder.number} /></a>{detail.purchaseOrder.fulfillmentStatus !== "not_received" && <span className="whitespace-nowrap" data-testid="receipt-order-fulfillment"> · {statusText(detail.purchaseOrder.fulfillmentStatus)}</span>}</span></p>
      {hasButton && <div className="fc-record-actions mt-3 flex flex-wrap items-center gap-2" data-testid="receiving-actions">{buttons}{menu}</div>}
      {detail.availableActions.canSubmit && <p className={NOTE}>{draftCopy(postsDraft ? "draftPostNote" : "draftNote")}</p>}
      {operation === "post" && canOfferAction && capability?.enabled && !detail.availableActions.canSubmit && <p className={NOTE} data-testid="receiving-ready-note">{draftCopy("readyNote")}</p>}
      {grn.importedHistory && <p className={NOTE} data-testid="receiving-imported-note">{say("Imported with its purchase order: received before this workspace started, so it adds nothing to stock.", "随采购订单导入：这批货在启用本工作区之前已收，不增加库存。")}</p>}
      {!capability?.enabled && <p className={NOTE}>{say("Read-only. Receipt posting is turned off for this workspace; an administrator can turn it on.", "只读。当前工作区未开启收货过账，可由管理员开启。")}</p>}
      <OverviewFieldGrid className="mt-5" fields={facts} testId="receipt-facts" />
    </section>

    <section className={`overflow-hidden ${CARD}`} style={cardStyle}>
      {/* The columns say what they are, so the name is for a screen reader. */}
      <h2 className="sr-only">{say("Receiving lines", "收货明细")}</h2>
      <div className={tableScrollClass} ref={listTableCardsRef} data-testid="receiving-lines"><table className={`w-full min-w-[600px] ${tableBodyTextClass}`}>
        <thead><tr style={listHeadRowStyle}>{lineColumns.map(([label, numeric], index) => <th key={label} className={`${numeric ? thRightClass : thClass} ${index ? "" : "w-[36%]"}`} style={{ color: A.gray1 }}>{label}</th>)}</tr></thead>
        <tbody>{detail.lines.map((line, index) => <tr key={line.id} className={listRowClass} style={listRowStyle(index, detail.lines.length)}>
          <td className={`${tdClass} w-[36%] min-w-[156px]`}><ItemCell sku={line.sku} name={line.itemName} /></td>
          <td className={tdNumericRightClass}>{qty(line.orderedQuantity)}</td>
          {showBefore && <td className={tdNumericRightClass}>{qty(line.previouslyReceivedQuantity)}</td>}
          <td className={`${tdNumericRightClass} font-semibold`}>{qty(line.documentAcceptedQuantity)}{line.unit ? ` ${unitLabel(line.unit, language, Number(line.documentAcceptedQuantity || 0))}` : ""}</td>
          {showPosted && <td className={tdNumericRightClass}>{qty(line.currentlyAppliedQuantity)}</td>}
          {/* The reason recorded for a rejected quantity sits under it, as recorded. */}
          {showRejected && <td className={tdNumericRightClass}>
            {qty(line.rejectedQuantity)}
            {line.rejectionReason && /[1-9]/.test(line.rejectedQuantity || "") ? <div className="ml-auto mt-0.5 max-w-[240px] whitespace-normal text-xs font-normal max-sm:ml-0" style={{ color: A.sub }} data-testid="receiving-line-rejection-reason">{say("Reason: ", "原因：")}{line.rejectionReason}</div> : null}
          </td>}
          {showOpen && <td className={tdNumericRightClass}>{qty(line.remainingReceivableQuantity)}</td>}
          {showLineWarehouse && <td className={`${tdClass} min-w-[140px]`}>{line.warehouse?.name || line.warehouse?.code || unavailable}</td>}
          {showLocation && <td className={tdNowrapClass}>{line.location || "—"}</td>}
        </tr>)}</tbody>
      </table></div>
    </section>

    <FoldList>
    {showReconciliation && <FoldCard title={say("Stock check", "库存核对")} open={reconciliationOpen} onToggle={() => setReconciliationChoice(!reconciliationOpen)} toggleTestId="receiving-reconciliation-toggle" data-testid="receiving-reconciliation"
      line={allBalancesMatch ? <span data-testid="receiving-reconciliation-summary">{matchedSummary}</span> : reconciliationEntries.length ? statusText(reconciliation?.status) : reconciliationReason}>{reconciliationEntries.length ? <>{reconciliationTable}{recordLinks(["Movements", "Balances"])}</> : undefined}</FoldCard>}

    <FoldCard id="evidence" title={say("Timeline", "时间线")} line={lastEvent ? `${eventLabel(lastEvent)} · ${stamp(lastEvent.occurredAt)}` : say("No evidence connected.", "暂无关联证据。")} data-testid="receiving-evidence" toggleTestId="receiving-evidence-toggle">{lastEvent ? <div className="space-y-3">{eventGroups.map((group) => {
      const eventRow = (event: TimelineEvent) => <div key={event.id} className="flex gap-3" data-testid="evidence-event"><div className="w-40 shrink-0 text-xs tabular-nums text-slate-500">{stamp(event.occurredAt)}</div><div><div className="text-sm font-medium">{eventLabel(event)}</div>{eventNote(event)}</div></div>;
      if (group.events.length <= EVENT_GROUP_AFTER) return group.events.map(eventRow);
      const first = group.events[0];
      const open = openEventGroups.has(group.key);
      return <div key={group.key} className="space-y-3" data-testid="evidence-event-group">
        <div className="flex gap-3" data-testid="evidence-event"><div className="w-40 shrink-0 text-xs tabular-nums text-slate-500">{stamp(first.occurredAt)}</div><div className="min-w-0 flex-1"><div className="text-sm font-medium">{eventGroupLabel(group.events)}</div>{eventNote(first)}</div><button type="button" aria-expanded={open} data-testid="evidence-event-group-toggle" onClick={() => toggleEventGroup(group.key)} className="h-7 shrink-0 self-start rounded-md px-2 text-xs font-medium text-blue-600 hover:bg-blue-50 max-sm:h-9">{open ? say("Hide lines", "收起") : say("Show lines", "展开")}</button></div>
        {open ? <div className="ml-4 space-y-3">{group.events.map(eventRow)}</div> : null}
      </div>;
    })}{recordLinks(["Audit"])}</div> : undefined}</FoldCard>
    </FoldList>

    {/* A reversal that cannot be done shows only why, and the return where that is the way. */}
    {preview && <Modal open form onClose={() => setPreview(null)} width={640}
      title={preview.operation === "post" ? say(`Post ${documentNumber}`, `过账 ${documentNumber}`) : reversalBlocked ? say(`${documentNumber} cannot be reversed`, `${documentNumber} 不能冲销`) : say(`Reverse ${documentNumber}`, `冲销 ${documentNumber}`)}
      footer={<><button className={DIALOG_CANCEL} onClick={() => setPreview(null)}>{reversalBlocked ? say("Close", "关闭") : say("Cancel", "取消")}</button>{!reversalBlocked && <button data-testid="confirm-receiving-action" disabled={!preview.allowed || saving || (preview.operation === 'reverse' && !reason.trim())} onClick={() => void confirm()} className={`inline-flex h-9 items-center rounded-lg px-4 text-sm font-semibold text-white disabled:opacity-40 ${preview.operation === 'reverse' ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'}`}>{saving ? say('Saving…', '正在保存…') : preview.operation === 'post' ? say('Confirm posting', '确认过账') : say('Confirm reversal', '确认冲销')}</button>}</>}>
      <div className="space-y-4" data-testid="impact-preview">
        {[...new Set(preview.blockingIssues.map(issueText))].map((text) => <p key={text} className="text-sm text-red-700">{text}</p>)}
        {preview.blockingIssues.some((issue) => issue.code === "RECEIVING_REVERSAL_BLOCKED_BY_INVOICE") && <div className="empty:hidden"><ReturnAction receiptId={grn.id} /></div>}
        {!reversalBlocked && <>
          {/* The reason first: below the figures it would be out of sight. */}
          {preview.operation === 'reverse' && <label className={fieldLabelClass} style={fieldLabelStyle}><span className="inline-flex items-baseline gap-0.5">{say("Reversal reason", "冲销原因")}<RequiredMark /></span><textarea data-testid="reversal-reason" aria-required="true" value={reason} onChange={(event) => setReason(event.target.value)} style={fieldControlStyle} rows={3}/></label>}
          {preview.warnings.filter((issue) => issue.code !== "REVERSAL_REASON_REQUIRED_ON_CONFIRM").map((issue, index) => <p key={`${issue.code}-${index}`} className="text-sm text-amber-700">{issueText(issue)}</p>)}
          {/* What changes, as before → after: the stock first, then the order. */}
          <ImpactTable testId="balance-impact" head={[say("Stock", "库存"), say("On hand", "在手"), say("Available", "可用")]}
            rows={preview.inventoryImpacts.map((impact) => [detail.lines.find((line) => line.sku === impact.sku)?.itemName || impact.sku, <>{impact.sku} · {warehouseName(impact.warehouseId)} / <span className="whitespace-nowrap">{impact.location || say("No location", "未指定库位")}</span></>, `${qty(impact.onHandBefore)} → ${qty(impact.onHandAfter)}`, `${qty(impact.availableBefore)} → ${qty(impact.availableAfter)}`])} />
          <ImpactTable head={[say("Purchase order", "采购订单"), say("Received", "已收"), say("Remaining", "剩余")]}
            rows={preview.purchaseOrderImpacts.map((impact) => [poLineName(impact.poLineId), "", `${qty(impact.receivedBefore)} → ${qty(impact.receivedAfter)}`, qty(impact.remainingAfter)])} />
          {preview.statusImpact.poFulfillmentBefore !== preview.statusImpact.poFulfillmentAfter && <p className="text-sm" style={{ color: A.sub }}>{say("PO fulfillment", "订单履约")}: {statusText(preview.statusImpact.poFulfillmentBefore)} → {statusText(preview.statusImpact.poFulfillmentAfter)}</p>}
        </>}
      </div>
    </Modal>}
    {confirmDialog.element}
    {printing && <PrintLayoutEditor open documentType="receive_sheet" documentNo={grn.documentNumber || grn.id} data={adaptReceivingDetailSheet(detail, { quantity: (value) => formatDecimal(value, locale), rejectedLabel: (qty) => t("printLayout.rejectedQty", { qty }), day: (instant) => formatInstantDay(instant, locale, timezone) })} onClose={() => setPrinting(false)} />}
  </div>;
}
