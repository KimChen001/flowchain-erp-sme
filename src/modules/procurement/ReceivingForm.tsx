import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { RetryButton, listHeadRowStyle, listRowStyle } from "../../components/ui/listLayout";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { A, Card, Field, inputStyle } from "../../components/ui";
import { FieldError, FormActionBar, FormHeader, FormLineCard, FormSection, RequiredMark, focusFirstInvalid, formGridClass, invalidProps, useFormCopy } from "../../components/ui/formLayout";
import { FocusFirstField } from "../../components/ui/FocusFirstField";
import { tableBodyTextClass, tableScrollClass, tdClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { Reveal } from "../../components/motion/Motion";
import { useI18n } from "../../i18n/I18n";
import { ApiError, apiJson } from "../../lib/api-client";
import { createSecureClientMutationId } from "../../lib/client-id";
import { usePermissionSet } from "../../lib/usePermissionSet";
import { POST_ON_ARRIVAL } from "../../components/navigation/postOnArrival";
import { dateTimeInputInTimeZone, dateTimeInputToIso } from "../../lib/format";
import { receivingApi, type ReceivableLine, type ReceivablePurchaseOrder, type ReceiptInput, type ReceivingWarehouse } from "./receivingApi";
import { PrefillSourceChip } from "../../components/prefill/PrefillSource";
import { buildSuggestionTrail, type PrefillEntry } from "../../lib/prefill";
import { ReceivablePurchaseOrderChooser } from "./ReceivablePurchaseOrderChooser";
import { DocumentNumber } from "../../lib/documentNumbers";
import { procurementErrorCode, procurementErrorText } from "./procurementErrors";
import { useMediaQuery } from "./listPaging";
import { unitLabel } from "../../i18n/unitLabels";
import { LoadingRecord } from "../../components/ui/loading";

// English source copy with its Chinese translation.
const COPY: Record<string, [string, string]> = {
  titleEdit: ["Edit receipt draft", "编辑收货草稿"],
  details: ["Receipt details", "收货信息"],
  linesTitle: ["Lines to receive", "收货明细"],
  loading: ["Loading the purchase order…", "正在读取采购订单…"],
  loadFailed: ["The purchase order could not be loaded for receiving.", "可收货的采购订单加载失败。"],
  retry: ["Retry", "重试"],
  allReceived: ["Everything on this order has been received.", "该采购订单已全部收货。"],
  notReceivable: ["This purchase order cannot be received in its current status.", "该采购订单当前状态不可收货。"],
  purchaseOrder: ["Purchase order", "采购订单"],
  warehouse: ["Receiving warehouse", "收货仓库"],
  selectWarehouse: ["Select a warehouse", "选择仓库"],
  noWarehouse: ["You have no warehouse you can receive into. Ask an administrator for warehouse access.", "你没有可收货的仓库权限，请联系管理员。"],
  arrivedAt: ["Arrival time", "到货时间"],
  timezone: ["Workspace time zone", "工作区时区"],
  note: ["Note", "备注"],
  include: ["Receive", "收货"],
  includeAll: ["Receive every line", "全部收货"],
  item: ["Item", "物料"],
  remaining: ["Open", "未收"],
  // Under the open quantity, once part of the line has come in.
  receivedOf: ["{received} of {ordered} received", "已收 {received} / {ordered}"],
  nothingLeft: ["Nothing left to receive", "已无待收数量"],
  accepted: ["Accepted", "合格"],
  rejected: ["Rejected", "拒收"],
  rejectionReason: ["Rejection reason", "拒收原因"],
  location: ["Location", "库位"],
  locationNew: ["New location in this warehouse", "此仓库的新库位"],
  saveDraft: ["Save draft", "保存草稿"],
  // Submitting does not post: the receipt page then offers Post receipt.
  saveSubmit: ["Save and submit", "保存并提交"],
  // For whoever may also post: the receipt page opens with what posting changes, and asks.
  savePost: ["Save and post", "保存并过账"],
  // After saving, with the receipt's number ({doc}).
  doneSubmit: ["Submitted {doc}", "已提交 {doc}"],
  doneDraft: ["Saved draft {doc}", "已保存草稿 {doc}"],
  lineLabel: ["Line {n}", "第 {n} 行"],
  lineRequired: ["Select at least one line to receive.", "请至少选择一行收货。"],
  // A delivery rejected in full is recorded with 0 accepted (design audit L1-14).
  quantityRequired: ["Enter an accepted quantity, a rejected quantity, or both.", "请填写合格数量、拒收数量或两者。"],
  overReceipt: ["Accepted quantity is more than the open quantity on the purchase order.", "合格数量超过采购订单未收数量。"],
  invalidQuantity: ["Enter a number with up to four decimal places.", "请输入最多四位小数的数量。"],
  reasonRequired: ["Enter a reason for the rejected quantity.", "请填写拒收原因。"],
  warehouseRequired: ["Select the receiving warehouse.", "请选择收货仓库。"],
  arrivalRequired: ["Enter the arrival time.", "请填写到货时间。"],
  failed: ["The receipt could not be saved.", "收货单保存失败。"],
  versionConflict: ["The receipt changed since it was loaded. Reload and try again.", "收货单已被修改，请刷新后重试。"],
  permissionDenied: ["Your role cannot prepare receipts.", "你的角色无权准备收货单。"],
  warehouseDenied: ["You cannot receive into this warehouse.", "你无权在该仓库收货。"],
  capability: ["Receiving is not enabled for this workspace.", "当前工作区未启用收货过账。"],
  immutable: ["This receipt was already submitted or posted and can no longer be edited.", "该收货单已提交或过账，无法再编辑。"],
};

type Detail = {
  receivingDocument: { id: string; documentNumber: string; workflowStatus: string; postingStatus: string; version: number; arrivedAt?: string | null; warehouse?: { id?: string } | null };
  purchaseOrder: { id: string };
  lines: Array<{ poLineId: string; acceptedQuantity: string; rejectedQuantity: string; rejectionReason?: string | null; location?: string }>;
};
type LineState = { include: boolean; accepted: string; rejected: string; reason: string; location: string };
// A line's messages, as COPY keys, by field.
type LineIssues = { accepted?: string; rejected?: string; reason?: string };

const QUANTITY = /^\d+(?:\.\d{1,4})?$/;
// The location holding most of the item in the warehouse, so a receipt adds to
// that stock record instead of starting one without a location.
const stockedLocation = (line: ReceivableLine, warehouseId: string) => line.stockLocations?.find((row) => row.warehouseId === warehouseId)?.location || "";
// Four-decimal quantities compared as integers of 1/10000, as the server does.
const units = (value: string) => {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole || "0") * 10000n + BigInt((fraction + "0000").slice(0, 4));
};

