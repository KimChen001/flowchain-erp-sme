import { financeUnits as units } from "./operational-finance-policy.mjs";

const text = (value) => String(value ?? "").trim().toLowerCase();

export function derivePayableSettlementStatus({ originalAmount, approvedCreditAmount = 0, outstandingAmount }) {
  const maximum = units(originalAmount) - units(approvedCreditAmount);
  const outstanding = units(outstandingAmount);
  if (outstanding <= 0n) return "settled";
  if (outstanding === maximum) return "approved";
  return "partially_settled";
}

export function deriveReceivableSettlementStatus({ originalAmount, approvedCreditAmount = 0, outstandingAmount }) {
  const maximum = units(originalAmount) - units(approvedCreditAmount);
  const outstanding = units(outstandingAmount);
  if (outstanding <= 0n) return "settled";
  if (outstanding === maximum) return "open";
  return "partially_settled";
}

// Where a payable or a receivable stands, as the lists and pages say it:
// "credited" when approved credit notes took off all of it, so nothing was
// paid; else its stored status. Needs the original and credited amounts.
export function obligationPaymentState(row) {
  if (!row) return null;
  const credited = units(row.approvedCreditAmount ?? 0);
  return text(row.status) === "settled" && credited > 0n && credited === units(row.originalAmount) ? "credited" : row.status;
}
export const OBLIGATION_STATE_SELECT = Object.freeze({ status: true, originalAmount: true, approvedCreditAmount: true });
// The same rule as a filter. `fields` are the model's own column references.
const creditedWhere = (fields) => ({ status: "settled", approvedCreditAmount: { gt: 0, equals: fields.originalAmount } });
export const obligationStateWhere = (status, fields) =>
  status === "credited" ? creditedWhere(fields) : status === "settled" ? { status, NOT: creditedWhere(fields) } : { status };

export function assertAdvanceApplicationEligibility(obligation, type) {
  if (!obligation) throw Object.assign(new Error("The obligation was not found."), { code: "ADVANCE_APPLICATION_OBLIGATION_NOT_FOUND", status: 404 });
  if (units(obligation.outstandingAmount) <= 0n) throw Object.assign(new Error("The obligation has no outstanding balance."), { code: "ADVANCE_APPLICATION_OBLIGATION_SETTLED", status: 409 });
  const status = text(obligation.status);
  const allowedStatuses = type === "payable" ? new Set(["approved", "partially_settled"]) : new Set(["open", "partially_settled"]);
  const disputeStatus = text(obligation.disputeStatus || "none");
  const disputeAllowed = type === "payable" || new Set(["none", "resolved"]).has(disputeStatus);
  if (!allowedStatuses.has(status) || !disputeAllowed) throw Object.assign(new Error(`The ${type} obligation status ${status} is not eligible for advance application.`), { code: "ADVANCE_APPLICATION_OBLIGATION_NOT_ELIGIBLE", status: 409, details: { status, disputeStatus, obligationType: type } });
  return true;
}
