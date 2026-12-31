import { useCallback } from "react";
import { useI18n } from "../../i18n/I18n";

// Copy for the decision cards on Today (docs/drafted-decisions-design.md).
// English is the source; zh-CN is chosen by the interface language. The
// follow-up message has its own templates in both languages, picked on the
// card, since the supplier may read either.
const EN = {
  returned: "Back again",
  prepared: "Prepared",
  basis: "Why",
  // Reorder
  reorderDraft: "A purchase request for {qty} from {supplier}",
  reorderDraftNoSupplier: "A purchase request for {qty}; no preferred supplier is recorded",
  reorderDraftNoQuantity: "A purchase request from {supplier}; enter the quantity on the form",
  raisedToMinimum: "Shortfall {shortfall}, raised to the supplier's minimum order of {minimum}.",
  reorderBasis: "Stock position {position} against reorder point {reorderPoint}.",
  reorderReason: "Today: stock position {position} against reorder point {reorderPoint}; order by {date}.",
  reviewRequest: "Review and create the request",
  // Follow-up
  followUpDraft: "A follow-up to {supplier}",
  followUpBasis: "{n} lines still to receive, due {date}.",
  followUpBasisOne: "{sku}: {qty} still to receive, due {date}.",
  followUpTo: "To {who}",
  showMessage: "Show the message",
  hideMessage: "Hide the message",
  followUpNoEmail: "No email is recorded for this supplier.",
  followUpLanguage: "Message language",
  followUpNotSent: "FlowChain does not send it: copy it into your email.",
  reviewAndSend: "Review and send",
  otherAddress: "Use another address",
  giveAddress: "Enter their email address",
  toLabel: "To",
  replyToYou: "Replies come to your own email.",
  notOnRecord: "This is not the supplier's email on record. Sending confirms it for this message only.",
  outboxNote: "This workspace has no mail provider, so it is saved to the local outbox and not sent.",
  sendTo: "Send to {to}",
  sentEmail: "Sent to {to}. The order is back here in 3 workdays if nothing arrives.",
  sentOutbox: "Saved to the local outbox, not sent. The order is back here in 3 workdays if nothing arrives.",
  // On the order's own page (RecordDecision.tsx), where "here" is not Today.
  sentEmailOnPage: "Sent to {to}. Today reminds you in 3 workdays if nothing arrives.",
  sentOutboxOnPage: "Saved to the local outbox, not sent. Today reminds you in 3 workdays if nothing arrives.",
  copiedOnPage: "Copied: paste it into your email. Today reminds you in 3 workdays if nothing arrives.",
  chasedBack: "Today reminds you in 3 workdays if nothing arrives",
  chaseAgain: "Follow up again",
  // The same message, sent again on the same day.
  alreadySent: "This message already went to {to} today, so it was not sent twice.",
  alreadyInOutbox: "This message is already in the local outbox. Nothing was sent.",
  closePanel: "Close",
  openToday: "Open Today",
  copyAndChased: "Copy follow-up",
  copied: "Copied: paste it into your email. The order is back here in 3 workdays if nothing arrives.",
  copyFailed: "Could not copy. Select the text and copy it yourself.",
  recordNewDate: "Record a new promised date",
  // An overdue order approved but never sent (design audit L11-01): send it.
  sendOrderDraft: "Send the order to {supplier}",
  sendOrderShort: "Not sent to the supplier yet",
  sendOrderBasis: "Approved but not sent to the supplier yet, so there is nothing to chase. It was due {date}.",
  openOrder: "Open the order",
  // Conversion
  convertDraft: "{n} purchase orders from this request",
  convertDraftOne: "1 purchase order from this request",
  convertOrder: "{supplier}: {n} lines, {currency}",
  convertOrderOne: "{supplier}: 1 line, {currency}",
  convertMissing: "Line {line} ({sku}) has no {fields}. Fill it in on the request first.",
  field_supplierId: "supplier",
  field_currency: "currency",
  field_targetWarehouseId: "delivery warehouse",
  createOrders: "Create the purchase orders",
  creating: "Creating…",
  // What Create makes, said before the second click (design audit L11-05).
  willCreateApproved: "Will create {n} approved purchase orders",
  willCreateApprovedOne: "Will create 1 approved purchase order",
  willCreateDraft: "Will create {n} draft purchase orders",
  willCreateDraftOne: "Will create 1 draft purchase order",
  approvedWithRequest: "Approving the request approved them: they need no second approval and can be issued to the supplier.",
  draftForApproval: "This workspace approves orders separately: they start as drafts for purchase order approval.",
  previewOrder: "{supplier} · {currency}",
  previewLine: "{item} × {qty}",
  previewLoading: "Checking what will be created…",
  previewFailed: "Could not check what will be created: {message}",
  issueFields: "Every line needs a supplier, a currency and a delivery warehouse. Fill them in on the request first.",
  issueUnpriced: "A line has no price above 0. Price it on the request first.",
  issueSupplierInactive: "A line's supplier is not active. Activate the supplier or choose another on the request.",
  issueOther: "These orders cannot be created yet. Open the request to see why.",
  confirmCreateApproved: "Create {n} approved purchase orders from this request?",
  confirmCreateApprovedOne: "Create 1 approved purchase order from this request?",
  confirmCreateDraft: "Create {n} draft purchase orders from this request?",
  confirmCreateDraftOne: "Create 1 draft purchase order from this request?",
  confirmCreate: "Confirm",
  created: "Created {numbers}.",
  openRequest: "Open the request",
  // Set aside
  notNow: "Not now",
  notNeeded: "Not needed",
  tomorrow: "Tomorrow",
  nextMonday: "Next Monday",
  pickDay: "Or a day",
  save: "Save",
  cancel: "Cancel",
  reason: "Reason",
  reason_seasonal: "Seasonal",
  reason_discontinued: "Discontinued",
  reason_covered_elsewhere: "Covered elsewhere",
  reason_supplier_confirmed: "Supplier confirmed",
  reason_other: "Other",
  notePlaceholder: "A short note (needed for Other)",
  setAsideTitle: "Set aside ({n})",
  setAsideNote: "Each comes back by itself when its condition changes materially.",
  aside_not_now: "Not now, until {date}",
  aside_not_needed: "Not needed: {reason}",
  aside_chased: "Followed up on {date}",
  aside_emailed: "Emailed on {date}",
  aside_outbox: "Saved to the local outbox on {date}, not sent",
  aside_accepted: "Created {document}",
  aside_covered: "Already requested: {document}",
  by: "{name}, {date}",
  reopen: "Reopen",
  failed: "That did not work: {message}",
  stale: "Someone has already decided on this. Today was reloaded.",
  chatLoading: "Loading the cards from Today…",
  chatUnavailable: "Today's decisions could not be loaded here. Open Today to see them.",
  chatGone: "This is no longer on Today.",
  chatMore: "{n} more waiting on Today",
  welcomeTitle: "Waiting for your decision · {n}",
  // One line per card (owner, 2026-11-13: Today was too full): what it is,
  // the fact that decides it, the main button; the rest under Details.
  details: "Details",
  hideDetails: "Hide details",
  followUpShort: "{n} lines still to receive",
  followUpShortOne: "{sku}: {qty} still to receive",
  reorderShort: "Request {qty}",
  reorderShortNoQuantity: "Request; enter the quantity",
  // A held supplier invoice (invoice-exception-draft.mjs).
  invoiceShortPrice: "{sku}: invoiced at {invoice}, ordered at {order}{percent}",
  invoiceShortPriceHidden: "{sku}: the unit price differs from the order",
  invoiceShortQuantity: "{sku}: {invoiced} invoiced, {received} received",
  invoiceShortAmount: "{sku}: line amount off by {variance}",
  invoiceShortMore: " and {n} more",
  invoiceForOrder: "Invoice {invoice} for {order}",
  invoiceStep_ask_supplier: "A message asking the supplier for a corrected invoice or a credit note",
  invoiceStep_review_price: "The supplier's price likely changed: check it, then approve the difference on the invoice or ask the supplier",
  invoiceStep_wait_receipt: "The invoice bills goods not yet received: check the receipt, then match again",
  cause_price_changed: "{order} already orders at {price}, so the price likely changed and this order kept the old one",
  cause_invoice_price: "no order has this price, so the invoice is likely priced wrong",
  cause_over_ordered: "more is invoiced than the {ordered} ordered",
  cause_already_invoiced: "{previous} of what was received was invoiced before, so this may bill it again",
  cause_not_yet_received: "{missing} not received yet, or not posted as received",
  cause_order_closed: "{missing} not received, and the order is closed: the rest will not arrive",
  cause_line_amount: "the line amount is not the quantity times the unit price",
  cause_hidden: "your role cannot see prices",
  showInvoiceMessage: "Show the message to the supplier",
  copyAndContacted: "Copy message",
  invoiceCopied: "Copied: paste it into your email. The invoice is back here in 3 workdays if it is still held.",
  openInvoice: "Open the invoice",
  checkReceipt: "Check the receipt",
  aside_contacted: "Supplier contacted on {date}",
} as const;

