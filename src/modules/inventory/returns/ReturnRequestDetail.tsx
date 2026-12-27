import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { A, Card, Field, inputStyle, useConfirm } from "../../../components/ui";
import { OverviewFieldGrid } from "../../../components/document/DocumentShell";
import { useDetailCrumb } from "../../../components/navigation/detailCrumb";
import { FormSection, formGridClass } from "../../../components/ui/formLayout";
import { listButtonClass, listHeadRowStyle, listRowClass, listRowStyle, listTableCardsRef } from "../../../components/ui/listLayout";
import { tableBodyTextClass, tableScrollClass, tdClass, tdIdClass, tdNumericRightClass, thClass, thRightClass } from "../../../components/ui/workbenchTable";
import { apiJson } from "../../../lib/api-client";
import { ReturnCredits, creditSide } from "../../finance/CreditScreens";
import { useWarehouseNames } from "../../../lib/useWarehouseNames";
import { useReturnsCopy } from "../returnsCopy";
import ReturnActivity from "./ReturnActivity";
import ReturnExecution from "./ReturnExecution";
import {
  BackLink, FailureNote, LoadError, Loading, RETURN_REASONS, ReadOnly, ReturnStatus, returnAuthorizationPath, returnPostingPath, returnCommand, sourceDocumentPath, useRecord, useReturnFormat,
  type Failure,
} from "./returnsKit";

// One return from request to done: its lines, the next step for whoever may
// take it (submit, approve, send or receive the goods, release them), and
// what was already approved and moved.

// An approval runs out at the end of the chosen day, local time. Empty means
// it does not (L8-06).
const endOfDay = (day: string) => new Date(`${day}T23:59:59`).toISOString();

