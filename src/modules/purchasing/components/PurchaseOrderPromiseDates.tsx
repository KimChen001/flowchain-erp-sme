import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { readAuthorizationContext } from "../../../lib/authorizationContext";
import { toast } from "sonner";
import { apiJson } from "../../../lib/api-client";
import { useI18n } from "../../../i18n/I18n";
import { procurementErrorCode, procurementErrorText } from "../../procurement/procurementErrors";
import { listTableCardsRef, tableBodyTextClass, tdClass, tdNowrapClass, thClass } from "../../../components/ui/workbenchTable";
import { listButtonClass, listHeadRowStyle, listRowClass, listRowStyle } from "../../../components/ui/listLayout";
import { A, FoldCard } from "../../../components/ui";
import { fieldControlStyle, fieldLabelClass, fieldLabelStyle } from "../../../components/ui/formLayout";
import { asksForPromisedDate } from "./recordPromisedDate";

// Promised dates of an approved or issued PO: each line's original promise,
// its current date and the revisions between them. Before issue a date (such
// as the one the supplier confirms) simply changes: the original promise is
// recorded when the PO is issued or first received (design audit L1-05).
// After issue a change needs a reason; the server keeps the original promise
// and records the revision. A supplier who moves a delivery usually moves all
// of it, so one entry can set every line still to receive.

type PromiseLine = { id: string; sku: string | null; itemName: string | null; orderedQuantity: string | null; receivedQuantity: string | null; unit: string | null; promisedDate: string | null; originalPromisedDate: string | null; closedAt?: string | null };
type PromiseRevision = { id: string; purchaseOrderLineId: string; previousDate: string | null; newDate: string; reason: string; createdAt: string };
type PurchaseOrderPromises = { id: string; status: string; version: number; lines: PromiseLine[]; promiseRevisions: PromiseRevision[] };

const REVISABLE = new Set(["approved", "issued", "partially_received"]);
const stillToReceive = (line: PromiseLine) => !line.closedAt && Number(line.receivedQuantity || 0) < Number(line.orderedQuantity || 0);
const COPY: Record<string, [string, string]> = {
  title: ["Promised dates", "承诺交期"],
  notIssuedNote: ["Not issued yet: set the date the supplier confirms. The original promise is recorded when the PO is issued or first received.", "尚未下达：可填写供应商确认的日期。原始承诺交期在下达或首次收货时记录。"],
  line: ["Line", "订单行"], original: ["Original promise", "原始承诺交期"], current: ["Current date", "当前交期"],
  notRecorded: ["Not recorded", "未记录"], change: ["Change promised date", "修改承诺交期"],
  newDate: ["New promised date", "新的承诺交期"], reason: ["Reason", "原因"], reasonPlaceholder: ["For example: the supplier moved the ship date", "例如：供应商推迟了发货日期"],
  save: ["Save revision", "保存修改"], cancel: ["Cancel", "取消"], saved: ["Promised date revised", "承诺交期已修改"], failed: ["The promised date could not be revised", "承诺交期修改失败"],
  history: ["Revisions", "修改记录"], noHistory: ["No revisions", "暂无修改"], dateRequired: ["Choose the new date.", "请选择新的日期。"], reasonRequired: ["Give a reason for the change.", "请填写修改原因。"],
  lineCount: ["{n} lines", "{n} 行"],
  allOpen: ["All {n} lines still to receive", "全部 {n} 行未收完的订单行"],
  allSame: ["All {n} lines are promised for {date}, as first promised.", "全部 {n} 行承诺交期均为 {date}，与原始承诺一致。"],
};

// One entry moves several lines and records a revision for each: the same day,
// dates and reason read as one change.
function oneChange(revisions: PromiseRevision[]) {
  const groups = new Map<string, PromiseRevision[]>();
  for (const revision of revisions) {
    const key = [revision.createdAt.slice(0, 16), revision.previousDate, revision.newDate, revision.reason].join("|");
    groups.set(key, [...(groups.get(key) || []), revision]);
  }
  return [...groups.values()];
}

