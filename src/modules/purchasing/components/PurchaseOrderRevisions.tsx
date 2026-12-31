import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ApiError, apiJson } from "../../../lib/api-client";
import { formatCurrencyAmount } from "../../../lib/format";
import { usePermissionSet } from "../../../lib/usePermissionSet";
import { useI18n } from "../../../i18n/I18n";
import { unitLabel } from "../../../i18n/unitLabels";
import { A, Card, FoldCard, SectionHeader } from "../../../components/ui";
import { useConfirm } from "../../../components/ui/ConfirmDialog";
import { StatusChip, listButtonClass } from "../../../components/ui/listLayout";
import { procurementErrorCode, procurementErrorText } from "../../procurement/procurementErrors";
import { WaitingForApproval } from "../../../components/approval/WaitingForApproval";
import { changeSentences, type ChangeWords, type OrderRevision } from "../orderChangeForm";

// The changes made to an order after its approval: the one waiting for a
// decision (above the order, with who may decide it), and those that took
// effect or were turned down (a section of the page). The server says who may
// approve; it checks again on every action.

export type OrderWithRevisions = { id: string; version: number; status: string; currency: string | null; revisions: OrderRevision[]; canApproveRevision?: boolean; canWithdrawRevision?: boolean };

const COPY: Record<string, [string, string]> = {
  waiting: ["Change waiting for approval", "变更待审批"],
  stays: ["The order stays as it is until this is approved. Receiving goes on.", "批准前订单保持不变，仓库照常收货。"],
  asked: ["Asked by {who} on {day}: {reason}", "{who} 于 {day} 提出：{reason}"], askedNoName: ["Asked on {day}: {reason}", "{day} 提出：{reason}"],
  total: ["Order total {from} → {to}", "订单总额 {from} → {to}"],
  approve: ["Approve change", "批准变更"], reject: ["Reject change", "驳回变更"], withdraw: ["Withdraw change", "撤回变更"],
  approved: ["Approved the change to {po}", "已批准 {po} 的变更"], rejected: ["Rejected the change to {po}", "已驳回 {po} 的变更"], withdrawn: ["Withdrew the change to {po}", "已撤回 {po} 的变更"],
  rejectTitle: ["Reject this change?", "驳回该变更？"], rejectBody: ["The order stays as it is.", "订单保持不变。"], rejectReason: ["Why is it rejected?", "驳回原因"],
  withdrawTitle: ["Withdraw this change?", "撤回该变更？"], goBack: ["Go back", "返回"],
  sent: ["Mark Rev {n} as sent", "标记第 {n} 版已发送"], sentTitle: ["Mark Rev {n} as sent?", "将第 {n} 版标记为已发送？"],
  sentBody: ["FlowChain sends nothing itself. Print or save the PO document, send it to the supplier, then confirm here.", "FlowChain 不会自动发送。请先打印或另存采购订单文件并发给供应商，再在此确认。"],
  sentDone: ["Marked Rev {n} of {po} as sent", "已将 {po} 第 {n} 版标记为已发送"],
  history: ["Order revisions", "订单修订"], rev: ["Rev {n}", "第 {n} 版"],
  statusRejected: ["Rejected", "已驳回"], statusWithdrawn: ["Withdrawn", "已撤回"], statusSent: ["Sent to the supplier", "已发给供应商"], statusUnsent: ["Not sent yet", "尚未发送"],
  approvedBy: ["approved by {who}", "{who} 批准"], rejectedBy: ["rejected by {who}: {note}", "{who} 驳回：{note}"],
  failed: ["The change could not be saved", "操作失败"],
  changed: ["This purchase order was changed elsewhere, so nothing was done. It has been reloaded; check it and try again.", "该采购订单已在别处被更改，本次操作未执行。页面已重新加载，请核对后重试。"],
};
const STALE_CODES = new Set(["SYNC_VERSION_CONFLICT", "PURCHASE_ORDER_WORKFLOW_CONFLICT", "PURCHASE_ORDER_REVISION_DECIDED", "PURCHASE_ORDER_REVISION_ALREADY_SENT"]);

function useCopy() {
  const { language } = useI18n();
  return (key: string, values: Record<string, string> = {}) => Object.entries(values).reduce((text, [name, value]) => text.split(`{${name}}`).join(value), COPY[key][language === "en-US" ? 0 : 1]);
}

