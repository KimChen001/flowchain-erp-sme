import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { ArrowLeft, Trash2 } from "lucide-react";
import { ApiError, apiJson } from "../../lib/api-client";
import { A, Card, FoldCard, FoldList, FoldShell, Modal, inputStyle } from "../../components/ui";
import { RowMenu, listButtonClass, rowMenuItemClass } from "../../components/ui/listLayout";
import { OverviewFieldGrid } from "../../components/document/DocumentShell";
import { EntityLink } from "../../components/business/EntityLink";
import { useDetailCrumb } from "../../components/navigation/detailCrumb";
import { listAddress } from "../../components/navigation/usePlaceMemory";
import { ContractForm } from "./ContractForm";
import { contractMayTerminate } from "../../../shared/contract-status.mjs";
import {
  CONTRACT_FILE_MAX_BYTES,
  CONTRACT_FILE_TYPES,
  ContractStateChip,
  RENEWAL_LABEL,
  TYPE_LABEL,
  contractErrorText,
  contractsApi,
  downloadContractFile,
  fieldIssueText,
  fieldIssues,
  fileToBase64,
  isVersionConflict,
  useContractCopy,
  useContractFormat,
  type ContractDetail,
  type ContractFile,
  type ContractHistoryRow,
  type FieldIssue,
} from "./contractShared";
import { LoadingRecord } from "../../components/ui/loading";

// One contract (docs/contracts-module-design.md §3): its header and the
// actions its state allows, what it says, then its signed files, notes,
// renewals and history. Every action needs contracts.contract.manage
// (the response's access.manage) and sends the version the page shows, so a
// change made meanwhile by someone else is refused and offered for reload.

type Dialog =
  | { kind: "activate" }
  | { kind: "terminate" }
  | { kind: "renew" }
  | { kind: "delete" }
  | { kind: "remove-file"; file: ContractFile }
  | null;

const FIELD_NAMES: Record<string, string> = {
  title: "Title", externalReference: "Supplier's contract number", type: "Type", supplierId: "Supplier", ownerId: "Owner",
  startDate: "Start date", endDate: "End date", signedOn: "Signed on", renewal: "Renewal", noticeDays: "Notice period",
  reminderDays: "Remind me", paymentTermsId: "Payment terms", currency: "Currency", totalValue: "Total value", notes: "Notes",
};
const DAY_FIELDS = new Set(["startDate", "endDate", "signedOn"]);

