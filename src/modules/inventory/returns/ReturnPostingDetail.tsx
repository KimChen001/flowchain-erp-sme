import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Card, FoldCard, FoldList, useConfirm } from "../../../components/ui";
import { OverviewFieldGrid } from "../../../components/document/DocumentShell";
import { useDetailCrumb } from "../../../components/navigation/detailCrumb";
import { listButtonClass, rowMenuItemClass } from "../../../components/ui/listLayout";
import { apiJson } from "../../../lib/api-client";
import { ReturnCredits, creditSide } from "../../finance/CreditScreens";
import { useWarehouseNames } from "../../../lib/useWarehouseNames";
import { useReturnsCopy } from "../returnsCopy";
import ReturnActivity from "./ReturnActivity";
import { BackLink, FailureNote, LoadError, Loading, ReadOnly, ReturnHeader, ReturnLines, postReturnExecution, returnAuthorizationPath, returnCommand, returnRequestPath, useRecord, useReturnFormat, type Failure } from "./returnsKit";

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
      <ReturnHeader number={number} status={status} statusTestId="posting-status" about={codeLabel(posting.postingType)}
        buttons={(actions.ready || actions.post) && <button type="button" className={listButtonClass.primary} disabled={busy} onClick={() => void post()} data-testid="post-return">{copy("Post")}</button>}
        menu={(actions.cancel || actions.reverse) && <>
          {actions.cancel && <button type="button" className={`${rowMenuItemClass} text-red-700`} disabled={busy} onClick={() => void cancel()} data-testid="cancel-return-posting">{copy("Cancel")}</button>}
          {actions.reverse && <button type="button" className={`${rowMenuItemClass} text-red-700`} disabled={busy} onClick={() => void reverse()} data-testid="reverse-return">{copy("Reverse")}</button>}
        </>}>
        <OverviewFieldGrid className="mt-5" fields={[
          { label: copy("Return"), value: <Link className={link} to={returnRequestPath(data.returnRequest.id)}>{data.returnRequest.requestNumber}</Link> },
          { label: copy("Approval"), value: <Link className={link} to={returnAuthorizationPath(data.returnAuthorization.id)}>{data.returnAuthorization.authorizationNumber}</Link> },
          { label: copy("Posted on"), value: posting.postedAt ? format.day(posting.postedAt) : "—" },
          ...(posting.reversedAt ? [{ label: copy("Reversed on"), value: format.day(posting.reversedAt) }] : []),
          ...(reason ? [{ label: copy("Reason"), value: reason }] : []),
        ]} />
        {failure && <div className="mt-4"><FailureNote failure={failure} /></div>}
      </ReturnHeader>

      <Card className="overflow-hidden">
        <ReturnLines
          columns={[{ label: copy("Goods go") }, { label: copy("Warehouse / location") }, { label: copy("Quantity"), numeric: true, strong: true }]}
          rows={lines.map((line: any) => ({
            id: line.id, sku: line.sku, itemName: line.itemName,
            cells: [codeLabel(line.dispositionRoute), `${warehouseName(line.warehouseId)} / ${line.location || copy("No location")}${line.destinationLocation ? ` → ${line.destinationLocation}` : ""}`, format.amount(line.quantity, line.unit)],
          }))}
        />
      </Card>

      <FoldList>
        {posting.postingStatus === "posted" && creditSide[posting.postingType] && <ReturnCredits kind={creditSide[posting.postingType]!} postingId={posting.id} />}
        {posting.postingStatus !== "unposted" && <StockCheck value={data.reconciliation} links={(data.smartLinks || []).filter((item: any) => ["inventory-movements", "quarantine-inventory"].includes(item.id))} />}
        <ReturnActivity rows={data.evidence?.audit || []} movements={data.evidence?.movements || []} />
      </FoldList>
      {dialog.element}
    </div>
  );
}

// Whether the stock movements match this document. One line when they do; the
// checks open by themselves when one does not.
function StockCheck({ value, links }: { value: any; links: Array<{ id: string; path: string }> }) {
  const { copy, codeLabel, ruleLabel, checkValue } = useReturnsCopy();
  const [chosen, setChosen] = useState<boolean | null>(null);
  if (!value?.lines?.length || !["matched", "mismatch"].includes(value.status)) return null;
  const matched = value.status === "matched";
  const open = chosen ?? !matched;
  const failed = (check: any) => !["matched", "not_applicable"].includes(check.status);
  return (
    <FoldCard title={copy("Stock check")} open={open} onToggle={() => setChosen(!open)} data-testid="return-reconciliation" toggleTestId="return-reconciliation-toggle"
      line={matched ? copy("Stock movements match this return.") : <span className="text-red-700">{copy("Stock movements do not match this return.")}</span>}>
      <ul className="space-y-1 text-xs">
        {value.lines.flatMap((line: any) => line.checks.filter((check: any) => matched || failed(check)).map((check: any) => (
          <li key={`${line.postingLineId}-${check.rule}`} title={check.rule}><span className="font-semibold">{line.sku}</span> · {ruleLabel(check.rule)} · {codeLabel(check.status)}{failed(check) ? ` · ${copy("Expected {calculated}, recorded {recorded}", { calculated: checkValue(check.calculated), recorded: checkValue(check.recorded) })}` : ""}</li>
        )))}
      </ul>
      {links.length > 0 && <nav className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium">{links.map((item) => <Link key={item.id} className="text-blue-600 hover:underline max-sm:min-h-9" to={item.path}>{item.id === "quarantine-inventory" ? copy("Quarantined inventory") : copy("Inventory movements")}</Link>)}</nav>}
    </FoldCard>
  );
}
