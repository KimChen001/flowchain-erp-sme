import {
  financeFixed as fixed,
  financeUnits as units,
} from "./operational-finance-policy.mjs";
import { SHIPMENT_HOLDING_CUSTOMER_INVOICE_STATUSES } from "./outbound-transaction-policy.mjs";
import {
  CREDIT_HOLDING_STATUSES,
  creditedQuantities,
  lineCreditRest,
} from "./return-credit-rules.mjs";
import { lessReleasedGoods, uncreditedReturnedQuantities } from "./return-quantity-ledger.mjs";

// A customer credit note may name an invoice that was approved, issued or is
// disputed: one approved before it is issued is taken off the receivable when
// the invoice is issued.
export const CREDITABLE_CUSTOMER_INVOICE_STATUSES = Object.freeze(["approved", "issued", "disputed"]);

const SCALE = 10_000n;
const ZERO = 0n;
const text = (value) => String(value ?? "").trim();
const issue = (code, message, status = 422, details) => ({
  code,
  message,
  status,
  ...(details ? { details } : {}),
});
const multiply = (left, right) => {
  const product = BigInt(left) * BigInt(right);
  const negative = product < ZERO;
  const absolute = negative ? -product : product;
  const rounded = (absolute + SCALE / 2n) / SCALE;
  return negative ? -rounded : rounded;
};
const decimal = (value, issues, label, positive = false) => {
  try {
    const parsed = units(value);
    if ((positive && parsed <= ZERO) || (!positive && parsed < ZERO))
      issues.push(
        issue(
          "FINANCE_DECIMAL_INVALID",
          `${label} must be ${positive ? "positive" : "non-negative"}.`,
        ),
      );
    return parsed;
  } catch {
    issues.push(
      issue(
        "FINANCE_DECIMAL_INVALID",
        `${label} must be a fixed four-decimal number.`,
      ),
    );
    return null;
  }
};
const plan = (operation, blockingIssues, extra = {}) => ({
  operation,
  allowed: blockingIssues.length === 0,
  blockingIssues,
  warnings: [],
  paymentExecution: false,
  refundExecution: false,
  ledgerMutation: false,
  fxConverted: false,
  ...extra,
});