// Some of the line is rejected, so its reason is asked for.
const rejectsSome = (value?: LineState) => {
  const rejected = value?.rejected.trim() || "0";
  return Boolean(value?.include) && QUANTITY.test(rejected) && units(rejected) > 0n;
};

// Rejected goods come off the accepted ones while the two still make up what
// was open; an accepted quantity the person typed stays.
const rejecting = (line: ReceivableLine, value: LineState, rejected: string): Partial<LineState> => {
  const [accepted, before, after] = [value.accepted.trim(), value.rejected.trim() || "0", rejected.trim() || "0"];
  if (![accepted, before, after].every((text) => QUANTITY.test(text))) return { rejected };
  const open = units(line.remainingQuantity);
  const left = open - units(after);
  return units(accepted) + units(before) === open && left >= 0n ? { rejected, accepted: String(Number(left) / 10000) } : { rejected };
};

type ReceivingFormProps = { mode: "new" | "edit"; purchaseOrderId?: string; receiptId?: string };

// A new receipt opened without an order shows the orders that can be received
// now; choosing one opens the form. Each order or receipt gets a form of its
// own, so its state and its create key never carry over to another.
export function ReceivingForm({ mode, purchaseOrderId = "", receiptId = "" }: ReceivingFormProps) {
  if (mode === "new" && !purchaseOrderId) return <ReceivablePurchaseOrderChooser />;
  return <ReceivingFormBody key={`${mode}:${purchaseOrderId}:${receiptId}`} mode={mode} purchaseOrderId={purchaseOrderId} receiptId={receiptId} />;
}

