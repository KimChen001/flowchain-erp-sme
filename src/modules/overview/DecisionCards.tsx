import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import { Reveal } from "../../components/motion/Motion";
import { A, Card } from "../../components/ui";
import { listButtonClass, rowActionClass } from "../../components/ui/listLayout";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { ApiError, apiJson } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
// A failed step says why in the interface language, never the server's raw
// English (design audit L16).
const RETRY_LATER = ["Try again in a moment.", "请稍后重试。"] as const;
// What the server asks of an answer before it takes it, said under the card.
const DECISION_CODES: Record<string, readonly [string, string]> = {
  DECISION_NOTE_REQUIRED: ["Say why in a few words.", "请简单写明原因。"],
  DECISION_NOTE_TOO_LONG: ["Shorten the note.", "请缩短备注。"],
  DECISION_REASON_INVALID: ["Choose a reason.", "请选择原因。"],
  DECISION_RETURN_DAY_INVALID: ["Choose a day from tomorrow to 90 days ahead.", "请选择明天起 90 天内的日期。"],
};
// A message the card already wrote in the interface language: shown as it is,
// not replaced by the generic "try again".
class CardMessage extends Error {}
import { useDocumentNumbers } from "../../lib/documentNumbers";
import { formatQuantity } from "../../lib/format";
import { followUpMessage, followUpSendErrorText, invoiceCorrectionMessage, useDecisionCopy, type DecisionCopyKey } from "./decisionCopy";
import { formatLocaleAmount } from "../../lib/format";
import { useTodayRowFormat } from "./todayRowFormat";
import { SupplierReplies } from "../purchasing/supplierReply/SupplierReplies";
import type { AttentionFact } from "../ai-assistant/v2/AttentionRows";

// The decision cards on Today (docs/drafted-decisions-design.md): for each row
// the server prepared a next step for (GET /api/home/overview, decisions),
// the draft, why, and one click to act on it; "Not now" and "Not needed" set
// it aside until its condition changes. The list of rows set aside sits
// below, collapsed. Every write goes through its own route: the purchase
// request form, POST /api/procurement/requests/:id/generate-purchase-orders,
// and POST /api/decision-items/decide or /reopen.

export type TodayRow = {
  id: string;
  kind: string;
  entityType: string;
  recordId: string;
  label: string;
  name: string | null;
  href: string;
  actionHref: string | null;
  date: string | null;
  dateKind: string;
  overdueDays: number;
  detail: Record<string, any>;
};
type ReorderDraft = {
  type: "purchase_request"; itemId: string; sku: string; itemName: string | null; unit: string | null; quantity: number | null; raisedToMinimum: boolean;
  shortfall: number | null; position: number | null; reorderPoint: number | null; orderByDate: string | null;
  supplier: { id: string; name: string; minimumOrderQuantity: number | null; leadTimeDays: number | null } | null;
  openRequests: Array<{ id: string; number: string; status: string }>;
};
type FollowUpDraft = {
  type: "supplier_follow_up"; purchaseOrderId: string; orderNumber: string; dueDate: string | null; overdueDays: number;
  supplier: { id: string | null; name: string | null; contactName: string | null; email: string | null };
  lines: Array<{ sku: string | null; itemName?: string | null; supplierSku?: string | null; remaining: number | null; unit: string | null; promisedDate: string | null }>; moreLines: number;
};
// An overdue order approved but never sent to the supplier: the step is to
// send it from its page, never to chase it (server/domain/decision-drafts.mjs).
type SendOrderDraft = {
  type: "send_purchase_order"; purchaseOrderId: string; orderNumber: string; dueDate: string | null; overdueDays: number;
  supplier: { id: string | null; name: string | null };
};
type ConversionDraft = {
  type: "purchase_orders_from_request"; purchaseRequestId: string; number: string; version: number;
  orders: Array<{ supplierId: string; supplierName: string; currency: string; warehouseId: string; lines: number }>;
  missing: Array<{ line: number; sku: string | null; fields: string[] }>;
};
// What Create would make, from GET /api/procurement/requests/:id/purchase-order-preview:
// the status the orders start in (approved with the request, owner decision
// D3, or draft when the workspace turns that off), each order's lines, and
// what would refuse it.
type OrderPreview = {
  purchaseOrderStatus: string;
  orders: Array<{ supplierId: string; supplierName: string | null; currency: string; warehouseId: string; lineCount: number; lines?: Array<{ sku: string | null; itemName: string | null; quantity: string | null; unit: string | null }> }>;
  issues: Array<{ code: string; message?: string }>;
};
type PreviewState = { state: "idle" | "loading" } | { state: "loaded"; value: OrderPreview } | { state: "error"; message: string };
// Why the server would refuse the orders, in the reader's language.
const ISSUE_COPY: Record<string, DecisionCopyKey> = {
  DIRECT_PO_NOT_ALLOWED: "issueFields",
  PURCHASE_REQUEST_LINE_UNPRICED: "issueUnpriced",
  SUPPLIER_NOT_ACTIVE: "issueSupplierInactive",
};
// A supplier invoice the three-way match held (server/domain/invoice-exception-draft.mjs).
type InvoiceDifference = {
  exceptionId: string; kind: "price" | "quantity" | "amount"; cause: string | null; sku: string | null; unit: string | null;
  expected: number | null; actual: number | null; variance: number | null; percent?: number | null; evidenceOrder?: string | null;
  ordered?: number | null; received?: number | null; previouslyInvoiced?: number | null; invoiced?: number | null; missing?: number | null;
};
type InvoiceExceptionDraft = {
  type: "invoice_exception"; invoiceId: string; invoiceNumber: string; orderId: string | null; orderNumber: string | null; currency: string | null; amountsVisible: boolean;
  supplier: { id: string | null; name: string | null; contactName: string | null; email: string | null };
  step: "ask_supplier" | "review_price" | "wait_receipt"; differences: InvoiceDifference[]; moreDifferences: number;
};
type Draft = ReorderDraft | FollowUpDraft | SendOrderDraft | ConversionDraft | InvoiceExceptionDraft;
// chasedOn: the day the supplier was last chased about the item, also after
// it came back or was decided again (an older server sends none).
export type WaitingEntry = { key: string; row: TodayRow; raisedAt: string | null; returned: boolean; chasedOn?: string | null; draft: Draft | null };
export type SetAsideEntry = {
  key: string; row: TodayRow; decision: "not_now" | "not_needed" | "chased" | "accepted" | "covered"; reasonCode: string | null; note: string | null;
  returnOn: string | null; decidedAt: string | null; decidedOn: string | null; decidedBy: { name: string } | null;
  documentType: string | null; documentIds: string[]; documentNumber: string | null; chasedOn?: string | null;
};

// Where Today takes the supplier's reply (docs/supplier-reply-dates-design.md
// §4.2): an overdue order the supplier was chased about, set aside or back
// again after the follow-up, and only one the supplier has (issued): replies
// are recorded on no other.
export const takesSupplierReply = (entry: { row: TodayRow; chasedOn?: string | null; decision?: string }) =>
  entry.row.kind === "purchase_order_overdue" && (entry.decision === "chased" || Boolean(entry.chasedOn)) && !entry.row.detail?.notIssued;