/** The order with its changes; null while there are none to show. Read again when the order's version moves. */
export function useOrderRevisions(poId: string, version: number | undefined, hasRevisions: boolean) {
  const [order, setOrder] = useState<OrderWithRevisions | null>(null);
  useEffect(() => {
    if (!poId || !hasRevisions) { setOrder(null); return; }
    let alive = true;
    apiJson<OrderWithRevisions>(`/api/procurement/orders/${encodeURIComponent(poId)}`).then((row) => { if (alive) setOrder(row); }).catch(() => { if (alive) setOrder(null); });
    return () => { alive = false; };
  }, [poId, version, hasRevisions]);
  return order;
}

export function useChangeWords(currency: string | null): ChangeWords {
  const { language, locale, formatNumber } = useI18n();
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
    return {
      english: language === "en-US",
      quantity: (value, unit) => `${formatNumber(Number(value))}${unit ? ` ${unitLabel(unit, language, Number(value))}` : ""}`,
      money: (value) => formatCurrencyAmount(value, currency || undefined),
      day: (value) => format.format(new Date(`${value.slice(0, 10)}T12:00:00Z`)),
    };
  }, [language, locale, formatNumber, currency]);
}

// One command on the order's changes, with the page's messages.
function useRevisionCommand(order: { id: string; version?: number }, onChanged: () => void) {
  const { language } = useI18n();
  const tr = useCopy();
  const [busy, setBusy] = useState(false);
  const run = async (path: string, reason: string, done: string) => {
    setBusy(true);
    try {
      await apiJson(`/api/procurement/orders/${encodeURIComponent(order.id)}/${path}`, { method: "POST", body: JSON.stringify({ expectedVersion: order.version, reason }) });
      toast.success(done);
      onChanged();
    } catch (error) {
      if (error instanceof ApiError && STALE_CODES.has(error.code || "")) {
        toast.error(tr("changed"));
        onChanged();
      } else {
        toast.error(tr("failed"), { description: <span title={procurementErrorCode(error)}>{procurementErrorText(error, language, ["Try again in a moment.", "请稍后重试。"])}</span> });
      }
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

function ChangeList({ revision, words, testId }: { revision: OrderRevision; words: ChangeWords; testId: string }) {
  return (
    <ul className="space-y-0.5 text-[13px] leading-5" data-testid={testId}>
      {changeSentences(revision.changes, words).map((change) => <li key={change.key}><span className="font-medium">{change.item}</span>{words.english ? ": " : "："}{change.text}</li>)}
    </ul>
  );
}

/** The change waiting for a decision, above the order it would change. */
export function PurchaseOrderWaitingChange({ order, number, onChanged }: { order: OrderWithRevisions | null; number: string; onChanged: () => void }) {
  const { locale, timezone } = useI18n();
  const tr = useCopy();
  const words = useChangeWords(order?.currency || null);
  const confirmDialog = useConfirm();
  const { busy, run } = useRevisionCommand({ id: order?.id || "", version: order?.version }, onChanged);
  const revision = order?.revisions.find((entry) => entry.status === "pending");
  if (!order || !revision) return null;
  const day = new Intl.DateTimeFormat(locale, { timeZone: timezone, year: "numeric", month: "short", day: "numeric" }).format(new Date(revision.requestedAt));
  const path = (decision: string) => `revisions/${encodeURIComponent(revision.id)}/${decision}`;
  const reject = async () => {
    const reason = await confirmDialog.prompt({ title: tr("rejectTitle"), description: tr("rejectBody"), field: { label: tr("rejectReason") }, confirmLabel: tr("reject"), cancelLabel: tr("goBack"), tone: "danger" });
    if (reason) await run(path("reject"), reason, tr("rejected", { po: number }));
  };
  const withdraw = async () => {
    if (await confirmDialog.confirm({ title: tr("withdrawTitle"), description: tr("rejectBody"), confirmLabel: tr("withdraw"), cancelLabel: tr("goBack") })) await run(path("withdraw"), "", tr("withdrawn", { po: number }));
  };
  return (
    <section data-testid="po-waiting-change">
      <SectionHeader title={tr("waiting")} />
      <Card className="p-4">
        <ChangeList revision={revision} words={words} testId="po-waiting-change-list" />
        {revision.amountBefore && revision.amountAfter && revision.amountBefore !== revision.amountAfter && <p className="mt-1 text-[13px] font-semibold tabular-nums" data-testid="po-waiting-change-total">{tr("total", { from: words.money(revision.amountBefore), to: words.money(revision.amountAfter) })}</p>}
        <p className="mt-2 text-xs" style={{ color: A.sub }}>{tr(revision.requestedByName ? "asked" : "askedNoName", { who: revision.requestedByName || "", day, reason: revision.reason })}</p>
        <p className="text-xs" style={{ color: A.sub }}>{tr("stays")}</p>
        {!order.canApproveRevision && <WaitingForApproval type="purchase_order_change" id={order.id} refreshKey={order.version} />}
        {(order.canApproveRevision || order.canWithdrawRevision) && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {order.canApproveRevision && <>
              <button type="button" disabled={busy} onClick={() => void run(path("approve"), "", tr("approved", { po: number }))} data-testid="po-change-approve" className={listButtonClass.primary}>{tr("approve")}</button>
              <button type="button" disabled={busy} onClick={() => void reject()} data-testid="po-change-reject" className={listButtonClass.danger}>{tr("reject")}</button>
            </>}
            {order.canWithdrawRevision && <button type="button" disabled={busy} onClick={() => void withdraw()} data-testid="po-change-withdraw" className={listButtonClass.outline}>{tr("withdraw")}</button>}
          </div>
        )}
      </Card>
      {confirmDialog.element}
    </section>
  );
}

/** "Mark Rev 2 as sent", once the buyer sent the supplier the changed order. */
export function PurchaseOrderRevisionSent({ poId, number, version, revisionNumber, onChanged }: { poId: string; number: string; version?: number; revisionNumber: number; onChanged: () => void }) {
  const tr = useCopy();
  const permissions = usePermissionSet();
  const confirmDialog = useConfirm();
  const { busy, run } = useRevisionCommand({ id: poId, version }, onChanged);
  if (!permissions?.has("procurement.purchase_order.revise")) return null;
  const n = String(revisionNumber);
  const mark = async () => {
    if (await confirmDialog.confirm({ title: tr("sentTitle", { n }), description: tr("sentBody"), confirmLabel: tr("sent", { n }), cancelLabel: tr("goBack") })) await run("revisions-sent", "", tr("sentDone", { n, po: number }));
  };
  return <>
    <button type="button" disabled={busy} onClick={() => void mark()} data-testid="po-revision-sent" className={listButtonClass.secondary}>{tr("sent", { n })}</button>
    {confirmDialog.element}
  </>;
}

/** The changes that took effect or were turned down, newest first. */
export function PurchaseOrderRevisionHistory({ order }: { order: OrderWithRevisions | null }) {
  const { locale, timezone } = useI18n();
  const tr = useCopy();
  const words = useChangeWords(order?.currency || null);
  const past = (order?.revisions || []).filter((revision) => revision.status !== "pending").sort((a, b) => (b.decidedAt || b.effectiveAt || b.requestedAt).localeCompare(a.decidedAt || a.effectiveAt || a.requestedAt));
  if (!order || !past.length) return null;
  const format = new Intl.DateTimeFormat(locale, { timeZone: timezone, year: "numeric", month: "short", day: "numeric" });
  const day = (value: string) => format.format(new Date(value));
  const by = (revision: OrderRevision) => !revision.decidedByName || revision.status === "withdrawn" ? "" : revision.status === "rejected" ? tr("rejectedBy", { who: revision.decidedByName, note: revision.decisionNote || "—" }) : tr("approvedBy", { who: revision.decidedByName });
  const dayOf = (revision: OrderRevision) => day(revision.decidedAt || revision.effectiveAt || revision.requestedAt);
  const stateOf = (revision: OrderRevision) => tr(revision.status === "applied" ? (revision.sentAt ? "statusSent" : "statusUnsent") : revision.status === "rejected" ? "statusRejected" : "statusWithdrawn");
  const latest = past[0];
  return (
    <FoldCard
      title={tr("history")}
      line={[latest.number ? tr("rev", { n: String(latest.number) }) : "", stateOf(latest), dayOf(latest)].filter(Boolean).join(" · ")}
      data-testid="po-revisions"
      toggleTestId="po-revisions-toggle"
    >
        {past.map((revision, index) => (
          <div key={revision.id} className={index ? "mt-3 pt-3" : ""} style={index ? { borderTop: `1px solid ${A.border}` } : undefined} data-testid="po-revision">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {revision.number ? <span className="text-[13px] font-semibold">{tr("rev", { n: String(revision.number) })}</span> : null}
              <StatusChip label={stateOf(revision)} tone={revision.status !== "applied" ? "neutral" : revision.sentAt ? "success" : "warning"} />
              <span className="text-xs" style={{ color: A.sub }}>{dayOf(revision)}</span>
            </div>
            <div className="mt-1"><ChangeList revision={revision} words={words} testId="po-revision-changes" /></div>
            <p className="mt-1 text-xs" style={{ color: A.sub }}>{[tr(revision.requestedByName ? "asked" : "askedNoName", { who: revision.requestedByName || "", day: day(revision.requestedAt), reason: revision.reason }), by(revision)].filter(Boolean).join(" · ")}</p>
          </div>
        ))}
    </FoldCard>
  );
}
