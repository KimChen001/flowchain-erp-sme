// Why a receipt could not be saved, submitted or cancelled: the server's code,
// said in the interface language. The form checks most of these before it
// asks. No imports, so tests run it under Node
// (server/domain/stock-order-refusal-words.test.mjs).
export const RECEIVING_CODES: Record<string, readonly [english: string, chinese: string]> = {
  RECEIVING_CANCEL_REASON_REQUIRED: ["Give a reason for cancelling the receipt.", "请填写取消收货单的原因。"],
  RECEIVING_COMMAND_IN_PROGRESS: ["This is still being saved. Wait a moment, then refresh the page.", "正在保存，请稍候再刷新页面。"],
  RECEIVING_IMMUTABLE: ["This receipt was already submitted, posted or cancelled, so it can no longer be edited.", "该收货单已提交、过账或取消，不能再修改。"],
  RECEIVING_LINE_INVALID: ["A line is no longer on this purchase order. Reload the page and enter the receipt again.", "有明细已不在该采购订单上，请重新加载页面后再录入。"],
  RECEIVING_LINES_REQUIRED: ["Choose at least one line to receive.", "请至少选择一行收货。"],
  RECEIVING_OVER_RECEIPT: ["An accepted quantity is above what the order still expects.", "合格数量超过订单的待收数量。"],
  RECEIVING_PURCHASE_ORDER_NOT_RECEIVABLE: ["Goods can no longer be received on this purchase order. Check its status.", "该采购订单已不能收货，请查看其状态。"],
  RECEIVING_QUANTITY_REQUIRED: ["Enter an accepted quantity, a rejected quantity, or both.", "请填写合格数量或拒收数量。"],
  RECEIVING_REJECTION_REASON_REQUIRED: ["Give a reason for each rejected quantity.", "请为拒收数量填写原因。"],
  RECEIVING_VALIDATION_FAILED: ["Check the quantities and the arrival time. A quantity is 0 or more, with at most four decimals.", "请检查数量和到货时间。数量不能为负，最多四位小数。"],
  RECEIVING_WAREHOUSE_INVALID: ["The warehouse is no longer active. Choose another.", "该仓库已停用，请选择其他仓库。"],
  RECEIVING_WAREHOUSE_REQUIRED: ["Choose the warehouse that receives the goods.", "请选择收货仓库。"],
  RECEIVING_WORKFLOW_CONFLICT: ["This receipt was already submitted, posted or cancelled. Check where it stands.", "该收货单已提交、过账或取消，请查看当前状态。"],
};
