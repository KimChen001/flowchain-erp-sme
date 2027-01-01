import { CREDITABLE_CUSTOMER_INVOICE_STATUSES } from "./operational-finance-o2c-policy.mjs";
import { RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES } from "./procurement-status-authority.mjs";

// Supplier credit notes and customer credit notes follow the same rules and
// differ in names, so one description of each side serves both: the credit
// note pages (credit-document-read-service.mjs) and credits without a return
// (invoice-credit-plan.mjs).
export const CREDIT_SIDES = Object.freeze({
  supplier: {
    postingType: "supplier_return_dispatch",
    sourceDocumentType: "ReceivingDocument",
    read: "finance.supplier_credit.read",
    create: "finance.supplier_credit.create",
    approve: "finance.supplier_credit.approve",
    invoiceModel: "supplierInvoice",
    sourceLine: "receivingLineId",
    invoiceStatuses: RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES,
    waitingInvoiceStatuses: [],
    obligation: "payableObligation",
    creditModel: "supplierCreditMemo",
    creditLineModel: "supplierCreditMemoLine",
    creditRelation: "supplierCreditMemo",
    number: "creditMemoNumber",
    invoice: "supplierInvoice",
    invoiceId: "supplierInvoiceId",
    invoiceLine: "supplierInvoiceLine",
    invoiceLineId: "supplierInvoiceLineId",
    partner: "supplierNameSnapshot",
    invoicePartner: "supplierName",
  },
  customer: {
    postingType: "customer_return_receipt",
    sourceDocumentType: "ShipmentDocument",
    read: "finance.customer_credit.read",
    create: "finance.customer_credit.create",
    approve: "finance.customer_credit.approve",
    invoiceModel: "customerInvoice",
    sourceLine: "shipmentLineId",
    invoiceStatuses: CREDITABLE_CUSTOMER_INVOICE_STATUSES,
    // Submitted: creditable once it is approved.
    waitingInvoiceStatuses: ["submitted"],
    obligation: "receivableObligation",
    creditModel: "customerCreditNote",
    creditLineModel: "customerCreditNoteLine",
    creditRelation: "customerCreditNote",
    number: "creditNoteNumber",
    invoice: "customerInvoice",
    invoiceId: "customerInvoiceId",
    invoiceLine: "customerInvoiceLine",
    invoiceLineId: "customerInvoiceLineId",
    partner: "customerNameSnapshot",
    invoicePartner: "customerNameSnapshot",
  },
});
