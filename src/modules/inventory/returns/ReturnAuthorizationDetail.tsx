import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { Card, FoldList, useConfirm } from "../../../components/ui";
import { OverviewFieldGrid } from "../../../components/document/DocumentShell";
import { useDetailCrumb } from "../../../components/navigation/detailCrumb";
import { rowMenuItemClass } from "../../../components/ui/listLayout";
import { apiJson } from "../../../lib/api-client";
import { useReturnsCopy } from "../returnsCopy";
import ReturnActivity from "./ReturnActivity";
import ReturnExecution from "./ReturnExecution";
import { BackLink, FailureNote, LoadError, Loading, ReadOnly, ReturnHeader, ReturnLines, isPositive, returnNoteClass, returnPostingPath, returnRequestPath, returnCommand, useRecord, useReturnFormat, type Failure } from "./returnsKit";

// An approval on its own page: what it covers, what was already moved, and
// ending it (cancel, expire, or close what will not be returned).

type CloseAction = "cancel" | "expire" | "closeRemainder";

export default function ReturnAuthorizationDetail({ id }: { id: string }) {
  const { copy, codeLabel } = useReturnsCopy();
  const format = useReturnFormat();
  const navigate = useNavigate();
  const dialog = useConfirm();
  const { data, error, refresh } = useRecord(`/api/returns/authorizations/${encodeURIComponent(id)}/workbench`);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  useDetailCrumb(data?.authorization?.authorizationNumber);
  if (error) return <LoadError failure={error} retry={refresh} />;
  if (!data) return <Loading />;

  const { authorization, request, availableActions: actions } = data;
  const requestLines = Object.fromEntries(data.requestLines.map((line: any) => [line.id, line]));
  const openPosting = (authorization.postings || []).find((posting: any) => posting.postingStatus === "unposted" && posting.workflowStatus !== "cancelled");

  const close = async (action: CloseAction) => {
    const texts = {
      cancel: { title: copy("Cancel this approval?"), label: copy("Cancel approval"), path: "cancel", done: "Approval {number} cancelled" },
      expire: { title: copy("Close this expired approval?"), label: copy("Close approval"), path: "expire", done: "Approval {number} closed" },
      closeRemainder: { title: copy("Close what was not returned?"), label: copy("Close the rest"), path: "close-remainder", done: "The rest of {number} is closed" },
    }[action];
    let reason = "";
    if (action === "expire") {
      if (!(await dialog.confirm({ title: texts.title, confirmLabel: texts.label, testId: "close-return-authorization" }))) return;
    } else {
      const given = await dialog.prompt({
        title: texts.title,
        description: action === "closeRemainder" ? (
          <ul>{authorization.lines.filter((line: any) => isPositive(line.remainingQuantity)).map((line: any) => <li key={line.id}>{copy("{sku}: {quantity} will not be returned", { sku: requestLines[line.returnRequestLineId]?.sku, quantity: format.amount(line.remainingQuantity, requestLines[line.returnRequestLineId]?.unit) })}</li>)}</ul>
        ) : undefined,
        field: { label: copy("Reason") }, confirmLabel: texts.label, tone: "danger", testId: "close-return-authorization",
      });
      if (!given) return;
      reason = given;
    }
    setBusy(true);
    setFailure(null);
    try {
      await apiJson(`/api/returns/authorizations/${encodeURIComponent(id)}/${texts.path}`, returnCommand("POST", { expectedAuthorizationVersion: authorization.version, expectedRequestVersion: request.version, ...(reason ? { reason } : {}) }));
      toast.success(copy(texts.done, { number: authorization.authorizationNumber }));
      refresh();
    } catch (cause) {
      setFailure({ reason: cause, fallback: "The action could not be completed" });
    } finally {
      setBusy(false);
    }
  };

  const reason = authorization.rejectionReason || authorization.cancellationReason || authorization.remainderReason;
  return (
    <div className="space-y-4" data-testid="return-authorization-workbench">
      <BackLink to={returnRequestPath(request.id)}>{copy("Back to {number}", { number: request.requestNumber })}</BackLink>
      <ReadOnly capabilities={data.capabilities} />
      <ReturnHeader number={authorization.authorizationNumber} status={authorization.workflowStatus} statusTestId="authorization-status"
        about={`${codeLabel(request.returnType)} · ${request.partnerNameSnapshot || "—"}`}
        menu={(actions.closeRemainder || actions.expire || actions.cancel) && <>
          {actions.closeRemainder && <button type="button" className={rowMenuItemClass} disabled={busy} onClick={() => void close("closeRemainder")} data-testid="close-return-remainder">{copy("Close the rest")}</button>}
          {actions.expire && <button type="button" className={rowMenuItemClass} disabled={busy} onClick={() => void close("expire")} data-testid="expire-return-authorization">{copy("Close approval")}</button>}
          {actions.cancel && <button type="button" className={`${rowMenuItemClass} text-red-700`} disabled={busy} onClick={() => void close("cancel")} data-testid="cancel-return-authorization">{copy("Cancel approval")}</button>}
        </>}>
        {openPosting && (
          <p className={`mt-2 ${returnNoteClass}`} data-testid="return-authorization-open-postings">
            {copy("Not posted yet:")} <Link className="font-semibold text-blue-600 hover:underline" to={returnPostingPath(openPosting.id)}>{openPosting.postingNumber}</Link>
          </p>
        )}
        <OverviewFieldGrid className="mt-5" fields={[
          { label: copy("Return"), value: <Link className="font-semibold text-blue-600 hover:underline" to={returnRequestPath(request.id)}>{request.requestNumber}</Link> },
          { label: copy("Approved on"), value: authorization.authorizedAt ? format.day(authorization.authorizedAt) : "—" },
          ...(authorization.expiresAt ? [{ label: copy("Valid until"), value: format.day(authorization.expiresAt) }] : []),
          ...(reason ? [{ label: copy("Reason"), value: reason }] : []),
        ]} />
        {failure && <div className="mt-4"><FailureNote failure={failure} /></div>}
      </ReturnHeader>

      <Card className="overflow-hidden">
        <ReturnLines
          columns={[{ label: copy("Goods go") }, { label: copy("Approved"), numeric: true }, { label: copy("Done"), numeric: true }, { label: copy("Left"), numeric: true }]}
          rows={authorization.lines.map((line: any) => {
            const requestLine: any = requestLines[line.returnRequestLineId] || {};
            return {
              id: line.id, sku: requestLine.sku, itemName: requestLine.itemName,
              cells: [codeLabel(line.dispositionRoute), format.amount(line.authorizedQuantity, requestLine.unit), format.quantity(line.postedQuantity), format.quantity(line.remainingQuantity)],
            };
          })}
        />
      </Card>

      {actions.execute && <ReturnExecution key={authorization.version} authorizationId={id} onDone={(postingId) => navigate(returnPostingPath(postingId))} />}
      <FoldList><ReturnActivity rows={data.evidence} /></FoldList>
      {dialog.element}
    </div>
  );
}
