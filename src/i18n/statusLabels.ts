// Display labels for the lowercase status and type codes that the server
// returns (for example "issued" or "partially_received"). Codes are stable
// business values: translate them only when rendering, never before storing.
const statusCodes: Record<string, [string, string]> = {
  draft: ["Draft", "草稿"],
  submitted: ["Submitted", "已提交"],
  pending: ["Pending", "待处理"],
  pending_approval: ["Pending approval", "待审批"],
  approved: ["Approved", "已批准"],
  rejected: ["Rejected", "已驳回"],
  cancelled: ["Cancelled", "已取消"],
  canceled: ["Cancelled", "已取消"],
  withdrawn: ["Withdrawn", "已撤回"],
  issued: ["Issued", "已下达"],
  sent: ["Sent", "已发送"],
  not_sent: ["Not sent", "未发送"],
  issued_outside_flowchain: ["Sent outside FlowChain", "已在 FlowChain 外发出"],
  open: ["Open", "未结"],
  closed: ["Closed", "已关闭"],
  completed: ["Completed", "已完成"],
  converted: ["Converted to PO", "已转采购订单"],
  collecting_quotes: ["Collecting quotes", "报价收集中"],
  awarded: ["Awarded", "已授标"],
  not_received: ["Not received", "未收货"],
  partially_received: ["Partially received", "部分收货"],
  fully_received: ["Fully received", "全部收货"],
  received: ["Received", "已收货"],
  ready_for_receiving: ["Ready to post", "待过账"],
  // "Not posted", as the receiving cards and filters say (design audit U-21).
  unposted: ["Not posted", "未过账"],
  posted: ["Posted", "已过账"],
  reversed: ["Reversed", "已冲销"],
  partial: ["Partial", "部分"],
  passed: ["Passed", "已通过"],
  failed: ["Failed", "未通过"],
  matched: ["Matched", "已匹配"],
  // Every difference on the match was approved; the variance stays on record.
  variance_approved: ["Variance approved", "差异已批准"],
  mismatch: ["Mismatch", "不一致"],
  not_matched: ["Not matched", "未匹配"],
  variance: ["Variance", "有差异"],
  exception: ["Exception", "异常"],
  disputed: ["Disputed", "有争议"],
  unavailable: ["Unavailable", "不可用"],
  active: ["Active", "启用"],
  inactive: ["Inactive", "停用"],
  available: ["Available", "可用"],
  quarantined: ["Quarantined", "隔离中"],
  on_hold: ["On hold", "已暂停"],
  // From Today's and the reports' own tables (design audit L6-14), where
  // held read 已暂停 and 已暂挂, fulfilled 已完成 and 已履约, exception 有差异
  // and partial 部分履约. Each code now has this one wording.
  held: ["Held", "已暂停"],
  overdue: ["Overdue", "已逾期"],
  confirmed: ["Confirmed", "已确认"],
  matching: ["Matching", "匹配中"],
  reviewed: ["Reviewed", "已复核"],
  in_progress: ["In progress", "进行中"],
  resolved: ["Resolved", "已解决"],
  recorded: ["Recorded", "已登记"],
  export_ready: ["Export ready", "可导出"],
  // An approved supplier invoice still to pay (the server's billPaymentStatus).
  to_pay: ["To pay", "待付款"],
  paid: ["Paid", "已付款"],
  partially_settled: ["Partly paid", "部分付款"],
  settled: ["Paid", "已结清"],
  credited: ["Credited", "已全额贷记"],
  void: ["Voided", "已作废"],
  voided: ["Voided", "已作废"],
  not_reserved: ["Not reserved", "未预留"],
  partially_reserved: ["Partially reserved", "部分预留"],
  fully_reserved: ["Reserved", "已预留"],
  reserved: ["Reserved", "已预留"],
  partially_allocated: ["Partially allocated", "部分分配"],
  ready_to_ship: ["Ready to ship", "可发货"],
  not_fulfilled: ["Not fulfilled", "未履约"],
  partially_fulfilled: ["Partially fulfilled", "部分履约"],
  fully_fulfilled: ["Fulfilled", "已履约"],
  fulfilled: ["Fulfilled", "已履约"],
  delivered: ["Delivered", "已交付"],
  // A sales order with nothing shipped and not all of it reserved, whether or
  // not stock covers it (db-sales-order-read-repository.mjs): said as the item
  // page says it.
  shortage_risk: ["To reserve", "待预留"],
  out_of_stock: ["Out of stock", "缺货"],
  below_safety_stock: ["Below safety stock", "低于安全库存"],
  below_reorder_point: ["Below reorder point", "低于再订货点"],
  ok: ["In stock", "库存正常"],
  high: ["High", "高"],
  medium: ["Medium", "中"],
  low: ["Low", "低"],
  unknown: ["Unknown", "未知"],
  // An issued customer invoice nothing has been received on yet (the
  // server's customerInvoicePaymentStatus; partly paid and paid are
  // partially_settled and settled).
  to_be_paid: ["To be paid", "待收款"],
};