// supplierEmail: whether follow-ups may be emailed from the cards (the
// workspace switch, the reader's permission and a mail provider), and whether
// an email would only reach the local outbox.
export type SupplierEmail = { enabled: boolean; canSend: boolean; outbox: boolean };
// canDecideKinds: the kinds this reader may decide, each by its own
// permission (design audit L11-09); an older server sends only canDecide.
export type TodayDecisions = { available: boolean; canDecide?: boolean; canDecideKinds?: string[]; supplierEmail?: SupplierEmail; waiting?: WaitingEntry[]; setAside?: SetAsideEntry[] };

const REASONS = ["seasonal", "discontinued", "covered_elsewhere", "supplier_confirmed", "other"] as const;
// A card's actions read like the buttons on top of the list pages: the one
// that acts in blue, the others light.
const BUTTON = { primary: `${listButtonClass.primary} !text-[12px] !no-underline`, secondary: `${listButtonClass.secondary} !text-[12px] !no-underline` };
const LINK = "fc-entity-link font-semibold text-blue-600 underline-offset-2 hover:underline";

const addDays = (day: string, days: number) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const nextMonday = (day: string) => {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, ((8 - weekday) % 7) || 7);
};

async function decide(key: string, body: Record<string, unknown>) {
  return apiJson("/api/decision-items/decide", { method: "POST", body: JSON.stringify({ key, ...body }) });
}

type Shared = {
  // Whether this reader may decide some kind; otherwise the cards are read only.
  canDecide: boolean;
  // The kinds they may decide, when the server says (L11-09).
  decideKinds?: string[] | null;
  today: string;
  day: (value: string) => string;
  dateText: (row: TodayRow) => string;
  tone: (row: TodayRow) => { color: string; background: string };
  kindLabel: (row: TodayRow) => string;
  labelOf: (row: TodayRow) => string;
  onChanged: () => void;
};

// Today shows this many cards before "Show {n} more".
const SHOWN = 5;

