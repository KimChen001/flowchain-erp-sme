import { can } from "../auth/authorization-service.mjs";
import { OperationalFinanceError } from "./operational-finance-command-service.mjs";
import { CREDIT_SIDES as SIDES } from "./credit-sides.mjs";
import { invoiceCreditLines, standingObligation } from "./invoice-credit-plan.mjs";
import { financeFixed, financeTimes, financeUnits } from "./operational-finance-policy.mjs";
import { resolveProvisionedActor } from "./pilot-identity.mjs";
import { RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES } from "./procurement-status-authority.mjs";
import { SHIPMENT_HOLDING_CUSTOMER_INVOICE_STATUSES } from "./outbound-transaction-policy.mjs";
import { CREDIT_HOLDING_STATUSES, creditedQuantities, lineCreditRest } from "./return-credit-rules.mjs";
import { openReturns } from "./return-open-lines.mjs";
import { lessReleasedGoods, returnedSourceQuantities } from "./return-quantity-ledger.mjs";

// What the credit note pages read (order changes and reverse flows design
// 4.3 and 4.4). A credit note starts from a posted return, whose goods are its
// lines at the price they were invoiced at, or from the invoice itself, for a
// stated reason.
const text = (value) => String(value ?? "").trim();
const units = (value) => financeUnits(value ?? 0);
const least = (left, right) => (left < right ? left : right);
const iso = (value) => (value ? new Date(value).toISOString() : null);
const fail = (code, message, status) => {
  throw new OperationalFinanceError(code, message, status);
};