// Where one document type words a shared code differently. "Issued" is 已下达
// for a purchase order (owner's terminology, 2026-11-05) but 已开具 for a
// customer invoice, as the finance pages say it. Every other type keeps the
// shared label.
const documentStatusCodes: Record<string, Record<string, [string, string]>> = {
  customer_invoice: {
    issued: ["Issued", "已开具"],
  },
  // As the shipment pages say it.
  shipment: {
    ready: ["Ready to post", "待过账"],
  },
};

// The label of a status on one type of document (the type codes Today's
// recent documents use, such as "customer_invoice"), or undefined when that
// type words the code as every other page does.
export function documentStatusLabel(documentType: string, code: string, language: string): string | undefined {
  const pair = documentStatusCodes[String(documentType || "").trim()]?.[String(code || "").trim()];
  return pair ? pair[language === "en-US" ? 0 : 1] : undefined;
}

// Inventory movement types, as the ledger records them.
const movementTypes: Record<string, [string, string]> = {
  // "Receipt", the app's word for a goods receipt everywhere else.
  receipt_posting: ["Receipt", "采购入库"],
  receipt: ["Receipt", "采购入库"],
  receipt_reversal: ["Receipt reversal", "收货冲销"],
  shipment_posting: ["Shipment", "销售出库"],
  outbound_posting: ["Shipment", "销售出库"],
  shipment_reversal: ["Shipment reversal", "出库冲销"],
  stock_transfer_in: ["Transfer in", "调拨入库"],
  stock_transfer_out: ["Transfer out", "调拨出库"],
  stock_transfer_reversal_in: ["Transfer reversal in", "调拨冲销入库"],
  stock_transfer_reversal_out: ["Transfer reversal out", "调拨冲销出库"],
  inventory_adjustment: ["Inventory adjustment", "库存调整"],
  inventory_adjustment_reversal: ["Adjustment reversal", "调整冲销"],
  adjustment: ["Inventory adjustment", "库存调整"],
  cycle_count_adjustment: ["Cycle count adjustment", "盘点调整"],
  opening_balance: ["Opening balance", "期初余额"],
  supplier_return_out: ["Supplier return", "供应商退货"],
  supplier_return_reversal: ["Supplier return reversal", "供应商退货冲销"],
  customer_return_quarantine_in: ["Customer return to quarantine", "客户退货入隔离"],
  customer_return_receipt_reversal: ["Customer return reversal", "客户退货冲销"],
  quarantine_release_out: ["Quarantine release out", "隔离释放出"],
  quarantine_release_available_in: ["Quarantine release in", "隔离释放入可用"],
};

// Reasons an inventory adjustment movement records, so opening stock does not
// read the same as a damage or shrinkage write-off.
const adjustmentReasons: Record<string, [string, string]> = {
  opening_balance: ["Opening stock", "期初库存"],
  found_stock: ["Found stock", "盘盈"],
  damage: ["Damage", "损坏"],
  shrinkage: ["Shrinkage", "损耗"],
  data_correction: ["Data correction", "数据更正"],
  quality_disposition: ["Quality disposition", "质量处置"],
  other: ["Other", "其他"],
};

export function movementTypeLabel(code: string, language: string, reason?: string | null): string {
  const index = language === "en-US" ? 0 : 1;
  const pair = movementTypes[String(code || "").trim()];
  const label = pair ? pair[index] : language === "en-US" ? "Inventory movement" : "库存移动";
  const reasonPair = String(code || "").trim() === "inventory_adjustment" ? adjustmentReasons[String(reason || "").trim()] : undefined;
  return reasonPair ? `${label} · ${reasonPair[index]}` : label;
}

// Statuses some older records store in Chinese, shown in today's words: an
// issued purchase order reads 已下达 (owner's terminology, 2026-11-05). The
// stored value does not change.
const storedChineseStatuses: Record<string, [string, string]> = {
  已发出: ["Issued", "已下达"],
  已审批: ["Approved", "已批准"],
};

export function statusCodeLabel(code: string, language: string): string | undefined {
  const key = String(code || "").trim();
  const pair = statusCodes[key] || storedChineseStatuses[key];
  return pair ? pair[language === "en-US" ? 0 : 1] : undefined;
}
