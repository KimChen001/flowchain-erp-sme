import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { A, Card, useConfirm } from "../../../components/ui";
import { OverviewFieldGrid } from "../../../components/document/DocumentShell";
import { useDetailCrumb } from "../../../components/navigation/detailCrumb";
import { listButtonClass, listHeadRowStyle, listRowClass, listRowStyle, listTableCardsRef } from "../../../components/ui/listLayout";
import { tableBodyTextClass, tableScrollClass, tdClass, tdIdClass, tdNumericRightClass, thClass, thRightClass } from "../../../components/ui/workbenchTable";
import { apiJson } from "../../../lib/api-client";
import { ReturnCredits, creditSide } from "../../finance/CreditScreens";
import { useWarehouseNames } from "../../../lib/useWarehouseNames";
import { useReturnsCopy } from "../returnsCopy";
import ReturnActivity from "./ReturnActivity";
import { BackLink, FailureNote, LoadError, Loading, ReadOnly, ReturnStatus, postReturnExecution, returnAuthorizationPath, returnCommand, returnRequestPath, useRecord, useReturnFormat, type Failure } from "./returnsKit";

// One movement of returned goods: what moved and from where, posting it when
// it was only saved, and reversing it.
export default function ReturnPostingDetail({ id }: { id: string }) {
  const { copy, codeLabel } = useReturnsCopy();
  const format = useReturnFormat();
  const warehouseName = useWarehouseNames();
  const dialog = useConfirm();
  const { data, error, refresh } = useRecord(`/api/returns/postings/${encodeURIComponent(id)}/workbench`);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  useDetailCrumb(data?.posting?.postingNumber);
  if (error) return <LoadError failure={error} retry={refresh} />;
  if (!data) return <Loading />;

  const { posting, lines, availableActions: actions } = data;
  const number = posting.postingNumber;
  const status = posting.workflowStatus === "cancelled" ? "cancelled" : posting.postingStatus;
  const run = async (work: () => Promise<unknown>, done: string, fallback: string) => {
    setBusy(true);
    setFailure(null);
    try {
      await work();
      toast.success(done);
    } catch (reason) {
      setFailure({ reason, fallback });
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const command = (action: "cancel" | "reverse", reason: string) => apiJson(`/api/returns/postings/${encodeURIComponent(id)}/${action}`, returnCommand("POST", {
    expectedPostingVersion: posting.version,
    expectedAuthorizationVersion: data.returnAuthorization.version,
    expectedRequestVersion: data.returnRequest.version,
    reason,
  }));
  const post = async () => {
    const agreed = await dialog.confirm({
      title: copy("Post {number}?", { number }),
      description: <ul>{lines.map((line: any) => <li key={line.id}>{line.sku} · {format.amount(line.quantity, line.unit)} · {warehouseName(line.warehouseId)} / {line.location || copy("No location")}</li>)}</ul>,
      confirmLabel: copy("Post"), testId: "post-return",
    });
    if (agreed) await run(() => postReturnExecution(id), copy("{number} posted", { number }), "It could not be posted.");
  };
  const reverse = async () => {
    const reason = await dialog.prompt({ title: copy("Reverse {number}?", { number }), description: copy("The goods go back to where they were before it."), field: { label: copy("Reversal reason") }, confirmLabel: copy("Reverse"), tone: "danger", testId: "reverse-return" });
    if (reason) await run(() => command("reverse", reason), copy("{number} reversed", { number }), "It could not be reversed.");
  };
  const cancel = async () => {
    const reason = await dialog.prompt({ title: copy("Cancel {number}?", { number }), description: copy("No stock has moved for it."), field: { label: copy("Why is it cancelled?") }, confirmLabel: copy("Cancel it"), cancelLabel: copy("Keep it"), tone: "danger", testId: "cancel-return-posting" });
    if (reason) await run(() => command("cancel", reason), copy("{number} cancelled", { number }), "It could not be cancelled.");
  };
  const link = "font-semibold text-blue-600 hover:underline";
  const reason = posting.reversalReason || posting.cancellationReason;
  return (
    <div className="space-y-4" data-testid="return-posting-workbench">
      <BackLink to={returnRequestPath(data.returnRequest.id)}>{copy("Back to {number}", { number: data.returnRequest.requestNumber })}</BackLink>
      <ReadOnly capabilities={{ "return-posting": data.capability }} />
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2"><h1 className="fc-page-title">{number}</h1><ReturnStatus value={status} testId="posting-status" /></div>
            <p className="mt-1 text-xs" style={{ color: A.sub }}>{codeLabel(posting.postingType)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(actions.ready || actions.post) && <button type="button" className={listButtonClass.primary} disabled={busy} onClick={() => void post()} data-testid="post-return">{copy("Post")}</button>}
            {actions.cancel && <button type="button" className={listButtonClass.danger} disabled={busy} onClick={() => void cancel()} data-testid="cancel-return-posting">{copy("Cancel")}</button>}
            {actions.reverse && <button type="button" className={listButtonClass.danger} disabled={busy} onClick={() => void reverse()} data-testid="reverse-return">{copy("Reverse")}</button>}
          </div>
        </div>
        <OverviewFieldGrid className="mt-5" fields={[
          { label: copy("Return"), value: <Link className={link} to={returnRequestPath(data.returnRequest.id)}>{data.returnRequest.requestNumber}</Link> },
          { label: copy("Approval"), value: <Link className={link} to={returnAuthorizationPath(data.returnAuthorization.id)}>{data.returnAuthorization.authorizationNumber}</Link> },
          { label: copy("Posted on"), value: posting.postedAt ? format.day(posting.postedAt) : "—" },
          ...(posting.reversedAt ? [{ label: copy("Reversed on"), value: format.day(posting.reversedAt) }] : []),
          ...(reason ? [{ label: copy("Reason"), value: reason }] : []),
        ]} />
        {failure && <div className="mt-4"><FailureNote failure={failure} /></div>}
      </Card>

      <Card>
        <div className="border-b px-4 py-3"><h2 className="fc-section-title" style={{ color: A.label }}>{copy("Lines")}</h2></div>
        <div className={tableScrollClass} ref={listTableCardsRef}>
          <table className={`w-full min-w-[640px] text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>
              <th className={thClass} style={{ color: A.gray1 }}>SKU</th>
              <th className={thClass} style={{ color: A.gray1 }}>{copy("Item")}</th>
              <th className={thClass} style={{ color: A.gray1 }}>{copy("Goods go")}</th>
              <th className={thClass} style={{ color: A.gray1 }}>{copy("Warehouse / location")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{copy("Quantity")}</th>
            </tr></thead>
            <tbody>{lines.map((line: any, index: number) => (
              <tr key={line.id} className={listRowClass} style={listRowStyle(index, lines.length)}>
                <td className={tdIdClass}>{line.sku}</td>
                <td className={tdClass}>{line.itemName}</td>
                <td className={tdClass}>{codeLabel(line.dispositionRoute)}</td>
                <td className={tdClass}>{warehouseName(line.warehouseId)} / {line.location || copy("No location")}{line.destinationLocation ? ` → ${line.destinationLocation}` : ""}</td>
                <td className={`${tdNumericRightClass} font-semibold`}>{format.amount(line.quantity, line.unit)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Card>

      {posting.postingStatus === "posted" && creditSide[posting.postingType] && <ReturnCredits kind={creditSide[posting.postingType]!} postingId={posting.id} />}
      {posting.postingStatus !== "unposted" && <StockCheck value={data.reconciliation} />}
      <div className="flex flex-wrap gap-2">{(data.smartLinks || []).filter((item: any) => ["inventory-movements", "quarantine-inventory"].includes(item.id)).map((item: any) => <Link key={item.id} className={listButtonClass.outline} to={item.path}>{item.id === "quarantine-inventory" ? copy("Quarantined inventory") : copy("Inventory movements")}</Link>)}</div>
      <ReturnActivity rows={data.evidence?.audit || []} movements={data.evidence?.movements || []} />
      {dialog.element}
    </div>
  );
}

// Whether the stock movements match this document. One line when they do; the
// checks open by themselves when one does not.
function StockCheck({ value }: { value: any }) {
  const { copy, codeLabel, ruleLabel, checkValue } = useReturnsCopy();
  const [open, setOpen] = useState(false);
  if (!value?.lines?.length || !["matched", "mismatch"].includes(value.status)) return null;
  const matched = value.status === "matched";
  const failed = (check: any) => !["matched", "not_applicable"].includes(check.status);
  return (
    <Card className="p-4" data-testid="return-reconciliation">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ReturnStatus value={value.status} />
        <span>{matched ? copy("Stock movements match this return.") : copy("Stock movements do not match this return.")}</span>
        {matched && <button type="button" className="ml-auto text-sm font-medium text-blue-600 hover:underline" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="return-reconciliation-toggle">{open ? copy("Hide details") : copy("Show details")}</button>}
      </div>
      {(open || !matched) && (
        <ul className="mt-3 space-y-1 text-xs">
          {value.lines.flatMap((line: any) => line.checks.filter((check: any) => matched || failed(check)).map((check: any) => (
            <li key={`${line.postingLineId}-${check.rule}`} title={check.rule}><span className="font-semibold">{line.sku}</span> · {ruleLabel(check.rule)} · {codeLabel(check.status)}{failed(check) ? ` · ${copy("Expected {calculated}, recorded {recorded}", { calculated: checkValue(check.calculated), recorded: checkValue(check.recorded) })}` : ""}</li>
          )))}
        </ul>
      )}
    </Card>
  );
}