export async function buildCustomerInvoicePlan({
  prisma,
  tenantId,
  input = {},
  currentInvoiceId,
  consumeExisting = false,
}) {
  const blockingIssues = [];
  const shipmentId = text(input.shipmentId);
  const currency = text(input.currency).toUpperCase();
  const requestedLines = Array.isArray(input.lines) ? input.lines : [];
  // No invoice number is required: the server assigns it when the draft is
  // created. A recheck of a saved invoice passes the number it already has.
  if (!shipmentId)
    blockingIssues.push(
      issue("POSTED_SHIPMENT_REQUIRED", "A posted shipment is required."),
    );
  if (!/^[A-Z]{3}$/.test(currency))
    blockingIssues.push(
      issue("FINANCE_CURRENCY_INVALID", "Currency must be a three-letter ISO code."),
    );
  if (!text(input.invoiceDate) || !text(input.dueDate))
    blockingIssues.push(
      issue(
        "CUSTOMER_INVOICE_DATE_REQUIRED",
        "Invoice date and due date are required.",
      ),
    );
  if (!requestedLines.length)
    blockingIssues.push(
      issue("CUSTOMER_INVOICE_LINES_REQUIRED", "At least one invoice line is required."),
    );
  const lineIds = requestedLines.map((line) => text(line.shipmentLineId));
  if (
    lineIds.some((id) => !id) ||
    new Set(lineIds).size !== lineIds.length
  )
    blockingIssues.push(
      issue(
        "CUSTOMER_INVOICE_SOURCE_DUPLICATE",
        "Every invoice line requires one explicit, non-duplicated shipment line.",
      ),
    );
  if (blockingIssues.length)
    return plan("customer_invoice_draft", blockingIssues, { lines: [] });
  const shipment = await prisma.shipmentDocument.findFirst({
    where: { id: shipmentId, tenantId },
    include: {
      salesOrder: true,
      lines: {
        where: { id: { in: lineIds } },
        include: { salesOrderLine: true, item: true },
      },
    },
  });
  if (
    !shipment ||
    shipment.postingStatus !== "posted" ||
    shipment.reversedAt ||
    shipment.lines.length !== lineIds.length
  )
    return plan("customer_invoice_draft", [
      issue(
        "POSTED_SHIPMENT_REQUIRED",
        "Every customer invoice line must come from a non-reversed posted shipment.",
        409,
      ),
    ]);
  if (shipment.salesOrder.currency !== currency)
    blockingIssues.push(
      issue(
        "FINANCE_CURRENCY_MISMATCH",
        "Customer invoice currency must match the sales order currency; no FX conversion is available.",
        409,
      ),
    );
  // Goods on an invoice that a credit note cancelled are open again.
  const previous = consumeExisting
    ? await lessReleasedGoods({ prisma, tenantId, sourceDocumentType: "ShipmentDocument", lines: await prisma.customerInvoiceLine.findMany({
        where: {
          shipmentLineId: { in: lineIds },
          ...(currentInvoiceId
            ? { customerInvoiceId: { not: currentInvoiceId } }
            : {}),
          customerInvoice: {
            tenantId,
            status: { in: [...SHIPMENT_HOLDING_CUSTOMER_INVOICE_STATUSES] },
          },
        },
        select: { id: true, shipmentLineId: true, quantity: true },
      }) })
    : [];
  const previousByLine = new Map();
  for (const row of previous)
    previousByLine.set(
      row.shipmentLineId,
      (previousByLine.get(row.shipmentLineId) || ZERO) + units(row.quantity),
    );
  const shipmentById = new Map(
    shipment.lines.map((line) => [line.id, line]),
  );
  // Goods the customer already sent back are not invoiced, unless an
  // approved credit note already took them off an invoice (L8-08). Posted
  // returns are facts, so they count for drafts too.
  const returnsByLine = await uncreditedReturnedQuantities({
    prisma,
    tenantId,
    sourceDocumentType: "ShipmentDocument",
    sourceLineIds: lineIds,
  });
  let subtotal = ZERO;
  let tax = ZERO;
  const lines = [];
  for (let index = 0; index < requestedLines.length; index += 1) {
    const requested = requestedLines[index];
    const shipmentLine = shipmentById.get(text(requested.shipmentLineId));
    if (!shipmentLine) continue;
    const salesLine = shipmentLine.salesOrderLine;
    if (
      shipmentLine.salesOrderLineId !== salesLine.id ||
      salesLine.salesOrderId !== shipment.salesOrderId ||
      shipmentLine.itemId !== salesLine.itemId ||
      shipmentLine.sku !== salesLine.sku ||
      shipmentLine.item.tenantId !== tenantId
    )
      blockingIssues.push(
        issue(
          "CUSTOMER_INVOICE_SOURCE_INVALID",
          `Line ${index + 1} does not reconcile to the authoritative shipment and sales order.`,
          409,
        ),
      );
    if (salesLine.unitPrice === null || salesLine.unitPrice === undefined)
      blockingIssues.push(
        issue(
          "SALES_PRICE_FACT_REQUIRED",
          `Line ${index + 1} has no authoritative sales-order price and cannot be invoiced.`,
          409,
        ),
      );
    const quantity = decimal(
      requested.quantity,
      blockingIssues,
      `Line ${index + 1} quantity`,
      true,
    );
    const enteredTax = decimal(
      requested.enteredTaxAmount || "0",
      blockingIssues,
      `Line ${index + 1} entered tax`,
    );
    const posted = units(shipmentLine.postedQuantity);
    const previouslyInvoiced = previousByLine.get(shipmentLine.id) || ZERO;
    const returnedNotCredited =
      returnsByLine.get(shipmentLine.id)?.uncredited || ZERO;
    if (
      quantity !== null &&
      quantity + previouslyInvoiced + returnedNotCredited > posted
    )
      blockingIssues.push(
        issue(
          "CUSTOMER_INVOICE_QUANTITY_EXCEEDS_SHIPPED",
          returnedNotCredited > ZERO
            ? `Line ${index + 1} exceeds shipped quantity less what was invoiced and what the customer returned.`
            : `Line ${index + 1} exceeds shipped not-yet-invoiced quantity.`,
          409,
          {
            shipmentLineId: shipmentLine.id,
            shippedQuantity: fixed(posted),
            previouslyInvoicedQuantity: fixed(previouslyInvoiced),
            ...(returnedNotCredited > ZERO
              ? { returnedNotCreditedQuantity: fixed(returnedNotCredited) }
              : {}),
          },
        ),
      );
    const unitPrice =
      salesLine.unitPrice === null || salesLine.unitPrice === undefined
        ? ZERO
        : units(salesLine.unitPrice);
    const lineAmount =
      quantity === null ? ZERO : multiply(quantity, unitPrice);
    subtotal += lineAmount;
    tax += enteredTax || ZERO;
    lines.push({
      lineNumber: index + 1,
      shipmentLineId: shipmentLine.id,
      salesOrderLineId: salesLine.id,
      itemId: salesLine.itemId,
      sku: salesLine.sku,
      itemName: salesLine.itemName,
      quantity: quantity === null ? "0.0000" : fixed(quantity),
      unit: salesLine.unit,
      unitPrice: fixed(unitPrice),
      lineAmount: fixed(lineAmount),
      enteredTaxAmount:
        enteredTax === null ? "0.0000" : fixed(enteredTax),
      totalAmount: fixed(lineAmount + (enteredTax || ZERO)),
      shippedQuantity: fixed(posted),
      previouslyInvoicedQuantity: fixed(previouslyInvoiced),
    });
  }
  const total = subtotal + tax;
  if (text(input.totalAmount)) {
    const enteredTotal = decimal(
      input.totalAmount,
      blockingIssues,
      "Invoice total",
    );
    if (enteredTotal !== null && enteredTotal !== total)
      blockingIssues.push(
        issue(
          "CUSTOMER_INVOICE_TOTAL_MISMATCH",
          "Invoice total must equal authoritative sales price times quantity plus explicitly entered tax.",
        ),
      );
  }
  return plan("customer_invoice_draft", blockingIssues, {
    source: {
      salesOrderId: shipment.salesOrderId,
      shipmentId: shipment.id,
      shipmentNumber: shipment.shipmentNumber,
      customerId: shipment.salesOrder.customerId,
      customerName: shipment.salesOrder.customerName,
    },
    invoice: {
      invoiceNumber: text(input.invoiceNumber) || null,
      currency,
      invoiceDate: text(input.invoiceDate),
      dueDate: text(input.dueDate),
      subtotalAmount: fixed(subtotal),
      enteredTaxAmount: fixed(tax),
      totalAmount: fixed(total),
    },
    lines,
    factsToCreate: {
      customerInvoices: 1,
      customerInvoiceLines: lines.length,
      receivableObligations: 0,
      payments: 0,
      refunds: 0,
      journalEntries: 0,
    },
  });
}

