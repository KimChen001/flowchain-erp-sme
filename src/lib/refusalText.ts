// Why the server refused a step, in plain words and in the interface language.
// The server's own sentence is English: the Chinese interface never shows it,
// and the English one only where it says more than the words here (a number, a
// document). A page's own words for a code come before these.
import { codePair } from "./apiErrorText.ts";

export type Refusal = { code?: string; message?: string };
// null: in English the server's own sentence names the figure or document.
type Words = readonly [english: string | null, chinese: string];

const LINES_DO_NOT_MATCH: Words = ["A line does not match its purchase order, receipt or supplier. Check the lines and try again.", "有明细与采购订单、收货单或供应商对不上，请核对后重试。"];
const CREDIT_LINE_WRONG: Words = ["A line does not match the invoice and the return. Check the lines.", "有明细与发票和退货单对不上，请核对明细。"];
const NO_CREDIT_LINES: Words = ["Choose at least one line to credit.", "请至少选择一行明细。"];
const PRICE_OVER: Words = [null, "有明细的单价高于发票上的单价。"];
const TAX_OVER: Words = [null, "有明细的税额高于发票上该数量的税额。"];
const LINE_TWICE: Words = ["A line appears twice. Keep it once.", "有明细重复，请只保留一行。"];
const CANCEL_REASON: Words = ["Enter why it is cancelled.", "请输入取消原因。"];
const STATUS: Words = ["Its status does not allow this. Refresh to see where it stands.", "当前状态不能执行此操作，请刷新后查看。"];