export type DecisionCopyKey = keyof typeof EN;

const ZH: Record<DecisionCopyKey, string> = {
  returned: "再次出现",
  prepared: "已准备",
  basis: "依据",
  reorderDraft: "向 {supplier} 采购 {qty} 的采购申请",
  reorderDraftNoSupplier: "采购 {qty} 的采购申请；未记录首选供应商",
  reorderDraftNoQuantity: "向 {supplier} 采购的申请；请在表单里填写数量",
  raisedToMinimum: "缺口 {shortfall}，已按供应商最小订货量 {minimum} 凑整。",
  reorderBasis: "库存头寸 {position}，再订货点 {reorderPoint}。",
  reorderReason: "今日：库存头寸 {position}，再订货点 {reorderPoint}；最晚下单日 {date}。",
  reviewRequest: "核对并创建申请",
  followUpDraft: "给 {supplier} 的催货信息",
  followUpBasis: "{n} 行尚未到货，交货日期 {date}。",
  followUpBasisOne: "{sku}：{qty} 尚未到货，交货日期 {date}。",
  followUpTo: "收件人 {who}",
  showMessage: "查看邮件内容",
  hideMessage: "收起邮件内容",
  followUpNoEmail: "该供应商没有记录邮箱。",
  followUpLanguage: "邮件语言",
  followUpNotSent: "FlowChain 不会代发：请复制到你的邮箱里发送。",
  reviewAndSend: "核对并发送",
  otherAddress: "换一个地址",
  giveAddress: "填写对方邮箱",
  toLabel: "收件人",
  replyToYou: "供应商的回复会直接回到你自己的邮箱。",
  notOnRecord: "这不是供应商档案里的邮箱。点击发送即确认只用于这一封邮件。",
  outboxNote: "本工作区没有配置邮件服务，邮件只写入本地发件箱，不会发出。",
  sendTo: "发送给 {to}",
  sentEmail: "已发送给 {to}。3 个工作日内仍未到货会再次提醒。",
  sentOutbox: "已写入本地发件箱（未发出）。3 个工作日内仍未到货会再次提醒。",
  sentEmailOnPage: "已发送给 {to}。3 个工作日内仍未到货，今日页会再提醒。",
  sentOutboxOnPage: "已写入本地发件箱（未发出）。3 个工作日内仍未到货，今日页会再提醒。",
  copiedOnPage: "已复制，粘贴到邮件里发出即可。3 个工作日内仍未到货，今日页会再提醒。",
  chasedBack: "3 个工作日内仍未到货，今日页会再提醒",
  chaseAgain: "再催一次",
  alreadySent: "今天已经给 {to} 发过这封，没有重复发送。",
  alreadyInOutbox: "这封已经在本地发件箱里，没有发出。",
  closePanel: "关闭",
  openToday: "打开今日页",
  copyAndChased: "复制催货信息",
  copied: "已复制，粘贴到邮件里发出即可。3 个工作日内仍未到货会再次提醒。",
  copyFailed: "复制失败，请手动选中文字复制。",
  recordNewDate: "记录新的承诺日期",
  sendOrderDraft: "把订单发给{supplier}",
  sendOrderShort: "尚未发给供应商",
  sendOrderBasis: "已批准，但还没有发给供应商，所以无需催货。交货日期 {date}。",
  openOrder: "打开订单",
  convertDraft: "由此申请生成 {n} 张采购订单",
  convertDraftOne: "由此申请生成 1 张采购订单",
  convertOrder: "{supplier}：{n} 行，{currency}",
  convertOrderOne: "{supplier}：1 行，{currency}",
  convertMissing: "第 {line} 行（{sku}）缺少{fields}，请先在申请里补上。",
  field_supplierId: "供应商",
  field_currency: "币种",
  field_targetWarehouseId: "收货仓库",
  createOrders: "生成采购订单",
  creating: "正在生成…",
  willCreateApproved: "将生成 {n} 张已批准的采购订单",
  willCreateApprovedOne: "将生成 1 张已批准的采购订单",
  willCreateDraft: "将生成 {n} 张采购订单草稿",
  willCreateDraftOne: "将生成 1 张采购订单草稿",
  approvedWithRequest: "申请批准即视为订单已批准：无需再审批，可直接下达给供应商。",
  draftForApproval: "本工作区单独审批订单：订单以草稿开始，需再走采购订单审批。",
  previewOrder: "{supplier} · {currency}",
  previewLine: "{item} × {qty}",
  previewLoading: "正在核对将生成的订单…",
  previewFailed: "无法核对将生成的订单：{message}",
  issueFields: "每一行都需要供应商、币种和收货仓库，请先在申请里补上。",
  issueUnpriced: "有一行的价格不大于 0，请先在申请里填写价格。",
  issueSupplierInactive: "有一行的供应商未启用，请先启用该供应商或在申请里换一个。",
  issueOther: "这些订单暂时不能生成，请打开申请查看原因。",
  confirmCreateApproved: "确认由此申请生成 {n} 张已批准的采购订单？",
  confirmCreateApprovedOne: "确认由此申请生成 1 张已批准的采购订单？",
  confirmCreateDraft: "确认由此申请生成 {n} 张采购订单草稿？",
  confirmCreateDraftOne: "确认由此申请生成 1 张采购订单草稿？",
  confirmCreate: "确认",
  created: "已生成 {numbers}。",
  openRequest: "打开申请",
  notNow: "以后再说",
  notNeeded: "不需要",
  tomorrow: "明天",
  nextMonday: "下周一",
  pickDay: "或选日期",
  save: "保存",
  cancel: "取消",
  reason: "原因",
  reason_seasonal: "季节性",
  reason_discontinued: "已停用",
  reason_covered_elsewhere: "已有其他安排",
  reason_supplier_confirmed: "供应商已确认",
  reason_other: "其他",
  notePlaceholder: "简短说明（选“其他”时必填）",
  setAsideTitle: "已放下（{n}）",
  setAsideNote: "情况明显变化时，会自动回到今日需处理。",
  aside_not_now: "以后再说，到 {date}",
  aside_not_needed: "不需要：{reason}",
  aside_chased: "{date} 已催货",
  aside_emailed: "{date} 已发邮件催货",
  aside_outbox: "{date} 已存到本地发件箱，未发出",
  aside_accepted: "已创建 {document}",
  aside_covered: "已有申请：{document}",
  by: "{name}，{date}",
  reopen: "重新打开",
  failed: "操作没有成功：{message}",
  stale: "已有人对这件事做了决定，今日页已刷新。",
  chatLoading: "正在从今日页加载卡片…",
  chatUnavailable: "这里无法加载今日页的决定事项，请打开今日页查看。",
  chatGone: "这件事已不在今日页上。",
  chatMore: "今日页上还有 {n} 件等你决定",
  welcomeTitle: "等你决定 · {n}",
  details: "详情",
  hideDetails: "收起详情",
  followUpShort: "还有 {n} 行未到货",
  followUpShortOne: "{sku} 还差 {qty}",
  reorderShort: "建议申请 {qty}",
  reorderShortNoQuantity: "建议申请，数量待填",
  invoiceShortPrice: "{sku} 发票单价 {invoice}，订单单价 {order}{percent}",
  invoiceShortPriceHidden: "{sku} 单价与订单不一致",
  invoiceShortQuantity: "{sku} 开票 {invoiced}，已收货 {received}",
  invoiceShortAmount: "{sku} 行金额差 {variance}",
  invoiceShortMore: " 等 {n} 处",
  invoiceForOrder: "发票 {invoice}，对应 {order}",
  invoiceStep_ask_supplier: "给供应商的信息：请对方开更正发票或红字发票",
  invoiceStep_review_price: "供应商可能已调价：核对后在发票页批准差异，或联系供应商",
  invoiceStep_wait_receipt: "发票开了还没收到的货：先核对收货，收货后重新匹配",
  cause_price_changed: "{order} 已按 {price} 下单，可能已调价，本单仍是旧价",
  cause_invoice_price: "没有订单是这个价，发票可能开错了价",
  cause_over_ordered: "开票合计超过订货数 {ordered}",
  cause_already_invoiced: "已收的货中有 {previous} 此前开过票，可能重复开票",
  cause_not_yet_received: "还有 {missing} 未收货，或未登记收货",
  cause_order_closed: "还有 {missing} 未收货，订单已关闭，余下的不会再到",
  cause_line_amount: "行金额不等于数量乘单价",
  cause_hidden: "你的角色看不到价格",
  showInvoiceMessage: "查看给供应商的信息",
  copyAndContacted: "复制给供应商的信息",
  invoiceCopied: "已复制，粘贴到邮件里发出即可。3 个工作日后发票仍被挂起会再次提醒。",
  openInvoice: "打开发票",
  checkReceipt: "核对收货",
  aside_contacted: "{date} 已联系供应商",
};

