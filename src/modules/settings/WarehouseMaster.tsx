import { useCallback, useEffect, useRef, useState } from "react";
import { FocusFirstField } from "../../components/ui/FocusFirstField";
import { Plus } from "lucide-react";
import { ApiError, apiJson } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
import { forgetWarehouseNames } from "../../lib/useWarehouseNames";
import { Card, Field, useConfirm } from "../../components/ui";
import { OpenRow } from "../../components/ui/OpenRow";
import { StatusChip, listButtonClass } from "../../components/ui/listLayout";
import { useRefusalFocus, type FormProblem } from "../master-data/formProblems";
import { useI18n } from "../../i18n/I18n";

// Warehouses and their bins, kept by a workspace administrator: add one,
// rename it, or set it inactive or active again. Codes never change, and
// nothing is deleted. The server checks settings.workspace.manage on every
// write and operate access to the warehouse for every change after it exists;
// a warehouse the administrator adds gives them operate access, and everyone
// else gets access in the Warehouse access card below. A warehouse is a line
// that opens in place, as members and roles do, with its name and bins under it.

type WarehouseRow = { id: string; code: string; name: string; status: string; version: number };
type BinRow = { id: string; warehouseId: string; code: string; name: string | null; status: string; updatedAt: string };
type Issue = { field?: string; code?: string; count?: number; message?: string };
type Key = Parameters<ReturnType<typeof useI18n>["t"]>[0];

type Notice = { at: string; tone: "info" | "alert"; title: string; lines: string[] };

const field = "h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm";
const textButton = "text-[13px] font-medium text-blue-600 hover:underline disabled:opacity-50 max-sm:min-h-9";

// What still depends on a warehouse or bin, as the server counts it.
const REASONS: Record<string, Key> = {
  INVENTORY_ON_HAND: "settings.warehouseReasonOnHand",
  QUARANTINE_ON_HAND: "settings.warehouseReasonQuarantine",
  ACTIVE_RESERVATIONS: "settings.warehouseReasonReservations",
  OPEN_COUNTS: "settings.warehouseReasonCounts",
  UNPOSTED_RECEIVING: "settings.warehouseReasonReceiving",
  UNPOSTED_TRANSFERS: "settings.warehouseReasonTransfers",
  UNPOSTED_ADJUSTMENTS: "settings.warehouseReasonAdjustments",
  UNPOSTED_RETURNS: "settings.warehouseReasonReturns",
  OPEN_PURCHASE_ORDERS: "settings.warehouseReasonPurchaseOrders",
};
const ISSUES: Record<string, Key> = {
  CODE_REQUIRED: "settings.warehouseIssueCodeRequired",
  CODE_INVALID: "settings.warehouseIssueCodeInvalid",
  CODE_TOO_LONG: "settings.binIssueCodeTooLong",
  CODE_IMMUTABLE: "settings.warehouseIssueCodeImmutable",
  NAME_REQUIRED: "settings.warehouseIssueNameRequired",
  NAME_TOO_LONG: "settings.warehouseIssueNameTooLong",
  STATUS_INVALID: "settings.warehouseIssueStatusInvalid",
  DUPLICATE_CODE: "settings.warehouseDuplicate",
  DUPLICATE_BIN: "settings.binDuplicate",
};
// Server messages are English and never shown; a code listed here or in
// lib/apiErrorText says why, anything else is "could not save".
const ERRORS: Record<string, Key> = {
  VERSION_CONFLICT: "settings.warehouseChanged",
  LAST_ACTIVE_WAREHOUSE: "settings.warehouseLastActive",
  WAREHOUSE_SCOPE_DENIED: "settings.warehouseScopeDenied",
  WAREHOUSE_INACTIVE: "settings.warehouseInactiveBins",
  DUPLICATE_CODE: "settings.warehouseDuplicate",
  DUPLICATE_BIN: "settings.binDuplicate",
  PERMISSION_DENIED: "settings.warehouseErrorPermission",
  NOT_FOUND: "settings.warehouseErrorNotFound",
};

