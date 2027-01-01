import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ApiError, apiJson } from "../../../lib/api-client";
import { formatCurrencyAmount } from "../../../lib/format";
import { usePermissionSet } from "../../../lib/usePermissionSet";
import { useI18n } from "../../../i18n/I18n";
import { A, Field, Modal, inputStyle } from "../../../components/ui";
import { listButtonClass, rowActionClass } from "../../../components/ui/listLayout";
import { followUpSendErrorText } from "../../overview/followUpMessage";
import { procurementErrorText, type ErrorPair } from "../../procurement/procurementErrors";

// "Send to supplier" on an approved order, or on one with a version the
// supplier was not sent: everything is filled in, and one click emails it and
// marks the order issued (owner 2026-12-31). The order under the message is
// built on the server from what is recorded; only the address, the subject and
// the message can be changed here. Offered only where the workspace turned
// supplier email on and this person may send; everyone else keeps the steps
// that record a send made some other way.

type MailLanguage = "en-US" | "zh-CN";
type Draft = { subject: string; message: string };
export type OrderEmail = {
  canSend: true; outbox: boolean; version: number; revisionNumber: number | null; to: string | null; supplierName: string | null;
  lineCount: number; total: { amount: string | null; currency: string | null } | null; language: string; drafts: Record<MailLanguage, Draft>;
};
type Sent = { marked: boolean; to: string; outbox: boolean; revisionNumber: number | null };

const COPY: Record<string, [string, string]> = {
  send: ["Send to supplier", "发送给供应商"], sendRev: ["Send Rev {n} to supplier", "发送第 {n} 版给供应商"],
  title: ["Send {po} to {supplier}", "把 {po} 发给 {supplier}"],
  to: ["To", "收件人"], subject: ["Subject", "主题"], message: ["Message", "正文"], language: ["Language", "语言"],
  noAddress: ["No email is recorded for this supplier.", "该供应商没有记录邮箱。"],
  notOnRecord: ["This is not the supplier's email on record. It is used for this email only.", "这不是供应商档案里的邮箱，只用于这一封邮件。"],
  attachedOne: ["The order goes under the message: 1 line, {total}.", "订单内容附在正文下面：1 行，{total}。"],
  attached: ["The order goes under the message: {n} lines, {total}.", "订单内容附在正文下面：{n} 行，{total}。"],
  view: ["See the order", "查看订单"],
  reply: ["Replies come to your own email.", "供应商的回复会直接回到你自己的邮箱。"],
  outboxNote: ["This workspace has no mail provider, so it is saved to the local outbox and not sent.", "本工作区没有配置邮件服务，邮件只写入本地发件箱，不会发出。"],
  sendTo: ["Send to {to}", "发送给 {to}"], sending: ["Sending…", "正在发送…"], cancel: ["Cancel", "取消"],
  done: ["Sent {po} to {to}. It is now issued.", "已把 {po} 发给 {to}，订单已下达。"],
  doneRev: ["Sent Rev {n} of {po} to {to}", "已把 {po} 第 {n} 版发给 {to}"],
  doneOutbox: ["Saved {po} to the local outbox, not sent. It is now issued.", "{po} 已写入本地发件箱（未发出），订单已下达。"],
  doneOutboxRev: ["Saved Rev {n} of {po} to the local outbox, not sent", "{po} 第 {n} 版已写入本地发件箱（未发出）"],
  notMarked: ["The email went to {to}, but the order does not say so yet", "邮件已发给 {to}，但订单还没有记上"],
  notMarkedNext: ["Choose Mark as issued under ⋯. Do not send it again.", "请在 ⋯ 里选“标记为已下达”，不要重复发送。"],
  notMarkedNextRev: ["Choose Mark Rev {n} as sent. Do not send it again.", "请点“标记第 {n} 版已发送”，不要重复发送。"],
  changed: ["This purchase order was changed elsewhere, so nothing was sent. It has been reloaded; check it and try again.", "该采购订单已在别处被更改，邮件没有发出。页面已重新加载，请核对后重试。"],
};
const ERRORS: Record<string, ErrorPair> = {
  SUPPLIER_EMAIL_NOT_ALLOWED: ["Your role cannot send purchase orders to suppliers. Ask an administrator.", "你的角色不能把采购订单发给供应商，请联系管理员。"],
  PURCHASE_ORDER_EMAIL_LIMIT: ["This workspace has emailed 100 purchase orders today. Try again tomorrow.", "本工作区今天已发出 100 张采购订单，请明天再试。"],
  SUPPLIER_NOT_ACTIVE: ["This supplier is not active. Activate it before sending the order.", "该供应商未启用，请先启用再发送订单。"],
};
// The page shows an order that has moved on.
const STALE_CODES = new Set(["SYNC_VERSION_CONFLICT", "PURCHASE_ORDER_WORKFLOW_CONFLICT", "PURCHASE_ORDER_ALREADY_SENT"]);
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