export function createCreditDocumentReadService({ prisma, capabilities = {} } = {}) {
  if (!prisma) throw new Error("prisma is required");
  const enabled = (kind) => Boolean(capabilities[kind === "supplier" ? "supplier-credit-memo" : "customer-credit-note"]?.enabled);

  async function reader(context, kind) {
    const actor = await resolveProvisionedActor(prisma, context?.identity || context);
    const allowed = (permission) => can({ actor, permission, tenantId: actor.tenantId });
    if (!allowed(SIDES[kind].read)) fail("PERMISSION_DENIED", "Your role cannot view this finance record.", 403);
    const amounts = allowed("finance.amounts.read");
    return {
      actor,
      allowed,
      money: (value) => (amounts && value !== null && value !== undefined ? financeFixed(financeUnits(value)) : null),
      partner: (value) => (allowed("finance.partner_snapshot.read") ? text(value) || null : null),
      amounts,
    };
  }

  // The payable or receivable of an invoice, when it still stands. Its
  // approval may have been reversed (RV4): then nothing is owed on it yet.
  const owedOn = (row, who) =>
    standingObligation(row) ? { status: row.status, outstandingAmount: who.money(row.outstandingAmount) } : null;

  // How much more is billed than the goods kept, per received or shipped
  // line: billed less credited, less (received less returned). Billing already
  // leaves out goods that went back before it (return-quantity-ledger.mjs), so
  // only this much is still to be credited; crediting more would take the same
  // goods off twice. Supplier invoices are matched per order line over all its
  // receipts, so there the lines of one order line share one figure.
  async function billedBeyondKept(kind, tenantId, sources) {
    const side = SIDES[kind];
    const supplier = kind === "supplier";
    const group = new Map();
    const over = new Map();
    const add = (key, value) => over.set(key, (over.get(key) || 0n) + value);
    // Goods credited with the invoice they were on are no longer billed there.
    const stillBilled = (lines) => lessReleasedGoods({ prisma, tenantId, sourceDocumentType: side.sourceDocumentType, lines, statuses: CREDIT_HOLDING_STATUSES });
    if (supplier) {
      const named = await prisma.receivingLine.findMany({ where: { id: { in: sources }, receivingDocument: { tenantId } }, select: { purchaseOrderLineId: true } });
      const received = await prisma.receivingLine.findMany({
        where: { purchaseOrderLineId: { in: named.map((line) => line.purchaseOrderLineId).filter(Boolean) }, receivingDocument: { tenantId, postingStatus: "posted", reversedAt: null } },
        select: { id: true, purchaseOrderLineId: true, acceptedQty: true },
      });
      for (const line of received) {
        group.set(line.id, line.purchaseOrderLineId);
        add(line.purchaseOrderLineId, -units(line.acceptedQty));
      }
      const billed = await stillBilled(await prisma.supplierInvoiceLine.findMany({
        where: { purchaseOrderLineId: { in: [...new Set(group.values())] }, supplierInvoice: { tenantId, status: { in: [...RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES] } } },
        select: { id: true, purchaseOrderLineId: true, quantity: true, supplierInvoice: { select: { payableObligation: { select: { status: true, metadata: true } } } } },
      }));
      for (const line of billed) {
        add(line.purchaseOrderLineId, units(line.quantity));
        // Accepted at the received quantity: the rest was never to be paid.
        const payable = line.supplierInvoice.payableObligation;
        const left = payable?.status !== "cancelled" && payable?.metadata?.receivedQuantityBasis?.lines?.find((row) => row.supplierInvoiceLineId === line.id);
        if (left) add(line.purchaseOrderLineId, -units(left.notReceivedQuantity));
      }
    } else {
      const shipped = await prisma.shipmentLine.findMany({ where: { id: { in: sources }, shipment: { tenantId } }, select: { id: true, postedQuantity: true } });
      for (const line of shipped) {
        group.set(line.id, line.id);
        add(line.id, -units(line.postedQuantity));
      }
      const billed = await stillBilled(await prisma.customerInvoiceLine.findMany({
        where: { shipmentLineId: { in: sources }, customerInvoice: { tenantId, status: { in: [...SHIPMENT_HOLDING_CUSTOMER_INVOICE_STATUSES] } } },
        select: { id: true, shipmentLineId: true, quantity: true },
      }));
      for (const line of billed) add(line.shipmentLineId, units(line.quantity));
    }
    const lineIds = [...group.keys()];
    const { bySourceLine } = await returnedSourceQuantities({ prisma, tenantId, sourceDocumentType: side.sourceDocumentType, sourceLineIds: lineIds });
    for (const [id, quantity] of bySourceLine) add(group.get(id), quantity);
    const credited = await prisma[side.creditLineModel].findMany({
      where: { [side.creditRelation]: { tenantId, status: { in: [...CREDIT_HOLDING_STATUSES] } }, returnPostingLine: { returnAuthorizationLine: { returnRequestLine: { sourceDocumentLineId: { in: lineIds } } } } },
      select: { quantity: true, returnPostingLine: { select: { returnAuthorizationLine: { select: { returnRequestLine: { select: { sourceDocumentLineId: true } } } } } } },
    });
    for (const row of credited) add(group.get(row.returnPostingLine.returnAuthorizationLine.returnRequestLine.sourceDocumentLineId), -units(row.quantity));
    return { group, over };
  }

  const creditSummary = (row, side, who) => ({
    id: row.id,
    number: row[side.number],
    status: row.status,
    currency: row.currency,
    totalAmount: who.money(row.totalAmount),
    invoiceId: row[side.invoiceId],
    invoiceNumber: row[side.invoice]?.invoiceNumber || null,
  });

  // What a posted return can still be credited for: the invoices its goods
  // are on, each with the returned lines and how much of each is left.
  // `issue` says why nothing can be credited; `credits` lists those there are.
  async function creditEntry(returnPostingId, context) {
    const identity = await resolveProvisionedActor(prisma, context?.identity || context);
    const posting = await prisma.returnPostingDocument.findFirst({
      where: { id: text(returnPostingId), tenantId: identity.tenantId },
      include: {
        lines: { include: { returnAuthorizationLine: { include: { returnRequestLine: { select: { sourceDocumentLineId: true } } } } }, orderBy: { id: "asc" } },
        returnAuthorization: { select: { returnRequest: { select: { id: true, requestNumber: true, resolution: true, partnerNameSnapshot: true } } } },
      },
    });
    const kind = Object.keys(SIDES).find((key) => SIDES[key].postingType === posting?.postingType);
    if (!kind) fail("RETURN_POSTING_NOT_FOUND", "This return was not found.", 404);
    const side = SIDES[kind];
    const who = await reader(context, kind);
    const { tenantId } = who.actor;
    const request = posting.returnAuthorization.returnRequest;
    const credits = await prisma[side.creditModel].findMany({
      where: { tenantId, returnPostingId: posting.id },
      include: { [side.invoice]: { select: { invoiceNumber: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const base = {
      kind,
      posting: { id: posting.id, number: posting.postingNumber, postedAt: iso(posting.postedAt) },
      returnRequest: { id: request.id, number: request.requestNumber },
      partnerName: who.partner(request.partnerNameSnapshot),
      canCreate: enabled(kind) && who.allowed(side.create),
      amountsVisible: who.amounts,
      credits: credits.map((row) => creditSummary(row, side, who)),
      invoices: [],
      waitingInvoices: [],
      issue: null,
    };
    if (posting.postingStatus !== "posted" || posting.reversedAt) return { ...base, issue: posting.reversedAt ? "return_reversed" : "return_not_posted" };
    // Replacement goods settle the return, not a credit as well (L3-23).
    if (kind === "supplier" && request.resolution === "replacement") return { ...base, issue: "replacement" };

    const sourceOf = (line) => line.returnAuthorizationLine.returnRequestLine.sourceDocumentLineId;
    const sources = [...new Set(posting.lines.map(sourceOf).filter(Boolean))];
    const invoices = sources.length
      ? await prisma[side.invoiceModel].findMany({
          where: { tenantId, status: { in: [...side.invoiceStatuses] }, lines: { some: { [side.sourceLine]: { in: sources } } } },
          include: { lines: { where: { [side.sourceLine]: { in: sources } } }, [side.obligation]: { select: { status: true, outstandingAmount: true } } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
      : [];
    if (!invoices.length) {
      // On an invoice that only waits for its approval: the page names it.
      const waiting = sources.length && side.waitingInvoiceStatuses.length
        ? await prisma[side.invoiceModel].findMany({
            where: { tenantId, status: { in: [...side.waitingInvoiceStatuses] }, lines: { some: { [side.sourceLine]: { in: sources } } } },
            select: { id: true, invoiceNumber: true },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          })
        : [];
      return { ...base, issue: "not_invoiced", waitingInvoices: waiting.map((row) => ({ id: row.id, number: row.invoiceNumber || row.id })) };
    }
    const prior = await prisma[side.creditLineModel].findMany({
      where: {
        [side.creditRelation]: { tenantId, status: { in: [...CREDIT_HOLDING_STATUSES] } },
        OR: [
          { [side.invoiceLineId]: { in: invoices.flatMap((row) => row.lines.map((line) => line.id)) } },
          { returnPostingLineId: { in: posting.lines.map((line) => line.id) } },
        ],
      },
      select: { [side.invoiceLineId]: true, returnPostingLineId: true, quantity: true, lineAmount: true, enteredTaxAmount: true },
    });
    const credited = creditedQuantities(prior, side.invoiceLineId, units);
    const billed = await billedBeyondKept(kind, tenantId, sources);
    // Returned and invoiced, but the invoices already leave the goods out.
    let leftOut = false;
    const options = invoices
      .map((invoice) => {
        // One credit note takes from the same rest on each of its lines.
        const over = new Map(billed.over);
        const taken = { returned: new Map(credited.byReturnLine), invoiced: new Map(credited.byInvoiceLine) };
        const take = (map, key, quantity) => map.set(key, (map.get(key) || 0n) + quantity);
        return {
          id: invoice.id,
          number: invoice.invoiceNumber || invoice.id,
          status: invoice.status,
          currency: invoice.currency,
          owed: owedOn(invoice[side.obligation], who),
          lines: posting.lines.flatMap((line) =>
            invoice.lines
              .filter((row) => row[side.sourceLine] === sourceOf(line) && row.itemId === line.itemId && row.sku === line.sku)
              .map((row) => {
                const returnedLeft = units(line.quantity) - (taken.returned.get(line.id) || 0n);
                const invoicedLeft = units(row.quantity) - (taken.invoiced.get(row.id) || 0n);
                const key = billed.group.get(sourceOf(line));
                const open = least(returnedLeft, invoicedLeft);
                const left = least(open, over.get(key) || 0n);
                const quantity = left > 0n ? left : 0n;
                if (open > quantity) leftOut = true;
                take(taken.returned, line.id, quantity);
                take(taken.invoiced, row.id, quantity);
                take(over, key, -quantity);
                // At the invoiced price, or less after a credit that lowered it.
                const rest = lineCreditRest(row, prior.filter((credit) => credit[side.invoiceLineId] === row.id), units);
                return {
                  invoiceLineId: row.id,
                  returnPostingLineId: line.id,
                  sku: line.sku,
                  itemName: line.itemName,
                  unit: line.unit,
                  returnedQuantity: financeFixed(units(line.quantity)),
                  invoicedQuantity: financeFixed(units(row.quantity)),
                  creditableQuantity: financeFixed(quantity),
                  unitPrice: who.money(financeFixed(rest.unitPrice)),
                  enteredTaxAmount: who.amounts ? financeFixed(rest.taxFor(quantity, financeTimes(quantity, rest.unitPrice))) : null,
                };
              }),
          ),
        };
      })
      .filter((invoice) => invoice.lines.some((line) => units(line.creditableQuantity) > 0n));
    return { ...base, invoices: options, issue: options.length ? null : leftOut ? "left_out" : "fully_credited" };
  }

  // What can still be credited on an invoice: its lines, with what is left on
  // each for a credit without a return, the posted returns of its goods that
  // have something to credit, and the returns whose goods have not moved yet:
  // those are credited from the return, later. `issue` says why there is
  // nothing to credit without a return.
  async function invoiceCreditEntry(kind, invoiceId, context) {
    const side = SIDES[kind];
    const who = await reader(context, kind);
    const { tenantId } = who.actor;
    const invoice = await prisma[side.invoiceModel].findFirst({
      where: { id: text(invoiceId), tenantId },
      include: { lines: { orderBy: { lineNumber: "asc" } }, [side.obligation]: { select: { status: true, outstandingAmount: true, metadata: true } } },
    });
    if (!invoice) fail(`${kind === "supplier" ? "SUPPLIER" : "CUSTOMER"}_INVOICE_NOT_FOUND`, "This invoice was not found.", 404);
    const canCreate = enabled(kind) && who.allowed(side.create);
    const sources = invoice.lines.map((line) => line[side.sourceLine]).filter(Boolean);
    const postings = canCreate && sources.length
      ? await prisma.returnPostingDocument.findMany({
          where: {
            tenantId, postingType: side.postingType, postingStatus: "posted", reversedAt: null,
            lines: { some: { returnAuthorizationLine: { returnRequestLine: { sourceDocumentLineId: { in: sources } } } } },
          },
          select: { id: true },
          orderBy: [{ postedAt: "asc" }, { id: "asc" }],
        })
      : [];
    const returns = [];
    for (const posting of postings) {
      const entry = await creditEntry(posting.id, context);
      const lines = entry.invoices.find((row) => row.id === invoice.id)?.lines.filter((line) => units(line.creditableQuantity) > 0n) || [];
      if (lines.length)
        returns.push({ returnPostingId: posting.id, returnNumber: entry.returnRequest.number, postedAt: entry.posting.postedAt, lines: lines.map(({ sku, itemName, unit, creditableQuantity }) => ({ sku, itemName, unit, creditableQuantity })) });
    }
    const waiting = canCreate ? await openReturns({ prisma, tenantId, sourceDocumentType: side.sourceDocumentType, sourceLineIds: sources }) : [];
    const open = await invoiceCreditLines({ prisma, tenantId, kind, invoice });
    const obligation = standingObligation(invoice[side.obligation]);
    const issue = !obligation
      ? "not_open"
      : open.every(({ rest }) => rest.quantity + rest.amount + rest.tax === 0n)
        ? "fully_credited"
        : units(obligation.outstandingAmount) <= 0n
          ? "nothing_owed"
          : null;
    return {
      kind,
      invoiceId: invoice.id,
      invoice: { id: invoice.id, number: invoice.invoiceNumber || invoice.id, status: invoice.status, currency: invoice.currency, owed: owedOn(obligation, who) },
      partnerName: who.partner(invoice[side.invoicePartner]),
      canCreate,
      issue,
      lines: open.map(({ line, rest, leftOut }) => ({
        invoiceLineId: line.id,
        sku: line.sku,
        itemName: line.itemName,
        unit: line.unit,
        invoicedQuantity: financeFixed(units(line.quantity)),
        invoicedAmount: who.money(line.lineAmount ?? line.amount),
        unitPrice: who.money(financeFixed(rest.unitPrice)),
        creditableQuantity: financeFixed(rest.quantity),
        creditableAmount: who.money(financeFixed(rest.amount)),
        creditableTax: who.money(financeFixed(rest.tax)),
        // Invoiced, not received, and never part of what is owed.
        leftOutQuantity: financeFixed(leftOut.quantity),
      })),
      returns,
      openReturns: waiting,
    };
  }

  async function creditDetail(kind, id, context) {
    const side = SIDES[kind];
    const who = await reader(context, kind);
    const row = await prisma[side.creditModel].findFirst({
      where: { id: text(id), tenantId: who.actor.tenantId },
      include: {
        [side.invoice]: { select: { id: true, invoiceNumber: true, status: true, [side.obligation]: { select: { status: true, outstandingAmount: true } } } },
        returnPosting: { select: { id: true, postingNumber: true, returnAuthorization: { select: { returnRequest: { select: { id: true, requestNumber: true } } } } } },
        lines: { include: { [side.invoiceLine]: { select: { sku: true, itemName: true, unit: true } } }, orderBy: { id: "asc" } },
      },
    });
    if (!row) fail("CREDIT_NOTE_NOT_FOUND", "This credit note was not found.", 404);
    const invoice = row[side.invoice];
    const request = row.returnPosting?.returnAuthorization.returnRequest;
    const draft = row.status === "draft" && enabled(kind);
    return {
      ...creditSummary(row, side, who),
      kind,
      version: row.version,
      partnerName: who.partner(row[side.partner]),
      subtotalAmount: who.money(row.subtotalAmount),
      enteredTaxAmount: who.money(row.enteredTaxAmount),
      invoice: { id: invoice.id, number: invoice.invoiceNumber || invoice.id, status: invoice.status, owed: owedOn(invoice[side.obligation], who) },
      // The return it is based on, or the reason it was given for.
      returnRequest: request ? { id: request.id, number: request.requestNumber } : null,
      reasonCode: row.reasonCode || null,
      reasonNote: row.reasonNote || null,
      createdAt: iso(row.createdAt),
      approvedAt: iso(row.approvedAt),
      cancelledAt: iso(row.cancelledAt),
      cancellationReason: row.cancellationReason || null,
      lines: row.lines.map((line) => ({
        id: line.id,
        sku: line[side.invoiceLine].sku,
        itemName: line[side.invoiceLine].itemName,
        unit: line[side.invoiceLine].unit,
        quantity: financeFixed(units(line.quantity)),
        unitPrice: who.money(line.unitPrice),
        enteredTaxAmount: who.money(line.enteredTaxAmount),
        totalAmount: who.money(line.totalAmount),
      })),
      availableActions: [
        ...(draft && who.allowed(side.approve) ? ["approve"] : []),
        ...(draft && who.allowed(side.create) ? ["cancel"] : []),
      ],
    };
  }

  return { creditEntry, invoiceCreditEntry, creditDetail };
}
