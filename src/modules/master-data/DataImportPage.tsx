import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Download, FileUp, RefreshCw, Upload } from "lucide-react";
import { A, Card, Chip, Field, inputStyle } from "../../components/ui";
import { listButtonClass } from "../../components/ui/listLayout";
import { tableBodyTextClass, tdIdClass, tdNumericClass, thClass } from "../../components/ui/workbenchTable";
import { ApiError, apiJson, AUTH_TOKEN_KEY } from "../../lib/api-client";
import { DATA_IMPORT_COLUMNS, dataImportCsv } from "../../../shared/data-import-columns.mjs";
import { useDataImportCopy } from "./dataImportCopy";
import { importChunks } from "./importChunks";
import { DATA_IMPORT_PERMISSION, useDataImportAccess, type DataImportType } from "./DataImportLink";
import { ImportedFiles } from "./ImportedFiles";

// Drop or choose a file and it is checked at once; then import the rows the
// check accepted, chunk by chunk. Rows with errors are never sent: the person
// fixes the file and gives it again. Existing records are skipped.

type Issue = { field: string; code: string; message: string; params?: Record<string, string> };
type Existing = {
  reason?: string;
  entity?: { type: string; id: string; label: string };
  document?: { type: string; id: string; number: string; workflowStatus?: string };
};
type PreviewRow = {
  rowNumber: number;
  key: string;
  action: "create" | "skip_existing" | "error";
  issues: Issue[];
  values: Record<string, string>;
  details?: Record<string, string | boolean | null>;
  existing?: Existing;
};
type WarehouseGroup = { warehouseId: string | null; warehouseCode: string; warehouseName: string | null; rows: number; create: number; newStockRecords: number };
type Preview = {
  type: DataImportType;
  fileName: string;
  fileSha256: string;
  sourceFormat: string;
  sheetName: string | null;
  sheetList: Array<{ name: string; state: string }>;
  ignoredColumns: Array<{ header: string; reason: string }>;
  rows: PreviewRow[];
  counts: { rows: number; create: number; skip_existing: number; error: number };
  chunkSize: number;
  warehouses?: WarehouseGroup[];
};
// not_sent: never requested; unknown: in the request that failed, which the
// server may have written in part or in full.
type ResultRow = Existing & { rowNumber: number; key: string; outcome: "created" | "skipped_existing" | "error" | "not_sent" | "unknown"; issues: Issue[] };
type CommitResult = { rows: ResultRow[]; documents: Array<{ id: string; number: string }> };

const TYPES: Array<{ type: DataImportType; label: string }> = [
  { type: "items", label: "Items" },
  { type: "suppliers", label: "Suppliers" },
  { type: "customers", label: "Customers" },
  { type: "item-suppliers", label: "Item suppliers" },
  { type: "opening-stock", label: "Opening stock" },
  { type: "open-purchase-orders", label: "Open purchase orders" },
  { type: "purchase-order-history", label: "Purchase order history" },
  { type: "sales-order-history", label: "Sales order history" },
];
// A long file is counted in full, but only this many rows are drawn.
const DRAWN_ROWS = 500;
const RETRY_CODES = new Set(["VERSION_CONFLICT", "INVENTORY_OPERATIONS_CONCURRENT_TRANSACTION_CONFLICT", "COMMAND_EXECUTION_IN_PROGRESS"]);
// The server says its own limit; a file far past it is not read here at all.
const READ_LIMIT = 20 * 1024 * 1024;

const nameOf = (row: PreviewRow) => row.values.itemName || row.values.supplierName || row.values.customerName || row.values.name || "";
const quantityText = (value: unknown, unit: unknown) => (value ? `${Number(value)} ${unit || ""}`.trim() : "—");
const isType = (value: string | null): value is DataImportType => TYPES.some((entry) => entry.type === value);

