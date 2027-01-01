import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { ApiError, apiJson } from "../../lib/api-client";
import { createSecureClientMutationId } from "../../lib/client-id";
import { formatQuantity } from "../../lib/format";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { A, Modal } from "../../components/ui";
import { listButtonClass, rowActionClass } from "../../components/ui/listLayout";
import { followUpSendErrorText } from "../overview/followUpMessage";
import { procurementErrorText, type ErrorPair } from "../procurement/procurementErrors";
import { SupplierLetterFields, isEmailAddress, isOnRecord, letterLanguage, type LetterDraft, type LetterLanguage } from "../purchasing/components/SupplierLetterFields";

// Under a posted receipt's lines, when it turned goods away: what happens with
// them? Ask the supplier to replace them (an email, filled in; the order goes
// on waiting for them) or take them off the order (a change to the order).
// The server says what is still waited for and what this person may do.

type Line = {
  receivingLineId: string; sku: string | null; itemName: string | null; unit: string | null; reason: string | null;
  rejectedQuantity: string; waitingQuantity: string; takenOffQuantity: string; orderedQuantity: string;
};
type Letter = { sends: boolean; outbox: boolean; to: string | null; supplierName: string | null; language: string; drafts: Record<LetterLanguage, LetterDraft>; listed: Record<LetterLanguage, string> };
type Goods = { orderId: string; orderNumber: string; orderVersion: number; orderHasMore: boolean; lines: Line[]; asked: { at: string; to: string | null; by: string | null; outbox: boolean } | null; canTakeOff: boolean; letter: Letter | null };

const COPY: Record<string, [string, string]> = {
  question: ["{what} rejected. What happens with them?", "拒收的 {what}怎么办？"],
  waits: ["{what} rejected. {po} still waits for them.", "拒收了 {what}，{po} 还在等这部分货。"],
  asked: ["Asked {to} on {day} to replace {what}. {po} waits for them.", "已在 {day} 请 {to} 补发 {what}，{po} 还在等这部分货。"],
  askedOutbox: ["The request to replace {what} was saved to the local outbox on {day}, not sent. {po} waits for them.", "{day} 已把 {what}的补发请求存到本地发件箱（未发出），{po} 还在等这部分货。"],
  takenOff: ["{what} taken off {po}.", "已从 {po} 减掉 {what}。"],
  items: ["{n} items", "{n} 种货"],
  ask: ["Ask for replacements", "让供应商补发"], askAgain: ["Ask again", "再催一次"], takeOff: ["Not needed", "不要了"],
  letterTitle: ["Ask {supplier} to replace them", "请 {supplier} 补发"],
  listed: ["Listed under the message", "正文下面会列出"],
  reply: ["Replies come to your own email.", "供应商的回复会直接回到你自己的邮箱。"],
  outboxNote: ["This workspace has no mail provider, so it is saved to the local outbox and not sent.", "本工作区没有配置邮件服务，邮件只写入本地发件箱，不会发出。"],
  copyNote: ["It cannot be sent from here. Copy it into your own email.", "这里不能直接发送，请复制到你自己的邮箱里发。"],
  sendTo: ["Send to {to}", "发送给 {to}"], sending: ["Sending…", "正在发送…"], copyLetter: ["Copy", "复制"], cancel: ["Cancel", "取消"],
  sent: ["Sent to {to}. {po} goes on waiting for them.", "已发给 {to}，{po} 会继续等这部分货。"],
  sentOutbox: ["Saved to the local outbox, not sent.", "已存到本地发件箱，未发出。"],
  copied: ["Copied. Paste it into your own email.", "已复制，请粘贴到你自己的邮箱里发送。"],
  copyFailed: ["It could not be copied. Select the text and copy it.", "没有复制成功，请选中文字手动复制。"],
  offTitle: ["Take them off {po}?", "从 {po} 上减掉？"],
  offNote: ["The order no longer waits for them. Next, send the supplier the new version of the order.", "订单不再等这部分货。接着把新版订单发给供应商。"],
  offEmpty: ["Nothing else is on {po}. To stop waiting for these, close the order: Close PO, under ⋯ on its page.", "{po} 上没有别的货了。不要的话就关闭订单：打开订单，在 ⋯ 里选“关闭采购订单”。"],
  offConfirm: ["Take off the order", "从订单减掉"], saving: ["Saving…", "正在保存…"],
  offDone: ["{what} taken off {po}", "已从 {po} 减掉 {what}"], openOrder: ["Open {po}", "打开 {po}"],
  offReason: ["Rejected on {receipt}, not wanted any more", "{receipt} 拒收，不再需要"],
  changed: ["This was changed elsewhere, so nothing was done. The page has been reloaded.", "已在别处被更改，本次没有执行。页面已重新加载。"],
};
const ERRORS: Record<string, ErrorPair> = {
  REPLACEMENT_EMAIL_LIMIT: ["This workspace has sent 50 of these emails today. Try again tomorrow.", "本工作区今天已发出 50 封补发邮件，请明天再试。"],
  PURCHASE_ORDER_LINE_REQUIRED: ["Nothing else is on this order. Close the order instead.", "这张订单上没有别的货了，请直接关闭订单。"],
  SUPPLIER_NOT_ACTIVE: ["This supplier is not active. Activate it before emailing it.", "该供应商未启用，请先启用再发邮件。"],
};
const STALE_CODES = new Set(["SYNC_VERSION_CONFLICT", "PURCHASE_ORDER_WORKFLOW_CONFLICT", "REJECTED_GOODS_NOT_WAITED_FOR"]);
const counts = (value: string) => /[1-9]/.test(value);