export function DecisionSection({ decisions, overdueOnly, ...rest }: Omit<Shared, "canDecide"> & { decisions: TodayDecisions; overdueOnly: boolean }) {
  const t = useDecisionCopy();
  const [all, setAll] = useState(false);
  const shared: Shared = { ...rest, canDecide: decisions.canDecide === true, decideKinds: decisions.canDecideKinds ?? null };
  const waiting = (decisions.waiting || []).filter((entry) => !overdueOnly || entry.row.overdueDays > 0);
  const shown = all ? waiting : waiting.slice(0, SHOWN);
  const setAside = decisions.setAside || [];
  return (
    <Card className="p-2 sm:p-3" data-testid="today-decisions">
      {/* One line; that nothing happens before a click is read out and on
          hover, and only a reader who cannot decide is told so (owner 12/26). */}
      <div className="flex flex-wrap items-baseline gap-x-2 px-3 pb-1 pt-2" title={waiting.length && shared.canDecide ? t("note") : undefined}>
        <h2 className="text-[15px] font-semibold leading-6">{t("title")}</h2>
        {waiting.length ? <span className="text-[15px] leading-6 tabular-nums" style={{ color: A.sub }} data-testid="today-decisions-count">{waiting.length}</span> : null}
        {waiting.length ? <p className={shared.canDecide ? "sr-only" : "w-full text-xs"} style={{ color: A.sub }}>{shared.canDecide ? t("note") : t("readOnly")}</p> : null}
      </div>
      {waiting.length === 0 ? (
        <p className="py-6 text-center text-sm" style={{ color: A.sub }} data-testid="today-decisions-empty">{t("none")}</p>
      ) : (
        <ul className="fc-task-list" data-testid="today-decision-list">
          {/* A row that is settled, or filtered out, closes up and the rows
              below move into its place. */}
          <AnimatePresence initial={false}>
            {shown.map((entry, index) => (
              <motion.li
                key={entry.key}
                className="fc-task overflow-hidden"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1, transition: { duration: 0.22, delay: Math.min(Math.max(0, index - SHOWN), 10) * 0.02 } }}
                exit={{ height: 0, opacity: 0, transition: { duration: 0.24 } }}
                {...decisionRowProps(entry)}
              >
                <DecisionCard entry={entry} email={decisions.supplierEmail?.canSend ? decisions.supplierEmail : null} {...shared} />
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}
      {waiting.length > SHOWN ? (
        <button type="button" className="mx-1 mt-1 rounded-lg px-2 py-1.5 text-[13px] font-medium text-blue-600 transition-colors hover:bg-blue-50" aria-expanded={all} onClick={() => setAll((value) => !value)} data-testid="today-decisions-more">
          {all ? t("fewerDecisions") : t("moreDecisions", { n: waiting.length - SHOWN })}
        </button>
      ) : null}
      {setAside.length ? <SetAsideList entries={setAside} {...shared} /> : null}
    </Card>
  );
}

type Overview = { today: string; decisions?: TodayDecisions; attention?: AttentionFact[] };

// Today's decision cards inside an assistant answer (the decisions part of
// assistant v2, show_decisions): the items the answer named, read from Today
// itself (GET /api/home/overview), each with the same card and buttons as on
// Today. After a click the cards read Today again; an item no longer waiting
// says how it was settled. Without keys (the assistant's welcome) it is one
// line, "Waiting for your decision · 4", that opens the first `limit` items;
// nothing when none waits. The welcome's other lines (`lead`: what needs
// attention, handed over by onAttention) share one box with it.
export function TodayDecisionCards({ keys: named, more: namedMore = 0, limit = 3, lead = null, onAttention }: { keys?: string[]; more?: number; limit?: number; lead?: ReactNode; onAttention?: (facts: AttentionFact[]) => void }) {
  const t = useDecisionCopy();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [failed, setFailed] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const load = async () => {
    try {
      const read = await apiJson<Overview>("/api/home/overview");
      setOverview(read);
      setFailed(false);
      onAttention?.(read.attention || []);
    } catch {
      setFailed(true);
      onAttention?.([]);
    }
  };
  useEffect(() => { void load(); }, [(named || []).join("|")]);
  const today = overview?.today || "";
  const { day, dateText, tone, kindLabel } = useTodayRowFormat(today);
  const decisions = overview?.decisions;
  const waiting = new Map((decisions?.waiting || []).map((entry) => [entry.key, entry]));
  const aside = new Map((decisions?.setAside || []).map((entry) => [entry.key, entry]));
  const welcome = !named;
  const keys = named || [...waiting.keys()].slice(0, limit);
  const more = named ? namedMore : Math.max(0, waiting.size - keys.length);
  const shownRows = keys.map((key) => waiting.get(key)?.row || aside.get(key)?.row).filter((row): row is TodayRow => Boolean(row));
  const shownNumber = useDocumentNumbers(shownRows.filter((row) => row.label === row.recordId).map((row) => [row.entityType, row.recordId] as const));
  const labelOf = (row: TodayRow) => (row.label === row.recordId ? shownNumber(row.entityType, row.recordId) || row.label : row.label);
  const status = useAsideStatus([...aside.values()], day);
  const box = "divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200";
  if (welcome && (failed || !overview || !decisions?.available || !keys.length)) return lead ? <div className={box}>{lead}</div> : null;
  if (failed || (overview && !decisions?.available)) return <p className="text-xs" style={{ color: A.sub }} data-testid="ai-decisions-unavailable">{t("chatUnavailable")}</p>;
  if (!overview) return <p className="text-xs" style={{ color: A.sub }}>{t("chatLoading")}</p>;
  const shared: Shared = { canDecide: decisions?.canDecide === true, decideKinds: decisions?.canDecideKinds ?? null, today, day, dateText, tone, kindLabel, labelOf, onChanged: () => { void load(); } };
  const heading = welcome ? (
    <button type="button" className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2.5 text-left text-[13px] leading-snug hover:bg-slate-50" style={{ color: A.label }} aria-expanded={welcomeOpen} onClick={() => setWelcomeOpen((value) => !value)} data-testid="ai-welcome-decisions-toggle">
      <Sparkles size={15} className="shrink-0" style={{ color: "#2563eb" }} aria-hidden />
      <span className="flex-1">{t("welcomeTitle", { n: waiting.size })}</span>
      {welcomeOpen ? <ChevronDown size={14} style={{ color: A.gray1 }} aria-hidden /> : <ChevronRight size={14} style={{ color: A.gray1 }} aria-hidden />}
    </button>
  ) : null;
  const top = welcome ? <div className={box}>{lead}{heading}</div> : null;
  if (welcome && !welcomeOpen) return <div data-testid="ai-welcome-decisions">{top}</div>;
  return (
    <div className="space-y-2" data-testid={welcome ? "ai-welcome-decisions" : "ai-decisions"}>
      {top}
      <ul className="space-y-2">
        {keys.map((key) => {
          const entry = waiting.get(key);
          if (entry) return <li key={key} className="fc-task rounded-xl border border-slate-200 bg-white" {...decisionRowProps(entry)}><DecisionCard entry={entry} email={decisions?.supplierEmail?.canSend ? decisions.supplierEmail : null} {...shared} /></li>;
          const settled = aside.get(key);
          return (
            <li key={key} className="rounded-lg border px-3 py-2 text-xs" style={{ borderColor: A.gray4, color: A.sub }} data-testid="ai-decision-settled">
              {settled ? <><span className="font-medium" style={{ color: A.label }}>{kindLabel(settled.row)}</span> <Link to={settled.row.href} className={LINK}>{labelOf(settled.row)}</Link> · {status(settled)}</> : t("chatGone")}
            </li>
          );
        })}
      </ul>
      {more > 0 ? <Link to="/app/overview/risks" className={`text-xs ${LINK}`}>{t("chatMore", { n: more })}</Link> : null}
    </div>
  );
}

// What a decision's list item says of itself, for the tests and for links.
const decisionRowProps = (entry: WaitingEntry) => ({ "data-testid": "today-decision", "data-kind": entry.row.kind, "data-draft": entry.draft?.type || "", "data-key": entry.key });

// How long a settled row shows its tick before Today is read again and the
// row closes up.
const SETTLED_MS = 900;

function DecisionCard({ entry, email, canDecide: canDecideSome, decideKinds, today, day, dateText, tone, kindLabel, labelOf, onChanged }: Shared & { entry: WaitingEntry; email: SupplierEmail | null }) {
  const t = useDecisionCopy();
  const { row, draft } = entry;
  // This card's kind, by its own permission (design audit L11-09).
  const canDecide = canDecideSome && (!decideKinds || decideKinds.includes(row.kind));
  const [mode, setMode] = useState<null | "not_now" | "not_needed">(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  // Read again and still waiting: the row is a task again.
  useEffect(() => { setSettled(false); }, [entry]);

  const run = async (work: () => Promise<string | null | void>) => {
    setBusy(true);
    setMessage(null);
    try {
      const done = await work();
      if (done) setMessage(done);
      setOpen(false);
      setSettled(true);
      window.setTimeout(onChanged, SETTLED_MS);
    } catch (error) {
      if (error instanceof ApiError && error.code === "DECISION_ALREADY_MADE") { setMessage(t("stale")); onChanged(); }
      else if (error instanceof CardMessage) setMessage(t("failed", { message: error.message }));
      else setMessage(t("failed", { message: apiErrorText(error, t.language, RETRY_LATER, DECISION_CODES) }));
    } finally {
      setBusy(false);
    }
  };
  // One line until it is opened, by a click anywhere on it or by its arrow:
  // the short fact and the main button stay on the line; why, the message,
  // "Not now" and "Not needed" open below. The body stays mounted, so an
  // edited message survives closing it.
  const [open, setOpen] = useState(false);
  const view: View = {
    open,
    onOpen: () => setOpen(true),
    line: (short, primary) => (
      <div
        className="fc-task-line"
        data-open={open ? "" : undefined}
        data-settled={settled ? "" : undefined}
        onClick={(event) => {
          if (settled || (event.target as HTMLElement).closest("a,button,input,select,textarea,label") || window.getSelection()?.toString()) return;
          setOpen((value) => !value);
        }}
      >
        <span className="fc-task-dot" style={{ color: tone(row).color }} aria-hidden>
          {settled ? <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 24 }} className="fc-task-tick"><Check size={11} strokeWidth={3.5} /></motion.span> : null}
        </span>
        <div className="fc-task-text">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-medium" style={{ color: A.label }}>{kindLabel(row)}</span>
            <Link to={row.href} className={`text-[13px] ${LINK}`}>{labelOf(row)}</Link>
            {entry.returned ? <span className="text-xs font-medium text-amber-700">{t("returned")}</span> : null}
          </div>
          {settled && message ? <div className="text-xs leading-5 text-teal-700" role="status">{message}</div> : row.name || short ? <div className="truncate text-xs leading-5" style={{ color: A.sub }} title={row.name || undefined}>{row.name}{row.name && short ? " · " : ""}{short}</div> : null}
        </div>
        <span className="fc-task-due" style={{ color: row.overdueDays > 0 ? tone(row).color : A.sub }}>{settled ? null : dateText(row)}</span>
        <div className="fc-task-act">{open || settled ? null : primary}</div>
        <button type="button" className="fc-task-more" aria-expanded={open} aria-label={open ? t("hideDetails") : t("details")} onClick={() => setOpen((value) => !value)} data-testid="decision-details">
          <ChevronDown size={16} aria-hidden />
        </button>
      </div>
    ),
  };
  // "Not now" and "Not needed", at the end of the card's row of actions.
  const aside = canDecide ? (
    <>
      <button type="button" disabled={busy} className={BUTTON.secondary} aria-expanded={mode === "not_now"} onClick={() => setMode(mode === "not_now" ? null : "not_now")} data-testid="decision-not-now">{t("notNow")}</button>
      <button type="button" disabled={busy} className={BUTTON.secondary} aria-expanded={mode === "not_needed"} onClick={() => setMode(mode === "not_needed" ? null : "not_needed")} data-testid="decision-not-needed">{t("notNeeded")}</button>
    </>
  ) : null;

  return (
    <div className="@container">
      {draft?.type === "purchase_request" ? <ReorderBody draft={draft} row={row} day={day} busy={busy} canDecide={canDecide} aside={aside} {...view} />
        : draft?.type === "supplier_follow_up" ? <FollowUpBody draft={draft} row={row} day={day} busy={busy} canDecide={canDecide} aside={aside} email={email} {...view} onChased={(text) => run(async () => {
          try { await navigator.clipboard.writeText(text); } catch { throw new CardMessage(t("copyFailed")); }
          await decide(entry.key, { option: "chased" });
          return t("copied");
        })} onSend={(mail) => run(async () => {
          // The address the person confirmed on the second step is the one sent to.
          // A refusal says what to change, in the interface language (L5-12).
          const result = await apiJson<{ outbox?: boolean }>("/api/decision-items/send-follow-up", { method: "POST", body: JSON.stringify({ key: entry.key, to: mail.to, confirmedTo: mail.to, subject: mail.subject, body: mail.body, recipientNotOnRecord: mail.recipientNotOnRecord }) })
            .catch((error) => {
              const refusal = error instanceof ApiError ? followUpSendErrorText(error.code, error.details?.[0], t.language) : null;
              throw refusal ? new CardMessage(refusal) : error;
            });
          return result?.outbox ? t("sentOutbox") : t("sentEmail", { to: mail.to });
        })} />
          : draft?.type === "send_purchase_order" ? <SendOrderBody draft={draft} row={row} day={day} aside={aside} {...view} />
          : draft?.type === "invoice_exception" ? <InvoiceExceptionBody draft={draft} row={row} busy={busy} canDecide={canDecide} aside={aside} {...view} onContacted={(text) => run(async () => {
            try { await navigator.clipboard.writeText(text); } catch { throw new CardMessage(t("copyFailed")); }
            await decide(entry.key, { option: "chased" });
            return t("invoiceCopied");
          })} />
          : draft?.type === "purchase_orders_from_request" ? <ConversionBody draft={draft} row={row} busy={busy} canDecide={canDecide} aside={aside} {...view} onCreate={() => run(async () => {
            const result = await apiJson<any>(`/api/procurement/requests/${encodeURIComponent(draft.purchaseRequestId)}/generate-purchase-orders`, {
              method: "POST",
              body: JSON.stringify({ expectedVersion: draft.version, idempotencyKey: `today-decision:${entry.key}:v${draft.version}` }),
            });
            const orders: any[] = result?.createdPurchaseOrders || result?.result?.createdPurchaseOrders || [];
            const ids = orders.map((order) => String(order.id || "")).filter(Boolean);
            // The orders exist now; recording the decision is secondary, so a
            // failure there does not hide them.
            if (ids.length) await decide(entry.key, { option: "accepted", documentType: "purchase_order", documentIds: ids }).catch(() => null);
            return t("created", { numbers: orders.map((order) => order.orderNumber || order.number || order.id).join(", ") });
          })} />
            : <GenericBody aside={aside} {...view} />}
      <div className="fc-task-under">
      {/* Back after a follow-up: the supplier may have answered it since. */}
      {takesSupplierReply(entry) ? <div className="pb-2"><SupplierReplies orderId={row.recordId} entry="today" onRecorded={onChanged} /></div> : null}
      <Reveal open={open && mode === "not_now"}><NotNowForm today={today} busy={busy} onCancel={() => setMode(null)} onSave={(returnOn) => run(async () => { await decide(entry.key, { option: "not_now", returnOn }); setMode(null); })} /></Reveal>
      <Reveal open={open && mode === "not_needed"}><NotNeededForm busy={busy} onCancel={() => setMode(null)} onSave={(reasonCode, note) => run(async () => { await decide(entry.key, { option: "not_needed", reasonCode, note }); setMode(null); })} /></Reveal>
      {message && !settled ? <p className="pb-2.5 text-xs" style={{ color: A.sub }} role="status">{message}</p> : null}
      </div>
    </div>
  );
}

// Whether a card is open, a way to open it (a main button that needs the
// details, Review and send, opens them first), and its line: the fact that
// decides it and its main button. Open, the button moves to the actions below.
type View = { open: boolean; onOpen: () => void; line: (short: ReactNode, primary?: ReactNode) => ReactNode };
function Below({ open, children }: { open: boolean; children: ReactNode }) {
  return <Reveal open={open}><div className="fc-task-under pb-3">{children}</div></Reveal>;
}
function GenericBody({ aside, open, line }: View & { aside: ReactNode }) {
  return <>{line(null)}<Below open={open}><Actions aside={aside} /></Below></>;
}

function Prepared({ children }: { children: ReactNode }) {
  const t = useDecisionCopy();
  return <div className="mt-1 text-sm"><span className="mr-1.5 text-xs font-medium text-blue-700">{t("prepared")}</span>{children}</div>;
}
function Basis({ children }: { children: ReactNode }) {
  const t = useDecisionCopy();
  return <div className="mt-1 text-xs" style={{ color: A.sub }}><span className="mr-1.5 font-medium">{t("basis")}</span>{children}</div>;
}
// One row of actions: what the card prepared first, then "Not now" and
// "Not needed" on the right.
function Actions({ children, aside }: { children?: ReactNode; aside: ReactNode }) {
  if (!children && !aside) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {children}
      {aside ? <div className="flex gap-2 sm:ml-auto">{aside}</div> : null}
    </div>
  );
}