const REFUSALS: Record<string, Words> = {
  // Supplier invoices, matching and what is to pay.
  SUPPLIER_INVOICE_NUMBER_DUPLICATE: [null, "该供应商已有相同号码的发票。"],
  SUPPLIER_INVOICE_FROZEN: ["Only a draft can be changed.", "只有草稿可以修改。"],
  SUPPLIER_INVOICE_RECEIPT_REQUIRED: [null, "该采购发票还没有关联收货单。收货后请先关联收货单，再继续。"],
  SUPPLIER_INVOICE_RECEIPT_PARTIAL: ["Link every line to the receipt, or none of them.", "请把每一行都关联到收货单，或者都不关联。"],
  SUPPLIER_INVOICE_MATCH_REVIEWED: ["Every difference on this invoice was accepted. Approve the invoice; it does not need matching again.", "该发票的差异都已接受，请直接批准，不用重新匹配。"],
  SUPPLIER_INVOICE_SOURCE_DUPLICATE: LINE_TWICE,
  SUPPLIER_INVOICE_SOURCE_REQUIRED: ["Every line must name the purchase order line it invoices.", "每一行都要对应一条采购订单行。"],
  SUPPLIER_INVOICE_SOURCE_NOT_FOUND: LINES_DO_NOT_MATCH,
  SUPPLIER_INVOICE_SOURCE_INVALID: LINES_DO_NOT_MATCH,
  THREE_WAY_MATCH_SOURCE_INVALID: LINES_DO_NOT_MATCH,
  SUPPLIER_INVOICE_SOURCE_MIXED: ["One supplier invoice covers one purchase order and one receipt.", "一张采购发票只能对应一张采购订单和一张收货单。"],
  SUPPLIER_INVOICE_CANCEL_REASON_REQUIRED: CANCEL_REASON,
  MATCH_EXCEPTION_REVIEW_REQUIRED: ["Review every difference before approving the invoice.", "请先处理每一处差异，再批准发票。"],
  PAYABLE_OBLIGATION_ALREADY_EXISTS: ["This supplier invoice is already listed to pay.", "该采购发票已生成应付款。"],
  PAYABLE_OBLIGATION_NUMBER_DUPLICATE: [null, "该应付款编号已被使用，请换一个。"],
  PAYABLE_STATUS_INVALID: STATUS,
  // Customer invoices.
  CUSTOMER_INVOICE_SOURCE_DUPLICATE: LINE_TWICE,
  CUSTOMER_INVOICE_TOTAL_MISMATCH: ["The total does not match the lines. Refresh and try again.", "合计与明细对不上，请刷新后重试。"],
  CUSTOMER_INVOICE_REQUIRED: ["Approve the customer invoice first.", "请先批准销售发票。"],
  CUSTOMER_INVOICE_CANCEL_REASON_REQUIRED: CANCEL_REASON,
  RECEIVABLE_STATUS_INVALID: STATUS,
  // Credit notes, from suppliers and to customers.
  SUPPLIER_CREDIT_REPLACEMENT_RETURN: ["This return asks for replacement goods, so it cannot also be credited.", "该退货要求换货，不能再开贷项通知单。"],
  SUPPLIER_CREDIT_LINES_REQUIRED: NO_CREDIT_LINES,
  CUSTOMER_CREDIT_LINES_REQUIRED: NO_CREDIT_LINES,
  SUPPLIER_CREDIT_SOURCE_LINE_INVALID: CREDIT_LINE_WRONG,
  SUPPLIER_CREDIT_SOURCE_MISMATCH: CREDIT_LINE_WRONG,
  CUSTOMER_CREDIT_SOURCE_LINE_INVALID: CREDIT_LINE_WRONG,
  CUSTOMER_CREDIT_SOURCE_MISMATCH: CREDIT_LINE_WRONG,
  CUSTOMER_CREDIT_SOURCE_DUPLICATE: LINE_TWICE,
  SUPPLIER_CREDIT_PRICE_EXCEEDS_INVOICE: PRICE_OVER,
  CUSTOMER_CREDIT_PRICE_EXCEEDS_INVOICE: PRICE_OVER,
  SUPPLIER_CREDIT_TAX_EXCEEDS_INVOICE: TAX_OVER,
  CUSTOMER_CREDIT_TAX_EXCEEDS_INVOICE: TAX_OVER,
  SUPPLIER_CREDIT_CANCEL_REASON_REQUIRED: CANCEL_REASON,
  CUSTOMER_CREDIT_CANCEL_REASON_REQUIRED: CANCEL_REASON,
  // Payments recorded.
  PAYMENT_ALREADY_VOIDED: ["This payment is already voided.", "这笔付款登记已作废。"],
  PAYMENT_VOID_REASON_REQUIRED: ["Enter why the payment is voided.", "请输入作废原因。"],
  PAYMENT_VOID_REASON_TOO_LONG: [null, "作废原因太长，请缩短。"],
  PAYMENT_VOID_NOT_SAFE: ["The document has changed since this payment was recorded, so it cannot be voided.", "登记这笔付款后单据又有变动，不能作废。"],
  // Any finance step.
  FINANCE_DECIMAL_INVALID: [null, "有数字填写不正确，请核对数量、单价和税额。"],
  FINANCE_CURRENCY_INVALID: ["Choose a currency.", "请选择币种。"],
  FINANCE_UNIQUE_CONFLICT: ["This number is already used. Choose another.", "该编号已被使用，请换一个。"],
  OPERATIONAL_FINANCE_CAPABILITY_NOT_AVAILABLE: ["This feature is not turned on for this workspace.", "当前工作区未开启此功能。"],
  // Sales orders and shipments.
  SALES_ORDER_NOT_CONFIRMED: ["Confirm the order first.", "请先确认订单。"],
  SALES_ORDER_HAS_POSTED_SHIPMENTS: [null, "该订单已有货物发出，不能取消。"],
  SALES_ORDER_CLOSE_REASON_REQUIRED: ["Choose why the rest of the order is closed.", "请选择关闭剩余数量的原因。"],
  SALES_ORDER_CLOSE_NOTE_REQUIRED: ["Say why the rest of the order is closed.", "请写明关闭剩余数量的原因。"],
  SHIPMENT_ALREADY_CANCELLED: ["This shipment is already cancelled.", "该发货单已取消。"],
  SHIPMENT_ALREADY_POSTED: ["This shipment is already posted.", "该发货单已过账。"],
  SHIPMENT_ALREADY_REVERSED: ["This shipment is already reversed.", "该发货单已冲销。"],
  SHIPMENT_NOT_CANCELLABLE: ["Only a shipment that has not been posted can be cancelled.", "只有未过账的发货单可以取消。"],
  SHIPMENT_NOT_READY: ["Not everything on this shipment is reserved yet.", "该发货单上的货还没有全部预留。"],
};

// The words for a code, or undefined when there are none here.
export function refusalWords(code: string | undefined, language: string): string | undefined {
  if (!code) return undefined;
  const pair: Words | undefined = Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : codePair(code);
  return pair?.[language === "en-US" ? 0 : 1] || undefined;
}

// One refusal as a sentence. Something nobody has words for yet: English shows
// the server's sentence; Chinese says so with the code, for support.
export function refusalText(refusal: Refusal, language: string): string {
  const words = refusalWords(refusal.code, language);
  if (words) return words;
  if (language === "en-US") return refusal.message || "This can't be done right now. Refresh and try again.";
  return `暂时无法执行，请刷新后重试。${refusal.code ? `（代码：${refusal.code}）` : ""}`;
}