/** What the dialog starts with; null when this order cannot be sent from here; "reading" until the server says. */
export function useOrderEmail(poId: string, version: number | undefined, toSend: boolean): OrderEmail | "reading" | null {
  const permissions = usePermissionSet();
  const asks = toSend && Boolean(poId) && Boolean(permissions?.has("procurement.supplier_message.send") && permissions.has("procurement.purchase_order.revise"));
  const key = asks ? `${poId}:${version ?? ""}` : "";
  const [read, setRead] = useState<{ key: string; email: OrderEmail | null } | null>(null);
  useEffect(() => {
    if (!key) return;
    let alive = true;
    apiJson<OrderEmail | { canSend: false }>(`/api/procurement/orders/${encodeURIComponent(poId)}/email`)
      .then((answer) => { if (alive) setRead({ key, email: answer.canSend ? answer : null }); })
      .catch(() => { if (alive) setRead({ key, email: null }); });
    return () => { alive = false; };
  }, [key, poId]);
  // The permissions are still being read: wait for them too.
  if (toSend && poId && permissions === null) return "reading";
  return !key ? null : read?.key === key ? read.email : "reading";
}

export function PurchaseOrderEmailAction({ poId, number, email, onChanged }: { poId: string; number: string; email: OrderEmail; onChanged: () => void }) {
  const { language } = useI18n();
  const tr = (key: string, values: Record<string, string> = {}) => Object.entries(values).reduce((text, [name, value]) => text.split(`{${name}}`).join(value), COPY[key][language === "en-US" ? 0 : 1]);
  // The email as it was read when the dialog opened: a refresh behind the
  // dialog must not change what is about to be sent.
  const [opened, setOpened] = useState<OrderEmail | null>(null);
  const [to, setTo] = useState("");
  const [mailLanguage, setMailLanguage] = useState<MailLanguage>("en-US");
  const [drafts, setDrafts] = useState<Record<MailLanguage, Draft> | null>(null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const n = String(email.revisionNumber || "");

  const open = () => {
    setOpened(email);
    setTo(email.to || "");
    setMailLanguage(email.language === "zh-CN" ? "zh-CN" : "en-US");
    setDrafts(email.drafts);
    setFailure("");
  };
  const close = () => { if (!busy) setOpened(null); };
  const change = (patch: Partial<Draft>) => { setFailure(""); setDrafts((all) => all && { ...all, [mailLanguage]: { ...all[mailLanguage], ...patch } }); };

  const draft = drafts?.[mailLanguage];
  const address = to.trim();
  const notOnRecord = address.toLowerCase() !== (opened?.to || "").trim().toLowerCase();
  const ready = EMAIL.test(address) && Boolean(draft?.subject.trim() && draft.message.trim());

  const send = async () => {
    if (!opened || !draft || !ready || busy) return;
    setBusy(true);
    setFailure("");
    try {
      const sent = await apiJson<Sent>(`/api/procurement/orders/${encodeURIComponent(poId)}/email`, {
        method: "POST",
        body: JSON.stringify({ expectedVersion: opened.version, to: address, confirmedTo: address, recipientNotOnRecord: notOnRecord, subject: draft.subject.trim(), message: draft.message.trim(), language: mailLanguage }),
      });
      const values = { po: number, to: sent.to, n: String(sent.revisionNumber || "") };
      if (sent.marked) toast.success(tr(`done${sent.outbox ? "Outbox" : ""}${sent.revisionNumber ? "Rev" : ""}`, values));
      else toast.error(tr("notMarked", values), { description: tr(sent.revisionNumber ? "notMarkedNextRev" : "notMarkedNext", values), duration: 15_000 });
      setOpened(null);
      onChanged();
    } catch (error) {
      const code = error instanceof ApiError ? error.code || "" : "";
      if (STALE_CODES.has(code)) {
        toast.error(tr("changed"));
        setOpened(null);
        onChanged();
      } else {
        setFailure((!ERRORS[code] && followUpSendErrorText(code, null, language)) || procurementErrorText(error, language, ["The order could not be sent. Try again in a moment.", "订单没有发出，请稍后重试。"], ERRORS));
      }
    } finally {
      setBusy(false);
    }
  };

  const total = opened?.total ? formatCurrencyAmount(opened.total.amount, opened.total.currency || undefined) : "—";
  return (
    <>
      <button type="button" data-testid="po-email-open" onClick={open} className={listButtonClass.primary}>{email.revisionNumber ? tr("sendRev", { n }) : tr("send")}</button>
      {opened && draft && (
        <Modal
          open
          form={!busy}
          onClose={close}
          title={tr("title", { po: number, supplier: opened.supplierName || "—" })}
          width={640}
          footer={<>
            {failure && <p className="mr-auto text-xs text-red-700" role="alert" data-testid="po-email-failure">{failure}</p>}
            <button type="button" onClick={close} disabled={busy} className={listButtonClass.outline}>{tr("cancel")}</button>
            <button type="button" onClick={() => void send()} disabled={busy || !ready} data-testid="po-email-send" className={`${listButtonClass.primary} max-w-full truncate`}>{busy ? tr("sending") : tr("sendTo", { to: address || "—" })}</button>
          </>}
        >
          <div className="space-y-4" data-testid="po-email-form">
            <div>
              <Field label={tr("to")}>
                <input type="email" value={to} onChange={(event) => { setFailure(""); setTo(event.target.value); }} style={inputStyle} data-testid="po-email-to" />
              </Field>
              {!opened.to && !address ? <p className="mt-1 text-xs" style={{ color: A.sub }}>{tr("noAddress")}</p>
                : address && notOnRecord ? <p className="mt-1 text-xs text-amber-700" data-testid="po-email-not-on-record">{tr("notOnRecord")}</p> : null}
            </div>
            <div className="flex items-center gap-2 text-xs" style={{ color: A.sub }}>
              <span>{tr("language")}</span>
              {(["en-US", "zh-CN"] as const).map((code) => (
                <button key={code} type="button" aria-pressed={mailLanguage === code} onClick={() => setMailLanguage(code)} className={mailLanguage === code ? rowActionClass.primary : rowActionClass.neutral}>{code === "en-US" ? "English" : "中文"}</button>
              ))}
            </div>
            <Field label={tr("subject")}>
              <input value={draft.subject} maxLength={200} onChange={(event) => change({ subject: event.target.value })} style={inputStyle} data-testid="po-email-subject" />
            </Field>
            <Field label={tr("message")}>
              <textarea value={draft.message} maxLength={5000} rows={8} onChange={(event) => change({ message: event.target.value })} style={{ ...inputStyle, height: "auto", resize: "vertical" }} data-testid="po-email-message" />
            </Field>
            <p className="text-xs leading-5" style={{ color: A.sub }}>
              <span data-testid="po-email-order">{tr(opened.lineCount === 1 ? "attachedOne" : "attached", { n: String(opened.lineCount), total })}</span>{" "}
              <a href={`/app/procurement/orders/${encodeURIComponent(poId)}/document`} target="_blank" rel="noreferrer" className="font-medium text-blue-600 hover:underline">{tr("view")}</a>
              <br />{tr("reply")}{opened.outbox ? <> <span data-testid="po-email-outbox">{tr("outboxNote")}</span></> : null}
            </p>
          </div>
        </Modal>
      )}
    </>
  );
}
