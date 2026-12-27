import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { A, inputStyle } from "../../components/ui";
import { listButtonClass, rowActionClass } from "../../components/ui/listLayout";
import { Reveal } from "../../components/motion/Motion";
import { useI18n } from "../../i18n/I18n";
import { apiJson } from "../../lib/api-client";
import { formatCalendarDay } from "../../lib/format";
import { procurementApi } from "./procurementApi";
import { procurementErrorText, type ErrorPair } from "./procurementErrors";
import type { PastOrder } from "./newRfq";
import type { ProcurementRfqDocument } from "./procurementTypes";

// Changing an RFQ that still takes quotes, where the fact stands on its page:
// the due date in its field, one more supplier at the end of the supplier
// list. Quotes already recorded stay, and nothing is sent to a supplier.

const CHANGE_FAILED: ErrorPair = ["The RFQ was not changed. Reload it and try again.", "询价单未更改，请重新加载后再试。"];
export const RFQ_CHANGE_CODES: Record<string, ErrorPair> = {
  DUE_DATE_PAST: ["Choose today or a later date.", "请选择今天或之后的日期。"],
  DATE_INVALID: ["Choose a date.", "请选择日期。"],
  RFQ_ALREADY_AWARDED: ["This RFQ has an award, so it can no longer be changed.", "该询价单已定标，不能再更改。"],
  INVALID_STATE_TRANSITION: ["This RFQ has ended, so it can no longer be changed.", "该询价单已结束，不能再更改。"],
  SUPPLIER_ALREADY_INVITED: ["This supplier is already on the RFQ.", "该供应商已在询价单中。"],
  SUPPLIER_NOT_FOUND: ["Choose an active supplier.", "请选择已启用的供应商。"],
  RFQ_SUPPLIER_HAS_QUOTE: ["This supplier already has a quote on the RFQ.", "该供应商已有报价。"],
  RFQ_SUPPLIER_ANSWER_CONFLICT: ["This supplier's answer was changed elsewhere. Reload the RFQ.", "该供应商的答复已在别处更改，请重新加载询价单。"],
};
export const rfqChangeError = (error: unknown, language: string) => procurementErrorText(error, language as Parameters<typeof procurementErrorText>[1], CHANGE_FAILED, RFQ_CHANGE_CODES);

type ChangeProps = {
  record: ProcurementRfqDocument;
  /** Says what changed and reads the RFQ again. */
  onChanged: (notice: string) => Promise<void>;
};

// One change at a time: the button waits, and a refusal is said beside it.
function useRfqChange({ record, onChanged }: ChangeProps) {
  const { language } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (change: { dueDate?: string; addSupplierIds?: string[] }, notice: string) => {
    const version = Number(record.version ?? 0);
    setBusy(true);
    setError("");
    try {
      await procurementApi.changeRfq(record.id || "", { ...change, expectedVersion: version, idempotencyKey: `desktop.rfq.change:${record.id}:v${version}:${change.dueDate || change.addSupplierIds?.join(",")}` });
      await onChanged(notice);
      return true;
    } catch (reason) {
      setError(rfqChangeError(reason, language));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, save };
}

export function RfqDueDate({ record, overdue, editable, onChanged }: ChangeProps & { overdue: boolean; editable: boolean }) {
  const { language, locale, workspaceToday } = useI18n();
  const tr = (zh: string, en: string) => (language === "en-US" ? en : zh);
  const [draft, setDraft] = useState<string | null>(null);
  const change = useRfqChange({ record, onChanged });
  const shown = record.dueDate ? formatCalendarDay(record.dueDate, locale) : "—";
  if (draft === null) return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <span style={overdue ? { color: A.red } : undefined} data-testid="rfq-due-date">{shown}{overdue && <span className="font-normal"> · {tr("已过期", "Overdue")}</span>}</span>
      {editable && <button type="button" className="!text-xs font-medium text-blue-600 hover:underline max-sm:min-h-9" data-testid="rfq-due-date-change" onClick={() => { change.setError(""); setDraft(record.dueDate && record.dueDate >= workspaceToday ? record.dueDate : ""); }}>{tr("更改", "Change")}</button>}
    </span>
  );
  const invalid = !draft || Boolean(workspaceToday && draft < workspaceToday);
  return (
    <form className="space-y-1.5" onSubmit={async (event) => {
      event.preventDefault();
      if (invalid || change.busy) return;
      const day = formatCalendarDay(draft, locale);
      if (draft === record.dueDate || await change.save({ dueDate: draft }, tr(`截止日期已改为 ${day}。请自行告知供应商，FlowChain 不会发送邮件。`, `Quotes are now due ${day}. Tell the suppliers yourself; FlowChain does not email them.`))) setDraft(null);
    }}>
      <input autoFocus type="date" aria-label={tr("新的截止日期", "New due date")} value={draft} min={workspaceToday || undefined} disabled={change.busy} onChange={(event) => { change.setError(""); setDraft(event.target.value); }} onKeyDown={(event) => { if (event.key === "Escape") setDraft(null); }} style={{ ...inputStyle, maxWidth: 160 }} data-testid="rfq-due-date-input" />
      <span className="flex gap-3">
        <button type="submit" disabled={invalid || change.busy} className="font-semibold text-blue-600 disabled:opacity-50 max-sm:min-h-9" data-testid="rfq-due-date-save">{tr("保存", "Save")}</button>
        <button type="button" disabled={change.busy} className="font-medium max-sm:min-h-9" style={{ color: A.sub }} onClick={() => setDraft(null)}>{tr("取消", "Cancel")}</button>
      </span>
      {change.error && <span className="block font-normal text-red-600" role="alert" data-testid="rfq-due-date-error">{change.error}</span>}
    </form>
  );
}

