export type CreditKind = "supplier" | "customer";

// Why an invoice is credited without a return, in the order the form lists
// them, and what each takes off: an amount per line, a quantity at the
// invoiced price, or the whole invoice (server/domain/return-credit-rules.mjs,
// CREDIT_REASONS).
type Reason = { code: string; takes: "amount" | "quantity" | "whole"; label: readonly [string, string] };
export const CREDIT_REASONS: Record<CreditKind, readonly Reason[]> = {
  supplier: [
    { code: "price_error", takes: "amount", label: ["Price error", "价格错误"] },
    { code: "not_received", takes: "quantity", label: ["Invoiced, not received", "已开票未收货"] },
    { code: "duplicate", takes: "whole", label: ["Duplicate invoice", "重复开票"] },
    { code: "discount", takes: "amount", label: ["Discount", "折扣"] },
    { code: "other", takes: "amount", label: ["Other", "其他"] },
  ],
  customer: [
    { code: "price_error", takes: "amount", label: ["Price error", "价格错误"] },
    { code: "goodwill", takes: "amount", label: ["Goodwill", "优惠补偿"] },
    { code: "wrong_quantity", takes: "quantity", label: ["Wrong quantity", "数量错误"] },
    { code: "cancel_invoice", takes: "whole", label: ["Cancel the invoice", "作废发票"] },
    { code: "other", takes: "amount", label: ["Other", "其他"] },
  ],
};

export const creditReasonText = (kind: CreditKind, code: string, language: string) =>
  CREDIT_REASONS[kind].find((row) => row.code === code)?.label[language === "en-US" ? 0 : 1] || code;