function ReorderBody({ draft, row, day, busy, canDecide, aside, open, line }: View & { draft: ReorderDraft; row: TodayRow; day: (value: string) => string; busy: boolean; canDecide: boolean; aside: ReactNode }) {
  const t = useDecisionCopy();
  const qty = (value: number | null) => (value === null ? "—" : `${formatQuantity(value)}${draft.unit ? ` ${unitLabel(draft.unit, t.language, value)}` : ""}`);
  const supplier = draft.supplier?.name || "";
  const prepared = draft.quantity === null
    ? (supplier ? t("reorderDraftNoQuantity", { supplier }) : t("reorderDraftNoSupplier", { qty: "—" }))
    : supplier ? t("reorderDraft", { qty: qty(draft.quantity), supplier }) : t("reorderDraftNoSupplier", { qty: qty(draft.quantity) });
  // The request form, prefilled as the reorder list prefills it
  // (shared/purchase-request-prefill.mjs); the person checks it and clicks Create.
  const params = new URLSearchParams({
    itemId: draft.itemId,
    origin: "reorder_list",
    reason: t("reorderReason", { position: qty(draft.position), reorderPoint: qty(draft.reorderPoint), date: draft.orderByDate ? day(draft.orderByDate) : "—" }),
  });
  if (draft.quantity !== null) params.set("quantity", String(draft.quantity));
  if (draft.supplier?.id) params.set("suppliers", draft.supplier.id);
  const primary = canDecide ? <Link to={`/app/procurement/requests?${params.toString()}`} aria-disabled={busy} className={BUTTON.primary} data-testid="decision-primary">{t("reviewRequest")}</Link> : null;
  return (
    <>
      {line(draft.quantity === null ? t("reorderShortNoQuantity") : t("reorderShort", { qty: qty(draft.quantity) }), primary)}
      <Below open={open}>
        <Prepared>{prepared}{draft.raisedToMinimum && draft.supplier?.minimumOrderQuantity ? <span className="text-xs" style={{ color: A.sub }}> {t("raisedToMinimum", { shortfall: qty(draft.shortfall), minimum: qty(draft.supplier.minimumOrderQuantity) })}</span> : null}</Prepared>
        <Basis>{t("reorderBasis", { position: qty(draft.position), reorderPoint: qty(draft.reorderPoint) })}{row.actionHref ? <> <Link to={row.actionHref} className={LINK}>↗</Link></> : null}</Basis>
        <Actions aside={aside}>{primary}</Actions>
      </Below>
    </>
  );
}