export async function buildCustomerCreditNotePlan({
  prisma,
  tenantId,
  input = {},
}) {
  const blockingIssues = [];
  const creditNumber = text(input.creditNoteNumber);
  const currency = text(input.currency).toUpperCase();
  const requested = Array.isArray(input.lines) ? input.lines : [];
  if (!/^[A-Z]{3}$/.test(currency))
    blockingIssues.push(
      issue(
        "FINANCE_CURRENCY_INVALID",
        "Currency must be a three-letter ISO code.",
      ),
    );
  const lineKeys = requested.map(
    (line) =>
      `${text(line.customerInvoiceLineId)}|${text(line.returnPostingLineId)}`,
  );
  if (
    lineKeys.some((key) => key === "|") ||
    new Set(lineKeys).size !== lineKeys.length
  )
    blockingIssues.push(
      issue(
        "CUSTOMER_CREDIT_SOURCE_DUPLICATE",
        "Every credit line requires one explicit, non-duplicated invoice and return line pair.",
      ),
    );
  const invoice = await prisma.customerInvoice.findFirst({
    where: { id: text(input.customerInvoiceId), tenantId },
    include: { lines: true },
  });
  const posting = await prisma.returnPostingDocument.findFirst({
    where: { id: text(input.returnPostingId), tenantId },
    include: {
      lines: {
        include: {
          returnAuthorizationLine: {
            include: { returnRequestLine: true },
          },
        },
      },
    },
  });
  if (!invoice || !CREDITABLE_CUSTOMER_INVOICE_STATUSES.includes(invoice.status))
    blockingIssues.push(
      issue(
        "CUSTOMER_INVOICE_REQUIRED",
        "Customer credit note requires an approved or issued customer invoice.",
        409,
      ),
    );
  if (
    !posting ||
    posting.postingType !== "customer_return_receipt" ||
    posting.postingStatus !== "posted" ||
    posting.reversedAt
  )
    blockingIssues.push(
      issue(
        "CUSTOMER_RETURN_RECEIPT_REQUIRED",
        "Customer credit note requires a non-reversed posted customer return receipt.",
        409,
      ),
    );
  if (!requested.length)
    blockingIssues.push(
      issue("CUSTOMER_CREDIT_LINES_REQUIRED", "Credit note lines are required."),
    );
  if (blockingIssues.length)
    return plan("customer_credit_note", blockingIssues, { lines: [] });
  const invoiceById = new Map(invoice.lines.map((line) => [line.id, line]));
  const postingById = new Map(posting.lines.map((line) => [line.id, line]));
  // Earlier draft and approved credits on these invoice lines or these
  // return lines, on any invoice: one shipment line can be invoiced in parts.
  const prior = await prisma.customerCreditNoteLine.findMany({
    where: {
      customerCreditNote: {
        tenantId,
        status: { in: [...CREDIT_HOLDING_STATUSES] },
      },
      OR: [
        { customerInvoiceLineId: { in: [...new Set(requested.map((line) => text(line.customerInvoiceLineId)))] } },
        { returnPostingLineId: { in: [...new Set(requested.map((line) => text(line.returnPostingLineId)))] } },
      ],
    },
    select: {
      customerInvoiceLineId: true,
      returnPostingLineId: true,
      quantity: true,
      lineAmount: true,
      enteredTaxAmount: true,
    },
  });
  // Lines of this credit count against each other as well.
  const credited = creditedQuantities(prior, "customerInvoiceLineId", units);
  let subtotal = ZERO;
  let tax = ZERO;
  const lines = [];
  for (let index = 0; index < requested.length; index += 1) {
    const row = requested[index];
    const invoiceLine = invoiceById.get(text(row.customerInvoiceLineId));
    const postingLine = postingById.get(text(row.returnPostingLineId));
    if (!invoiceLine || !postingLine) {
      blockingIssues.push(
        issue(
          "CUSTOMER_CREDIT_SOURCE_LINE_INVALID",
          `Credit note line ${index + 1} does not belong to the selected invoice and return receipt.`,
          409,
        ),
      );
      continue;
    }
    const sourceShipmentLineId =
      postingLine.returnAuthorizationLine.returnRequestLine
        .sourceDocumentLineId;
    if (
      invoiceLine.shipmentLineId !== sourceShipmentLineId ||
      invoiceLine.itemId !== postingLine.itemId ||
      invoiceLine.sku !== postingLine.sku ||
      invoice.currency !== currency
    )
      blockingIssues.push(
        issue(
          "CUSTOMER_CREDIT_SOURCE_MISMATCH",
          `Credit note line ${index + 1} does not reconcile to the original invoice and return receipt.`,
          409,
        ),
      );
    const quantity = decimal(
      row.quantity,
      blockingIssues,
      `Credit note line ${index + 1} quantity`,
      true,
    );
    // At most what came back on the return line, across every invoice, and
    // at most what was invoiced on the invoice line, across every return.
    const onReturnLine = credited.byReturnLine.get(postingLine.id) || ZERO;
    const onInvoiceLine = credited.byInvoiceLine.get(invoiceLine.id) || ZERO;
    if (
      quantity !== null &&
      (quantity + onReturnLine > units(postingLine.quantity) ||
        quantity + onInvoiceLine > units(invoiceLine.quantity))
    )
      blockingIssues.push(
        issue(
          "CUSTOMER_CREDIT_QUANTITY_EXCEEDED",
          `Credit note line ${index + 1} exceeds returned or originally invoiced quantity.`,
          409,
          {
            returnedQuantity: fixed(units(postingLine.quantity)),
            creditedOnReturnLine: fixed(onReturnLine),
            invoicedQuantity: fixed(units(invoiceLine.quantity)),
            creditedOnInvoiceLine: fixed(onInvoiceLine),
          },
        ),
      );
    if (quantity !== null && quantity > ZERO) {
      credited.byReturnLine.set(postingLine.id, onReturnLine + quantity);
      credited.byInvoiceLine.set(invoiceLine.id, onInvoiceLine + quantity);
    }
    const pricingSource = text(row.pricingSource) || "original_invoice";
    // The invoice's price, or less after a credit that lowered it.
    const rest = lineCreditRest(invoiceLine, prior.filter((entry) => entry.customerInvoiceLineId === invoiceLine.id), units);
    const originalPrice = rest.unitPrice;
    let unitPrice = originalPrice;
    if (pricingSource === "manual_reviewed") {
      unitPrice = decimal(
        row.unitPrice,
        blockingIssues,
        `Credit note line ${index + 1} reviewed price`,
      );
      // A reviewed price may credit less than the invoice charged, never more.
      if (unitPrice !== null && unitPrice > originalPrice)
        blockingIssues.push(
          issue(
            "CUSTOMER_CREDIT_PRICE_EXCEEDS_INVOICE",
            `Credit note line ${index + 1} reviewed price is above the invoice's price of ${fixed(originalPrice)}.`,
            409,
          ),
        );
    } else if (pricingSource !== "original_invoice")
      blockingIssues.push(
        issue(
          "CUSTOMER_CREDIT_PRICING_SOURCE_INVALID",
          "Credit amount must use original invoice price or an explicitly reviewed manual price.",
        ),
      );
    // Tax follows the invoice line's tax in proportion to the quantity credited.
    const taxCap =
      quantity === null
        ? null
        : rest.taxFor(quantity, multiply(quantity, unitPrice || ZERO));
    // "original_invoice": the invoice's own tax for that quantity.
    const enteredTax = text(row.taxSource) === "original_invoice"
      ? taxCap ?? ZERO
      : decimal(
          row.enteredTaxAmount || "0",
          blockingIssues,
          `Credit note line ${index + 1} entered tax`,
        );
    if (enteredTax !== null && taxCap !== null && enteredTax > taxCap)
      blockingIssues.push(
        issue(
          "CUSTOMER_CREDIT_TAX_EXCEEDS_INVOICE",
          `Credit note line ${index + 1} tax is above the invoice's tax for that quantity, ${fixed(taxCap)}.`,
          409,
        ),
      );
    const lineAmount =
      quantity === null || unitPrice === null ? ZERO : multiply(quantity, unitPrice);
    subtotal += lineAmount;
    tax += enteredTax || ZERO;
    lines.push({
      customerInvoiceLineId: invoiceLine.id,
      returnPostingLineId: postingLine.id,
      quantity: quantity === null ? "0.0000" : fixed(quantity),
      unitPrice: unitPrice === null ? "0.0000" : fixed(unitPrice),
      lineAmount: fixed(lineAmount),
      enteredTaxAmount:
        enteredTax === null ? "0.0000" : fixed(enteredTax),
      totalAmount: fixed(lineAmount + (enteredTax || ZERO)),
      pricingSource,
    });
  }
  return plan("customer_credit_note", blockingIssues, {
    invoice: {
      id: invoice.id,
      customerId: invoice.customerId,
      customerName: invoice.customerNameSnapshot,
      currency: invoice.currency,
    },
    returnPosting: { id: posting.id, postingNumber: posting.postingNumber },
    creditNote: {
      // Empty until it is saved: FlowChain gives the number then.
      creditNoteNumber: creditNumber,
      currency,
      subtotalAmount: fixed(subtotal),
      enteredTaxAmount: fixed(tax),
      totalAmount: fixed(subtotal + tax),
    },
    lines,
    factsToCreate: {
      customerCreditNotes: 1,
      customerCreditNoteLines: lines.length,
      refunds: 0,
      payments: 0,
      journalEntries: 0,
    },
  });
}
