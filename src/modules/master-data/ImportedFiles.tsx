import { useCallback, useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { A, Card, useConfirm } from "../../components/ui";
import { tableBodyTextClass, tdNumericClass, thClass } from "../../components/ui/workbenchTable";
import { useI18n } from "../../i18n/I18n";
import { ApiError, apiJson } from "../../lib/api-client";
import type { DataImportType } from "./DataImportLink";
import { useDataImportCopy } from "./dataImportCopy";

// The files of order history already imported. One can be removed as a whole
// for a time after its import, while nothing entered in FlowChain uses its
// orders; the server decides both.

type Batch = {
  id: string;
  fileName: string | null;
  state: "active" | "removed";
  orders: number;
  receipts: number;
  importedAt: string;
  importedBy: string | null;
  removable: boolean;
  removableUntil: string | null;
  removedAt: string | null;
};
type InUse = { total?: number; orders?: Array<{ id: string; number: string; kinds: string[] }> };

export function ImportedFiles({ type, refresh, allowed }: { type: DataImportType; refresh: unknown; allowed: boolean }) {
  // Sales orders bring no receipts.
  const sales = type === "sales-order-history";
  const { copy } = useDataImportCopy();
  const { formatDateTime, locale } = useI18n();
  const dialog = useConfirm();
  const [files, setFiles] = useState<Batch[]>([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const count = (value: number) => value.toLocaleString(locale);

  const load = useCallback(async () => {
    try {
      setFiles((await apiJson<{ batches: Batch[] }>(`/api/data-import/batches?type=${type}`)).batches);
    } catch {
      setMessage({ text: copy("Could not load the imported files."), error: true });
    }
  }, [copy, type]);
  useEffect(() => { if (allowed) void load(); }, [allowed, load, refresh]);

  const remove = async (file: Batch) => {
    const name = file.fileName || copy("Unnamed file");
    const confirmed = await dialog.confirm({
      title: copy("Remove {file}?", { file: name }),
      description: copy(sales ? "This deletes its {orders} orders. Stock does not change." : "This deletes its {orders} orders and {receipts} receipts. Stock does not change.", { orders: count(file.orders), receipts: count(file.receipts) }),
      confirmLabel: copy("Remove"),
      tone: "danger",
      testId: "data-import-remove",
    });
    if (!confirmed) return;
    setBusy(file.id);
    setMessage(null);
    try {
      await apiJson(`/api/data-import/batches/${encodeURIComponent(file.id)}/remove?type=${type}`, { method: "POST", body: "{}" });
      setMessage({ text: copy("{file} was removed.", { file: name }), error: false });
    } catch (cause) {
      const code = cause instanceof ApiError ? cause.code || "" : "";
      const inUse = cause instanceof ApiError ? (cause.payload as { details?: InUse }).details : undefined;
      const orders = (inUse?.orders || []).map((order) => `${order.number} (${order.kinds.map((kind) => copy(`uses:${kind}`)).join(", ")})`).join("; ");
      const more = (inUse?.total || 0) - (inUse?.orders?.length || 0);
      const text = copy(code, { orders: more > 0 ? `${orders}; +${more}` : orders });
      setMessage({ text: code && text !== code ? text : copy("Could not remove the file. Try again."), error: true });
    } finally {
      setBusy("");
      void load();
    }
  };

  if (!files.length && !message) return null;
  return (
    <Card className="space-y-3 p-5" data-testid="data-import-files">
      <h2 className="fc-section-title" style={{ color: A.label }}>{copy("Imported files")}</h2>
      {message ? <p role={message.error ? "alert" : "status"} className="text-sm" style={{ color: message.error ? A.red : A.sub }} data-testid="data-import-files-message">{message.text}</p> : null}
      {files.length ? (
        <div className="overflow-x-auto">
          <table className={`w-full min-w-[640px] text-left ${tableBodyTextClass}`}>
            <thead>
              <tr style={{ borderBottom: "0.5px solid rgba(0,0,0,0.06)", color: A.gray1 }}>
                <th className={thClass}>{copy("File")}</th>
                <th className={thClass}>{copy("Imported on")}</th>
                <th className={`${thClass} text-right`}>{copy("Orders")}</th>
                {sales ? null : <th className={`${thClass} text-right`}>{copy("Receipts")}</th>}
                <th className={thClass} aria-label={copy("Action")} />
              </tr>
            </thead>
            <tbody>
              {files.map((file) => (
                <tr key={file.id} style={{ borderTop: "0.5px solid rgba(0,0,0,0.04)", color: file.state === "removed" ? A.gray1 : undefined }} data-testid="data-import-file-row">
                  <td className="px-4 py-3">{file.fileName || copy("Unnamed file")}</td>
                  <td className="px-4 py-3">{formatDateTime(file.importedAt)}{file.importedBy ? ` · ${file.importedBy}` : ""}</td>
                  <td className={`${tdNumericClass} text-right`}>{count(file.orders)}</td>
                  {sales ? null : <td className={`${tdNumericClass} text-right`}>{count(file.receipts)}</td>}
                  <td className="px-4 py-3 text-right">
                    {file.state === "removed" ? copy("Removed") : file.removable ? (
                      <button type="button" disabled={Boolean(busy)} onClick={() => void remove(file)} title={copy("Until {date}", { date: formatDateTime(file.removableUntil || "") })}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium disabled:opacity-40 max-sm:min-h-9" style={{ color: A.red }}>
                        <Trash2 size={13} />{busy === file.id ? copy("Removing…") : copy("Remove")}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {dialog.element}
    </Card>
  );
}