function FollowUpBody({ draft, row, day, busy, canDecide, aside, email, onChased, onSend, open, line, onOpen }: View & { draft: FollowUpDraft; row: TodayRow; day: (value: string) => string; busy: boolean; canDecide: boolean; aside: ReactNode; email: SupplierEmail | null; onChased: (text: string) => void; onSend: (mail: { to: string; subject: string; body: string; recipientNotOnRecord: boolean }) => void }) {
  const t = useDecisionCopy();
  const { language } = useI18n();
  const [mailLanguage, setMailLanguage] = useState<"en-US" | "zh-CN">(language === "zh-CN" ? "zh-CN" : "en-US");
  const generated = useMemo(() => followUpMessage(mailLanguage, {
    orderNumber: draft.orderNumber,
    contactName: draft.supplier.contactName,
    due: draft.dueDate ? day(draft.dueDate) : null,
    overdueDays: draft.overdueDays,
    lines: draft.lines.map((line) => ({
      sku: line.sku || "—",
      itemName: line.itemName || null,
      supplierSku: line.supplierSku || null,
      quantity: line.remaining === null ? "—" : `${formatQuantity(line.remaining)}${line.unit ? ` ${unitLabel(line.unit, mailLanguage, line.remaining)}` : ""}`,
      promised: line.promisedDate ? day(line.promisedDate) : null,
    })),
    moreLines: draft.moreLines,
  }), [draft, mailLanguage, day]);
  const [edited, setEdited] = useState<{ language: string; text: string } | null>(null);
  const text = edited && edited.language === mailLanguage ? edited.text : `${generated.subject}\n\n${generated.body}`;
  const [showMessage, setShowMessage] = useState(false);
  // Sending takes two confirmations (DD-9): the text, then the address.
  const [step, setStep] = useState<"text" | "address" | null>(null);
  const [to, setTo] = useState(draft.supplier.email || "");
  const [subjectLine, ...bodyLines] = text.split("\n");
  // An address other than the supplier's on record is sent only as confirmed
  // for this message (the server checks it, design audit L5-12).
  const mail = { to: to.trim(), subject: subjectLine.trim(), body: bodyLines.join("\n").trim(), recipientNotOnRecord: to.trim().toLowerCase() !== (draft.supplier.email || "").trim().toLowerCase() };
  const addressOk = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(mail.to);
  const who = [draft.supplier.contactName, draft.supplier.email ? `<${draft.supplier.email}>` : null].filter(Boolean).join(" ");
  const qty = (value: number | null, unit: string | null) => (value === null ? "—" : `${formatQuantity(value)}${unit ? ` ${unitLabel(unit, t.language, value)}` : ""}`);
  const first = draft.lines[0];
  const linesLeft = draft.lines.length + draft.moreLines;
  const short = linesLeft === 1 && first ? t("followUpShortOne", { sku: first.sku || "—", qty: qty(first.remaining, first.unit) }) : t("followUpShort", { n: linesLeft });
  // Review and send needs the message, so it opens the card first.
  const primary = !canDecide ? null : email
      ? <button type="button" disabled={busy} className={BUTTON.primary} onClick={() => { onOpen(); setShowMessage(true); setStep("text"); }} data-testid="decision-primary">{t("reviewAndSend")}</button>
      : <button type="button" disabled={busy} className={BUTTON.primary} onClick={() => onChased(text)} data-testid="decision-primary">{t("copyAndChased")}</button>;
  return (
    <>
      {line(short, primary)}
      <Below open={open}>
      <Prepared>{t("followUpDraft", { supplier: draft.supplier.name || row.name || "—" })}</Prepared>
      <Basis>
        {linesLeft === 1 && first
          ? t("followUpBasisOne", { sku: first.sku || "—", qty: qty(first.remaining, first.unit), date: draft.dueDate ? day(draft.dueDate) : "—" })
          : t("followUpBasis", { n: linesLeft, date: draft.dueDate ? day(draft.dueDate) : "—" })}
      </Basis>
      <div className="mt-1 text-xs" style={{ color: A.sub }}>{who ? t("followUpTo", { who }) : t("followUpNoEmail")}</div>
      <button type="button" className="mt-2 flex items-center gap-1 text-xs font-medium text-blue-600" aria-expanded={showMessage} onClick={() => setShowMessage((value) => !value)} data-testid="decision-follow-up-toggle">
        {showMessage ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        {showMessage ? t("hideMessage") : t("showMessage")}
      </button>
      <Reveal open={showMessage}>
          <div className="mt-2 flex items-center gap-2 text-xs" style={{ color: A.sub }}>
            <span>{t("followUpLanguage")}</span>
            {(["en-US", "zh-CN"] as const).map((code) => (
              <button key={code} type="button" aria-pressed={mailLanguage === code} onClick={() => setMailLanguage(code)} className={mailLanguage === code ? rowActionClass.primary : rowActionClass.neutral}>{code === "en-US" ? "English" : "中文"}</button>
            ))}
          </div>
          <textarea
            className="mt-2 w-full rounded-md border p-2 font-mono text-xs leading-5"
            style={{ borderColor: A.gray4 }}
            rows={Math.min(14, text.split("\n").length + 1)}
            value={text}
            onChange={(event) => setEdited({ language: mailLanguage, text: event.target.value })}
            data-testid="decision-follow-up-text"
          />
          <p className="mt-1 text-[11px]" style={{ color: A.sub }}>{email ? t("followUpSendNote") : t("followUpNotSent")}</p>
      </Reveal>
      {email && step === "text" ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-testid="decision-send-text">
          <span style={{ color: A.sub }}>{t("confirmText")}</span>
          <button type="button" className={BUTTON.primary} disabled={!mail.subject || !mail.body} onClick={() => setStep("address")} data-testid="decision-send-next">{t("nextRecipient")}</button>
          <button type="button" className={BUTTON.secondary} onClick={() => setStep(null)}>{t("cancel")}</button>
        </div>
      ) : null}
      {email && step === "address" ? (
        <div className="mt-2 space-y-2 rounded-md bg-slate-50 p-3 text-xs" data-testid="decision-send-address">
          <label className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{t("toLabel")}</span>
            <input type="email" className="min-w-64 flex-1 rounded border px-2 py-1" value={to} onChange={(event) => setTo(event.target.value)} data-testid="decision-send-to" />
          </label>
          {mail.to && mail.recipientNotOnRecord ? <p className="text-amber-700" data-testid="decision-send-not-on-record">{t("notOnRecord")}</p> : null}
          <p style={{ color: A.sub }}>{t("replyToYou")}{email.outbox ? " " + t("outboxNote") : ""}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BUTTON.primary} disabled={busy || !addressOk} onClick={() => onSend(mail)} data-testid="decision-send-confirm">{t("sendTo", { to: mail.to || "—" })}</button>
            <button type="button" className={BUTTON.secondary} onClick={() => setStep("text")}>{t("back")}</button>
          </div>
        </div>
      ) : null}
      <Actions aside={aside}>
        {canDecide ? (
          <>
            {email ? <button type="button" disabled={busy || step !== null} className={BUTTON.primary} onClick={() => { setShowMessage(true); setStep("text"); }} data-testid="decision-primary">{t("reviewAndSend")}</button> : null}
            <button type="button" disabled={busy} className={email ? BUTTON.secondary : BUTTON.primary} onClick={() => onChased(text)} data-testid={email ? "decision-copy" : "decision-primary"}>{t("copyAndChased")}</button>
            <Link to={row.href} className={BUTTON.secondary}>{t("recordNewDate")}</Link>
          </>
        ) : null}
      </Actions>
      </Below>
    </>
  );
}

