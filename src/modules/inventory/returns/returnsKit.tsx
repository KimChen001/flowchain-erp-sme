import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Link } from "react-router";
import { A, Card } from "../../../components/ui";
import { RetryButton, StatusChip, backLinkClass, statusToneOf } from "../../../components/ui/listLayout";
import { useI18n } from "../../../i18n/I18n";
import { unitLabel } from "../../../i18n/unitLabels";
import { apiJson } from "../../../lib/api-client";
import { createSecureClientMutationId } from "../../../lib/client-id";
import { formatDecimal, formatInstantDay } from "../../business-documents/documentFormat";
import { useReturnsCopy } from "../returnsCopy";

// What the return pages share: how quantities, days and statuses read, the
// loading and error states, and how a command is sent.

export type ReturnKind = "customer_return" | "supplier_return";
export type Capability = { enabled?: boolean; reason?: string };
type Copy = ReturnType<typeof useReturnsCopy>;

// Why goods go back. A reason typed before this list is shown as recorded.
export const RETURN_REASONS = ["damaged", "wrong_item", "quality", "over_delivery", "other"];

export const returnRequestPath = (id: string) => `/app/inventory/returns/requests/${encodeURIComponent(id)}`;
export const returnAuthorizationPath = (id: string) => `/app/inventory/returns/authorizations/${encodeURIComponent(id)}`;
export const returnPostingPath = (id: string) => `/app/inventory/returns/postings/${encodeURIComponent(id)}`;

/** The receipt or shipment a return is based on. */
export function sourceDocumentPath(type: string | null | undefined, id: string | null | undefined) {
  if (!id) return "";
  if (type === "ReceivingDocument") return `/app/procurement/receiving/${encodeURIComponent(id)}`;
  if (type === "ShipmentDocument") return `/app/sales/shipments/${encodeURIComponent(id)}`;
  return "";
}

export const enabled = (capabilities: Record<string, Capability> = {}) => {
  const values = Object.values(capabilities);
  return values.length > 0 && values.every((capability) => capability?.enabled);
};

export const isPositive = (quantity: string | null | undefined) => Number(quantity) > 0;

export function useReturnFormat() {
  const { language, locale, timezone } = useI18n();
  const quantity = (value: string | null | undefined) => formatDecimal(value, locale);
  return {
    quantity,
    /** "4 EA" */
    amount: (value: string | null | undefined, unit?: string | null) => `${quantity(value)}${unit ? ` ${unitLabel(unit, language)}` : ""}`,
    unit: (unit?: string | null) => (unit ? unitLabel(unit, language) : ""),
    day: (instant: string | null | undefined) => formatInstantDay(instant, locale, timezone),
  };
}

export function ReturnStatus({ value, testId }: { value: string; testId?: string }) {
  const { codeLabel } = useReturnsCopy();
  return <StatusChip label={codeLabel(value)} tone={statusToneOf(value)} testId={testId} />;
}

// The error is kept untranslated so the message follows the active language,
// which can arrive after the request failed.
export type Failure = { reason: unknown; fallback: string };

// What the server refused, in words; the code stays in the tooltip.
export function failureLines(copy: Copy, failure: Failure): Array<{ code: string; text: string }> {
  const issues = (failure.reason as { details?: { blockingIssues?: Array<{ code?: string; message?: string }> } } | null)?.details?.blockingIssues;
  if (Array.isArray(issues) && issues.length)
    return issues.map((issue) => ({ code: String(issue.code || ""), text: copy.issueText(issue, failure.fallback) }));
  return [{ code: copy.errorCode(failure.reason), text: copy.errorText(failure.reason, failure.fallback) }];
}

export function FailureNote({ failure }: { failure: Failure | null }) {
  const returnsCopy = useReturnsCopy();
  if (!failure) return null;
  return (
    <div className="space-y-1 rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert" data-testid="returns-error">
      {failureLines(returnsCopy, failure).map((line) => <div key={`${line.code}-${line.text}`} title={line.code || undefined}>{line.text}</div>)}
    </div>
  );
}

export function LoadError({ failure, retry }: { failure: Failure; retry?: () => void }) {
  const returnsCopy = useReturnsCopy();
  const [line] = failureLines(returnsCopy, failure);
  return (
    <Card className="py-14 text-center text-sm" data-testid="returns-error" title={line.code || undefined}>
      <div className="font-semibold" style={{ color: A.label }}>{line.text}</div>
      {retry && <RetryButton onClick={retry} />}
    </Card>
  );
}

export function Loading() {
  const { copy } = useReturnsCopy();
  return <Card className="py-14 text-center text-sm" style={{ color: A.sub }} data-testid="returns-loading">{copy("Loading…")}</Card>;
}

export function ReadOnly({ capabilities }: { capabilities?: Record<string, Capability> }) {
  const { copy } = useReturnsCopy();
  return capabilities && !enabled(capabilities)
    ? <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800" data-testid="returns-readonly">{copy("Read-only. Returns are turned off for this workspace.")}</div>
    : null;
}

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className={backLinkClass}><ArrowLeft size={13} />{children}</Link>;
}

/** A page's record, read again after each action. */
export function useRecord(url: string) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => setData(null), [url]);
  useEffect(() => {
    let alive = true;
    setError(null);
    apiJson<any>(url)
      .then((value) => { if (alive) setData(value); })
      .catch((reason) => { if (alive) setError({ reason, fallback: "Could not load this return" }); });
    return () => { alive = false; };
  }, [url, revision]);
  return { data, error, refresh: () => setRevision((value) => value + 1) };
}

/** The request of a command: apiJson(url, returnCommand("POST", body)). */
export const returnCommand = (method: "POST" | "PATCH", body: Record<string, unknown>, key?: string): RequestInit => ({
  method,
  body: JSON.stringify({ ...body, idempotencyKey: key || createSecureClientMutationId("return") }),
});

// A drafted execution is checked and posted in two server steps. This takes
// it as far as the signed-in user may go and returns where it stands; the
// versions are read again before each step.
export async function postReturnExecution(postingId: string) {
  const url = `/api/returns/postings/${encodeURIComponent(postingId)}`;
  const read = () => apiJson<any>(`${url}/workbench`);
  let current = await read();
  for (const step of ["ready", "post"]) {
    if (!current.availableActions?.[step]) continue;
    await apiJson(`${url}/${step}`, returnCommand("POST", {
      expectedPostingVersion: current.posting.version,
      expectedAuthorizationVersion: current.returnAuthorization.version,
      expectedRequestVersion: current.returnRequest.version,
    }));
    current = await read();
  }
  return current;
}
