// Why the server refused a quote or an award, in both languages: the page's
// own words for procurementErrorText. No imports, so tests run it under Node.
type ErrorPair = readonly [english: string, chinese: string];

// Recording a supplier's quote (rfq-supplier-response-command-service.mjs).
const QUOTE_CHANGED: ErrorPair = ["This quote was changed elsewhere. Reload it before you go on.", "这份报价已在别处更改，请重新加载后再继续。"];
const NOT_HERE: ErrorPair = ["This RFQ or supplier is no longer in this workspace.", "此工作区中已找不到该询价单或供应商。"];
const STILL_SAVING: ErrorPair = ["The last save is still going through. Try again shortly.", "上一次保存还在处理，请稍后重试。"];
export const RFQ_QUOTE_CODES: Record<string, ErrorPair> = {
  RFQ_RESPONSE_VERSION_CONFLICT: QUOTE_CHANGED,
  RFQ_RESPONSE_CONCURRENCY_CONFLICT: QUOTE_CHANGED,
  RFQ_RESPONSE_AGGREGATE_EXISTS: QUOTE_CHANGED,
  RFQ_RESPONSE_REVISION_AUTHORITY_MISSING: QUOTE_CHANGED,
  IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD: QUOTE_CHANGED,
  COMMAND_EXECUTION_IN_PROGRESS: STILL_SAVING,
  RFQ_RESPONSE_AWARD_EXISTS: ["This RFQ has been awarded, so its quotes can no longer be changed.", "该询价单已授标，报价不能再更改。"],
  RFQ_RESPONSE_WORKFLOW_CONFLICT: ["This RFQ no longer takes quotes.", "该询价单已不再接受报价。"],
  RFQ_PARTICIPATION_WORKFLOW_CONFLICT: ["This supplier is marked as not quoting. Ask them again on the RFQ first.", "该供应商已标记为不报价，请先在询价单上重新询价。"],
  RFQ_RESPONSE_SUBMITTED_INCOMPLETE: ["A submitted quote needs a price on every line. Enter the rest, or save a draft.", "提交的报价每一行都要有单价。请补齐，或先保存草稿。"],
  RFQ_RESPONSE_DECIMAL_INVALID: ["A quantity or unit price is not valid. Use up to four decimal places.", "有数量或单价无效，最多四位小数。"],
  RFQ_RESPONSE_DATE_INVALID: ["A date is not valid. Check the dates.", "有日期无效，请检查。"],
  RFQ_RESPONSE_AMOUNT_OVERFLOW: ["The total is too large to record. Check the quantities and prices.", "合计金额过大，无法记录。请检查数量和单价。"],
  RFQ_RESPONSE_CURRENCY_INVALID: ["This currency is not supported. Use one such as USD, EUR or CNY.", "不支持该币种，请使用 USD、EUR、CNY 等。"],
  RFQ_NOT_FOUND: NOT_HERE,
  SUPPLIER_NOT_FOUND: NOT_HERE,
  SUPPLIER_QUOTATION_NOT_FOUND: NOT_HERE,
};

// Recording an award (rfq-award-decision-service.mjs).
export const RFQ_AWARD_CODES: Record<string, ErrorPair> = {
  COMMAND_EXECUTION_IN_PROGRESS: STILL_SAVING,
  RFQ_AWARD_REASON_REQUIRED: ["Say why you chose this quote.", "请说明选择这份报价的理由。"],
  RFQ_AWARD_REASON_TOO_LONG: ["Keep the reason to 2,000 characters.", "理由请不超过 2,000 个字符。"],
  RFQ_AWARD_ALREADY_EXISTS: ["This RFQ already has an award. Refresh to see it.", "该询价单已有授标，请刷新查看。"],
  RFQ_AWARD_WORKFLOW_CONFLICT: ["This RFQ is no longer collecting quotes, so it cannot be awarded.", "该询价单已不在收集报价，不能授标。"],
  RFQ_AWARD_QUOTATION_VERSION_CONFLICT: ["The supplier's quote changed since you opened this page. Refresh and compare again.", "打开页面后供应商报价有变动，请刷新后重新比较。"],
  RFQ_AWARD_RESPONSE_NOT_ELIGIBLE: ["This quote can no longer be awarded: it was withdrawn or does not price every line.", "这份报价已不能授标：已撤回，或没有报齐每一行。"],
  RFQ_NOT_FOUND: NOT_HERE,
  SUPPLIER_NOT_FOUND: NOT_HERE,
  SUPPLIER_QUOTATION_NOT_FOUND: NOT_HERE,
};
