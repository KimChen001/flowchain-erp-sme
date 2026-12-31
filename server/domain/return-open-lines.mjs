import { outboundDecimalString as fixed, outboundDecimalUnits as units } from "./outbound-transaction-policy.mjs";
import { returnedSourceQuantities } from "./return-quantity-ledger.mjs";

// Returns on their way: asked for and not refused, whose goods have not all
// moved. An invoice of the same goods names them, so the goods are not
// credited there and once more from the return.
const OPEN = ["submitted", "authorized", "partially_executed"];
const RELEASE_ROUTE = "release_quarantine_to_available";
const text = (value) => String(value ?? "").trim();

// Per return, its lines on these source lines with what is still to move:
// asked for, less what moved and what an approval closed. Replacement goods
// settle a return without a credit, so those are left out.
export async function openReturns({ prisma, tenantId, sourceDocumentType, sourceLineIds }) {
  const ids = [...new Set(sourceLineIds.map(text).filter(Boolean))];
  if (!ids.length) return [];
  const rows = await prisma.returnRequestLine.findMany({
    where: {
      sourceDocumentType,
      sourceDocumentLineId: { in: ids },
      returnRequest: { tenantId, workflowStatus: { in: OPEN }, resolution: { not: "replacement" } },
    },
    select: {
      id: true, sku: true, itemName: true, unit: true, requestedQuantity: true,
      returnRequest: { select: { id: true, requestNumber: true, workflowStatus: true } },
      authorizationLines: { select: { closedQuantity: true, dispositionRoute: true } },
    },
    orderBy: [{ returnRequest: { requestNumber: "asc" } }, { id: "asc" }],
  });
  if (!rows.length) return [];
  const { byRequestLine } = await returnedSourceQuantities({ prisma, tenantId, sourceDocumentType, sourceLineIds: ids });
  const byRequest = new Map();
  for (const row of rows) {
    const closed = row.authorizationLines.filter((line) => line.dispositionRoute !== RELEASE_ROUTE).reduce((sum, line) => sum + units(line.closedQuantity || 0), 0n);
    const left = units(row.requestedQuantity) - (byRequestLine.get(row.id) || 0n) - closed;
    if (left <= 0n) continue;
    const { id, requestNumber, workflowStatus } = row.returnRequest;
    if (!byRequest.has(id)) byRequest.set(id, { returnRequestId: id, returnNumber: requestNumber, status: workflowStatus, lines: [] });
    byRequest.get(id).lines.push({ sku: row.sku, itemName: row.itemName, unit: row.unit, quantity: fixed(left) });
  }
  return [...byRequest.values()];
}