// A held supplier invoice: on the line, its first difference and the step's
// button; under Details, each difference with its likely cause, the message
// to the supplier (once copied, the row is set aside for 3 workdays), and the invoice.
// The order was approved but never sent, so the supplier does not have it:
// the card opens the order to send it (print or save the PO, then mark it
// issued there). Opening a page decides nothing, so anyone who sees the card
// gets the button, as with "Open the request".
function SendOrderBody({ draft, row, day, aside, open, line }: View & { draft: SendOrderDraft; row: TodayRow; day: (value: string) => string; aside: ReactNode }) {
  const t = useDecisionCopy();
  const primary = <Link to={`/app/procurement/orders/${encodeURIComponent(draft.purchaseOrderId)}`} className={BUTTON.primary} data-testid="decision-primary">{t("openOrder")}</Link>;
  return (
    <>
      {line(t("sendOrderShort"), primary)}
      <Below open={open}>
        <Prepared>{t("sendOrderDraft", { supplier: draft.supplier.name || row.name || "—" })}</Prepared>
        <Basis>{t("sendOrderBasis", { date: draft.dueDate ? day(draft.dueDate) : "—" })}</Basis>
        <Actions aside={aside}>{primary}</Actions>
      </Below>
    </>
  );
}

function InvoiceExceptionBody({ draft, row, busy, canDecide, aside, onContacted, open, line }: View & { draft: InvoiceExceptionDraft; row: TodayRow; busy: boolean; canDecide: boolean; aside: ReactNode; onContacted: (text: string) => void }) {
  const t = useDecisionCopy();
  const { language, locale } = useI18n();
  const [mailLanguage, setMailLanguage] = useState<"en-US" | "zh-CN">(language === "zh-CN" ? "zh-CN" : "en-US");
  const [showMessage, setShowMessage] = useState(false);
  const [edited, setEdited] = useState<{ language: string; text: string } | null>(null);
  const money = (value: number | null | undefined) => (value === null || value === undefined ? "—" : formatLocaleAmount(value, draft.currency, locale, { maximumFractionDigits: 4 }));
  const qty = (value: number | null | undefined, unit: string | null, lang: string = t.language) => (value === null || value === undefined ? "—" : `${formatQuantity(value)}${unit ? ` ${unitLabel(unit, lang, value)}` : ""}`);
  const generated = useMemo(() => invoiceCorrectionMessage(mailLanguage, {
    invoiceNumber: draft.invoiceNumber,
    orderNumber: draft.orderNumber,
    contactName: draft.supplier.contactName,
    differences: draft.differences.map((entry) => ({
      kind: entry.kind,
      sku: entry.sku || "—",
      expected: entry.kind === "quantity" ? qty(entry.expected, entry.unit, mailLanguage) : money(entry.expected),
      actual: entry.kind === "quantity" ? qty(entry.invoiced ?? entry.actual, entry.unit, mailLanguage) : money(entry.actual),
      received: qty(entry.received, entry.unit, mailLanguage),
      previouslyInvoiced: entry.previouslyInvoiced ? qty(entry.previouslyInvoiced, entry.unit, mailLanguage) : null,
    })),
    moreDifferences: draft.moreDifferences,
  }), [draft, mailLanguage, locale]);
  const text = edited && edited.language === mailLanguage ? edited.text : `${generated.subject}\n\n${generated.body}`;
  // The first difference, in figures, for the card's one line.
  const first = draft.differences[0];
  const shortOf = (entry: InvoiceDifference) => entry.kind === "price"
    ? (entry.actual === null ? t("invoiceShortPriceHidden", { sku: entry.sku || "—" }) : t("invoiceShortPrice", { sku: entry.sku || "—", invoice: money(entry.actual), order: money(entry.expected), percent: entry.percent === null || entry.percent === undefined ? "" : ` (${entry.percent > 0 ? "+" : ""}${entry.percent}%)` }))
    : entry.kind === "quantity"
      ? t("invoiceShortQuantity", { sku: entry.sku || "—", invoiced: qty(entry.invoiced, entry.unit), received: qty(entry.received, entry.unit) })
      : t("invoiceShortAmount", { sku: entry.sku || "—", variance: money(entry.variance) });
  const extra = draft.differences.length - 1 + draft.moreDifferences;
  const short = first ? `${shortOf(first)}${extra > 0 ? t("invoiceShortMore", { n: extra }) : ""}` : "";
  const causeOf = (entry: InvoiceDifference) => {
    switch (entry.cause) {
      case "price_changed": return t("cause_price_changed", { order: entry.evidenceOrder || "—", price: money(entry.actual) });
      case "invoice_price": return t("cause_invoice_price");
      case "over_ordered": return t("cause_over_ordered", { ordered: qty(entry.ordered, entry.unit) });
      case "already_invoiced": return t("cause_already_invoiced", { previous: qty(entry.previouslyInvoiced, entry.unit) });
      case "not_yet_received": return t("cause_not_yet_received", { missing: qty(entry.missing, entry.unit) });
      case "order_closed": return t("cause_order_closed", { missing: qty(entry.missing, entry.unit) });
      case "line_amount": return t("cause_line_amount");
      default: return t("cause_hidden");
    }
  };
  const invoiceLeads = draft.step === "review_price" || (draft.step === "wait_receipt" && !draft.orderId);
  const openInvoice = <Link to={row.href} className={invoiceLeads ? BUTTON.primary : BUTTON.secondary} data-testid={invoiceLeads ? "decision-primary" : undefined}>{t("openInvoice")}</Link>;
  const openOrder = draft.orderId ? <Link to={`/app/procurement/orders/${encodeURIComponent(draft.orderId)}`} className={draft.step === "wait_receipt" ? BUTTON.primary : BUTTON.secondary} data-testid={draft.step === "wait_receipt" ? "decision-primary" : undefined}>{t("checkReceipt")}</Link> : null;
  const contact = <button type="button" disabled={busy} className={draft.step === "ask_supplier" ? BUTTON.primary : BUTTON.secondary} onClick={() => onContacted(text)} data-testid={draft.step === "ask_supplier" ? "decision-primary" : "decision-copy"}>{t("copyAndContacted")}</button>;
  const primary = !canDecide ? null : draft.step === "review_price" ? openInvoice : draft.step === "wait_receipt" ? openOrder || openInvoice : contact;
  // Asking the supplier is one way to settle a difference; accepting or
  // rejecting it is the other, on the invoice, which the line's own number
  // opens (design audit L7-13).
  return (
    <>
      {line(short, primary)}
      <Below open={open}>
        <Prepared>{t(`invoiceStep_${draft.step}` as DecisionCopyKey)}</Prepared>
        <ul className="mt-1 space-y-1 text-xs" data-testid="decision-invoice-differences">
          {draft.differences.map((entry) => (
            <li key={entry.exceptionId} data-cause={entry.cause || ""}>
              <span style={{ color: A.label }}>{shortOf(entry)}</span>
              <span style={{ color: A.sub }}> · {causeOf(entry)}</span>
            </li>
          ))}
          {draft.moreDifferences ? <li style={{ color: A.sub }}>{t("invoiceShortMore", { n: draft.moreDifferences })}</li> : null}
        </ul>
        <div className="mt-1 text-xs" style={{ color: A.sub }}>{draft.orderNumber ? t("invoiceForOrder", { invoice: draft.invoiceNumber, order: draft.orderNumber }) : draft.invoiceNumber}</div>
        <button type="button" className="mt-2 flex items-center gap-1 text-xs font-medium text-blue-600" aria-expanded={showMessage} onClick={() => setShowMessage((value) => !value)} data-testid="decision-invoice-message-toggle">
          {showMessage ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          {showMessage ? t("hideMessage") : t("showInvoiceMessage")}
        </button>
        <Reveal open={showMessage}>
            <div className="mt-2 flex items-center gap-2 text-xs" style={{ color: A.sub }}>
              <span>{t("followUpLanguage")}</span>
              {(["en-US", "zh-CN"] as const).map((code) => (
                <button key={code} type="button" aria-pressed={mailLanguage === code} onClick={() => setMailLanguage(code)} className={mailLanguage === code ? rowActionClass.primary : rowActionClass.neutral}>{code === "en-US" ? "English" : "中文"}</button>
              ))}
            </div>
            <textarea className="mt-2 w-full rounded-md border p-2 font-mono text-xs leading-5" style={{ borderColor: A.gray4 }} rows={Math.min(14, text.split("\n").length + 1)} value={text} onChange={(event) => setEdited({ language: mailLanguage, text: event.target.value })} data-testid="decision-invoice-message" />
            <p className="mt-1 text-[11px]" style={{ color: A.sub }}>{t("followUpNotSent")}</p>
        </Reveal>
        <Actions aside={aside}>
          {!canDecide ? openInvoice
            : draft.step === "ask_supplier" ? <>{contact}{openInvoice}</>
              : draft.step === "review_price" ? <>{openInvoice}{contact}</>
                : openOrder ? <>{openOrder}{contact}{openInvoice}</> : <>{openInvoice}{contact}</>}
        </Actions>
      </Below>
    </>
  );
}

// What Create would make, read when the card opens and again each time it
// reopens, so the status and lines are the server's at that moment.
function useOrderPreview(requestId: string, version: number, enabled: boolean, language: string): PreviewState {
  const [preview, setPreview] = useState<PreviewState>({ state: "idle" });
  useEffect(() => {
    if (!enabled) { setPreview((current) => (current.state === "idle" ? current : { state: "idle" })); return; }
    let live = true;
    setPreview({ state: "loading" });
    apiJson<OrderPreview>(`/api/procurement/requests/${encodeURIComponent(requestId)}/purchase-order-preview`)
      .then((value) => { if (live) setPreview({ state: "loaded", value }); })
      .catch((error) => { if (live) setPreview({ state: "error", message: apiErrorText(error, language, RETRY_LATER) }); });
    return () => { live = false; };
  }, [requestId, version, enabled, language]);
  return preview;
}

function ConversionBody({ draft, row, busy, canDecide, aside, onCreate, open, line, onOpen }: View & { draft: ConversionDraft; row: TodayRow; busy: boolean; canDecide: boolean; aside: ReactNode; onCreate: () => void }) {
  const t = useDecisionCopy();
  const fields = (codes: string[]) => codes.map((code) => t(`field_${code}` as DecisionCopyKey)).join(t.language === "zh-CN" ? "、" : ", ");
  const ready = canDecide && draft.missing.length === 0 && draft.orders.length > 0;
  // A second, inline click, as the assistant's record card asks before it
  // turns a request into orders (design audit 2026-11-15, L5-13: here one
  // click made them).
  const [confirming, setConfirming] = useState(false);
  // Before that click the card says what will be created: approved orders
  // (approving the request approved them, owner decision D3) or drafts when
  // the workspace turns that off, with each line's item, quantity and
  // supplier, and what would refuse them (design audit L11-05).
  const preview = useOrderPreview(draft.purchaseRequestId, draft.version, open && canDecide, t.language);
  const plan = preview.state === "loaded" ? preview.value : null;
  const approved = plan?.purchaseOrderStatus === "approved";
  const checked = Boolean(plan && plan.issues.length === 0 && plan.orders.length > 0);
  const qty = (value: string | null, unit: string | null) => (value === null ? "—" : `${formatQuantity(Number(value))}${unit ? ` ${unitLabel(unit, t.language, Number(value))}` : ""}`);
  const createButton = <button type="button" disabled={busy} className={BUTTON.primary} onClick={() => { onOpen(); setConfirming(true); }} data-testid="decision-create-orders">{t("createOrders")}</button>;
  const create = !ready ? null : confirming && open
    ? (
      <span className="inline-flex flex-wrap items-center gap-2" data-testid="decision-confirm-orders">
        <span className="text-xs" style={{ color: A.sub }}>{plan ? t.count(approved ? "confirmCreateApproved" : "confirmCreateDraft", plan.orders.length) : t("previewLoading")}</span>
        <button type="button" disabled={busy || !checked} className={BUTTON.primary} onClick={onCreate} data-testid="decision-primary">{busy ? t("creating") : t("confirmCreate")}</button>
        <button type="button" disabled={busy} className={BUTTON.secondary} onClick={() => setConfirming(false)}>{t("cancel")}</button>
      </span>
    )
    : createButton;
  const openRequest = <Link to={row.href} className={BUTTON.secondary}>{t("openRequest")}</Link>;
  return (
    <>
      {line(t.count("convertDraft", draft.orders.length), ready ? createButton : openRequest)}
      <Below open={open}>
        <Prepared>{plan ? t.count(approved ? "willCreateApproved" : "willCreateDraft", plan.orders.length) : t.count("convertDraft", draft.orders.length)}</Prepared>
        {plan ? (
          <>
            <p className="mt-1 text-xs" style={{ color: A.sub }} data-testid="decision-order-status">{t(approved ? "approvedWithRequest" : "draftForApproval")}</p>
            <ul className="mt-1 space-y-1 text-xs" style={{ color: A.sub }} data-testid="decision-order-preview">
              {plan.orders.map((order) => (
                <li key={`${order.supplierId}:${order.currency}:${order.warehouseId}`}>
                  <span className="font-medium" style={{ color: A.label }}>{t("previewOrder", { supplier: order.supplierName || order.supplierId, currency: order.currency })}</span>
                  <ul className="list-disc pl-5">
                    {(order.lines || []).map((line, index) => <li key={index} data-testid="decision-order-line">{t("previewLine", { item: line.itemName || line.sku || "—", qty: qty(line.quantity, line.unit) })}</li>)}
                  </ul>
                </li>
              ))}
            </ul>
            {plan.issues.map((issue) => <p key={issue.code} className="mt-1 text-xs text-amber-700" data-testid="decision-order-issue">{t(ISSUE_COPY[issue.code] || "issueOther")}</p>)}
          </>
        ) : (
          <ul className="mt-1 list-disc pl-5 text-xs" style={{ color: A.sub }}>
            {draft.orders.map((order) => <li key={`${order.supplierId}:${order.currency}:${order.warehouseId}`}>{t.count("convertOrder", order.lines, { supplier: order.supplierName, currency: order.currency })}</li>)}
          </ul>
        )}
        {preview.state === "loading" ? <p className="mt-1 text-xs" style={{ color: A.sub }} role="status">{t("previewLoading")}</p> : null}
        {preview.state === "error" ? <p className="mt-1 text-xs text-amber-700" data-testid="decision-order-preview-failed">{t("previewFailed", { message: preview.message })}</p> : null}
        {draft.missing.map((line) => <p key={line.line} className="mt-1 text-xs text-amber-700">{t("convertMissing", { line: line.line, sku: line.sku || "—", fields: fields(line.fields) })}</p>)}
        <Actions aside={aside}>
          {create}
          {openRequest}
        </Actions>
      </Below>
    </>
  );
}

function NotNowForm({ today, busy, onSave, onCancel }: { today: string; busy: boolean; onSave: (day: string) => void; onCancel: () => void }) {
  const t = useDecisionCopy();
  const [picked, setPicked] = useState("");
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-slate-50 p-2 text-xs" data-testid="decision-not-now-form">
      <button type="button" disabled={busy} className={BUTTON.secondary} onClick={() => onSave(addDays(today, 1))}>{t("tomorrow")}</button>
      <button type="button" disabled={busy} className={BUTTON.secondary} onClick={() => onSave(nextMonday(today))}>{t("nextMonday")}</button>
      <label className="flex items-center gap-1">
        <span>{t("pickDay")}</span>
        <input type="date" className="rounded border px-1 py-0.5" min={addDays(today, 1)} max={addDays(today, 90)} value={picked} onChange={(event) => setPicked(event.target.value)} />
      </label>
      <button type="button" disabled={busy || !picked} className={BUTTON.primary} onClick={() => onSave(picked)}>{t("save")}</button>
      <button type="button" className={BUTTON.secondary} onClick={onCancel}>{t("cancel")}</button>
    </div>
  );
}