function ReceivingFormBody({ mode, purchaseOrderId = "", receiptId = "" }: ReceivingFormProps) {
  const { language, timezone, formatNumber } = useI18n();
  const tr = (key: string) => COPY[key][language === "en-US" ? 0 : 1];
  const navigate = useNavigate();
  const [po, setPo] = useState<ReceivablePurchaseOrder | null>(null);
  const [warehouses, setWarehouses] = useState<ReceivingWarehouse[]>([]);
  const [draft, setDraft] = useState<Detail["receivingDocument"] | null>(null);
  const [lines, setLines] = useState<Record<string, LineState>>({});
  const [warehouseId, setWarehouseId] = useState("");
  const [arrivedAt, setArrivedAt] = useState("");
  const [note, setNote] = useState("");
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  // A save was refused: the messages show, and go as each field is fixed.
  const [checked, setChecked] = useState(false);
  const formCopy = useFormCopy();
  const formRef = useRef<HTMLDivElement>(null);
  const idBase = useId();
  const [serverError, setServerError] = useState("");
  // The failed request's code, in the message's tooltip for support.
  const [serverErrorCode, setServerErrorCode] = useState<string | undefined>();
  const [saving, setSaving] = useState<"" | "draft" | "submit" | "post">("");
  const mayPost = Boolean(usePermissionSet()?.has("receiving.post"));
  // One key per form: a resend after a lost response replays the same receipt.
  const [createKey] = useState(() => createSecureClientMutationId("receipt"));
  // What a new receipt was prefilled with, and from where (docs/ai-prefill-autocomplete-design.md, J4).
  const [prefill, setPrefill] = useState<{ warehouseId?: PrefillEntry; arrivedAt?: PrefillEntry; accepted: Record<string, string> } | null>(null);
  const [createdId, setCreatedId] = useState("");
  // Below 768 px each line is a card with its fields stacked; wider screens
  // keep the table. Only one is drawn, so every field keeps one name.
  const phone = useMediaQuery("(max-width: 767.98px)");

  const load = useCallback(async () => {
    setState("loading");
    try {
      let detail: Detail | null = null;
      let poId = purchaseOrderId;
      if (mode === "edit") {
        detail = await apiJson<Detail>(`/api/procurement/receiving/${encodeURIComponent(receiptId)}`);
        poId = detail.purchaseOrder.id;
      }
      if (!poId) { setState("error"); return; }
      const [receivable, profile] = await Promise.all([
        receivingApi.receivableLines(poId),
        // The user's default warehouse, the fallback for a new receipt.
        mode === "new" ? apiJson<{ defaultWarehouseId?: string | null }>("/api/me/profile").catch(() => null) : Promise.resolve(null),
      ]);
      const existing = new Map((detail?.lines || []).map((line) => [line.poLineId, line]));
      setPo(receivable.purchaseOrder);
      setWarehouses(receivable.warehouses);
      setDraft(detail?.receivingDocument || null);
      setLines(Object.fromEntries(receivable.purchaseOrder.lines.map((line) => {
        const saved = existing.get(line.id);
        return [line.id, saved
          ? { include: true, accepted: String(Number(saved.acceptedQuantity)), rejected: String(Number(saved.rejectedQuantity)), reason: saved.rejectionReason || "", location: saved.location || "" }
          : { include: mode === "new" && units(line.remainingQuantity) > 0n, accepted: mode === "new" ? String(Number(line.remainingQuantity)) : "", rejected: "0", reason: "", location: "" }];
      })));
      // The saved warehouse; for a new receipt, the purchase order's, else the
      // user's default, else the only one the user may receive into.
      const usable = (id?: string | null) => Boolean(id) && receivable.warehouses.some((row) => row.id === id);
      const saved = detail?.receivingDocument.warehouse?.id || "";
      const fromPo = receivable.purchaseOrder.defaultWarehouseId || "";
      const fromUser = profile?.defaultWarehouseId || "";
      const [chosen, ref] = usable(saved) ? [saved, ""]
        : usable(fromPo) ? [fromPo, "purchase_order:warehouse"]
          : usable(fromUser) ? [fromUser, "user:default_warehouse"]
            : receivable.warehouses.length === 1 ? [receivable.warehouses[0].id, "workspace:only_warehouse"] : ["", ""];
      setWarehouseId(chosen);
      if (mode === "new") setLines((current) => Object.fromEntries(Object.entries(current).map(([id, value]) => {
        const line = receivable.purchaseOrder.lines.find((row) => row.id === id);
        return [id, line ? { ...value, location: stockedLocation(line, chosen) } : value];
      })));
      const arrival = dateTimeInputInTimeZone(detail?.receivingDocument.arrivedAt ? new Date(detail.receivingDocument.arrivedAt) : new Date(), timezone);
      setArrivedAt(arrival);
      setPrefill(mode === "new" ? {
        ...(chosen && ref ? { warehouseId: { source: "default", ref, value: chosen } } : {}),
        arrivedAt: { source: "default", ref: "clock:now", value: arrival },
        accepted: Object.fromEntries(receivable.purchaseOrder.lines.filter((line) => units(line.remainingQuantity) > 0n).map((line) => [line.id, String(Number(line.remainingQuantity))])),
      } : null);
      setState("ready");
    } catch {
      setState("error");
    }
  }, [mode, purchaseOrderId, receiptId, timezone]);

  useEffect(() => { void load(); }, [load]);

  const update = (lineId: string, patch: Partial<LineState>) => setLines((current) => ({ ...current, [lineId]: { ...current[lineId], ...patch } }));
  // A location left empty or still on the old warehouse's stocked location
  // follows the new warehouse; one the person typed stays.
  const changeWarehouse = (next: string) => {
    if (po) setLines((current) => Object.fromEntries(Object.entries(current).map(([id, value]) => {
      const line = po.lines.find((row) => row.id === id);
      const untouched = line && (!value.location.trim() || value.location === stockedLocation(line, warehouseId));
      return [id, line && untouched ? { ...value, location: stockedLocation(line, next) } : value];
    })));
    setWarehouseId(next);
  };
  const knownLocations = warehouses.find((row) => row.id === warehouseId)?.locations || [];

  // The receipt's rules, each message under its field: `form` holds what
  // has no field (no line chosen).
  const validation = useMemo(() => {
    const form: string[] = [];
    const header: { warehouse?: string; arrival?: string } = {};
    const byLine: Record<string, LineIssues> = {};
    if (!po) return { form, header, byLine, count: 0 };
    const chosen = po.lines.filter((line) => lines[line.id]?.include);
    if (!chosen.length) form.push("lineRequired");
    for (const line of chosen) {
      const value = lines[line.id];
      const accepted = value.accepted.trim();
      const rejected = value.rejected.trim() || "0";
      const issue: LineIssues = {};
      if (!QUANTITY.test(accepted)) issue.accepted = "invalidQuantity";
      else if (units(accepted) > units(line.remainingQuantity)) issue.accepted = "overReceipt";
      if (!QUANTITY.test(rejected)) issue.rejected = "invalidQuantity";
      else if (units(rejected) > 0n && !value.reason.trim()) issue.reason = "reasonRequired";
      // 0 accepted records a delivery rejected in full, with its rejected
      // quantity and reason (design audit L1-14); 0 and 0 records nothing.
      if (!issue.accepted && !issue.rejected && units(accepted) === 0n && units(rejected) === 0n) issue.accepted = "quantityRequired";
      if (Object.keys(issue).length) byLine[line.id] = issue;
    }
    if (!warehouseId) header.warehouse = "warehouseRequired";
    if (!dateTimeInputToIso(arrivedAt, timezone)) header.arrival = "arrivalRequired";
    return { form, header, byLine, count: form.length + Object.keys(header).length + Object.keys(byLine).length };
  }, [arrivedAt, lines, po, timezone, warehouseId]);
  const shown = checked ? validation : { form: [] as string[], header: {} as typeof validation.header, byLine: {} as Record<string, LineIssues>, count: 0 };

  const serverMessage = (error: unknown) => {
    if (!(error instanceof ApiError)) return tr("failed");
    const byCode: Record<string, string> = {
      RECEIVING_OVER_RECEIPT: tr("overReceipt"), RECEIVING_REJECTION_REASON_REQUIRED: tr("reasonRequired"), RECEIVING_QUANTITY_REQUIRED: tr("quantityRequired"),
      SYNC_VERSION_CONFLICT: tr("versionConflict"), RECEIVING_IMMUTABLE: tr("immutable"), RECEIVING_WORKFLOW_CONFLICT: tr("immutable"),
      AUTHORIZATION_PERMISSION_DENIED: tr("permissionDenied"), WAREHOUSE_SCOPE_DENIED: tr("warehouseDenied"),
      CAPABILITY_NOT_AVAILABLE: tr("capability"), RECEIVING_PURCHASE_ORDER_NOT_RECEIVABLE: tr("notReceivable"),
    };
    return byCode[error.code || ""] || `${tr("failed")} ${procurementErrorText(error, language, ["Try again in a moment.", "请稍后重试。"])}`;
  };

  async function save(then: "draft" | "submit" | "post") {
    setChecked(true);
    if (validation.count || !po) {
      focusFirstInvalid(formRef.current);
      return;
    }
    const input: ReceiptInput = {
      warehouseId,
      arrivedAt: dateTimeInputToIso(arrivedAt, timezone),
      note: note.trim(),
      lines: po.lines.filter((line) => lines[line.id]?.include).map((line) => ({
        purchaseOrderLineId: line.id,
        acceptedQuantity: lines[line.id].accepted.trim(),
        rejectedQuantity: lines[line.id].rejected.trim() || "0",
        // A reason typed before the rejected quantity went back to 0 is off the screen, so it is not saved.
        rejectionReason: rejectsSome(lines[line.id]) ? lines[line.id].reason.trim() : "",
        location: lines[line.id].location.trim(),
      })),
    };
    setSaving(then);
    try {
      const id = draft?.id || createdId;
      // A new receipt says which prefilled values were kept: codes only.
      const suggestionTrail = !id && prefill ? buildSuggestionTrail({
        origin: "form",
        prefills: {
          ...(prefill.warehouseId ? { warehouseId: prefill.warehouseId } : {}),
          ...(prefill.arrivedAt ? { arrivedAt: prefill.arrivedAt } : {}),
          ...Object.fromEntries(po.lines.map((line, index) => [line.id, index] as const).filter(([lineId]) => prefill.accepted[lineId] !== undefined).slice(0, 30)
            .map(([lineId, index]) => [`line${index + 1}.acceptedQuantity`, { source: "record" as const, ref: "purchase_order:remaining", value: prefill.accepted[lineId] }])),
        },
        values: {
          warehouseId, arrivedAt,
          ...Object.fromEntries(po.lines.map((line, index) => [`line${index + 1}.acceptedQuantity`, lines[line.id]?.include ? lines[line.id].accepted.trim() : ""])),
        },
      }) : null;
      const saved = id
        ? await receivingApi.revise(id, input, draft?.version ?? 0, createSecureClientMutationId("receipt-revise"))
        : await receivingApi.create(po.id, suggestionTrail ? { ...input, suggestionTrail } : input, createKey);
      setCreatedId(saved.entityId);
      setDraft({ ...(draft || { warehouse: null, arrivedAt: null }), ...saved.receivingDocument });
      if (then === "submit") await receivingApi.submit(saved.entityId, saved.receivingDocument.version, createSecureClientMutationId("receipt-submit"));
      // "Submitted GRN-…" / "Saved draft GRN-…": the number the receipt now has.
      if (then !== "post") toast.success(tr(then === "submit" ? "doneSubmit" : "doneDraft").replace("{doc}", saved.receivingDocument.documentNumber || saved.entityId));
      // It stays a draft until the posting is confirmed there, so Cancel leaves it open to edit.
      navigate(`/app/procurement/receiving/${encodeURIComponent(saved.entityId)}`, then === "post" ? POST_ON_ARRIVAL : undefined);
    } catch (error) {
      setServerError(serverMessage(error));
      setServerErrorCode(procurementErrorCode(error));
    } finally {
      setSaving("");
    }
  }

  if (state === "loading") return <LoadingRecord label={tr("loading")} />;
  if (state === "error" || !po) return (
    <Card className="py-16 text-center" data-testid="receiving-form-error">
      <div className="text-sm font-semibold" style={{ color: A.label }}>{tr("loadFailed")}</div>
      <RetryButton onClick={() => void load()} label={tr("retry")} />
    </Card>
  );

  const cellInputClass = "rounded-lg border px-2 py-1.5 text-[13px] leading-5 disabled:bg-slate-50 disabled:text-slate-400";
  // A message under a table input wraps instead of widening its column.
  const cellErrorClass = "max-w-40";
  const openLines = po.lines.filter((line) => units(line.remainingQuantity) > 0n);
  const takenLines = openLines.filter((line) => lines[line.id]?.include).length;
  // A line taken in without a quantity starts at what is open on it.
  const include = (line: ReceivableLine, on: boolean) => update(line.id, { include: on, ...(on && !lines[line.id]?.accepted.trim() ? { accepted: String(Number(line.remainingQuantity)) } : {}) });
  // Each line's controls, drawn in the table or on a card. The names stay
  // "Accepted SKU" and so on, whichever is drawn.
  const lineViews = po.lines.map((line, index) => {
    const value = lines[line.id];
    const taken = Boolean(value?.include);
    const quantity = (text: string) => `${formatNumber(Number(text))}${line.unit ? ` ${unitLabel(line.unit, language, Number(text))}` : ""}`;
    const issue = shown.byLine[line.id] || {};
    const errorId = (field: keyof LineIssues) => `${idBase}-${field}-${index}`;
    const fieldId = (field: string) => `${idBase}-${field}-input-${index}`;
    const error = (field: keyof LineIssues, className: string) => issue[field] ? <FieldError id={errorId(field)} className={className}>{tr(issue[field]!)}</FieldError> : null;
    return {
      line, index, taken, quantity, fieldId,
      // Nothing left to receive on it, and nothing of it in this receipt.
      done: !taken && units(line.remainingQuantity) <= 0n,
      rejectsSome: rejectsSome(value),
      receivedSoFar: units(line.receivedQuantity) > 0n ? tr("receivedOf").replace("{received}", formatNumber(Number(line.receivedQuantity))).replace("{ordered}", formatNumber(Number(line.orderedQuantity))) : "",
      includeBox: (size: string) => <input type="checkbox" aria-label={`${tr("include")} ${line.sku}`} checked={taken} onChange={(event) => include(line, event.target.checked)} className={`${size} accent-blue-600`} />,
      acceptedInput: (width: string, errorClass = "") => <>
        <input id={fieldId("accepted")} aria-label={`${tr("accepted")} ${line.sku}`} aria-required={taken} {...invalidProps(errorId("accepted"), issue.accepted)} inputMode="decimal" value={value?.accepted || ""} disabled={!taken} onChange={(event) => update(line.id, { accepted: event.target.value })} className={`${cellInputClass} ${width}`} />
        {error("accepted", errorClass)}
      </>,
      rejectedInput: (width: string, errorClass = "") => <>
        <input id={fieldId("rejected")} aria-label={`${tr("rejected")} ${line.sku}`} {...invalidProps(errorId("rejected"), issue.rejected)} inputMode="decimal" value={value?.rejected || ""} disabled={!taken} onChange={(event) => update(line.id, rejecting(line, value, event.target.value))} className={`${cellInputClass} ${width}`} />
        {error("rejected", errorClass)}
      </>,
      // Asked only once something is rejected.
      reasonInput: (width: string, errorClass = "") => <>
        <input id={fieldId("reason")} aria-label={`${tr("rejectionReason")} ${line.sku}`} aria-required {...invalidProps(errorId("reason"), issue.reason)} placeholder={tr("rejectionReason")} value={value?.reason || ""} onChange={(event) => update(line.id, { reason: event.target.value })} className={`${cellInputClass} ${width}`} />
        {error("reason", errorClass)}
      </>,
      locationInput: (width: string) => <>
        <input id={fieldId("location")} aria-label={`${tr("location")} ${line.sku}`} list="receiving-locations" value={value?.location || ""} disabled={!taken} onChange={(event) => update(line.id, { location: event.target.value })} className={`${cellInputClass} ${width}`} />
        {/* A location the warehouse does not have yet is said, as it may be a slip. */}
        {taken && value.location.trim() && value.location.trim().toLowerCase() !== stockedLocation(line, warehouseId).toLowerCase() && !knownLocations.some((known) => known.toLowerCase() === value.location.trim().toLowerCase())
          ? <span data-testid="receiving-location-new" className="mt-1 block text-[11px]" style={{ color: A.sub }}>{tr("locationNew")}</span>
          : null}
      </>,
    };
  });
  // A card's field: its label above the control.
  const cardField = (id: string, label: ReactNode, control: ReactNode) => (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-[13px] font-semibold leading-5" style={{ color: A.sub }}>{label}</label>
      {control}
    </div>
  );
  const fieldIssues = Object.keys(shown.header).length + Object.keys(shown.byLine).length > 0;
  const message = shown.form.length || fieldIssues || serverError ? (
    <>
      {shown.form.map((key) => <div key={key}>{tr(key)}</div>)}
      {fieldIssues && <div>{formCopy("checkFields")}</div>}
      {serverError && <div title={serverErrorCode}>{serverError}</div>}
    </>
  ) : null;
  return (
    <div ref={formRef} className="space-y-5" data-testid="receiving-form">
      <FocusFirstField />
      {/* A new receipt's page already carries its title. */}
      {mode === "edit" && <FormHeader title={`${tr("titleEdit")}${draft?.documentNumber ? ` · ${draft.documentNumber}` : ""}`} />}

      <FormSection title={tr("details")} quiet>
        <p className="mb-4 text-sm" style={{ color: A.sub }} data-testid="receiving-form-order">
          {tr("purchaseOrder")} <span className="font-semibold" style={{ color: A.label }}><DocumentNumber type="purchase_order" id={po.id} number={po.number} /></span>{po.supplierName ? ` · ${po.supplierName}` : ""}
        </p>
        {!po.receivable && <p className="mb-4 text-sm text-slate-700">{tr(openLines.length ? "notReceivable" : "allReceived")}</p>}
        {!warehouses.length && <p className="mb-4 text-sm text-slate-700">{tr("noWarehouse")}</p>}
        <div className={formGridClass}>
          <Field label={tr("warehouse")} required error={shown.header.warehouse ? tr(shown.header.warehouse) : null}>
            <select aria-label={tr("warehouse")} value={warehouseId} onChange={(event) => changeWarehouse(event.target.value)} style={inputStyle}>
              <option value="">{tr("selectWarehouse")}</option>
              {warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>)}
            </select>
            <PrefillSourceChip entry={prefill?.warehouseId} current={warehouseId} testId="receiving-prefill-warehouse" />
          </Field>
          <Field label={tr("arrivedAt")} required error={shown.header.arrival ? tr(shown.header.arrival) : null}>
            <input aria-label={tr("arrivedAt")} type="datetime-local" value={arrivedAt} onChange={(event) => setArrivedAt(event.target.value)} style={inputStyle} />
            {/* Said only to someone whose clock shows another time. */}
            {timezone && timezone !== Intl.DateTimeFormat().resolvedOptions().timeZone && <span className="block text-[11px]" style={{ color: A.sub }}>{tr("timezone")}: {timezone}</span>}
            <PrefillSourceChip entry={prefill?.arrivedAt} current={arrivedAt} testId="receiving-prefill-arrival" />
          </Field>
          <div className="sm:col-span-2">
            <Field label={tr("note")}>
              <textarea aria-label={tr("note")} value={note} onChange={(event) => setNote(event.target.value)} rows={2} style={{ ...inputStyle, resize: "vertical" }} />
            </Field>
          </div>
        </div>
      </FormSection>

      <FormSection title={tr("linesTitle")}>
        {phone ? (
          // A phone: one card per line. The item with its Receive box and what
          // is open, then the fields, which go away with the box.
          <div className="space-y-3" data-testid="receiving-form-cards">
            {lineViews.map((view) => (
              <FormLineCard key={view.line.id} only label={tr("lineLabel").replace("{n}", String(view.index + 1))} testId="receiving-form-line">
                <label className={`flex min-h-11 cursor-pointer items-center gap-3 ${view.done ? "pointer-events-none" : ""}`}>
                  {view.done ? <span className="h-5 w-5 shrink-0" /> : view.includeBox("h-5 w-5 shrink-0")}
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold leading-5" style={{ color: view.done ? A.sub : A.label }}>{view.line.itemName}</span>
                    <span className="block text-xs" style={{ color: A.sub }}>{view.line.sku}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    {view.done
                      ? <span className="text-xs" style={{ color: A.sub }}>{tr("nothingLeft")}</span>
                      : <span className="block text-sm font-semibold leading-5 tabular-nums" style={{ color: A.label }}><span className="font-normal" style={{ color: A.sub }}>{tr("remaining")}</span> {view.quantity(view.line.remainingQuantity)}</span>}
                    {!view.done && view.receivedSoFar && <span className="block text-xs tabular-nums" style={{ color: A.sub }}>{view.receivedSoFar}</span>}
                  </span>
                </label>
                <div className="-mx-1"><Reveal open={view.taken}>
                  <div className="px-1 pb-1 pt-3">
                    <div className="grid grid-cols-2 gap-3">
                      {cardField(view.fieldId("accepted"), <>{tr("accepted")} <RequiredMark /></>, view.acceptedInput("w-full"))}
                      {cardField(view.fieldId("rejected"), tr("rejected"), view.rejectedInput("w-full"))}
                    </div>
                    <div className="-mx-1"><Reveal open={view.rejectsSome}><div className="px-1 pb-1 pt-3">{view.reasonInput("w-full")}</div></Reveal></div>
                    <div className="pt-3">{cardField(view.fieldId("location"), tr("location"), view.locationInput("w-full"))}</div>
                  </div>
                </Reveal></div>
              </FormLineCard>
            ))}
          </div>
        ) : (
          // The table reaches the card's edges: no box inside the card.
          <div className={`-mx-4 -mb-4 border-t sm:-mx-5 sm:-mb-5 ${tableScrollClass}`} style={{ borderColor: A.border }}>
            <table className={`w-full min-w-[660px] text-left ${tableBodyTextClass}`}>
              <thead style={{ color: A.gray1 }}>
                <tr style={listHeadRowStyle}>
                  <th className="w-12 py-1 pl-4 pr-1 sm:pl-5">
                    {openLines.length > 1
                      ? <label className="inline-flex h-7 w-7 cursor-pointer items-center justify-center">
                        <input type="checkbox" aria-label={tr("includeAll")} checked={takenLines === openLines.length} ref={(box) => { if (box) box.indeterminate = takenLines > 0 && takenLines < openLines.length; }}
                          onChange={(event) => openLines.forEach((line) => include(line, event.target.checked))} className="h-4 w-4 accent-blue-600" />
                      </label>
                      : <span className="sr-only">{tr("include")}</span>}
                  </th>
                  <th className={thClass}>{tr("item")}</th>
                  <th className={thRightClass}>{tr("remaining")}</th>
                  <th className={thClass}>{tr("accepted")} <RequiredMark /></th>
                  <th className={thClass}>{tr("rejected")}</th>
                  <th className={thClass}>{tr("location")}</th>
                </tr>
              </thead>
              <tbody>
                {lineViews.map((view) => (
                  <tr key={view.line.id} className="align-top" style={listRowStyle(view.index, lineViews.length)} data-testid="receiving-form-line">
                    {/* The box sits in a 24 px target. */}
                    <td className="py-3 pl-4 pr-1 sm:pl-5">{!view.done && <label className="inline-flex h-7 w-7 cursor-pointer items-center justify-center">{view.includeBox("h-4 w-4")}</label>}</td>
                    <td className={`${tdClass} w-[32%]`}>
                      <div className="font-medium leading-5" style={{ color: view.taken ? A.label : A.sub }}>{view.line.itemName}</div>
                      <div className="text-xs" style={{ color: A.sub }}>{view.line.sku}</div>
                    </td>
                    <td className={tdNumericRightClass}>
                      {!view.done && <div className="font-semibold leading-5" style={{ color: view.taken ? A.label : A.sub }}>{view.quantity(view.line.remainingQuantity)}</div>}
                      {view.receivedSoFar && <div className="text-xs" style={{ color: A.sub }}>{view.receivedSoFar}</div>}
                    </td>
                    {view.done ? <td colSpan={3} className={tdClass} style={{ color: A.sub }}>{tr("nothingLeft")}</td> : <>
                      <td className="px-4 py-2">{view.acceptedInput("w-20", cellErrorClass)}</td>
                      <td className="min-w-[168px] px-4 py-2">
                        {view.rejectedInput("w-20", cellErrorClass)}
                        {/* 4 px beside it, so its focus ring is not cut while it opens. */}
                        <div className="-mx-1"><Reveal open={view.rejectsSome}><div className="px-1 pb-1 pt-1.5">{view.reasonInput("w-full", cellErrorClass)}</div></Reveal></div>
                      </td>
                      <td className="px-4 py-2 sm:pr-5">{view.locationInput("w-24")}</td>
                    </>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <datalist id="receiving-locations">{knownLocations.map((location) => <option key={location} value={location} />)}</datalist>
      </FormSection>

      <FormActionBar
        onCancel={() => navigate(-1)}
        draft={{ label: tr("saveDraft"), onClick: () => { setServerError(""); void save("draft"); }, busy: saving === "draft", disabled: !po.receivable, testId: "receiving-form-save" }}
        submit={mayPost
          ? { label: tr("savePost"), onClick: () => { setServerError(""); void save("post"); }, busy: saving === "post", disabled: !po.receivable, testId: "receiving-form-post" }
          : { label: tr("saveSubmit"), onClick: () => { setServerError(""); void save("submit"); }, busy: saving === "submit", disabled: !po.receivable, testId: "receiving-form-submit" }}
        message={message}
        messageTestId="receiving-form-errors"
      />
    </div>
  );
}