const COPY: Record<"en-US" | "zh-CN", Record<DecisionCopyKey, string>> = { "en-US": EN, "zh-CN": ZH };

export function decisionText(language: string, key: DecisionCopyKey, params: Record<string, string | number> = {}) {
  const table = COPY[language === "zh-CN" ? "zh-CN" : "en-US"];
  return Object.entries(params).reduce((value, [name, replacement]) => value.split(`{${name}}`).join(String(replacement)), table[key]);
}

export function useDecisionCopy() {
  const { language } = useI18n();
  const t = useCallback((key: DecisionCopyKey, params?: Record<string, string | number>) => decisionText(language, key, params), [language]);
  const count = useCallback((key: DecisionCopyKey, n: number, params?: Record<string, string | number>) => {
    const one = `${key}One` as DecisionCopyKey;
    return decisionText(language, n === 1 && one in EN ? one : key, { n, ...params });
  }, [language]);
  return Object.assign(t, { count, language });
}

// The message about a held invoice, in the language picked on the card:
// what differs, then a request for a corrected invoice or a credit note.
// Amounts and quantities arrive formatted.
export type InvoiceCorrectionFacts = {
  invoiceNumber: string;
  orderNumber: string | null;
  contactName: string | null;
  differences: Array<{ kind: "price" | "quantity" | "amount"; sku: string; expected: string; actual: string; received: string; previouslyInvoiced: string | null }>;
  moreDifferences: number;
};