export function ContractDetailPage({ contractId }: { contractId: string }) {
  const t = useContractCopy();
  const f = useContractFormat();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [detail, setDetail] = useState<ContractDetail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [dialogIssues, setDialogIssues] = useState<FieldIssue[]>([]);
  const [activation, setActivation] = useState({ signedOn: "", startDate: "" });
  const [termination, setTermination] = useState({ terminatedOn: "", reason: "" });
  const [terms, setTerms] = useState<Record<string, string>>({});
  const fileInput = useRef<HTMLInputElement>(null);
  const editing = params.get("edit") === "1";

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setDetail(await contractsApi.get(contractId));
    } catch (caught) {
      setLoadError(caught);
    }
  }, [contractId]);
  useEffect(() => { setDetail(null); setActionError(null); void load(); }, [load]);
  useEffect(() => {
    apiJson<{ options: Array<{ id: string; code?: string; label?: string }> }>("/api/master-data/payment-terms/select")
      .then(({ options }) => setTerms(Object.fromEntries((options || []).map((option) => [option.code || option.id, option.label || option.code || option.id]))))
      .catch(() => setTerms({}));
  }, []);
  const contract = detail?.contract;
  useDetailCrumb(contract?.number);

  const setEditing = (value: boolean) => {
    const next = new URLSearchParams(params);
    if (value) next.set("edit", "1");
    else next.delete("edit");
    setParams(next, { replace: true });
  };
  const reload = async () => { setActionError(null); await load(); };

  if (loadError) {
    const missing = loadError instanceof ApiError && loadError.status === 404;
    return (
      <Card className="p-8 text-center" data-testid="contract-load-error">
        <p role="alert" className="text-sm" style={{ color: A.red }}>{missing ? t("This contract was not found. It may have been deleted.") : `${t("Could not load this contract.")} ${contractErrorText(loadError, t)}`}</p>
        <div className="mt-4 flex justify-center gap-2">
          {!missing && <button type="button" className="fc-action-button fc-action-secondary" onClick={() => void load()}>{t("Retry")}</button>}
          <Link to="/app/contracts/list" className="fc-action-button fc-action-quiet">{t("Back to contracts")}</Link>
        </div>
      </Card>
    );
  }
  if (!detail || !contract) return <LoadingRecord />;

  const manage = detail.access.manage;
  const valueHidden = contract.restrictedFields.includes("totalValue");
  const openRenewal = contract.renewals.find((renewal) => !renewal.activatedAt) || null;
  const activeRenewals = contract.renewals.filter((renewal) => renewal.activatedAt);

  if (editing && manage && contract.status !== "terminated") {
    return (
      <ContractForm
        contract={contract}
        onCancel={() => setEditing(false)}
        onReload={() => void reload()}
        onSaved={async () => { toast.success(t("Contract saved")); setEditing(false); await load(); }}
      />
    );
  }

  // Runs one command; a refused version offers a reload.
  const run = async (command: () => Promise<unknown>, done: string, after?: (result: any) => Promise<void> | void) => {
    setBusy(true);
    setActionError(null);
    setDialogIssues([]);
    try {
      const result = await command();
      toast.success(t(done));
      setDialog(null);
      if (after) await after(result);
      else await load();
    } catch (caught) {
      const issues = fieldIssues(caught);
      if (issues.length && dialog) setDialogIssues(issues);
      else setDialog(null);
      setActionError(caught);
    } finally {
      setBusy(false);
    }
  };

  const addFile = async (file: File) => {
    setActionError(null);
    if (!CONTRACT_FILE_TYPES.includes(file.type) || file.size < 1 || file.size > CONTRACT_FILE_MAX_BYTES) {
      setActionError(new ApiError(422, { code: "CONTRACT_FILE_TYPE_NOT_ALLOWED" }, "file"));
      return;
    }
    setUploading(true);
    try {
      const staged = await contractsApi.stage({ purpose: "contract", fileName: file.name, mimeType: file.type, contentBase64: await fileToBase64(file) });
      await contractsApi.addFile(contract.id, { uploadId: staged.uploadId, expectedVersion: contract.version });
      toast.success(t("File added"));
      await load();
    } catch (caught) {
      setActionError(caught);
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const download = async (file: ContractFile) => {
    try { await downloadContractFile(file); } catch { toast.error(t("The file could not be downloaded.")); }
  };

  const waiting = busy || uploading;
  const mayRenew = contract.status === "active" && contract.renewals.length === 0;
  // Only while it is in force, by its shown state: not once it has ended,
  // is past its end date or was renewed (design audit L9-09).
  const mayTerminate = contractMayTerminate(contract);
  // The first day a termination may take: the later of signed and started
  // (contractTerminationDateIssues checks the same on the server).
  const terminationFrom = [contract.signedOn, contract.startDate].filter((value): value is string => Boolean(value)).sort().at(-1) || null;
  const days = (value: number) => t(value === 1 ? "1 day" : "{n} days", { n: value });
  // What the contract says, in the order it is asked for; what was never
  // recorded and changes nothing (its owner, its terms) is left out.
  const reminder = t("Reminder {days} before", { days: days(contract.reminderDays) });
  const facts = [
    { label: t("Start date"), value: contract.startDate ? f.day(contract.startDate) : t("Not recorded") },
    { label: t("End date"), value: contract.endDate ? f.day(contract.endDate) : t("No end date"), helper: contract.keyDateKind === "end" ? reminder : undefined },
    { label: t("Renewal"), value: t(RENEWAL_LABEL[contract.renewal] || "Does not renew") },
    ...(contract.renewal === "automatic" ? [{ label: t("Notice by"), value: contract.noticeDeadline ? f.day(contract.noticeDeadline) : t("Not recorded"), helper: contract.noticeDeadline ? t("{days} before the end", { days: days(contract.noticeDays) }) : undefined, testId: "contract-notice-deadline" }] : []),
    { label: t("Total value"), testId: "contract-value", value: valueHidden ? <span data-testid="contract-value-hidden">{t("Hidden for your role")}</span> : contract.totalValue === null ? t("Not recorded") : f.money(contract.totalValue, contract.currency) },
    ...(contract.paymentTermsId ? [{ label: t("Payment terms"), value: terms[contract.paymentTermsId] || contract.paymentTermsId }] : []),
    ...(contract.signedOn ? [{ label: t("Signed on"), value: f.day(contract.signedOn) }] : []),
    ...(contract.owner?.name ? [{ label: t("Owner"), value: contract.owner.name }] : []),
    ...(contract.status === "terminated" ? [{ label: t(contract.terminatesOn ? "Terminates on" : "Terminated on"), value: f.day(contract.terminatedOn), helper: contract.terminationReason || undefined }] : []),
  ];
  const latest = contract.history[0];
  const dialogIssue = (field: string) => {
    const issue = dialogIssues.find((item) => item.field === field);
    return issue ? <p className="mt-1 text-xs text-red-600" data-testid={`contract-dialog-error-${field}`}>{fieldIssueText(issue, t)}</p> : null;
  };

  return (
    <div className="space-y-4" data-testid="contract-detail" data-contract-id={contract.id} data-state={contract.state}>
      <Link to={listAddress("/app/contracts/list")} className="inline-flex items-center gap-1 text-xs font-medium" style={{ color: A.blue }}><ArrowLeft size={13} />{t("Back to contracts")}</Link>
      <Card className="p-5" data-testid="contract-header">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="fc-page-title tabular-nums" style={{ color: A.label }} data-testid="contract-number">{contract.number}</h1>
              <ContractStateChip state={contract.state} terminatesOn={contract.terminatesOn} />
            </div>
            <div className="mt-1 text-sm font-medium" style={{ color: A.label }} data-testid="contract-title">{contract.title}</div>
            <div className="mt-1 text-xs" style={{ color: A.sub }}>
              {contract.supplier && <><EntityLink kind="supplier" id={contract.supplier.id}>{contract.supplier.name}</EntityLink>{" · "}</>}
              {t(TYPE_LABEL[contract.type] || "Other")}
              {contract.externalReference && <>{" · "}{t("Supplier's contract number")} {contract.externalReference}</>}
            </div>
          </div>
          {manage && contract.status !== "terminated" && (
            <div className="flex flex-wrap items-center gap-2" data-testid="contract-actions">
              {contract.status === "draft" && <button type="button" data-testid="contract-action-activate" className={listButtonClass.primary} disabled={waiting} onClick={() => { setDialogIssues([]); setActivation({ signedOn: contract.signedOn || "", startDate: contract.startDate || "" }); setDialog({ kind: "activate" }); }}>{t("Activate")}</button>}
              {/* The blue button only once the end or the notice day is near. */}
              {mayRenew && <button type="button" data-testid="contract-action-renew" className={contract.inReminderWindow ? listButtonClass.primary : listButtonClass.outline} disabled={waiting} onClick={() => setDialog({ kind: "renew" })}>{t("Renew")}</button>}
              <button type="button" data-testid="contract-action-edit" className={listButtonClass.outline} disabled={waiting} onClick={() => setEditing(true)}>{t("Edit")}</button>
              {(mayTerminate || contract.status === "draft") && (
                <RowMenu label={t("More")} testId="contract-more">
                  {/* The date starts at today, or at the first day it may take when that
                      is later (a contract not started yet), so the default is never refused. */}
                  {mayTerminate && <button type="button" data-testid="contract-action-terminate" className={`${rowMenuItemClass} text-red-700`} disabled={waiting} onClick={() => { setDialogIssues([]); setTermination({ terminatedOn: [detail.today, terminationFrom].filter((value): value is string => Boolean(value)).sort().at(-1) || detail.today, reason: "" }); setDialog({ kind: "terminate" }); }}>{t("Terminate")}</button>}
                  {contract.status === "draft" && <button type="button" data-testid="contract-action-delete" className={`${rowMenuItemClass} text-red-700`} disabled={waiting} onClick={() => setDialog({ kind: "delete" })}>{t("Delete draft")}</button>}
                </RowMenu>
              )}
            </div>
          )}
        </div>
        {Boolean(actionError) && (
          <div role="alert" data-testid="contract-action-error" className="mt-3 flex flex-wrap items-center gap-3 text-[13px] text-red-700">
            <span>{contractErrorText(actionError, t)}</span>
            {isVersionConflict(actionError) && <button type="button" data-testid="contract-reload" className={listButtonClass.outline} onClick={() => void reload()}>{t("Reload")}</button>}
          </div>
        )}
        {contract.terminatesOn && <p className="mt-3 text-xs" style={{ color: A.sub }} data-testid="contract-terminates-note">{t("Termination recorded, effective {date}. It stays in force, and on Today, until then.", { date: f.day(contract.terminatesOn) })}</p>}
        <OverviewFieldGrid className="mt-5" testId="contract-facts" fields={facts} />
      </Card>

      <FoldList>
        <FoldShell className="px-5 py-3.5" data-testid="contract-files">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h2 className="block shrink-0 text-sm font-medium sm:w-36" style={{ color: A.label }}>{t("Files")}</h2>
            {contract.files.length === 0 && <span className="text-xs" style={{ color: A.sub }}>{t("No signed file yet")}</span>}
            {manage && (
              <>
                <input ref={fileInput} type="file" accept={CONTRACT_FILE_TYPES.join(",")} className="hidden" data-testid="contract-file-input" onChange={(event) => { const file = event.target.files?.[0]; if (file) void addFile(file); }} />
                <button type="button" data-testid="contract-action-add-file" className={`${listButtonClass.outline} ml-auto`} disabled={waiting} onClick={() => fileInput.current?.click()}>{t(uploading ? "Uploading…" : "Add file")}</button>
              </>
            )}
          </div>
          {contract.files.length > 0 && (
            <ul className="mt-2 divide-y divide-slate-100">
              {contract.files.map((file) => (
                <li key={file.id} data-testid="contract-file" className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <button type="button" data-testid="contract-file-download" title={t("Download")} className="block max-w-full truncate text-left text-[13px] font-semibold text-blue-600 hover:underline max-sm:min-h-9" onClick={() => void download(file)}><span data-testid="contract-file-name">{file.fileName}</span></button>
                    <div className="text-xs" style={{ color: A.sub }}>{f.size(file.sizeBytes)} · {t("Added by {name} on {date}", { name: file.createdBy?.name || t("System"), date: f.instant(file.createdAt) })}</div>
                  </div>
                  {manage && <button type="button" data-testid="contract-file-remove" aria-label={`${t("Remove")} ${file.fileName}`} title={t("Remove")} className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-40" disabled={busy} onClick={() => setDialog({ kind: "remove-file", file })}><Trash2 size={15} /></button>}
                </li>
              ))}
            </ul>
          )}
        </FoldShell>
        {contract.notes && <FoldCard title={t("Notes")} data-testid="contract-notes" line={<span className="whitespace-pre-wrap break-words">{contract.notes}</span>} />}
        {(contract.renewsContract || contract.renewals.length > 0) && (
          <FoldCard title={t("Renewals")} data-testid="contract-renewals" line={
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              {contract.renewsContract && <span data-testid="contract-renews">{t("Renews {number}", { number: "" })}<EntityLink kind="contract" id={contract.renewsContract.id}>{contract.renewsContract.number}</EntityLink></span>}
              {activeRenewals.map((renewal) => <span key={renewal.id} data-testid="contract-renewed-by">{t("Renewed by {number}", { number: "" })}<EntityLink kind="contract" id={renewal.id}>{renewal.number}</EntityLink></span>)}
              {openRenewal && <span data-testid="contract-renewal-draft"><EntityLink kind="contract" id={openRenewal.id}>{t("Renewal draft {number} in progress", { number: openRenewal.number })}</EntityLink></span>}
            </span>
          } />
        )}
        {latest && (
          <FoldCard title={t("History")} data-testid="contract-history" toggleTestId="contract-history-toggle" line={`${historyText(latest, t, f)[0]} · ${f.instant(latest.at)}`}>
            <ol className="space-y-3">
              {contract.history.map((entry) => <HistoryEntry key={entry.id} entry={entry} />)}
            </ol>
          </FoldCard>
        )}
      </FoldList>

      <Modal
        form={!busy}
        open={dialog?.kind === "activate"}
        onClose={() => setDialog(null)}
        title={t("Activate contract")}
        subtitle={t("Record the day it was signed and the day it starts.")}
        footer={<>
          <button type="button" className="fc-action-button fc-action-secondary" onClick={() => setDialog(null)}>{t("Cancel")}</button>
          <button type="button" data-testid="contract-activate-confirm" className="fc-action-button fc-action-primary" disabled={busy} onClick={() => void run(() => contractsApi.activate(contract.id, { ...activation, expectedVersion: contract.version }), "Contract activated")}>{t(busy ? "Working…" : "Activate")}</button>
        </>}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-[13px] font-semibold" style={{ color: A.sub }}>{t("Signed on")}
            <input type="date" data-testid="contract-activate-signed" value={activation.signedOn} max={detail.today} onChange={(event) => setActivation({ ...activation, signedOn: event.target.value })} style={{ ...inputStyle, marginTop: 6 }} />
            {dialogIssue("signedOn")}
          </label>
          <label className="text-[13px] font-semibold" style={{ color: A.sub }}>{t("Start date")}
            <input type="date" data-testid="contract-activate-start" value={activation.startDate} onChange={(event) => setActivation({ ...activation, startDate: event.target.value })} style={{ ...inputStyle, marginTop: 6 }} />
            {dialogIssue("startDate")}
          </label>
        </div>
      </Modal>

      <Modal
        form={!busy}
        open={dialog?.kind === "terminate"}
        onClose={() => setDialog(null)}
        title={t("Terminate contract")}
        subtitle={t("Ending a contract early cannot be undone. Record the date and the reason.")}
        footer={<>
          <button type="button" className="fc-action-button fc-action-secondary" onClick={() => setDialog(null)}>{t("Cancel")}</button>
          <button type="button" data-testid="contract-terminate-confirm" className="fc-action-button fc-action-danger" disabled={busy} onClick={() => void run(() => contractsApi.terminate(contract.id, { ...termination, expectedVersion: contract.version }), "Contract terminated")}>{t(busy ? "Working…" : "Terminate the contract")}</button>
        </>}
      >
        <div className="grid gap-4">
          <label className="text-[13px] font-semibold" style={{ color: A.sub }}>{t("Termination date")}
            <input type="date" data-testid="contract-terminate-date" min={terminationFrom || undefined} max={contract.endDate || undefined} value={termination.terminatedOn} onChange={(event) => setTermination({ ...termination, terminatedOn: event.target.value })} style={{ ...inputStyle, marginTop: 6 }} />
            {terminationFrom && <span className="mt-1 block text-xs font-normal" data-testid="contract-terminate-range">{contract.endDate ? t("Pick a day from {from} to {to}. A day still to come keeps the contract in force until then.", { from: f.day(terminationFrom), to: f.day(contract.endDate) }) : t("Pick a day from {from}. A day still to come keeps the contract in force until then.", { from: f.day(terminationFrom) })}</span>}
            {dialogIssue("terminatedOn")}
          </label>
          <label className="text-[13px] font-semibold" style={{ color: A.sub }}>{t("Reason")}
            <textarea data-testid="contract-terminate-reason" rows={3} maxLength={1000} value={termination.reason} onChange={(event) => setTermination({ ...termination, reason: event.target.value })} style={{ ...inputStyle, marginTop: 6 }} />
            {dialogIssue("reason")}
          </label>
        </div>
      </Modal>

      <Modal
        open={dialog?.kind === "renew"}
        onClose={() => setDialog(null)}
        title={t("Renew")}
        footer={<>
          <button type="button" className="fc-action-button fc-action-secondary" onClick={() => setDialog(null)}>{t("Cancel")}</button>
          <button type="button" data-testid="contract-renew-confirm" className="fc-action-button fc-action-primary" disabled={busy} onClick={() => void run(() => contractsApi.renew(contract.id, { expectedVersion: contract.version }), "Renewal draft created", (result) => { if (result?.contract?.id) navigate(`/app/contracts/${encodeURIComponent(result.contract.id)}`); })}>{t(busy ? "Working…" : "Start the renewal")}</button>
        </>}
      >
        <p>{t("Start a renewal? A new draft is created with these terms; this contract stays as it is until the renewal is activated.")}</p>
      </Modal>

      <Modal
        open={dialog?.kind === "delete"}
        onClose={() => setDialog(null)}
        title={t("Delete draft")}
        footer={<>
          <button type="button" className="fc-action-button fc-action-secondary" onClick={() => setDialog(null)}>{t("Cancel")}</button>
          <button type="button" data-testid="contract-delete-confirm" className="fc-action-button fc-action-danger" disabled={busy} onClick={() => void run(() => contractsApi.deleteDraft(contract.id, contract.version), "Draft deleted", () => { navigate("/app/contracts/list"); })}>{t(busy ? "Working…" : "Delete draft")}</button>
        </>}
      >
        <p>{t("Delete this draft? Its files are removed with it. This cannot be undone.")}</p>
      </Modal>

      <Modal
        open={dialog?.kind === "remove-file"}
        onClose={() => setDialog(null)}
        title={t("Remove")}
        footer={<>
          <button type="button" className="fc-action-button fc-action-secondary" onClick={() => setDialog(null)}>{t("Cancel")}</button>
          <button type="button" data-testid="contract-file-remove-confirm" className="fc-action-button fc-action-danger" disabled={busy} onClick={() => { if (dialog?.kind === "remove-file") void run(() => contractsApi.removeFile(contract.id, dialog.file.id, contract.version), "File removed"); }}>{t(busy ? "Working…" : "Remove")}</button>
        </>}
      >
        <p>{dialog?.kind === "remove-file" ? t("Remove {name}? It stays in the history.", { name: dialog.file.fileName }) : null}</p>
      </Modal>
    </div>
  );
}

// One audit row's readable action name and what it changed; never the stored code.
function historyText(entry: ContractHistoryRow, t: ReturnType<typeof useContractCopy>, f: ReturnType<typeof useContractFormat>): [string, string] {
  const details = entry.details || {};
  const changed = (changes: Record<string, { before: unknown; after: unknown; restricted?: boolean }> = {}) =>
    Object.entries(changes).map(([field, change]) => {
      const name = t(FIELD_NAMES[field] || "Changed");
      if (DAY_FIELDS.has(field)) return `${name} ${change.before ? f.day(String(change.before)) : "—"} → ${change.after ? f.day(String(change.after)) : "—"}`;
      return name;
    }).join(", ");
  switch (entry.action) {
    case "contract_created": return [details.renewsNumber ? t("Created to renew {number}", { number: details.renewsNumber }) : t("Created"), ""];
    case "contract_updated": return [t("Updated"), details.changes ? t("Changed: {fields}", { fields: changed(details.changes) }) : ""];
    case "contract_activated": return [t("Activated"), details.signedOn || details.startDate ? t("Signed {signed}, starts {start}", { signed: f.day(details.signedOn), start: f.day(details.startDate) }) : ""];
    case "contract_terminated": return [t("Terminated"), details.terminatedOn ? t("On {date}: {reason}", { date: f.day(details.terminatedOn), reason: String(details.reason || "") }) : ""];
    case "contract_renewed": return [t("Renewal started"), details.renewalNumber ? t("Renewal draft {number}", { number: details.renewalNumber }) : ""];
    case "contract_file_added": return [t("File added"), String(details.fileName || "")];
    case "contract_file_removed": return [t("File removed"), String(details.fileName || "")];
    case "contract_draft_deleted": return [t("Draft removed"), ""];
    default: return [t("Changed"), ""];
  }
}

function HistoryEntry({ entry }: { entry: ContractHistoryRow }) {
  const t = useContractCopy();
  const f = useContractFormat();
  const [title, line] = historyText(entry, t, f);
  return (
    <li data-testid="contract-history-entry" data-action={entry.action} className="flex flex-wrap items-start gap-x-3 gap-y-0.5 text-sm">
      <span className="w-44 shrink-0 text-xs tabular-nums" style={{ color: A.sub }}>{f.instant(entry.at)}</span>
      <div className="min-w-0 flex-1">
        <div className="font-medium" style={{ color: A.label }}>{title}</div>
        {line && <div className="text-xs break-words" style={{ color: A.sub }}>{line}</div>}
        <div className="text-[11px]" style={{ color: A.gray2 }}>{t("by {name}", { name: entry.actor?.name || t("System") })}</div>
      </div>
    </li>
  );
}