export function RejectedGoods({ receiptId, receiptNumber, onChanged }: { receiptId: string; receiptNumber: string; onChanged: () => void }) {
  const { language, formatDateTime } = useI18n();
  const tr = (key: string, values: Record<string, string> = {}) => Object.entries(values).reduce((text, [name, value]) => text.split(`{${name}}`).join(value), COPY[key][language === "en-US" ? 0 : 1]);
  const navigate = useNavigate();
  const [goods, setGoods] = useState<Goods | null>(null);
  const [open, setOpen] = useState<"letter" | "off" | null>(null);
  const [to, setTo] = useState("");
  const [mailLanguage, setMailLanguage] = useState<LetterLanguage>("en-US");
  const [drafts, setDrafts] = useState<Record<LetterLanguage, LetterDraft> | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  // The same change sent twice, after a lost answer, is made once.
  const key = useRef("");
  const url = `/api/procurement/receiving/${encodeURIComponent(receiptId)}/rejected-goods`;

  useEffect(() => {
    let alive = true;
    // Someone who may not see the order sees the receipt as it is.
    apiJson<Goods>(url).then((answer) => { if (alive) setGoods(answer); }).catch(() => { if (alive) setGoods(null); });
    return () => { alive = false; };
  }, [url]);

  if (!goods) return null;
  const waiting = goods.lines.filter((line) => counts(line.waitingQuantity));
  const takenOff = goods.lines.filter((line) => counts(line.takenOffQuantity));
  if (!waiting.length && !takenOff.length) return null;

  const amount = (value: string, unit: string | null) => `${formatQuantity(value)}${unit ? ` ${unitLabel(unit, language, Number(value))}` : ""}`;
  // One line by its quantity, several by their number.
  const what = (lines: Line[], quantity: (line: Line) => string) => (lines.length === 1 ? amount(quantity(lines[0]), lines[0].unit) : tr("items", { n: String(lines.length) }));
  const values = { po: goods.orderNumber, what: what(waiting, (line) => line.waitingQuantity) };
  const { letter, asked } = goods;
  const state = asked ? (asked.outbox ? "askedOutbox" : "asked") : letter || goods.canTakeOff ? "question" : "waits";

  const openLetter = () => {
    if (!letter) return;
    setTo(letter.to || "");
    setMailLanguage(letterLanguage(letter.language));
    setDrafts(letter.drafts);
    setFailure("");
    setOpen("letter");
  };
  const openOff = () => {
    setChosen(new Set(waiting.map((line) => line.receivingLineId)));
    key.current = createSecureClientMutationId("rejected-off");
    setFailure("");
    setOpen("off");
  };
  const close = () => { if (!busy) setOpen(null); };
  const failed = (error: unknown, fallback: ErrorPair) => {
    const code = error instanceof ApiError ? error.code || "" : "";
    if (STALE_CODES.has(code)) {
      toast.error(tr("changed"));
      setOpen(null);
      onChanged();
    } else {
      setFailure((!ERRORS[code] && followUpSendErrorText(code, null, language)) || procurementErrorText(error, language, fallback, ERRORS));
    }
  };

  const draft = drafts?.[mailLanguage];
  const address = to.trim();
  const ready = Boolean(draft?.subject.trim() && draft.message.trim()) && (!letter?.sends || isEmailAddress(address));
  const send = async () => {
    if (!letter || !draft || !ready || busy) return;
    if (!letter.sends) {
      try {
        await navigator.clipboard.writeText(`${draft.subject.trim()}\n\n${draft.message.trim()}\n\n${letter.listed[mailLanguage]}`);
        toast.success(tr("copied"));
        setOpen(null);
      } catch {
        setFailure(tr("copyFailed"));
      }
      return;
    }
    setBusy(true);
    setFailure("");
    try {
      const sent = await apiJson<{ to: string; outbox: boolean }>(`${url}/ask`, {
        method: "POST",
        body: JSON.stringify({ to: address, confirmedTo: address, recipientNotOnRecord: !isOnRecord(address, letter.to), subject: draft.subject.trim(), message: draft.message.trim(), language: mailLanguage }),
      });
      toast.success(tr(sent.outbox ? "sentOutbox" : "sent", { to: sent.to, po: goods.orderNumber }));
      setOpen(null);
      onChanged();
    } catch (error) {
      failed(error, ["The email could not be sent. Try again in a moment.", "邮件没有发出，请稍后重试。"]);
    } finally {
      setBusy(false);
    }
  };

  const openOrder = () => navigate(`/app/procurement/orders/${encodeURIComponent(goods.orderId)}`);
  const off = waiting.filter((line) => chosen.has(line.receivingLineId));
  const empties = !goods.orderHasMore && off.length === waiting.length;
  const takeOff = async () => {
    if (!off.length || busy) return;
    setBusy(true);
    setFailure("");
    try {
      // The order keeps why, in the words the receipt recorded.
      const reasons = [...new Set(off.map((line) => line.reason).filter(Boolean))].join("; ");
      await apiJson(`${url}/take-off`, {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: key.current, expectedOrderVersion: goods.orderVersion, receivingLineIds: off.map((line) => line.receivingLineId),
          reason: `${tr("offReason", { receipt: receiptNumber })}${reasons ? (language === "en-US" ? `: ${reasons}` : `：${reasons}`) : ""}`.slice(0, 500),
        }),
      });
      toast.success(tr("offDone", { po: goods.orderNumber, what: what(off, (line) => line.waitingQuantity) }), {
        action: { label: tr("openOrder", { po: goods.orderNumber }), onClick: openOrder },
      });
      setOpen(null);
      onChanged();
    } catch (error) {
      failed(error, ["The order could not be changed. Try again in a moment.", "订单没有改成，请稍后重试。"]);
    } finally {
      setBusy(false);
    }
  };

  const after = (line: Line) => String(Math.round((Number(line.orderedQuantity) - Number(line.waitingQuantity)) * 10000) / 10000);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-100 px-5 py-3" data-testid="rejected-goods">
      <div className="mr-auto min-w-0 text-sm">
        {waiting.length > 0 && <p data-testid="rejected-goods-state">{tr(state, { ...values, to: asked?.to || "—", day: asked ? formatDateTime(asked.at) : "" })}</p>}
        {takenOff.length > 0 && <p style={{ color: A.sub }} data-testid="rejected-goods-taken-off">{tr("takenOff", { po: goods.orderNumber, what: what(takenOff, (line) => line.takenOffQuantity) })}</p>}
      </div>
      {waiting.length > 0 && (letter || goods.canTakeOff) && (
        <div className="flex flex-wrap gap-2">
          {letter && <button type="button" onClick={openLetter} className={asked ? rowActionClass.neutral : rowActionClass.primary} data-testid="rejected-goods-ask">{tr(asked ? "askAgain" : "ask")}</button>}
          {goods.canTakeOff && <button type="button" onClick={openOff} className={rowActionClass.neutral} data-testid="rejected-goods-off">{tr("takeOff")}</button>}
        </div>
      )}
      {open === "letter" && letter && draft && (
        <Modal
          open
          form={!busy}
          onClose={close}
          title={tr("letterTitle", { supplier: letter.supplierName || "—" })}
          width={640}
          footer={<>
            {failure && <p className="mr-auto text-xs text-red-700" role="alert" data-testid="rejected-letter-failure">{failure}</p>}
            <button type="button" onClick={close} disabled={busy} className={listButtonClass.outline}>{tr("cancel")}</button>
            <button type="button" onClick={() => void send()} disabled={busy || !ready} data-testid="rejected-letter-send" className={`${listButtonClass.primary} max-w-full truncate`}>{busy ? tr("sending") : letter.sends ? tr("sendTo", { to: address || "—" }) : tr("copyLetter")}</button>
          </>}
        >
          <div className="space-y-4" data-testid="rejected-letter-form">
            <SupplierLetterFields
              testId="rejected-letter"
              recipient={letter.sends ? { to, onRecord: letter.to, onChange: (value) => { setFailure(""); setTo(value); } } : undefined}
              language={mailLanguage}
              onLanguage={setMailLanguage}
              draft={draft}
              onDraft={(patch) => { setFailure(""); setDrafts((all) => all && { ...all, [mailLanguage]: { ...all[mailLanguage], ...patch } }); }}
            />
            <div>
              <p className="mb-1 text-xs font-medium" style={{ color: A.sub }}>{tr("listed")}</p>
              <p className="whitespace-pre-wrap break-words text-xs leading-5" data-testid="rejected-letter-listed">{letter.listed[mailLanguage]}</p>
            </div>
            <p className="text-xs leading-5" style={{ color: A.sub }}>{letter.sends ? tr("reply") : tr("copyNote")}{letter.outbox ? ` ${tr("outboxNote")}` : ""}</p>
          </div>
        </Modal>
      )}
      {open === "off" && (
        <Modal
          open
          form={!busy}
          onClose={close}
          title={tr("offTitle", { po: goods.orderNumber })}
          width={480}
          footer={<>
            {failure && <p className="mr-auto text-xs text-red-700" role="alert" data-testid="rejected-off-failure">{failure}</p>}
            <button type="button" onClick={close} disabled={busy} className={listButtonClass.outline}>{tr("cancel")}</button>
            {empties
              ? <button type="button" onClick={openOrder} data-testid="rejected-off-order" className={listButtonClass.primary}>{tr("openOrder", { po: goods.orderNumber })}</button>
              : <button type="button" onClick={() => void takeOff()} disabled={busy || !off.length} data-testid="rejected-off-confirm" className={listButtonClass.primary}>{busy ? tr("saving") : tr("offConfirm")}</button>}
          </>}
        >
          <div className="space-y-4" data-testid="rejected-off-form">
            <ul className="space-y-3">
              {waiting.map((line) => {
                const change = <span className="whitespace-nowrap text-sm font-semibold tabular-nums">{formatQuantity(line.orderedQuantity)} → {amount(after(line), line.unit)}</span>;
                const name = <span className="min-w-0 flex-1 text-sm">{line.itemName || line.sku}{line.reason ? <span className="block text-xs" style={{ color: A.sub }}>{line.reason}</span> : null}</span>;
                return (
                  <li key={line.receivingLineId} data-testid="rejected-off-line">
                    {waiting.length > 1 ? (
                      <label className="flex cursor-pointer items-start gap-3">
                        <input type="checkbox" className="mt-1" checked={chosen.has(line.receivingLineId)} onChange={() => setChosen((current) => { const next = new Set(current); if (!next.delete(line.receivingLineId)) next.add(line.receivingLineId); return next; })} />
                        {name}{change}
                      </label>
                    ) : <div className="flex items-start gap-3">{name}{change}</div>}
                  </li>
                );
              })}
            </ul>
            <p className="text-sm leading-6" style={{ color: A.sub }} data-testid="rejected-off-note">{tr(empties ? "offEmpty" : "offNote", { po: goods.orderNumber })}</p>
          </div>
        </Modal>
      )}
    </div>
  );
}