export default function ReturnRequestDetail({ id }: { id: string }) {
  const { copy, codeLabel } = useReturnsCopy();
  const format = useReturnFormat();
  const warehouseName = useWarehouseNames();
  const dialog = useConfirm();
  const { data, error, refresh } = useRecord(`/api/returns/requests/${encodeURIComponent(id)}/workbench`);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<{ reasonCode: string; reasonDetail: string; quantities: Record<string, string> } | null>(null);
  useDetailCrumb(data?.request?.requestNumber);
  if (error) return <LoadError failure={error} retry={refresh} />;
  if (!data) return <Loading />;

  const { request, lines, authorizations, availableActions: actions } = data;
  const supplier = request.returnType === "supplier_return";
  const url = `/api/returns/requests/${encodeURIComponent(id)}`;
  const reasons = request.reasonCode && !RETURN_REASONS.includes(request.reasonCode) ? [...RETURN_REASONS, request.reasonCode] : RETURN_REASONS;

  const run = async (work: () => Promise<unknown>, done: string, fallback: string) => {
    setBusy(true);
    setFailure(null);
    try {
      await work();
      toast.success(done);
      setDraft(null);
      refresh();
    } catch (reason) {
      setFailure({ reason, fallback });
    } finally {
      setBusy(false);
    }
  };
  const number = request.requestNumber;
  const submit = () => run(() => apiJson(`${url}/submit`, returnCommand("POST", { expectedVersion: request.version })), copy("Return {number} submitted", { number }), "It could not be submitted.");
  const cancel = async () => {
    const reason = await dialog.prompt({ title: copy("Cancel this return?"), field: { label: copy("Why is it cancelled?") }, confirmLabel: copy("Cancel return"), cancelLabel: copy("Keep return"), tone: "danger", testId: "cancel-return" });
    if (reason) await run(() => apiJson(`${url}/cancel`, returnCommand("POST", { expectedVersion: request.version, reason })), copy("Return {number} cancelled", { number }), "It could not be cancelled.");
  };
  const reject = async () => {
    const reason = await dialog.prompt({ title: copy("Reject this return?"), field: { label: copy("Why is it rejected?") }, confirmLabel: copy("Reject"), tone: "danger", testId: "reject-return" });
    if (reason) await run(() => apiJson(`${url}/reject`, returnCommand("POST", { expectedRequestVersion: request.version, reason })), copy("Return {number} rejected", { number }), "It could not be rejected.");
  };
  const saveDraft = () => draft && run(() => apiJson(url, returnCommand("PATCH", {
    returnType: request.returnType,
    contextDocumentType: request.contextDocumentType || request.sourceDocumentType,
    contextDocumentId: request.contextDocumentId || request.sourceDocumentId,
    reasonCode: draft.reasonCode,
    reasonDetail: draft.reasonDetail,
    resolution: request.resolution || "credit",
    expectedVersion: request.version,
    lines: lines.map((line: any) => ({ sourceDocumentLineId: line.sourceDocumentLineId, requestedQuantity: draft.quantities[line.id], reasonCode: draft.reasonCode, conditionCode: line.conditionCode || "" })),
  })), copy("Return {number} saved", { number }), "The return could not be saved.");

  const sourcePath = sourceDocumentPath(request.sourceDocumentType, request.sourceDocumentId);
  const sourceNumber = request.sourceDocumentNumber || "—";
  const fields = [
    { label: supplier ? copy("Supplier") : copy("Customer"), value: request.partnerNameSnapshot || "—" },
    { label: supplier ? copy("Receipt") : copy("Shipment"), value: sourcePath ? <Link className="font-semibold text-blue-600 hover:underline" to={sourcePath}>{sourceNumber}</Link> : sourceNumber },
    { label: copy("Reason"), value: [codeLabel(request.reasonCode), request.reasonDetail].filter(Boolean).join(" · ") },
    ...(supplier ? [{ label: copy("Supplier gives"), value: <span data-testid="return-resolution-shown">{codeLabel(request.resolution || "credit")}</span> }] : []),
    { label: copy("Requested"), value: format.day(request.requestedAt) },
    ...(request.rejectionReason ? [{ label: copy("Rejected because"), value: request.rejectionReason }] : []),
    ...(request.cancellationReason ? [{ label: copy("Cancelled because"), value: request.cancellationReason }] : []),
  ];
  const showLimit = Boolean(draft);
  // The goods that went back: what a credit note is made from.
  const creditable = authorizations.flatMap((row: any) => row.postings || []).filter((posting: any) => posting.postingStatus === "posted" && creditSide[posting.postingType]);
  return (
    <div className="space-y-4" data-testid="return-request-workbench">
      <BackLink to={`/app/inventory/returns/requests?returnType=${request.returnType}`}>{copy("Back to returns")}</BackLink>
      <ReadOnly capabilities={data.capabilities} />
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2"><h1 className="fc-page-title">{number}</h1><ReturnStatus value={request.workflowStatus} testId="return-status" /></div>
            <p className="mt-1 text-xs" style={{ color: A.sub }}>{codeLabel(request.returnType)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {actions.submit && !draft && <button type="button" className={listButtonClass.primary} disabled={busy} onClick={() => void submit()} data-testid="submit-return">{copy("Submit return")}</button>}
            {actions.revise && !draft && <button type="button" className={listButtonClass.secondary} disabled={busy} onClick={() => setDraft({ reasonCode: request.reasonCode || "", reasonDetail: request.reasonDetail || "", quantities: Object.fromEntries(lines.map((line: any) => [line.id, String(Number(line.requestedQuantity))])) })} data-testid="edit-return-draft">{copy("Edit")}</button>}
            {actions.cancel && !draft && <button type="button" className={listButtonClass.danger} disabled={busy} onClick={() => void cancel()} data-testid="cancel-return">{copy("Cancel return")}</button>}
          </div>
        </div>
        {!draft && <OverviewFieldGrid className="mt-5" fields={fields} />}
        {draft && (
          <div className={`mt-4 ${formGridClass}`} data-testid="return-request-edit-form">
            <Field label={copy("Reason")} required>
              <select style={inputStyle} value={draft.reasonCode} onChange={(event) => setDraft({ ...draft, reasonCode: event.target.value })}>
                {reasons.map((code) => <option key={code} value={code}>{codeLabel(code)}</option>)}
              </select>
            </Field>
            <Field label={copy("Note")}>
              <input style={inputStyle} value={draft.reasonDetail} maxLength={500} onChange={(event) => setDraft({ ...draft, reasonDetail: event.target.value })} />
            </Field>
          </div>
        )}
        {failure && <div className="mt-4"><FailureNote failure={failure} /></div>}
      </Card>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"><h2 className="fc-section-title" style={{ color: A.label }}>{copy("Lines")}</h2></div>
        <div className={tableScrollClass} ref={listTableCardsRef}>
          <table className={`w-full min-w-[640px] text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>
              <th className={thClass} style={{ color: A.gray1 }}>SKU</th>
              <th className={thClass} style={{ color: A.gray1 }}>{copy("Item")}</th>
              <th className={thClass} style={{ color: A.gray1 }}>{copy("Warehouse")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{supplier ? copy("Accepted") : copy("Shipped")}</th>
              {showLimit && <th className={thRightClass} style={{ color: A.gray1 }}>{copy("Can go back")}</th>}
              <th className={thRightClass} style={{ color: A.gray1 }}>{copy("Return quantity")}</th>
            </tr></thead>
            <tbody>{lines.map((line: any, index: number) => (
              <tr key={line.id} className={listRowClass} style={listRowStyle(index, lines.length)}>
                <td className={tdIdClass}>{line.sku}</td>
                <td className={tdClass}>{line.itemName}</td>
                <td className={tdClass}>{line.sourceWarehouseIds.map(warehouseName).join(", ") || "—"}</td>
                <td className={tdNumericRightClass}>{format.quantity(line.sourceQuantity)}</td>
                {showLimit && <td className={tdNumericRightClass}>{format.quantity(line.returnableQuantity)}</td>}
                <td className={`${tdNumericRightClass} font-semibold`}>
                  {draft
                    ? <input aria-label={copy("Return quantity {sku}", { sku: line.sku })} inputMode="decimal" style={{ ...inputStyle, width: 120, textAlign: "right" }} value={draft.quantities[line.id]} onChange={(event) => setDraft({ ...draft, quantities: { ...draft.quantities, [line.id]: event.target.value } })} />
                    : format.amount(line.requestedQuantity, line.unit)}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        {draft && (
          <div className="flex justify-end gap-2 border-t p-3">
            <button type="button" className={listButtonClass.secondary} disabled={busy} onClick={() => { setDraft(null); setFailure(null); }}>{copy("Discard changes")}</button>
            <button type="button" className={listButtonClass.primary} disabled={busy} onClick={() => void saveDraft()} data-testid="save-return-changes">{copy("Save changes")}</button>
          </div>
        )}
      </Card>

      {actions.authorize && <ReturnApproval key={request.version} data={data} busy={busy} onReject={actions.reject ? () => void reject() : undefined} onApprove={(body) => run(() => apiJson(`${url}/authorize`, returnCommand("POST", { ...body, expectedRequestVersion: request.version })), copy("Return {number} approved", { number }), "It could not be approved.")} />}
      {data.executableAuthorizationId && <ReturnExecution key={`${data.executableAuthorizationId}-${authorizations.length}-${request.version}`} authorizationId={data.executableAuthorizationId} onDone={refresh} />}

      {creditable.map((posting: any) => <ReturnCredits key={posting.id} kind={creditSide[posting.postingType]!} postingId={posting.id} />)}

      {authorizations.length > 0 && (
        <Card className="p-4" data-testid="return-history">
          <h2 className="fc-section-title mb-3" style={{ color: A.label }}>{copy("Approvals and stock movements")}</h2>
          <ul className="space-y-2 text-sm">
            {authorizations.map((row: any) => (
              <li key={row.id} className="space-y-2">
                <div className="flex flex-wrap items-center gap-2"><Link className="font-semibold tabular-nums text-blue-600 hover:underline" to={returnAuthorizationPath(row.id)}>{row.authorizationNumber}</Link><ReturnStatus value={row.workflowStatus} /><span className="text-xs" style={{ color: A.sub }}>{format.day(row.authorizedAt || row.rejectedAt || row.createdAt)}</span></div>
                {(row.postings || []).map((posting: any) => (
                  <div key={posting.id} className="ml-4 flex flex-wrap items-center gap-2"><Link className="font-medium tabular-nums text-blue-600 hover:underline" to={returnPostingPath(posting.id)}>{posting.postingNumber}</Link><span>{codeLabel(posting.postingType)}</span><ReturnStatus value={posting.workflowStatus === "cancelled" ? "cancelled" : posting.postingStatus} />{posting.postedAt && <span className="text-xs" style={{ color: A.sub }}>{format.day(posting.postedAt)}</span>}</div>
                ))}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <ReturnActivity rows={data.evidence} />
      {dialog.element}
    </div>
  );
}

// Approving fills in what was asked for; the approver changes a quantity only
// to approve less. Goods bought from a supplier can leave from stock or from
// quarantine, so only that return asks where from.
function ReturnApproval({ data, busy, onApprove, onReject }: { data: any; busy: boolean; onApprove: (body: Record<string, unknown>) => void; onReject?: () => void }) {
  const { copy, codeLabel } = useReturnsCopy();
  const format = useReturnFormat();
  const release = data.request.workflowStatus === "executed";
  const routes = release ? ["release_quarantine_to_available"] : data.request.returnType === "customer_return" ? ["receive_to_quarantine"] : ["return_from_available", "return_from_quarantine"];
  const lines = data.lines.filter((line: any) => Number(line.authorizableQuantity) > 0);
  const [quantities, setQuantities] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((line: any) => [line.id, String(Number(line.authorizableQuantity))])));
  const [route, setRoute] = useState(routes[0]);
  const [expiresOn, setExpiresOn] = useState("");
  // Nothing of this return is left in quarantine: there is nothing to decide.
  if (!lines.length) return null;
  const approve = () => onApprove({
    ...(expiresOn ? { expiresAt: endOfDay(expiresOn) } : {}),
    lines: lines.filter((line: any) => (quantities[line.id] || "").trim() && Number(quantities[line.id]) !== 0).map((line: any) => ({ returnRequestLineId: line.id, authorizedQuantity: quantities[line.id].trim(), dispositionRoute: route })),
  });
  return (
    <FormSection title={release ? copy("Release from quarantine") : copy("Approve this return")} testId="return-authorization-form">
      <div className={formGridClass}>
        {lines.map((line: any) => (
          <Field key={line.id} label={`${line.sku} (${copy("up to {quantity}", { quantity: format.amount(line.authorizableQuantity, line.unit) })})`} required>
            <input aria-label={copy("Approved quantity {sku}", { sku: line.sku })} inputMode="decimal" style={inputStyle} value={quantities[line.id]} onChange={(event) => setQuantities((current) => ({ ...current, [line.id]: event.target.value }))} />
          </Field>
        ))}
        {routes.length > 1 && (
          <Field label={copy("Goods leave from")} required>
            <select style={inputStyle} value={route} onChange={(event) => setRoute(event.target.value)}>
              {routes.map((value) => <option key={value} value={value}>{codeLabel(value)}</option>)}
            </select>
          </Field>
        )}
        <Field label={copy("Valid until")}>
          <input type="date" style={inputStyle} value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} />
        </Field>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        {onReject && <button type="button" className={listButtonClass.danger} disabled={busy} onClick={onReject} data-testid="reject-return">{copy("Reject")}</button>}
        <button type="button" className={listButtonClass.primary} disabled={busy} onClick={approve} data-testid="approve-return">{release ? copy("Approve release") : copy("Approve")}</button>
      </div>
    </FormSection>
  );
}