function NotNeededForm({ busy, onSave, onCancel }: { busy: boolean; onSave: (reason: string, note: string) => void; onCancel: () => void }) {
  const t = useDecisionCopy();
  const [reason, setReason] = useState<string>("seasonal");
  const [note, setNote] = useState("");
  const ready = reason !== "other" || note.trim().length >= 3;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-slate-50 p-2 text-xs" data-testid="decision-not-needed-form">
      <label className="flex items-center gap-1">
        <span>{t("reason")}</span>
        <select className="rounded border px-1 py-0.5" value={reason} onChange={(event) => setReason(event.target.value)}>
          {REASONS.map((code) => <option key={code} value={code}>{t(`reason_${code}` as DecisionCopyKey)}</option>)}
        </select>
      </label>
      <input className="min-w-48 flex-1 rounded border px-2 py-0.5" maxLength={200} placeholder={t("notePlaceholder")} value={note} onChange={(event) => setNote(event.target.value)} />
      <button type="button" disabled={busy || !ready} className={BUTTON.primary} onClick={() => onSave(reason, note.trim())}>{t("save")}</button>
      <button type="button" className={BUTTON.secondary} onClick={onCancel}>{t("cancel")}</button>
    </div>
  );
}

// How a set-aside item was settled, in words: "Not now, until Nov 13, 2026",
// "Emailed on Nov 12, 2026", "Created PO-202611-0003".
function useAsideStatus(entries: SetAsideEntry[], day: (value: string) => string) {
  const t = useDecisionCopy();
  const numberOf = useDocumentNumbers(entries.flatMap((entry) => entry.documentIds.map((id) => [entry.documentType, id] as const)));
  const documents = (entry: SetAsideEntry) => entry.documentNumber || entry.documentIds.map((id) => numberOf(entry.documentType, id) || id).join(", ") || "—";
  return (entry: SetAsideEntry) => {
    switch (entry.decision) {
      case "not_now": return t("aside_not_now", { date: entry.returnOn ? day(entry.returnOn) : "—" });
      case "not_needed": return t("aside_not_needed", { reason: entry.reasonCode ? t(`reason_${entry.reasonCode}` as DecisionCopyKey) : "—" }) + (entry.note ? ` (${entry.note})` : "");
      case "chased": return t(entry.row.kind === "bill_exception" ? "aside_contacted" : entry.note === "email" ? "aside_emailed" : "aside_chased", { date: entry.decidedOn ? day(entry.decidedOn) : "—" });
      case "accepted": return t("aside_accepted", { document: documents(entry) });
      default: return t("aside_covered", { document: documents(entry) });
    }
  };
}