export function invoiceCorrectionMessage(language: "en-US" | "zh-CN", facts: InvoiceCorrectionFacts) {
  if (language === "zh-CN") {
    const lines = facts.differences.map((entry) => entry.kind === "price"
      ? `- ${entry.sku}：发票单价 ${entry.actual}，订单单价 ${entry.expected}`
      : entry.kind === "quantity"
        ? `- ${entry.sku}：发票数量 ${entry.actual}，我方已收货 ${entry.received}${entry.previouslyInvoiced ? `，此前已开票 ${entry.previouslyInvoiced}` : ""}`
        : `- ${entry.sku}：发票行金额 ${entry.actual}，按订单应为 ${entry.expected}`);
    if (facts.moreDifferences > 0) lines.push(`- 另有 ${facts.moreDifferences} 处`);
    return {
      subject: `发票 ${facts.invoiceNumber}${facts.orderNumber ? ` 与采购订单 ${facts.orderNumber}` : ""} 不一致`,
      body: [
        `${facts.contactName ? `${facts.contactName}，` : ""}您好：`,
        "",
        `贵司发票 ${facts.invoiceNumber}${facts.orderNumber ? `（对应我方采购订单 ${facts.orderNumber}）` : ""}在核对时有以下差异：`,
        ...lines,
        "",
        "请核对后开具更正发票或红字发票。如价格已调整，请告知调整依据和生效日期。",
        "",
        "谢谢！",
      ].join("\n"),
    };
  }
  const lines = facts.differences.map((entry) => entry.kind === "price"
    ? `- ${entry.sku}: invoiced at ${entry.actual}, our order price is ${entry.expected}`
    : entry.kind === "quantity"
      ? `- ${entry.sku}: ${entry.actual} invoiced, ${entry.received} received${entry.previouslyInvoiced ? `, ${entry.previouslyInvoiced} invoiced before` : ""}`
      : `- ${entry.sku}: line amount ${entry.actual}, ${entry.expected} by our order`);
  if (facts.moreDifferences > 0) lines.push(`- and ${facts.moreDifferences} more`);
  return {
    subject: `Invoice ${facts.invoiceNumber}${facts.orderNumber ? ` and purchase order ${facts.orderNumber}` : ""}: differences`,
    body: [
      `Dear ${facts.contactName || "Sir or Madam"},`,
      "",
      `Checking your invoice ${facts.invoiceNumber}${facts.orderNumber ? ` against our purchase order ${facts.orderNumber}` : ""}, we found these differences:`,
      ...lines,
      "",
      "Please send a corrected invoice or a credit note. If your price has changed, please tell us why and from when.",
      "",
      "Thank you,",
    ].join("\n"),
  };
}

// The follow-up to a supplier, in the language picked on the card: its own
// module (followUpMessage.ts) so tests can load it without React.
export { followUpMessage, followUpSendErrorText, type FollowUpFacts } from "./followUpMessage";