async function fileToBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export default function DataImportPage() {
  const { copy, issueText, language } = useDataImportCopy();
  const access = useDataImportAccess();
  const [params, setParams] = useSearchParams();
  const type: DataImportType = isType(params.get("type")) ? (params.get("type") as DataImportType) : "items";
  const [file, setFile] = useState<File | null>(null);
  const [encoding, setEncoding] = useState("");
  const [sheetName, setSheetName] = useState("");
  const [sheets, setSheets] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [busy, setBusy] = useState<"" | "checking" | "importing">("");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<CommitResult | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Asked for only when the file cannot be read as UTF-8.
  const [asksEncoding, setAsksEncoding] = useState(false);
  // A file is over the window: the drop area lights up.
  const [over, setOver] = useState(false);
  // The latest check; an answer to an earlier one is dropped.
  const turn = useRef(0);

  // Why this person cannot import this kind of record, once that is known.
  const refused = !access.loaded ? "" : !access.enabled ? "DATA_IMPORT_NOT_ENABLED" : access.permissions.has(DATA_IMPORT_PERMISSION[type]) ? "" : "AUTHORIZATION_PERMISSION_DENIED";
  const sales = type === "sales-order-history";
  const history = type === "purchase-order-history" || sales;
  const orders = type === "open-purchase-orders" || history;
  const columns = DATA_IMPORT_COLUMNS[type];
  const columnLabel = (key: string) => {
    const column = columns.find((entry) => entry.key === key);
    return column ? (language === "en-US" ? column.en : column.zh) : "";
  };
  const issueLine = (issue: Issue) => [columnLabel(issue.field), issueText(issue)].filter(Boolean).join(": ");
  const errorText = (cause: unknown, fallback: string) => {
    if (!(cause instanceof ApiError)) return copy(fallback);
    const details = (cause.payload as { details?: { columns?: Array<{ en: string; zh: string }>; column?: number } }).details;
    const missing = (details?.columns || []).map((entry) => (language === "en-US" ? entry.en : entry.zh)).join(", ");
    const code = cause.code || "";
    const translated = copy(code, { columns: missing, column: details?.column ?? "" });
    // A code with no sentence of its own: the server's English message, or
    // the translated fallback in Chinese.
    if (translated !== code) return translated;
    return language === "en-US" ? cause.message || copy(fallback) : copy(fallback);
  };

  const reset = () => {
    setPreview(null);
    setResults(null);
    setError("");
    setNotice("");
    setProgress({ done: 0, total: 0 });
    setErrorsOnly(false);
  };
  const clearFile = () => {
    turn.current += 1;
    reset();
    setBusy("");
    setFile(null);
    setSheets([]);
    setSheetName("");
    setEncoding("");
    setAsksEncoding(false);
  };
  const chooseType = (next: DataImportType) => {
    clearFile();
    setParams({ type: next }, { replace: true });
  };

  const downloadTemplate = async () => {
    setError("");
    try {
      const token = localStorage.getItem(AUTH_TOKEN_KEY) || "";
      const response = await fetch(`/api/data-import/templates/${type}?language=${language === "zh-CN" ? "zh-CN" : "en-US"}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!response.ok) throw new Error(String(response.status));
      saveBlob(await response.blob(), `flowchain-${type}-template.csv`);
    } catch {
      setError(copy("Could not download the template."));
    }
  };

  const check = async (chosen: File, sheet = "", code = "") => {
    const mine = ++turn.current;
    reset();
    setFile(chosen);
    setSheetName(sheet);
    setEncoding(code);
    if (chosen.size > READ_LIMIT) {
      setBusy("");
      setError(copy("DATA_IMPORT_FILE_TOO_LARGE"));
      return;
    }
    setBusy("checking");
    try {
      const result = await apiJson<Preview>(`/api/data-import/${type}/preview`, {
        method: "POST",
        body: JSON.stringify({ fileName: chosen.name, contentBase64: await fileToBase64(chosen), sheetName: sheet || undefined, encoding: code || undefined }),
      });
      if (mine !== turn.current) return;
      setPreview(result);
      setSheets(result.sheetList.filter((entry) => entry.state === "visible").map((entry) => entry.name));
      if (result.sheetName) setSheetName(result.sheetName);
    } catch (cause) {
      if (mine !== turn.current) return;
      const sheetList = cause instanceof ApiError ? (cause.payload as { details?: { sheetList?: Array<{ name: string; state: string }> } }).details?.sheetList : undefined;
      if (sheetList?.length) setSheets(sheetList.filter((entry) => entry.state === "visible").map((entry) => entry.name));
      if (cause instanceof ApiError && cause.code === "DATA_IMPORT_ENCODING_REQUIRED") setAsksEncoding(true);
      // The browser cannot read a file that was saved again after it was chosen.
      setError(cause instanceof DOMException ? copy("The file changed after you chose it. Choose it again.") : errorText(cause, "Could not check the file."));
    } finally {
      if (mine === turn.current) setBusy("");
    }
  };
  const take = (files: FileList | null | undefined) => {
    const chosen = files?.[0];
    if (!chosen || busy === "importing" || refused) return;
    clearFile();
    void check(chosen);
  };

  // Every row the check accepted is sent, the skipped ones too, so the same
  // file always makes the same chunks and a second import replays.
  const runImport = async () => {
    if (!preview) return;
    const rows = preview.rows.filter((row) => row.action !== "error").map(({ rowNumber, values }) => ({ rowNumber, values }));
    // The lines of one order stay in one request.
    const chunks = importChunks(rows, preview.chunkSize || 200, orders ? (row) => String(row.values.orderNumber || "") : undefined);
    let done = 0;
    const collected: CommitResult = { rows: [], documents: [] };
    // The rows of the request in flight: when it fails, the server may still
    // have written some or all of them.
    let inFlight = new Set<number>();
    setBusy("importing");
    setError("");
    setProgress({ done: 0, total: rows.length });
    try {
      for (const [index, chunk] of chunks.entries()) {
        inFlight = new Set(chunk.map((row) => row.rowNumber));
        const result = await apiJson<CommitResult>(`/api/data-import/${type}/commit`, {
          method: "POST",
          body: JSON.stringify({ fileSha256: preview.fileSha256, fileName: preview.fileName, chunkIndex: index, rows: chunk }),
        });
        collected.rows.push(...result.rows);
        inFlight = new Set();
        for (const document of result.documents || []) if (!collected.documents.some((row) => row.id === document.id)) collected.documents.push(document);
        done += chunk.length;
        setProgress({ done, total: rows.length });
      }
    } catch (cause) {
      const stopped = copy("The import stopped. Rows already imported are kept; check the file again to continue.");
      setError(cause instanceof ApiError ? `${errorText(cause, stopped)} ${stopped}` : stopped);
    } finally {
      // Rows with no answer because the import stopped are listed, so the
      // counts add up to the file and the results file names them: unknown
      // for the request that failed, not sent for the ones never made.
      const answered = new Set(collected.rows.map((row) => row.rowNumber));
      const keys = new Map(preview.rows.map((row) => [row.rowNumber, row.key]));
      for (const row of rows) {
        if (answered.has(row.rowNumber)) continue;
        const key = keys.get(row.rowNumber) || "";
        collected.rows.push({ rowNumber: row.rowNumber, key, outcome: inFlight.has(row.rowNumber) ? "unknown" : "not_sent", issues: [] });
      }
      setResults({ ...collected });
      if (collected.rows.some((row) => row.issues.some((issue) => RETRY_CODES.has(issue.code)))) setNotice(copy("Some rows hit a conflict with another change. Check the file again and import it to finish them."));
      setBusy("");
    }
  };

  const actionLabel = (row: PreviewRow) => (row.action === "create" ? copy("Create") : row.action === "skip_existing" ? copy("Skipped — already exists") : copy("Error"));
  const outcomeLabel = (row: ResultRow) => (row.outcome === "created" ? copy("Created")
    : row.outcome === "skipped_existing" ? copy("Skipped — already exists")
    : row.outcome === "not_sent" ? copy("Not sent: the import stopped")
    : row.outcome === "unknown" ? copy("Unknown: the import stopped while these rows were being sent; check the file again")
    : copy("Not imported"));
  const existingNote = (existing?: Existing) => {
    if (!existing) return "";
    if (existing.reason === "IN_OPENING_DRAFT" && existing.document) return copy("Already in draft {number}", { number: existing.document.number });
    if (existing.reason === "STOCK_RECORD_HAS_STOCK") return copy("This location already holds stock.");
    if (existing.document?.type === "purchase_order" || existing.document?.type === "sales_order") return existing.document.number;
    return existing.entity?.label || "";
  };
  const currencyNote = (details?: Record<string, string | boolean | null>) => {
    if (!details || !("currency" in details)) return "";
    if (!details.currency) return copy("Not recorded");
    const source = details.currencySource === "workspace" ? copy("Workspace currency") : details.currencySource === "supplier" ? copy("Supplier's default currency") : details.currencySource === "customer" ? copy("Customer's currency") : copy("From the file");
    return `${details.currency} · ${source}`;
  };

  // What is wrong comes first, so it is seen without looking for it.
  const shown = useMemo(() => {
    const wrong = (preview?.rows || []).filter((row) => row.action === "error");
    return errorsOnly ? wrong : [...wrong, ...(preview?.rows || []).filter((row) => row.action !== "error")];
  }, [preview, errorsOnly]);
  // "11 rows: 9 to create, 1 already exists": only what there is.
  const summary = (total: number, parts: Array<[number, string]>) => copy(total === 1 ? "1 row: {parts}" : "{n} rows: {parts}", {
    n: total, parts: parts.filter(([count]) => count).map(([count, label]) => copy(label, { n: count })).join(copy(", ")),
  });
  const outcomes = (outcome: ResultRow["outcome"]) => (results?.rows || []).filter((row) => row.outcome === outcome).length;
  const resultsCsv = () => {
    if (!preview || !results) return;
    const sent = new Map(results.rows.map((row) => [row.rowNumber, row]));
    const lines: string[][] = [[copy("Row"), copy("Record"), copy("Outcome"), copy("Details")]];
    for (const row of preview.rows) {
      const result = sent.get(row.rowNumber);
      if (!result) {
        if (row.action === "error") lines.push([String(row.rowNumber), row.key, copy("Not sent: fix the file and upload it again"), row.issues.map(issueLine).join("; ")]);
        continue;
      }
      const details = result.issues.length ? result.issues.map(issueLine).join("; ") : result.document ? result.document.number : existingNote(result) || result.entity?.label || "";
      lines.push([String(row.rowNumber), row.key, outcomeLabel(result), details]);
    }
    saveBlob(new Blob([dataImportCsv(lines)], { type: "text/csv;charset=utf-8" }), `flowchain-${type}-import-results.csv`);
  };

  // The number each imported order had in the file, by the order it became.
  const oldNumbers = useMemo(() => {
    const inFile = new Map((preview?.rows || []).map((row) => [row.rowNumber, row.values.orderNumber || ""]));
    return new Map((results?.rows || []).filter((row) => row.document).map((row) => [row.document!.id, inFile.get(row.rowNumber) || ""]));
  }, [preview, results]);
  const drawnNote = (total: number) => (total > DRAWN_ROWS ? <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500" data-testid="data-import-drawn">{copy("Showing the first {n} of {total} rows.", { n: DRAWN_ROWS, total })}</p> : null);
  const opening = type === "opening-stock";
  const toSend = preview ? preview.counts.create : 0;
  const incomplete = Boolean(notice) || Boolean(results?.rows.some((row) => row.outcome === "unknown" || row.outcome === "not_sent"));
  const note = opening ? "Opening stock is created as a draft adjustment. A person approves and posts it in Inventory."
    : sales ? "One row per order line, for orders shipped in the last 24 months. They count in sales reports and demand, and move no stock."
    : history ? "One row per order line, for orders finished in the last 24 months. They count in reports and prices, and move no stock."
    : orders ? "One row per order line. What was already received moves no stock here, so count it in your opening stock."
    : type === "item-suppliers" ? "Import items and suppliers first. Records already here are skipped, never changed."
    : "Records already here are skipped, never changed.";

  // The whole window takes a dropped file, so one that misses the area does
  // not open in the browser in place of the page.
  const drop = useRef(take);
  drop.current = take;
  useEffect(() => {
    const holdsFile = (event: DragEvent) => Array.from(event.dataTransfer?.types || []).includes("Files");
    const onOver = (event: DragEvent) => {
      if (!holdsFile(event)) return;
      event.preventDefault();
      setOver(true);
    };
    const onLeave = (event: DragEvent) => { if (!event.relatedTarget) setOver(false); };
    const onDrop = (event: DragEvent) => {
      if (!holdsFile(event)) return;
      event.preventDefault();
      setOver(false);
      drop.current(event.dataTransfer?.files);
    };
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  return (
    <div className="space-y-5" data-testid="data-import-page">
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="w-full sm:w-72">
            <Field label={copy("What to import")}>
              <select style={inputStyle} value={type} disabled={busy === "importing"} onChange={(event) => chooseType(event.target.value as DataImportType)} data-testid="data-import-type">
                {TYPES.map((entry) => <option key={entry.type} value={entry.type}>{copy(entry.label)}</option>)}
              </select>
            </Field>
          </div>
          <button type="button" className={listButtonClass.export} onClick={() => void downloadTemplate()} data-testid="data-import-template">
            <Download size={14} />{copy("Download template")}
          </button>
        </div>
        <p className="text-xs leading-5" style={{ color: A.sub }} data-testid="data-import-note">{copy(note)}</p>

        {refused ? <p className="text-sm" style={{ color: A.sub }} data-testid="data-import-refused">{copy(refused)}</p> : (
          <div
            data-testid="data-import-drop"
            className={`flex rounded-xl border-2 border-dashed transition-all duration-200 ${over ? "border-blue-500 bg-blue-50" : "border-slate-200"} ${file ? "flex-wrap items-center gap-3 px-4 py-3" : "flex-col items-center gap-3 px-4 py-10 text-center"}`}
          >
            <FileUp size={file ? 18 : 28} className={`shrink-0 transition-transform duration-200 ${over ? "-translate-y-1 text-blue-600" : "text-slate-400"}`} aria-hidden />
            {file ? (
              <div className="min-w-0 flex-1 basis-40">
                <p className="truncate text-sm font-medium" style={{ color: A.label }} title={file.name} data-testid="data-import-file-name">{file.name}</p>
                {busy === "checking" ? <p className="text-xs" style={{ color: A.sub }} role="status">{copy("Checking…")}</p> : null}
              </div>
            ) : (
              <p className="text-sm" style={{ color: A.label }}>
                <span className="max-sm:hidden">{copy("Drop a CSV or XLSX file here")}</span>
                <span className="sm:hidden">{copy("A CSV or XLSX file")}</span>
              </p>
            )}
            {file && asksEncoding ? (
              <select className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-[13px] max-sm:h-9" value={encoding} onChange={(event) => void check(file, sheetName, event.target.value)} aria-label={copy("File encoding")} data-testid="data-import-encoding">
                <option value="">UTF-8</option>
                <option value="gb18030">{copy("GB18030 (Chinese Excel on Windows)")}</option>
              </select>
            ) : null}
            {file && sheets.length > 1 ? (
              <select className="h-8 max-w-48 rounded-lg border border-slate-200 bg-white px-2 text-[13px] max-sm:h-9" value={sheetName} onChange={(event) => void check(file, event.target.value, encoding)} aria-label={copy("Sheet")} data-testid="data-import-sheet">
                {sheetName ? null : <option value="">{copy("Choose a sheet")}</option>}
                {sheets.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            ) : null}
            {file && !busy && (error || incomplete) ? (
              <button type="button" className={listButtonClass.outline} onClick={() => void check(file, sheetName, encoding)} data-testid="data-import-check"><RefreshCw size={14} />{copy("Check again")}</button>
            ) : null}
            <label className={`${file ? listButtonClass.outline : listButtonClass.primary} cursor-pointer focus-within:ring-2 focus-within:ring-blue-400 focus-within:ring-offset-2 ${busy === "importing" ? "pointer-events-none opacity-50" : ""}`}>
              {copy(file ? "Choose another file" : "Choose file")}
              {/* Cleared on click, so the same file, corrected, can be chosen again. */}
              <input type="file" className="sr-only" data-testid="data-import-file" disabled={busy === "importing"} accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onClick={(event) => { event.currentTarget.value = ""; }} onChange={(event) => take(event.target.files)} />
            </label>
          </div>
        )}
        {error ? <p role="alert" className="text-sm" style={{ color: A.red }} data-testid="data-import-error">{error}</p> : null}
      </Card>

      {preview && !results ? (
        <Card className="fc-dialog-enter overflow-hidden" data-testid="data-import-preview">
          <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-4">
            <div className="min-w-0 flex-1 basis-64 space-y-1.5">
              <p className="text-sm font-semibold leading-5" data-testid="data-import-counts">
                {summary(preview.counts.rows, [[preview.counts.create, "{n} to create"], [preview.counts.skip_existing, "{n} already here"], [preview.counts.error, "{n} with errors"]])}
              </p>
              {preview.counts.error ? <p className="text-xs text-slate-500">{copy("Rows with errors are never imported. Fix them in the file and upload it again.")}</p> : null}
              {preview.ignoredColumns.length ? (
                <p className="text-xs text-slate-500" data-testid="data-import-ignored">{copy("Columns ignored: {columns}", { columns: preview.ignoredColumns.map((entry) => entry.header).join(", ") })}</p>
              ) : null}
              {opening && preview.warehouses?.length ? (
                <div className="text-xs" data-testid="data-import-warehouses">
                  <p className="font-semibold">{copy("By warehouse")}</p>
                  <ul className="mt-1 space-y-0.5">
                    {preview.warehouses.map((group) => (
                      <li key={group.warehouseId || group.warehouseCode}>
                        {group.warehouseCode}{group.warehouseName ? ` · ${group.warehouseName}` : ""}: {copy("{rows} rows, {create} to create, {newRecords} new stock records", { rows: group.rows, create: group.create, newRecords: group.newStockRecords })}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {preview.counts.error && preview.counts.error < preview.counts.rows ? (
                <label className="inline-flex items-center gap-2 text-xs max-sm:min-h-9">
                  <input type="checkbox" checked={errorsOnly} onChange={(event) => setErrorsOnly(event.target.checked)} data-testid="data-import-errors-only" />
                  {copy("Errors only")}
                </label>
              ) : null}
            </div>
            {toSend ? (
              <button type="button" className={listButtonClass.primary} disabled={Boolean(busy)} onClick={() => void runImport()} data-testid="data-import-commit">
                <Upload size={14} />{busy === "importing" ? copy("Importing…") : copy(toSend === 1 ? "Import 1 row" : "Import {n} rows", { n: toSend })}
              </button>
            ) : null}
          </div>
          {busy === "importing" ? (
            <div className="space-y-1 px-4 pb-3" data-testid="data-import-progress">
              <div role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div className="h-1.5 rounded-full bg-blue-600 transition-all duration-300" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
              </div>
              <p className="text-xs text-slate-500">{copy("Imported {done} of {total} rows", progress)}</p>
            </div>
          ) : null}
          <div className="overflow-x-auto border-t border-slate-100">
            <table className={`w-full ${preview.counts.error ? "min-w-[720px]" : "min-w-[520px]"} text-left ${tableBodyTextClass}`} data-testid="data-import-preview-table">
              <thead>
                <tr style={{ borderBottom: "0.5px solid rgba(0,0,0,0.06)", color: A.gray1 }}>
                  <th className={thClass}>{copy("Row")}</th>
                  <th className={thClass}>{copy("Record")}</th>
                  <th className={thClass}>{copy("Action")}</th>
                  {orders ? <><th className={thClass}>{copy(sales ? "Customer" : "Supplier")}</th><th className={thClass}>{copy(sales ? "Shipped" : history ? "Received" : "Still to come")}</th></> : null}
                  {opening ? <><th className={thClass}>{copy("Quantity")}</th><th className={thClass}>{copy("Unit")}</th><th className={thClass}>{copy("Stock record")}</th></> : null}
                  {type === "suppliers" || type === "customers" || type === "item-suppliers" || orders ? <th className={thClass}>{copy("Currency")}</th> : null}
                  {preview.counts.error ? <th className={thClass}>{copy("Issues")}</th> : null}
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, DRAWN_ROWS).map((row) => (
                  <tr key={row.rowNumber} className="align-top" style={{ borderTop: "0.5px solid rgba(0,0,0,0.04)" }} data-testid={`data-import-row-${row.rowNumber}`}>
                    <td className={tdNumericClass}>{row.rowNumber}</td>
                    <td className={tdIdClass}>
                      {row.key || "—"}
                      {nameOf(row) ? <div className="max-w-64 truncate text-xs font-normal text-slate-500">{nameOf(row)}</div> : null}
                    </td>
                    <td className="px-4 py-3">
                      <Chip label={actionLabel(row)} color={row.action === "error" ? A.red : row.action === "create" ? A.green : A.gray1} bg={row.action === "error" ? "#fff1f0" : row.action === "create" ? "#edf9f2" : "#f4f5f7"} />
                      {row.existing ? <div className="mt-1 text-slate-500">{existingNote(row.existing)}</div> : null}
                      {row.action === "create" && row.details?.preferredSource === "item" ? <div className="mt-1 text-slate-500">{copy("Stays the item's preferred supplier")}</div> : null}
                    </td>
                    {orders ? (
                      <>
                        <td className="px-4 py-3">{row.details?.[sales ? "customerCode" : "supplierCode"] || "—"}</td>
                        <td className={tdNumericClass}>{quantityText(row.details?.[sales ? "shippedQuantity" : history ? "receivedQuantity" : "remainingQuantity"], row.details?.unit)}</td>
                      </>
                    ) : null}
                    {opening ? (
                      <>
                        <td className={tdNumericClass}>{row.details?.quantity ?? "—"}</td>
                        <td className="px-4 py-3">{row.details?.unit || "—"}</td>
                        <td className="px-4 py-3">{row.action === "create" ? copy(row.details?.stockRecord === "new" ? "New stock record" : "Existing stock record") : "—"}</td>
                      </>
                    ) : null}
                    {type === "suppliers" || type === "customers" || type === "item-suppliers" || orders ? <td className="px-4 py-3">{row.action === "error" ? "—" : currencyNote(row.details)}</td> : null}
                    {preview.counts.error ? (
                      <td className="px-4 py-3" style={{ color: row.issues.length ? A.red : undefined }}>
                        {row.issues.length ? <ul className="space-y-0.5">{row.issues.map((issue, index) => <li key={index}>{issueLine(issue)}</li>)}</ul> : "—"}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {drawnNote(shown.length)}
        </Card>
      ) : null}

      {preview && results ? (
        <Card className="fc-dialog-enter overflow-hidden" data-testid="data-import-results">
          <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-4">
            <div className="min-w-0 flex-1 basis-64 space-y-2">
              <p className="text-sm font-semibold" data-testid="data-import-result-counts">
                {summary(preview.counts.rows, [
                  [outcomes("created"), "{n} created"],
                  [outcomes("skipped_existing"), "{n} already here"],
                  [outcomes("error") + preview.counts.error, "{n} not imported"],
                  [outcomes("not_sent"), "{n} not sent"],
                  [outcomes("unknown"), "{n} not known"],
                ])}
              </p>
              {results.rows.some((row) => row.outcome === "unknown") ? (
                <p className="text-xs text-amber-700" data-testid="data-import-unknown">
                  {copy("{n} rows may or may not have been imported: the import stopped while they were being sent. Check the file again to see which already exist.", { n: results.rows.filter((row) => row.outcome === "unknown").length })}
                </p>
              ) : null}
              {results.rows.some((row) => row.outcome === "not_sent") ? (
                <p className="text-xs text-amber-700" data-testid="data-import-not-sent">
                  {copy("{n} rows were not sent because the import stopped. Check the file again and import it to send them.", { n: results.rows.filter((row) => row.outcome === "not_sent").length })}
                </p>
              ) : null}
              {notice ? <p className="text-xs text-amber-700">{notice}</p> : null}
              {orders && results.documents.length ? (
                <div className="text-xs" data-testid="data-import-orders">
                  <p className="font-semibold">{copy("Each order has a new number")}</p>
                  <p className="text-slate-500">{copy("The number from your file stays on the order, and you can search by it. Download the results for the full list.")}</p>
                  <ul className="mt-1 space-y-0.5">
                    {results.documents.slice(0, 20).map((document) => (
                      <li key={document.id}>{oldNumbers.get(document.id)} → <Link className="font-semibold text-blue-600" to={`/app/${sales ? "sales" : "procurement"}/orders/${encodeURIComponent(document.id)}`}>{document.number}</Link></li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {opening && results.documents.length ? (
                <div className="text-xs" data-testid="data-import-documents">
                  <p className="font-semibold">{copy("Draft adjustments")}</p>
                  <p className="text-slate-500">{copy("Opening stock is created as a draft adjustment. A person approves and posts it in Inventory.")}</p>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {results.documents.map((document) => (
                      <Link key={document.id} className="font-semibold text-blue-600" to={`/app/inventory/adjustments/${encodeURIComponent(document.id)}`}>{copy("Open {number}", { number: document.number })}</Link>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={listButtonClass.outline} onClick={resultsCsv} data-testid="data-import-download-results"><Download size={14} />{copy("Download results")}</button>
          </div>
          </div>
          <div className="overflow-x-auto border-t border-slate-100">
            <table className={`w-full min-w-[520px] text-left ${tableBodyTextClass}`} data-testid="data-import-results-table">
              <thead>
                <tr style={{ borderBottom: "0.5px solid rgba(0,0,0,0.06)", color: A.gray1 }}>
                  <th className={thClass}>{copy("Row")}</th>
                  <th className={thClass}>{copy("Record")}</th>
                  <th className={thClass}>{copy("Outcome")}</th>
                  <th className={thClass}>{copy("Details")}</th>
                </tr>
              </thead>
              <tbody>
                {results.rows.slice(0, DRAWN_ROWS).map((row) => (
                  <tr key={row.rowNumber} className="align-top" style={{ borderTop: "0.5px solid rgba(0,0,0,0.04)" }} data-testid={`data-import-result-${row.rowNumber}`}>
                    <td className={tdNumericClass}>{row.rowNumber}</td>
                    <td className={tdIdClass}>{row.key}</td>
                    <td className="px-4 py-3">{outcomeLabel(row)}</td>
                    <td className="px-4 py-3" style={{ color: row.issues.length ? A.red : undefined }}>
                      {row.issues.length ? row.issues.map(issueLine).join("; ") : row.document ? row.document.number : existingNote(row) || row.entity?.label || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {drawnNote(results.rows.length)}
        </Card>
      ) : null}

      {history ? <ImportedFiles key={type} type={type} refresh={results} allowed={access.permissions.has(DATA_IMPORT_PERMISSION[type])} /> : null}
    </div>
  );
}