type SupplierOption = { id: string; name?: string; supplierName?: string; supplierCode?: string; status?: string };

// The last line of the supplier list: opens in place to the suppliers not yet
// on the RFQ, those its items were ordered from before first.
export function RfqInviteSupplier({ record, onChanged }: ChangeProps) {
  const { language } = useI18n();
  const tr = (zh: string, en: string) => (language === "en-US" ? en : zh);
  const [open, setOpen] = useState(false);
  const [suppliers, setSuppliers] = useState<SupplierOption[] | null>(null);
  const [orderedFrom, setOrderedFrom] = useState<Set<string>>(() => new Set());
  const [loadError, setLoadError] = useState("");
  const [chosen, setChosen] = useState("");
  const change = useRfqChange({ record, onChanged });
  const selectRef = useRef<HTMLSelectElement>(null);
  const itemIds = [...new Set(record.lines.map((line) => line.itemId || "").filter(Boolean))].slice(0, 20);
  useEffect(() => {
    if (!open || suppliers) return;
    let live = true;
    apiJson<{ suppliers: SupplierOption[] }>("/api/master-data/suppliers/select")
      .then((reply) => { if (live) setSuppliers((reply.suppliers || []).filter((supplier) => String(supplier.status || "active").toLowerCase() === "active")); })
      .catch((reason) => { if (live) setLoadError(procurementErrorText(reason, language, ["The suppliers could not be loaded. Close this and try again.", "供应商加载失败，请收起后重试。"])); });
    // Without the past orders the list is only not grouped.
    Promise.all(itemIds.map((itemId) => apiJson<{ lastOrders?: PastOrder[] }>(`/api/procurement/item-supplier-orders?itemId=${encodeURIComponent(itemId)}`).then((reply) => reply.lastOrders || []).catch(() => [])))
      .then((orders) => { if (live) setOrderedFrom(new Set(orders.flat().map((order) => order.supplierId))); });
    return () => { live = false; };
    // Read once, when first opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => { if (open && suppliers) selectRef.current?.focus(); }, [open, suppliers]);
  const onRfq = new Set(record.suppliers.knownParticipants.map((supplier) => supplier.supplierId));
  const nameOf = (supplier: SupplierOption) => supplier.name || supplier.supplierName || supplier.id;
  const free = (suppliers || []).filter((supplier) => !onRfq.has(supplier.id)).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const before = free.filter((supplier) => orderedFrom.has(supplier.id));
  const others = free.filter((supplier) => !orderedFrom.has(supplier.id));
  const option = (supplier: SupplierOption) => <option key={supplier.id} value={supplier.id}>{[nameOf(supplier), supplier.supplierCode].filter(Boolean).join(" · ")}</option>;
  const invite = async () => {
    const supplier = free.find((entry) => entry.id === chosen);
    if (!supplier || change.busy) return;
    const name = nameOf(supplier);
    const done = await change.save({ addSupplierIds: [supplier.id] }, record.status === "draft"
      ? tr(`已加入 ${name}，开启询价时会标记为已邀请。`, `${name} was added. It is marked invited when the RFQ opens.`)
      : tr(`已邀请 ${name}。请复制邀请并自行发送。`, `${name} was invited. Copy its invitation and send it yourself.`));
    if (done) { setChosen(""); setOpen(false); }
  };
  return (
    <div className="border-t border-slate-100" data-testid="rfq-invite-supplier">
      {!open && <button type="button" className="flex w-full items-center gap-2 px-4 py-3 text-left text-[13px] font-medium text-blue-600 hover:bg-slate-50" data-testid="rfq-invite-supplier-open" onClick={() => { change.setError(""); setLoadError(""); setOpen(true); }}><Plus size={14} aria-hidden="true" />{tr("邀请其他供应商", "Invite another supplier")}</button>}
      <Reveal open={open}>
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <select ref={selectRef} aria-label={tr("要邀请的供应商", "Supplier to invite")} value={chosen} disabled={change.busy || !suppliers} onChange={(event) => { change.setError(""); setChosen(event.target.value); }} style={{ ...inputStyle, width: "auto" }} className="min-w-0 flex-1 basis-40 sm:max-w-80" data-testid="rfq-invite-supplier-select">
            <option value="">{suppliers ? free.length ? tr("选择供应商", "Choose a supplier") : tr("没有其他已启用的供应商", "No other active supplier") : tr("正在读取供应商…", "Loading suppliers…")}</option>
            {before.length > 0 && <optgroup label={tr("曾采购过这些物料", "Ordered these items from before")}>{before.map(option)}</optgroup>}
            {before.length > 0 && others.length > 0 ? <optgroup label={tr("其他供应商", "Other suppliers")}>{others.map(option)}</optgroup> : others.map(option)}
          </select>
          <button type="button" className={listButtonClass.primary} disabled={!chosen || change.busy} data-testid="rfq-invite-supplier-save" onClick={() => void invite()}>{tr("邀请", "Invite")}</button>
          <button type="button" className={rowActionClass.neutral} disabled={change.busy} onClick={() => { setChosen(""); setOpen(false); }}>{tr("取消", "Cancel")}</button>
          {(change.error || loadError) && <p className="w-full text-xs text-red-600" role="alert" data-testid="rfq-invite-supplier-error">{change.error || loadError}</p>}
        </div>
      </Reveal>
    </div>
  );
}