export function PurchaseOrderPromiseDates({ poId, onChanged }: { poId: string; onChanged?: () => void }) {
  const { language, locale, timezone } = useI18n();
  const tr = (key: string) => COPY[key][language === "en-US" ? 0 : 1];
  const day = useMemo(() => { const format = new Intl.DateTimeFormat(locale, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" }); return (value: string | null) => (value ? format.format(new Date(`${value.slice(0, 10)}T12:00:00Z`)) : "—"); }, [locale]);
  const when = useMemo(() => { const format = new Intl.DateTimeFormat(locale, { timeZone: timezone, year: "numeric", month: "short", day: "numeric" }); return (value: string) => format.format(new Date(value)); }, [locale, timezone]);
  const [po, setPo] = useState<PurchaseOrderPromises | null>(null);
  // Null until the permissions are read.
  const [canRevise, setCanRevise] = useState<boolean | null>(null);
  const [form, setForm] = useState<{ lineId: string; all: boolean; date: string; reason: string } | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const formRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  // Null until the reader opens or closes the card.
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const load =() => apiJson<PurchaseOrderPromises>(`/api/procurement/orders/${encodeURIComponent(poId)}`).then(setPo).catch(() => setPo(null));
  useEffect(() => { void load(); }, [poId]);
  useEffect(() => {
    readAuthorizationContext().then((context) => setCanRevise((context.effectivePermissions || []).includes("procurement.purchase_order.revise"))).catch(() => setCanRevise(false));
  }, []);
  const revisable = Boolean(po && canRevise && REVISABLE.has(po.status));
  const openLines = po?.lines.filter(stillToReceive) || [];
  // Asked for a new date: the card opens, with the form for whoever may use it.
  const asked = asksForPromisedDate(location.state) && Boolean(po) && canRevise !== null;
  useEffect(() => {
    if (!asked) return;
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: null });
    setExpanded(true);
    const [first] = openLines;
    if (revisable && first) setForm({ lineId: first.id, all: openLines.length > 1, date: openLines.every((line) => line.promisedDate === first.promisedDate) ? first.promisedDate || "" : "", reason: "" });
    // After the card has unfolded.
    window.setTimeout(() => {
      (formRef.current || document.getElementById("po-promise-dates"))?.scrollIntoView({ block: "center" });
      formRef.current?.querySelector<HTMLInputElement>('input[type="date"]')?.focus({ preventScroll: true });
    }, 260);
  }, [asked]);
  if (!po || !po.lines.length) return null;
  // While every line keeps the date first promised, the card is one line and
  // its table opens on a click; it stands open once a date has moved.
  const firstDate = po.lines[0].promisedDate;
  const unchanged = !po.promiseRevisions.length && Boolean(firstDate)
    && po.lines.every((line) => line.promisedDate === firstDate && (line.originalPromisedDate || line.promisedDate) === firstDate);
  const folded = !form && !(expanded ?? !unchanged);
  const submit = async () => {
    if (!form) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return toast.warning(tr("dateRequired"));
    if (!form.reason.trim()) return toast.warning(tr("reasonRequired"));
    setBusy(true);
    try {
      await apiJson(`/api/procurement/orders/${encodeURIComponent(poId)}/promised-dates`, { method: "POST", body: JSON.stringify({ expectedVersion: po.version, lines: (form.all ? openLines.map((line) => line.id) : [form.lineId]).map((id) => ({ purchaseOrderLineId: id, promisedDate: form.date })), reason: form.reason.trim() }) });
      toast.success(tr("saved"));
      setForm(null);
      await load();
      onChanged?.();
    } catch (error) {
      toast.error(tr("failed"), { description: <span title={procurementErrorCode(error)}>{procurementErrorText(error, language, ["Try again in a moment.", "请稍后重试。"])}</span> });
    } finally {
      setBusy(false);
    }
  };
  return (
    <FoldCard
      title={tr("title")}
      id="po-promise-dates"
      data-testid="po-promise-dates"
      toggleTestId="po-promise-toggle"
      line={unchanged ? <span data-testid="po-promise-summary">{po.lines.length > 1 ? tr("allSame").replace("{n}", String(po.lines.length)).replace("{date}", day(firstDate)) : day(firstDate)}</span> : undefined}
      open={!folded}
      onToggle={() => setExpanded(folded)}
    >
      {po.status === "approved" && <p className="text-xs" style={{ color: A.sub }} data-testid="po-promise-not-issued">{tr("notIssuedNote")}</p>}
      {/* Below 640 px each line is a card (listTableCardsRef): the line on top,
          the original and current dates under it with their names, and the
          change button below at a full tap size. */}
      <div className="mt-2 overflow-x-auto" ref={listTableCardsRef} data-testid="po-promise-table">
        <table className={`w-full min-w-[560px] text-left ${tableBodyTextClass}`}>
          <thead><tr style={listHeadRowStyle}>{[tr("line"), tr("original"), tr("current"), ""].map((header, index) => <th key={index} className={thClass} style={{ color: A.gray1 }} {...(index === 0 ? { "data-card-title": "" } : {})}>{header}</th>)}</tr></thead>
          <tbody>
            {po.lines.map((line, index) => (
              <tr key={line.id} className={listRowClass} style={listRowStyle(index, po.lines.length)} data-testid={`po-promise-line-${line.id}`}>
                <td className={`${tdClass} font-medium`}>{line.sku}{line.itemName ? ` · ${line.itemName}` : ""}</td>
                <td className={tdNowrapClass}>{line.originalPromisedDate ? day(line.originalPromisedDate) : tr("notRecorded")}</td>
                <td className={tdNowrapClass}>{day(line.promisedDate)}</td>
                <td className={tdNowrapClass}>{revisable && !line.closedAt && <button type="button" data-testid={`po-promise-change-${line.id}`} className="inline-flex h-8 items-center whitespace-nowrap rounded-lg px-2 text-xs font-medium text-blue-600 hover:bg-blue-50" onClick={() => setForm({ lineId: line.id, all: false, date: line.promisedDate || "", reason: "" })}>{tr("change")}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {form && (
        <div ref={formRef} className="mt-3 grid gap-2 rounded-lg bg-slate-50 p-3 md:grid-cols-[10rem_1fr_auto]" data-testid="po-promise-form">
          {/* Which lines the date is for: the one chosen, or all still to receive. */}
          {po.lines.length > 1 && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] md:col-span-3">
            {!form.all && <span className="font-medium">{po.lines.find((line) => line.id === form.lineId)?.sku}</span>}
            {openLines.length > 1 && <label className="inline-flex items-center gap-2 max-sm:min-h-9"><input type="checkbox" checked={form.all} onChange={(event) => setForm({ ...form, all: event.target.checked })} data-testid="po-promise-all" />{tr("allOpen").replace("{n}", String(openLines.length))}</label>}
          </div>}
          <label className={fieldLabelClass} style={fieldLabelStyle}>{tr("newDate")}<input type="date" aria-label={tr("newDate")} value={form.date} onChange={(event) => setForm({ ...form, date: event.target.value })} style={fieldControlStyle} /></label>
          <label className={fieldLabelClass} style={fieldLabelStyle}>{tr("reason")}<input aria-label={tr("reason")} placeholder={tr("reasonPlaceholder")} value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} style={fieldControlStyle} /></label>
          <div className="flex items-end gap-2"><button type="button" onClick={() => setForm(null)} className={listButtonClass.outline}>{tr("cancel")}</button><button type="button" disabled={busy} onClick={() => void submit()} className={listButtonClass.primary}>{tr("save")}</button></div>
        </div>
      )}
      <div className="mt-3">
        {po.promiseRevisions.length ? <h4 className="text-xs font-semibold">{tr("history")}</h4> : null}
        {po.promiseRevisions.length ? (
          <ul className="mt-1 space-y-1 text-[11px] text-slate-600" data-testid="po-promise-history">
            {oneChange(po.promiseRevisions).map((revisions) => {
              const [revision] = revisions;
              const items = revisions.map((row) => po.lines.find((line) => line.id === row.purchaseOrderLineId)?.sku || row.purchaseOrderLineId);
              return <li key={revision.id}>{when(revision.createdAt)} · <span title={items.join(", ")}>{items.length > 3 ? tr("lineCount").replace("{n}", String(items.length)) : items.join(", ")}</span>: {day(revision.previousDate)} → {day(revision.newDate)} · {revision.reason}</li>;
            })}
          </ul>
        ) : <p className="mt-1 text-[11px] text-slate-500">{tr("noHistory")}</p>}
      </div>
    </FoldCard>
  );
}
