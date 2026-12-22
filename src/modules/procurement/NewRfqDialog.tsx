import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, ExternalLink } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { A, Field, Modal, inputStyle } from "../../components/ui";
import { listButtonClass, listHeadRowStyle, listRowClass, listRowStyle } from "../../components/ui/listLayout";
import { tableBodyTextClass, tdClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { ApiError, apiJson } from "../../lib/api-client";
import { rememberDocumentNumbers } from "../../lib/documentNumbers";
import { formatCalendarDay } from "../../lib/format";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { procurementApi } from "./procurementApi";
import { procurementErrorText, type ErrorPair } from "./procurementErrors";
import { defaultRfqDueDate, openRfqFor, requestNeedBy, requestsWaitingForQuotes, suggestedSuppliers, type PastOrder, type SupplierSuggestion } from "./newRfq";
import type { ProcurementDocument, RfqSourceRequest } from "./procurementTypes";

// Sourcing step 3: a clear way to start an RFQ. "New RFQ" on the RFQ list and
// "Request quotes" on an approved purchase request open this dialog. The buyer
// picks one approved request with no open RFQ (or starts from the request's
// own page), sees its lines, ticks the suppliers to invite (the suppliers on
// its lines and each item's preferred supplier start ticked; any other active
// supplier can be added; at least one), sets the due date and an optional
// title. Confirm creates a draft RFQ with the request's lines
// (POST /api/procurement/requests/:id/rfqs) and opens its page. Nothing is
// sent to the suppliers. The rules are in newRfq.ts.

export { CREATE_RFQ_PERMISSION } from "./newRfq";

const COPY = {
  titleNew: ["New RFQ", "新建询价单"],
  titleFor: ["Request quotes for {number}", "为 {number} 发起询价"],
  subtitle: ["Creates a draft RFQ with the request's lines. Nothing is sent to suppliers.", "用申请的采购行创建询价单草稿，系统不会向供应商发送任何内容。"],
  loading: ["Loading approved purchase requests…", "正在读取已批准的采购申请…"],
  retry: ["Try again", "重试"],
  noneTitle: ["No approved purchase request is waiting for quotes", "没有等待询价的已批准采购申请"],
  noneDetail: ["An RFQ starts from an approved purchase request that has no open RFQ or purchase order.", "询价单从已批准、且没有未结询价单或采购订单的采购申请发起。"],
  toRequests: ["Go to purchase requests", "前往采购申请"],
  request: ["Purchase request", "采购申请"],
  chooseRequest: ["Choose a purchase request", "请选择采购申请"],
  requestOption: ["{number} · {item} · need by {date}", "{number} · {item} · 需求日期 {date}"],
  requestOptionNoDate: ["{number} · {item}", "{number} · {item}"],
  moreLines: ["{item} +{count} more", "{item} 等 {count} 行"],
  lines: ["Lines to quote", "询价行"],
  item: ["Item", "物料"],
  quantity: ["Quantity", "数量"],
  needBy: ["Need by", "需求日期"],
  lineSupplier: ["Supplier on the request", "申请中的供应商"],
  suppliers: ["Suppliers to invite", "邀请的供应商"],
  suppliersHint: ["The suppliers on the request, each item's preferred supplier and the suppliers each item was last ordered from start ticked. Untick any, or add another active supplier.", "已勾选申请中的供应商、各物料的首选供应商，以及各物料最近下过单的供应商；可以取消勾选，或添加其他启用的供应商。"],
  orderedBefore: ["Ordered before for {items} (last {number}, {date})", "曾为 {items} 下单（最近 {number}，{date}）"],
  orderedBeforeNoNumber: ["Ordered before for {items} (last on {date})", "曾为 {items} 下单（最近 {date}）"],
  pastOrdersLoading: ["Checking who these items were ordered from before…", "正在查看这些物料以前向哪些供应商下过单…"],
  onRequest: ["On the request", "申请中已选"],
  preferredFor: ["Preferred for {items}", "{items} 的首选供应商"],
  preferred: ["Preferred supplier", "首选供应商"],
  added: ["Added by you", "手动添加"],
  addSupplier: ["Add a supplier", "添加供应商"],
  addPlaceholder: ["Choose a supplier to add", "选择要添加的供应商"],
  noSuggestion: ["No supplier is suggested for this request. Add at least one.", "此申请没有建议的供应商，请至少添加一家。"],
  supplierRequired: ["Tick at least one supplier to invite.", "请至少勾选一家要邀请的供应商。"],
  dueDate: ["Quotes due", "报价截止日期"],
  dueHint: ["Starts at 7 days from today, or at the request's need-by date if that comes first.", "默认为今天起 7 天；若申请的需求日期更早，则为需求日期。"],
  dueRequired: ["Choose a due date.", "请选择截止日期。"],
  duePast: ["Choose today or a later date.", "请选择今天或之后的日期。"],
  titleLabel: ["Title (optional)", "标题（可选）"],
  titleHint: ["Left blank, the title is “RFQ for {number}”.", "留空则标题为“RFQ for {number}”。"],
  openRfq: ["This request already has an open RFQ. Open it to record quotes, or cancel it first.", "该申请已有未结询价单。可打开它录入报价，或先取消它。"],
  openRfqLink: ["Open RFQ {number}", "打开询价单 {number}"],
  notApproved: ["This request is no longer approved, so it cannot go out for quotes.", "该申请已不是已批准状态，不能发起询价。"],
  goBack: ["Go back", "返回"],
  confirm: ["Create RFQ", "创建询价单"],
  creating: ["Creating…", "正在创建…"],
} as const;

const LOAD_FAILED: ErrorPair = ["The purchase requests and suppliers could not be loaded. Try again.", "无法读取采购申请和供应商，请重试。"];
const CREATE_FAILED: ErrorPair = ["The RFQ could not be created. Try again.", "询价单创建失败，请重试。"];
// The refusals of POST /api/procurement/requests/:id/rfqs with a sentence of their own.
const CREATE_CODES: Record<string, ErrorPair> = {
  DOWNSTREAM_OBJECT_ALREADY_EXISTS: ["This request already has an open RFQ or purchase order.", "该申请已有未结的询价单或采购订单。"],
  INVALID_STATE_TRANSITION: ["Only an approved purchase request can go out for quotes. This one has changed.", "只有已批准的采购申请才能发起询价，该申请的状态已变化。"],
  SUPPLIER_NOT_FOUND: ["A ticked supplier is not an active supplier of this workspace. Untick it and try again.", "勾选的供应商中有非本工作区启用的供应商，请取消勾选后重试。"],
  DATE_INVALID: ["Enter the due date as a date.", "请填写有效的截止日期。"],
};

type SupplierRow = { id: string; name?: string; supplierName?: string; supplierCode?: string; status?: string };
type ItemRow = { itemId?: string; id?: string; defaultSupplierId?: string };
type DialogData = {
  requests: RfqSourceRequest[];
  // null when the RFQ list could not be read (openRfqFor then uses the request's link).
  rfqs: ProcurementDocument[] | null;
  suppliers: SupplierRow[];
  preferredByItem: Map<string, string>;
};
type LoadState = { state: "loading" } | { state: "loaded"; value: DialogData } | { state: "error"; reason: unknown };

const isActive = (supplier: SupplierRow) => String(supplier.status || "active").toLowerCase() === "active";
const supplierName = (supplier: SupplierRow | undefined, id: string) => supplier?.name || supplier?.supplierName || id;

// The requests, the RFQs (to tell which requests have one open), the
// workspace's suppliers and each item's preferred supplier. A request page
// passes its request; the fresh copy from the list wins (its version).
async function readDialogData(request: RfqSourceRequest | null): Promise<DialogData> {
  const [requests, rfqs, suppliers, items] = await Promise.all([
    procurementApi.listRequests(),
    procurementApi.listDocuments("rfq").catch(() => null),
    apiJson<{ suppliers: SupplierRow[] }>("/api/master-data/suppliers/select"),
    // Without the items nothing is preselected as preferred; the rest still works.
    apiJson<{ items: ItemRow[] }>("/api/master-data/items?purchasable=true").catch(() => ({ items: [] as ItemRow[] })),
  ]);
  const rows: RfqSourceRequest[] = request && !requests.some((row) => row.id === request.id) ? [...requests, request] : requests;
  const preferredByItem = new Map<string, string>();
  for (const item of items.items || []) {
    const id = item.itemId || item.id;
    if (id && item.defaultSupplierId) preferredByItem.set(id, item.defaultSupplierId);
  }
  return { requests: rows, rfqs, suppliers: suppliers.suppliers || [], preferredByItem };
}

export function NewRfqDialog({ request = null, onClose }: {
  // The request whose page opened the dialog ("Request quotes"); none for "New RFQ".
  request?: RfqSourceRequest | null;
  onClose: () => void;
}) {
  const { language, locale, formatNumber, workspaceToday } = useI18n();
  const tr = (key: keyof typeof COPY) => COPY[key][language === "en-US" ? 0 : 1];
  const navigate = useNavigate();
  const baseId = useId();
  const [data, setData] = useState<LoadState>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [chosenId, setChosenId] = useState(request?.id || "");
  // The suppliers shown, in order (suggested, then added), and those ticked.
  const [listed, setListed] = useState<string[]>([]);
  const [ticked, setTicked] = useState<Set<string>>(() => new Set());
  // Each line item's past orders, per supplier, for the chosen request.
  const [pastOrders, setPastOrders] = useState<{ requestId: string; byItem: Map<string, PastOrder[]> } | null>(null);
  const listedRef = useRef<string[]>([]);
  listedRef.current = listed;
  // null: the default due date for the chosen request.
  const [dueInput, setDueInput] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ reason: unknown } | null>(null);
  // One key per request body: a double click or a retry after a lost reply
  // is the same command; a changed body is a new one.
  const keyRef = useRef<{ body: string; key: string } | null>(null);

  const value = data.state === "loaded" ? data.value : null;
  const activeSuppliers = (value?.suppliers || []).filter(isActive);
  const supplierById = new Map((value?.suppliers || []).map((supplier) => [supplier.id, supplier]));

  // Start from a request: its suggested suppliers ticked, the default due date.
  const startFrom = (loaded: DialogData, id: string) => {
    const target = loaded.requests.find((row) => row.id === id) || null;
    const suggestions = target ? suggestedSuppliers(target, loaded.preferredByItem, new Set(loaded.suppliers.filter(isActive).map((supplier) => supplier.id))) : new Map();
    setChosenId(id);
    setPastOrders(null);
    setListed([...suggestions.keys()]);
    setTicked(new Set(suggestions.keys()));
    setDueInput(null);
    setTitle("");
    setFailure(null);
  };

  useEffect(() => {
    let live = true;
    setData({ state: "loading" });
    readDialogData(request)
      .then((loaded) => {
        if (!live) return;
        setData({ state: "loaded", value: loaded });
        const waiting = requestsWaitingForQuotes(loaded.requests, loaded.rfqs);
        const first = request ? request.id : waiting.length === 1 ? waiting[0].id : "";
        if (first) startFrom(loaded, first);
      })
      .catch((reason) => { if (live) setData({ state: "error", reason }); });
    return () => { live = false; };
  }, [attempt]);

  const waiting = value ? requestsWaitingForQuotes(value.requests, value.rfqs) : [];
  const chosen = value?.requests.find((row) => row.id === chosenId) || null;
  const openRfq = chosen && value ? openRfqFor(chosen, value.rfqs) : null;
  const blocked = chosen ? (chosen.status !== "approved" ? "notApproved" : openRfq ? "openRfq" : "") : "";
  const pastByItem = pastOrders && chosen && pastOrders.requestId === chosen.id ? pastOrders.byItem : undefined;
  const suggestions: Map<string, SupplierSuggestion> = chosen && value
    ? suggestedSuppliers(chosen, value.preferredByItem, new Set(activeSuppliers.map((supplier) => supplier.id)), pastByItem)
    : new Map();

  // The suppliers each line's item was last ordered from (one read per item,
  // as the purchase request form does), added ticked once they are known. A
  // read that fails leaves the other suggestions as they are.
  useEffect(() => {
    if (!chosen || !value) return;
    let live = true;
    const itemIds = [...new Set((chosen.lines || []).map((line) => String(line.itemId || "").trim()).filter(Boolean))].slice(0, 20);
    Promise.all(itemIds.map((itemId) => apiJson<{ lastOrders?: PastOrder[] }>(`/api/procurement/item-supplier-orders?itemId=${encodeURIComponent(itemId)}`)
      .then((reply) => [itemId, reply.lastOrders || []] as [string, PastOrder[]])
      .catch(() => null)))
      .then((replies) => {
        if (!live) return;
        const byItem = new Map(replies.filter((reply): reply is [string, PastOrder[]] => reply !== null));
        setPastOrders({ requestId: chosen.id, byItem });
        const active = new Set(value.suppliers.filter(isActive).map((supplier) => supplier.id));
        const added = [...suggestedSuppliers(chosen, value.preferredByItem, active, byItem).keys()].filter((id) => !listedRef.current.includes(id));
        if (!added.length) return;
        setListed((current) => [...current, ...added.filter((id) => !current.includes(id))]);
        setTicked((current) => new Set([...current, ...added]));
      });
    return () => { live = false; };
    // chosen and value follow chosenId and the loaded data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenId, data.state]);
  const invitedIds = listed.filter((id) => ticked.has(id));
  const today = workspaceToday;
  const dueDate = dueInput ?? defaultRfqDueDate(today, chosen);
  const dueError = !dueDate ? tr("dueRequired") : today && dueDate < today ? tr("duePast") : "";
  const ready = Boolean(chosen) && !blocked && invitedIds.length > 0 && !dueError;
  const number = chosen ? chosen.number || chosen.id : "";
  const day = (iso?: string | null) => (iso ? formatCalendarDay(iso, locale) : "—");
  const fill = (text: string, values: Record<string, string>) => Object.entries(values).reduce((out, [name, part]) => out.split(`{${name}}`).join(part), text);
  const addable = activeSuppliers.filter((supplier) => !listed.includes(supplier.id)).sort((a, b) => supplierName(a, a.id).localeCompare(supplierName(b, b.id)));

  const requestLabel = (row: RfqSourceRequest) => {
    const lines = row.lines || [];
    const first = lines[0] ? lines[0].itemNameSnapshot || lines[0].sku || "" : "";
    const item = lines.length > 1 ? fill(tr("moreLines"), { item: first, count: formatNumber(lines.length - 1) }) : first;
    const needBy = requestNeedBy(row);
    return fill(needBy ? tr("requestOption") : tr("requestOptionNoDate"), { number: row.number || row.id, item: item || "—", date: day(needBy) });
  };
  const reasonText = (suggestion: SupplierSuggestion | undefined) => {
    if (!suggestion) return tr("added");
    const parts = [
      suggestion.onRequest ? tr("onRequest") : "",
      suggestion.preferred ? (suggestion.preferredFor.length ? fill(tr("preferredFor"), { items: suggestion.preferredFor.join(", ") }) : tr("preferred")) : "",
      suggestion.lastOrder && suggestion.orderedFor.length
        ? fill(tr(suggestion.lastOrder.orderNumber ? "orderedBefore" : "orderedBeforeNoNumber"), { items: suggestion.orderedFor.join(", "), number: suggestion.lastOrder.orderNumber || "", date: day(suggestion.lastOrder.day) })
        : "",
    ].filter(Boolean);
    return parts.join(" · ");
  };
  const toggle = (id: string) => {
    setFailure(null);
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const add = (id: string) => {
    if (!id || listed.includes(id)) return;
    setFailure(null);
    setListed((current) => [...current, id]);
    setTicked((current) => new Set([...current, id]));
  };
  const idempotencyKeyFor = (body: string) => {
    if (keyRef.current?.body !== body) keyRef.current = { body, key: globalThis.crypto.randomUUID() };
    return keyRef.current.key;
  };

  const confirm = async () => {
    if (!ready || busy || !chosen) return;
    const input = { expectedVersion: chosen.version ?? 0, invitedSupplierIds: invitedIds, dueDate, title: title.trim() };
    setBusy(true);
    setFailure(null);
    try {
      const result = await procurementApi.createRfqFromRequest(chosen.id, { ...input, idempotencyKey: idempotencyKeyFor(JSON.stringify([chosen.id, input])) });
      rememberDocumentNumbers("rfq", [result.rfq], (rfq) => [rfq.id, rfq.number]);
      navigate(`/app/procurement/rfq/${encodeURIComponent(result.rfq.id)}`);
      onClose();
    } catch (reason) {
      setFailure({ reason });
      setBusy(false);
      // Changed elsewhere (a newer version, another status, an RFQ made
      // meanwhile): read again, keeping the choices, so the dialog shows it.
      if (reason instanceof ApiError && reason.status === 409) {
        readDialogData(request).then((loaded) => setData({ state: "loaded", value: loaded })).catch(() => undefined);
      }
    }
  };

  // On a phone the need-by day and the requested supplier fold under the
  // item (phoneHidden), so the lines fit the dialog without scrolling sideways.
  const columns: Array<[string, "right" | undefined, boolean]> = [[tr("item"), undefined, false], [tr("quantity"), "right", false], [tr("needBy"), undefined, true], [tr("lineSupplier"), undefined, true]];
  const showForm = Boolean(value) && Boolean(chosen || (!request && waiting.length > 0));
  const empty = Boolean(value) && !request && waiting.length === 0 && !chosen;
  return (
    <Modal
      open
      onClose={busy ? () => undefined : onClose}
      title={request ? fill(tr("titleFor"), { number: request.number || request.id }) : tr("titleNew")}
      subtitle={tr("subtitle")}
      width={780}
      footer={(
        <>
          <button type="button" className={`${listButtonClass.secondary} disabled:opacity-60`} disabled={busy} onClick={onClose}>{tr("goBack")}</button>
          {showForm && !blocked && <button type="button" data-testid="new-rfq-confirm" className={`${listButtonClass.primary} disabled:cursor-not-allowed`} disabled={busy || !ready} onClick={() => void confirm()}>{busy ? tr("creating") : tr("confirm")}</button>}
        </>
      )}
    >
      <div className="space-y-4" data-testid="new-rfq-dialog">
        {data.state === "loading" && <p className="text-xs" role="status" style={{ color: A.sub }}>{tr("loading")}</p>}
        {data.state === "error" && (
          <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800" role="alert" data-testid="new-rfq-load-error">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" />
            <span className="flex-1">{procurementErrorText(data.reason, language, LOAD_FAILED)}</span>
            <button type="button" className="font-semibold underline" onClick={() => setAttempt((count) => count + 1)}>{tr("retry")}</button>
          </div>
        )}
        {empty && (
          <div className="rounded-lg border px-4 py-8 text-center text-sm" style={{ borderColor: A.border, color: A.sub }} data-testid="new-rfq-none">
            <div className="font-semibold" style={{ color: A.label }}>{tr("noneTitle")}</div>
            <div className="mt-1 text-xs">{tr("noneDetail")}</div>
            <Link to="/app/procurement/requests?status=approved" onClick={onClose} className="mt-3 inline-flex text-xs font-semibold text-blue-600" data-testid="new-rfq-requests-link">{tr("toRequests")}</Link>
          </div>
        )}
        {showForm && <>
          {!request && (
            <Field label={tr("request")} required>
              <select value={chosenId} disabled={busy} onChange={(event) => value && startFrom(value, event.target.value)} style={inputStyle} className="max-sm:min-h-9" data-testid="new-rfq-request">
                <option value="">{tr("chooseRequest")}</option>
                {waiting.map((row) => <option key={row.id} value={row.id}>{requestLabel(row)}</option>)}
                {chosen && !waiting.some((row) => row.id === chosen.id) && <option value={chosen.id}>{requestLabel(chosen)}</option>}
              </select>
            </Field>
          )}
          {blocked && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800" role="alert" data-testid="new-rfq-blocked">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" />
              <span>
                {tr(blocked === "openRfq" ? "openRfq" : "notApproved")}
                {blocked === "openRfq" && openRfq?.id && <> <Link to={`/app/procurement/rfq/${encodeURIComponent(openRfq.id)}`} onClick={onClose} className="inline-flex items-center gap-1 font-semibold underline" data-testid="new-rfq-open-rfq-link"><ExternalLink size={12} />{fill(tr("openRfqLink"), { number: openRfq.number || openRfq.id })}</Link></>}
              </span>
            </div>
          )}
          {chosen && !blocked && <>
            <div>
              <h3 className="mb-2 text-[13px] font-semibold" style={{ color: A.sub }}>{tr("lines")}</h3>
              <div className="overflow-x-auto rounded-lg border" style={{ borderColor: A.border }}>
                <table className={`w-full text-left sm:min-w-[560px] ${tableBodyTextClass}`} data-testid="new-rfq-lines">
                  <thead><tr style={listHeadRowStyle}>{columns.map(([label, align, phoneHidden]) => <th key={label} className={`${align === "right" ? thRightClass : thClass}${phoneHidden ? " max-sm:hidden" : ""}`} style={{ color: A.gray1 }}>{label}</th>)}</tr></thead>
                  <tbody>{(chosen.lines || []).map((line, index, lines) => {
                    const quantity = Number(line.quantity);
                    const needBy = day(line.needByDate || chosen.defaultNeedByDate);
                    const lineSupplier = line.supplierSnapshot?.supplierName || (line.supplierId ? supplierName(supplierById.get(line.supplierId), line.supplierId) : "—");
                    return (
                      <tr key={line.lineId || index} className={`${listRowClass} align-top`} style={listRowStyle(index, lines.length)} data-testid="new-rfq-line">
                        <td className={tdClass}>
                          <div className="font-medium" style={{ color: A.label }}>{line.itemNameSnapshot || line.sku || "—"}</div>
                          {line.sku && line.itemNameSnapshot && <div className="text-[11px]" style={{ color: A.sub }}>{line.sku}</div>}
                          <div className="text-[11px] sm:hidden" style={{ color: A.sub }} data-testid="new-rfq-line-phone-detail">{`${tr("needBy")} ${needBy} · ${tr("lineSupplier")} ${lineSupplier}`}</div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{line.quantity === null || line.quantity === undefined || line.quantity === "" || !Number.isFinite(quantity) ? "—" : formatNumber(quantity)}{line.unitSnapshot ? ` ${unitLabel(line.unitSnapshot, language, Number.isFinite(quantity) ? quantity : null)}` : ""}</td>
                        <td className="whitespace-nowrap px-4 py-3 max-sm:hidden">{needBy}</td>
                        <td className={`${tdClass} max-sm:hidden`}>{lineSupplier}</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            </div>

            <fieldset className="space-y-2" data-testid="new-rfq-suppliers">
              <legend className="text-[13px] font-semibold leading-5" style={{ color: A.sub }}>
                {tr("suppliers")}<span aria-hidden="true" className="ml-0.5 text-blue-600">*</span>
              </legend>
              <p className="text-[12px] leading-[18px]" style={{ color: A.gray2 }}>{tr("suppliersHint")}</p>
              {chosen && !pastByItem && <p className="text-xs" style={{ color: A.sub }} data-testid="new-rfq-past-orders-loading">{tr("pastOrdersLoading")}</p>}
              {listed.length === 0 && pastByItem && <p className="text-xs" style={{ color: A.sub }} data-testid="new-rfq-no-suggestion">{tr("noSuggestion")}</p>}
              {listed.length > 0 && (
                <ul className="divide-y divide-slate-100 rounded-lg border" style={{ borderColor: A.border }}>
                  {listed.map((id, index) => (
                    <li key={id} className="flex items-start gap-3 px-3 py-2">
                      <input type="checkbox" id={`${baseId}-supplier-${index}`} className="mt-1" checked={ticked.has(id)} disabled={busy} onChange={() => toggle(id)} data-testid="new-rfq-supplier" data-supplier-id={id} />
                      <label htmlFor={`${baseId}-supplier-${index}`} className="min-w-0 flex-1 text-[13px]">
                        <span className="font-medium" style={{ color: A.label }}>{supplierName(supplierById.get(id), id)}</span>
                        {supplierById.get(id)?.supplierCode && <span className="ml-2 text-[11px]" style={{ color: A.sub }}>{supplierById.get(id)?.supplierCode}</span>}
                        <span className="block text-[11px]" style={{ color: A.sub }}>{reasonText(suggestions.get(id))}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              {addable.length > 0 && (
                <Field label={tr("addSupplier")}>
                  <select value="" disabled={busy} onChange={(event) => add(event.target.value)} style={inputStyle} className="max-sm:min-h-9" data-testid="new-rfq-add-supplier">
                    <option value="">{tr("addPlaceholder")}</option>
                    {addable.map((supplier) => <option key={supplier.id} value={supplier.id}>{[supplierName(supplier, supplier.id), supplier.supplierCode].filter(Boolean).join(" · ")}</option>)}
                  </select>
                </Field>
              )}
              {invitedIds.length === 0 && <p className="text-[12px] leading-[18px] text-red-600" role="alert" data-testid="new-rfq-supplier-required">{tr("supplierRequired")}</p>}
            </fieldset>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={tr("dueDate")} required hint={tr("dueHint")} error={dueError || null}>
                <input type="date" value={dueDate} min={today || undefined} disabled={busy} onChange={(event) => { setFailure(null); setDueInput(event.target.value); }} style={inputStyle} data-testid="new-rfq-due-date" />
              </Field>
              <Field label={tr("titleLabel")} hint={fill(tr("titleHint"), { number })}>
                <input value={title} maxLength={200} disabled={busy} onChange={(event) => { setFailure(null); setTitle(event.target.value); }} style={inputStyle} data-testid="new-rfq-title" />
              </Field>
            </div>
          </>}
        </>}
        {failure && (
          <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800" role="alert" data-testid="new-rfq-create-error">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" />{procurementErrorText(failure.reason, language, CREATE_FAILED, CREATE_CODES)}
          </div>
        )}
      </div>
    </Modal>
  );
}