function SetAsideList({ entries, canDecide, day, kindLabel, labelOf, onChanged }: Shared & { entries: SetAsideEntry[] }) {
  const t = useDecisionCopy();
  const [open, setOpen] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const status = useAsideStatus(entries, day);
  const reopen = async (key: string) => {
    setBusyKey(key);
    setMessage(null);
    try {
      await apiJson("/api/decision-items/reopen", { method: "POST", body: JSON.stringify({ key }) });
      onChanged();
    } catch (error) {
      setMessage(t("failed", { message: apiErrorText(error, t.language, RETRY_LATER) }));
    } finally {
      setBusyKey(null);
    }
  };
  return (
    <div className="mt-4 border-t pt-3" data-testid="today-set-aside">
      <button type="button" className="flex items-center gap-1 text-xs font-medium" style={{ color: A.gray1 }} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        {t("setAsideTitle", { n: entries.length })}
      </button>
      {open ? (
        <>
          <p className="mt-1 text-[11px]" style={{ color: A.sub }}>{t("setAsideNote")}</p>
          <ul className="mt-2 divide-y" data-testid="today-set-aside-list">
            {entries.map((entry) => (
              <li key={entry.key} className="flex flex-wrap items-center gap-2 py-2 text-xs" data-testid="today-set-aside-item" data-decision={entry.decision}>
                <span className="font-medium">{kindLabel(entry.row)}</span>
                <Link to={entry.row.href} className={LINK}>{labelOf(entry.row)}</Link>
                <span style={{ color: A.sub }}>{status(entry)}</span>
                {entry.decidedBy ? <span style={{ color: A.gray2 }}>{t("by", { name: entry.decidedBy.name, date: entry.decidedOn ? day(entry.decidedOn) : "" })}</span> : null}
                {canDecide ? <button type="button" disabled={busyKey === entry.key} className={`${BUTTON.secondary} ml-auto`} onClick={() => reopen(entry.key)}>{t("reopen")}</button> : null}
                {/* A chased order: the supplier's answer is pasted here. */}
                {takesSupplierReply(entry) ? <SupplierReplies orderId={entry.row.recordId} entry="today" onRecorded={onChanged} /> : null}
              </li>
            ))}
          </ul>
          {message ? <p className="mt-1 text-xs" style={{ color: A.sub }} role="status">{message}</p> : null}
        </>
      ) : null}
    </div>
  );
}