export default function WarehouseMaster({ operateIds, onChanged }: { operateIds: Set<string>; onChanged: () => void }) {
  const { t, language } = useI18n();
  const [warehouses, setWarehouses] = useState<WarehouseRow[]>([]);
  const [bins, setBins] = useState<Record<string, BinRow[]>>({});
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ code: "", name: "" });
  const [binDrafts, setBinDrafts] = useState<Record<string, { code: string; name: string }>>({});
  // Names being typed, by warehouse or bin id; a bin's line shows its field while it has one here.
  const [names, setNames] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  // Said under the heading (at ""), or in the warehouse's own line.
  const [notice, setNotice] = useState<Notice | null>(null);
  const [problems, setProblems] = useState<FormProblem[]>([]);
  const formRef = useRef<HTMLFormElement>(null);
  const triedToSave = useRefusalFocus(formRef, problems);
  const confirmDialog = useConfirm();

  // Why, in the interface language, when the shared words know it.
  const why = useCallback((error: unknown) => [apiErrorText(error, language, ["", ""])].filter(Boolean), [language]);
  const load = useCallback(async () => {
    try {
      const payload = await apiJson<{ warehouses: WarehouseRow[] }>("/api/master-data/warehouses");
      setWarehouses(payload.warehouses || []);
    } catch (error) {
      setNotice({ at: "", tone: "alert", title: t("settings.loadFailed"), lines: why(error) });
    }
  }, [t, why]);
  const loadBins = useCallback(async (warehouseId: string) => {
    const payload = await apiJson<{ bins: BinRow[] }>(`/api/master-data/warehouses/${encodeURIComponent(warehouseId)}/bins`);
    setBins(current => ({ ...current, [warehouseId]: payload.bins || [] }));
  }, []);
  useEffect(() => { void load(); }, [load]);

  // A refusal in plain words: what blocks a status change, or which field to fix.
  const explain = (error: unknown, subject: string) => {
    const unknown = { tone: "alert" as const, title: t("settings.saveFailed"), lines: why(error) };
    if (!(error instanceof ApiError)) return unknown;
    const details = error.details as Issue[];
    if (error.code === "WAREHOUSE_IN_USE" || error.code === "BIN_IN_USE") {
      return {
        tone: "alert" as const,
        title: t(error.code === "WAREHOUSE_IN_USE" ? "settings.warehouseInUse" : "settings.binInUse", { code: subject }),
        lines: details.map(detail => t(REASONS[String(detail.code)] || "settings.warehouseReasonOther", { count: Number(detail.count || 0) })),
      };
    }
    if (error.code === "VALIDATION_ERROR") return { tone: "alert" as const, title: t("settings.saveFailed"), lines: details.filter(detail => ISSUES[String(detail.code)]).map(detail => t(ISSUES[String(detail.code)])) };
    return ERRORS[String(error.code)] ? { tone: "alert" as const, title: t(ERRORS[String(error.code)]), lines: [] } : unknown;
  };
  const forget = (id: string) => setNames(({ [id]: _, ...rest }) => rest);
  // Every write reloads what it changed, and the page around it, so access
  // and default warehouses show the result.
  const run = async (key: string, subject: string, work: () => Promise<string | void>, at = "", refused?: (error: unknown) => boolean) => {
    setBusy(key); setNotice(null);
    try {
      const done = await work();
      if (done) setNotice({ at, tone: "info", title: done, lines: [] });
      forgetWarehouseNames();
      onChanged();
      return true;
    } catch (error) {
      if (!refused?.(error)) setNotice({ at, ...explain(error, subject) });
      return false;
    } finally {
      await load();
      if (at) await loadBins(at).catch(() => undefined);
      setBusy("");
    }
  };

  const closeForm = () => { setDraft({ code: "", name: "" }); setProblems([]); setAdding(false); };
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    triedToSave();
    const code = draft.code.trim().toUpperCase();
    const saved = await run("new", code, async () => {
      const { warehouse } = await apiJson<{ warehouse: WarehouseRow }>("/api/master-data/warehouses", { method: "POST", body: JSON.stringify({ code, name: draft.name.trim() }) });
      // The new one opens, ready for its bins.
      setOpen(current => [...current, warehouse.id]);
      await loadBins(warehouse.id).catch(() => undefined);
      return t("settings.warehouseCreated", { code });
    }, "", error => {
      const fields = error instanceof ApiError ? (error.details as Issue[]).filter(detail => (detail.field === "code" || detail.field === "name") && ISSUES[String(detail.code)]) : [];
      setProblems(fields);
      return fields.length > 0;
    });
    if (saved) closeForm();
  };
  const rename = async (event: React.FormEvent, warehouse: WarehouseRow) => {
    event.preventDefault();
    const saved = await run(warehouse.id, warehouse.code, async () => {
      await apiJson(`/api/master-data/warehouses/${encodeURIComponent(warehouse.id)}`, { method: "PATCH", body: JSON.stringify({ name: (names[warehouse.id] ?? "").trim(), expectedVersion: warehouse.version }) });
    }, warehouse.id);
    if (saved) forget(warehouse.id);
  };
  const setStatus = async (warehouse: WarehouseRow, active: boolean) => {
    if (!active && !(await confirmDialog.confirm({
      title: t("settings.warehouseConfirmInactive", { code: warehouse.code }),
      description: t("settings.warehouseConfirmInactiveBody"),
      confirmLabel: t("settings.warehouseSetInactive"),
      cancelLabel: t("settings.cancel"),
      tone: "danger",
    }))) return;
    await run(warehouse.id, warehouse.code, async () => {
      const result = await apiJson<{ clearedDefaults?: number }>(`/api/master-data/warehouses/${encodeURIComponent(warehouse.id)}/${active ? "activate" : "deactivate"}`, { method: "POST", body: JSON.stringify({ expectedVersion: warehouse.version }) });
      if (!active && result.clearedDefaults) return t("settings.warehouseClearedDefaults", { code: warehouse.code, count: result.clearedDefaults });
    }, warehouse.id);
  };
  const toggle = async (warehouse: WarehouseRow, canOperate: boolean) => {
    const opening = !open.includes(warehouse.id);
    setOpen(current => opening ? [...current, warehouse.id] : current.filter(id => id !== warehouse.id));
    if (!opening || !canOperate || bins[warehouse.id]) return;
    try { await loadBins(warehouse.id); } catch (error) { setNotice({ at: warehouse.id, tone: "alert", title: t("settings.loadFailed"), lines: why(error) }); }
  };
  const createBin = async (event: React.FormEvent, warehouse: WarehouseRow) => {
    event.preventDefault();
    const bin = binDrafts[warehouse.id] || { code: "", name: "" };
    const saved = await run(`bin-${warehouse.id}`, bin.code.trim(), async () => {
      await apiJson(`/api/master-data/warehouses/${encodeURIComponent(warehouse.id)}/bins`, { method: "POST", body: JSON.stringify({ code: bin.code.trim(), name: bin.name.trim() }) });
    }, warehouse.id);
    if (saved) setBinDrafts(({ [warehouse.id]: _, ...rest }) => rest);
  };
  const renameBin = async (event: React.FormEvent, warehouse: WarehouseRow, bin: BinRow) => {
    event.preventDefault();
    const saved = await run(bin.id, bin.code, async () => {
      await apiJson(`/api/master-data/warehouses/${encodeURIComponent(warehouse.id)}/bins/${encodeURIComponent(bin.id)}`, { method: "PATCH", body: JSON.stringify({ name: (names[bin.id] ?? "").trim(), expectedUpdatedAt: bin.updatedAt }) });
    }, warehouse.id);
    if (saved) forget(bin.id);
  };
  const setBinStatus = async (warehouse: WarehouseRow, bin: BinRow, active: boolean) => {
    await run(bin.id, bin.code, async () => {
      await apiJson(`/api/master-data/warehouses/${encodeURIComponent(warehouse.id)}/bins/${encodeURIComponent(bin.id)}/${active ? "activate" : "deactivate"}`, { method: "POST", body: JSON.stringify({ expectedUpdatedAt: bin.updatedAt }) });
    }, warehouse.id);
  };

  const said = (at: string, className: string) => notice?.at === at && <div role={notice.tone === "alert" ? "alert" : "status"} data-testid="warehouse-notice" className={`${className} text-sm ${notice.tone === "alert" ? "text-rose-700" : "text-slate-600"}`}>
    <div>{notice.title}</div>{notice.lines.length > 0 && <ul className="mt-1 list-disc pl-5">{notice.lines.map(line => <li key={line}>{line}</li>)}</ul>}
  </div>;
  const problem = (name: "code" | "name") => { const found = problems.find(row => row.field === name); return found ? t(ISSUES[String(found.code)]) : undefined; };
  const type = (name: "code" | "name", value: string) => { setDraft({ ...draft, [name]: value }); setProblems(current => current.filter(row => row.field !== name)); };
  const inactive = (testId: string) => <StatusChip testId={testId} tone="neutral" label={t("settings.warehouseInactive")} />;

  const binLine = (warehouse: WarehouseRow, bin: BinRow) => {
    const active = warehouse.status === "active";
    const id = `${warehouse.code}-${bin.code}`;
    return <li key={bin.id} className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2 py-1.5" data-testid={`bin-row-${id}`}>
      <div className="min-w-0 flex-1"><div className="truncate text-sm">{bin.code}</div>{bin.name && names[bin.id] === undefined && <div className="truncate text-xs text-slate-500">{bin.name}</div>}</div>
      {names[bin.id] !== undefined ? <form className="flex flex-wrap items-center gap-2 max-sm:w-full" onSubmit={event => void renameBin(event, warehouse, bin)}><FocusFirstField />
        <input aria-label={t("settings.binName")} data-testid={`bin-${id}-name`} className={`${field} max-sm:flex-1 sm:!w-56`} value={names[bin.id]} onChange={event => setNames({ ...names, [bin.id]: event.target.value })} />
        <button type="submit" data-testid={`bin-${id}-save-name`} disabled={busy === bin.id} className={listButtonClass.secondary}>{t("settings.warehouseSaveName")}</button>
        <button type="button" className={textButton} onClick={() => forget(bin.id)}>{t("settings.cancel")}</button>
      </form> : <>
        {bin.status !== "active" && inactive(`bin-status-${id}`)}
        {active && <button type="button" data-testid={`bin-${id}-rename`} className={textButton} onClick={() => setNames({ ...names, [bin.id]: bin.name || "" })}>{t("settings.warehouseRename")}</button>}
        {(active || bin.status === "active") && <button type="button" data-testid={`bin-toggle-${id}`} disabled={busy === bin.id} className={textButton} onClick={() => void setBinStatus(warehouse, bin, bin.status !== "active")}>{bin.status === "active" ? t("settings.warehouseSetInactive") : t("settings.warehouseSetActive")}</button>}
      </>}
    </li>;
  };

  const detail = (warehouse: WarehouseRow) => {
    const active = warehouse.status === "active";
    const bin = binDrafts[warehouse.id] || { code: "", name: "" };
    const name = names[warehouse.id] ?? warehouse.name;
    const list = bins[warehouse.id];
    return <>
      {said(warehouse.id, "pb-3")}
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => void rename(event, warehouse)}>
        <div className="min-w-0 flex-1 sm:max-w-sm"><Field label={t("settings.warehouseName")}><input data-testid={`warehouse-${warehouse.code}-name`} maxLength={120} className={field} value={name} onChange={event => setNames({ ...names, [warehouse.id]: event.target.value })} /></Field></div>
        {name !== warehouse.name && <button type="submit" data-testid={`warehouse-${warehouse.code}-save-name`} disabled={busy === warehouse.id} className={`${listButtonClass.primary} !h-9`}>{t("settings.warehouseSaveName")}</button>}
      </form>
      <h3 className="mt-4 text-sm font-semibold">{t("settings.bins")}</h3>
      <p className="mt-0.5 text-xs text-slate-500" data-testid={`bin-advisory-${warehouse.code}`}>{active ? t("settings.binsAdvisory") : t("settings.warehouseInactiveBins")}</p>
      {/* Receiving and transfers take a typed location, not a bin from this list. */}
      {list && list.length > 0 && <ul className="mt-1 divide-y divide-slate-100" data-testid={`bin-table-${warehouse.code}`}>{list.map(row => binLine(warehouse, row))}</ul>}
      {active && <form onSubmit={event => void createBin(event, warehouse)} className="mt-2 flex flex-wrap items-center gap-2">
        <input data-testid={`bin-field-code-${warehouse.code}`} aria-label={t("settings.binCode")} placeholder={t("settings.binCode")} maxLength={64} className={`${field} min-w-0 max-sm:flex-1 sm:!w-40`} value={bin.code} onChange={event => setBinDrafts({ ...binDrafts, [warehouse.id]: { ...bin, code: event.target.value } })} />
        <input data-testid={`bin-field-name-${warehouse.code}`} aria-label={t("settings.binName")} placeholder={t("settings.binName")} maxLength={120} className={`${field} min-w-0 max-sm:flex-1 sm:!w-56`} value={bin.name} onChange={event => setBinDrafts({ ...binDrafts, [warehouse.id]: { ...bin, name: event.target.value } })} />
        <button type="submit" data-testid={`bin-new-${warehouse.code}`} disabled={busy === `bin-${warehouse.id}`} className={`${listButtonClass.secondary} !h-9`}><Plus size={14} />{t("settings.binAdd")}</button>
      </form>}
      <div className="mt-4"><button type="button" data-testid={`warehouse-toggle-${warehouse.code}`} disabled={busy === warehouse.id} className={active ? listButtonClass.danger : listButtonClass.secondary} onClick={() => void setStatus(warehouse, !active)}>{active ? t("settings.warehouseSetInactive") : t("settings.warehouseSetActive")}</button></div>
    </>;
  };

  return <Card data-testid="warehouse-master">
    {confirmDialog.element}
    <div className="flex min-h-14 items-center justify-between gap-3 px-5 py-3">
      <h2 className="text-lg font-semibold">{t("settings.warehouses")}</h2>
      {!adding && <button type="button" data-testid="warehouse-new" className={listButtonClass.primary} onClick={() => { setAdding(true); setNotice(null); }}><Plus size={14} />{t("settings.warehouseNew")}</button>}
    </div>
    {adding && <form ref={formRef} noValidate onSubmit={event => void create(event)} className="flex flex-wrap items-start gap-3 px-5 pb-4" data-testid="warehouse-form"><FocusFirstField />
      <div className="w-full sm:w-44"><Field label={t("settings.warehouseCode")} required error={problem("code")} hint={t("settings.warehouseCodeHint")}><input data-testid="warehouse-field-code" maxLength={32} className={`${field} uppercase`} value={draft.code} onChange={event => type("code", event.target.value)} /></Field></div>
      <div className="w-full sm:max-w-sm sm:flex-1"><Field label={t("settings.warehouseName")} required error={problem("name")}><input data-testid="warehouse-field-name" maxLength={120} className={field} value={draft.name} onChange={event => type("name", event.target.value)} /></Field></div>
      <div className="flex gap-2 sm:mt-[26px]">
        <button type="submit" data-testid="warehouse-save" disabled={busy === "new"} className={`${listButtonClass.primary} !h-9`}>{t("settings.warehouseAdd")}</button>
        <button type="button" className={`${listButtonClass.secondary} !h-9`} onClick={closeForm}>{t("settings.cancel")}</button>
      </div>
    </form>}
    {said("", "px-5 pb-3")}
    {warehouses.length === 0
      ? <p className="px-5 pb-4 text-sm text-slate-500">{t("settings.warehouseEmpty")}</p>
      : <ul className="border-t border-slate-100 pb-1" data-testid="warehouse-table">{warehouses.map(warehouse => {
        // Changed only by someone who may work in it.
        const canOperate = operateIds.has(warehouse.id);
        return <OpenRow key={warehouse.id} testId={`warehouse-row-${warehouse.code}`} title={warehouse.name || warehouse.code} name={warehouse.name || warehouse.code} under={warehouse.name ? warehouse.code : undefined}
          right={warehouse.status !== "active" ? inactive(`warehouse-status-${warehouse.code}`) : undefined}
          open={open.includes(warehouse.id)} onToggle={() => void toggle(warehouse, canOperate)}>
          {canOperate ? detail(warehouse) : <p className="text-sm text-slate-500">{t("settings.warehouseScopeDenied")}</p>}
        </OpenRow>;
      })}</ul>}
  </Card>;
}
