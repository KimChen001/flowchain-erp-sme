import { apiErrorView } from "../../lib/apiErrorText";
import { RECEIVING_CODES } from "./receivingRefusals";

// Errors from the purchasing endpoints in the interface language. The shared
// rules in src/lib/apiErrorText.ts cover sign-in, access, not found, conflicts
// and the network; this file adds the purchasing codes that have a sentence of
// their own, and keeps two status rules the purchasing pages relied on before
// the helpers were merged: a rejected input (400/422) and a server failure
// (500 and up) get a general sentence rather than the page's fallback.
export type ErrorPair = readonly [english: string, chinese: string];

const PURCHASING_CODES: Record<string, ErrorPair> = {
  ...RECEIVING_CODES,
  CAPABILITY_NOT_AVAILABLE: ["This action is turned off for this workspace. Ask an administrator to turn it on.", "当前工作区未开启此功能，请联系管理员开启。"],
  SYNC_VERSION_CONFLICT: ["This record was changed elsewhere. Reload it and try again.", "该记录已在别处被更改，请重新加载后重试。"],
  PURCHASE_ORDER_WORKFLOW_CONFLICT: ["This purchase order was changed elsewhere. Reload it and try again.", "该采购订单已在别处被更改，请重新加载后重试。"],
  PURCHASE_ORDER_VERSION_INVALID: ["This purchase order was changed elsewhere. Reload it and try again.", "该采购订单已在别处被更改，请重新加载后重试。"],
  PURCHASE_ORDER_NOT_FOUND: ["This purchase order is not available in this workspace.", "此工作区中找不到该采购订单。"],
  PURCHASE_ORDER_LINE_NOT_FOUND: ["This purchase order line no longer exists. Reload the order.", "该采购订单行已不存在，请重新加载订单。"],
  // Editing a draft order (decision OC8).
  PURCHASE_ORDER_NOT_DRAFT: ["Only a draft order can be edited. An order waiting for approval is returned for changes first.", "只有草稿订单可以修改。待审批的订单请先退回修改。"],
  PURCHASE_ORDER_QUANTITY_INVALID: ["Enter a quantity above 0, with at most four decimal places.", "请输入大于 0 的数量，最多四位小数。"],
  PURCHASE_ORDER_PRICE_INVALID: ["Enter a unit price above 0, with at most four decimal places.", "请输入大于 0 的单价，最多四位小数。"],
  PURCHASE_ORDER_LINE_REQUIRED: ["An order needs at least one line. Cancel the order instead.", "订单至少需要保留一行。如不再需要，请取消订单。"],
  PURCHASE_ORDER_DRAFT_UNCHANGED: ["Nothing has changed.", "没有需要保存的修改。"],
  PURCHASE_ORDER_NOT_ISSUED: ["The purchase order has not been issued yet.", "该采购订单尚未下达。"],
  // Closing what is left of one line.
  PURCHASE_ORDER_LINE_ALREADY_CLOSED: ["What was left of this line is already closed.", "该行的剩余数量已关闭。"],
  PURCHASE_ORDER_LINE_NOTHING_OPEN: ["Nothing is left to receive on this line.", "该行没有待收货的数量。"],
  PURCHASE_ORDER_LAST_OPEN_LINE: ["This is the only line still to arrive. Close the purchase order instead.", "这是唯一还有待收数量的行，请直接关闭采购订单。"],
  // Changing an approved or issued order (decisions OC1 to OC5).
  PURCHASE_ORDER_REVISION_PENDING: ["A change to this order is waiting for approval. Approve, reject or withdraw it first.", "该订单有变更正在等待审批，请先批准、驳回或撤回。"],
  PURCHASE_ORDER_REVISION_UNCHANGED: ["Nothing has changed.", "没有需要保存的修改。"],
  PURCHASE_ORDER_REVISION_OUTDATED: ["The order changed since this change was asked for. Reject it and ask for the change again.", "提出变更后订单又有改动，请驳回后重新提出。"],
  PURCHASE_ORDER_REVISION_DECIDED: ["This change was already decided.", "该变更已处理。"],
  PURCHASE_ORDER_REVISION_NOT_FOUND: ["This change is no longer on the order. Reload the order.", "订单上已没有该变更，请重新加载订单。"],
  PURCHASE_ORDER_REVISION_NOT_YOURS: ["Only the person who asked for this change can withdraw it.", "只有提出该变更的人可以撤回。"],
  PURCHASE_ORDER_REVISION_ALREADY_SENT: ["The supplier already has the latest version of this order.", "供应商已有该订单的最新版本。"],
  PURCHASE_ORDER_QUANTITY_BELOW_RECEIVED: ["The quantity cannot go below what was already received.", "数量不能少于已收数量。"],
  PURCHASE_ORDER_QUANTITY_BELOW_INVOICED: ["The quantity cannot go below what is already invoiced.", "数量不能少于已开票数量。"],
  PURCHASE_ORDER_PRICE_INVOICED: ["Part of this line is already invoiced at the current price. Lower it to the invoiced quantity and add a line at the new price.", "该行已有部分按现价开票。请把数量改为已开票数量，再按新单价新增一行。"],
  PURCHASE_ORDER_LINE_RECEIVED: ["Part of this line was received, so it cannot be removed. Lower its quantity to what was received.", "该行已有收货，不能移除。请把数量改为已收数量。"],
  PURCHASE_ORDER_LINE_INVOICED: ["This line is on a supplier invoice, so it cannot be removed.", "该行已有采购发票，不能移除。"],
  PURCHASE_ORDER_WAREHOUSE_RECEIVED: ["Goods were already received on this order, so its warehouse can no longer change.", "该订单已有收货，不能再更改收货仓库。"],
  PURCHASE_ORDER_ITEM_NOT_FOUND: ["Choose an active item for the new line.", "请为新增行选择启用的物料。"],
  PURCHASE_ORDER_PROMISE_CLOSED: ["Promised dates can no longer be changed on this order.", "该订单已不能修改承诺交期。"],
  PURCHASE_ORDER_LINE_ALREADY_RECEIVED: ["This line has been received in full, so its promised date cannot change.", "该行已全部收货，不能修改承诺交期。"],
  // Design audit C6: a reason to cancel, a price on every line, an active supplier.
  CANCEL_REASON_REQUIRED: ["Give a reason to cancel the request.", "请填写取消原因。"],
  PURCHASE_REQUEST_LINE_UNPRICED: ["A line has no price yet. Enter its estimated price before creating the purchase order.", "有采购行尚未填写价格，请先填写预计价格再生成采购订单。"],
  SUPPLIER_NOT_ACTIVE: ["A line's supplier is not active. Activate the supplier or choose another first.", "有采购行的供应商未启用，请先启用该供应商或改选其他供应商。"],
  DOWNSTREAM_OBJECT_ALREADY_EXISTS: ["This request already has an open purchase order or RFQ.", "该申请已有未结的采购订单或询价单。"],
  PURCHASE_ORDER_HAS_OPEN_RECEIPTS: ["This purchase order has receipts that are not posted yet. Post or cancel them first.", "该采购订单还有未过账的收货单，请先过账或取消。"],
  // Design audit L1-10 / L7-03: supplier invoices hold the order open.
  PURCHASE_ORDER_HAS_SUPPLIER_INVOICES: ["A supplier invoice is recorded against this purchase order, so it cannot be cancelled. Cancel the invoice first.", "该采购订单已登记供应商发票，不能取消。请先取消发票。"],
  PURCHASE_ORDER_HAS_INVOICE_EXCEPTIONS: ["A supplier invoice on this purchase order has a match difference still to review. Review it before closing the order.", "该采购订单的供应商发票还有待复核的匹配差异，请先复核再关闭订单。"],
  // No conversion between units is recorded, so lines and receipts are in the item's stock unit only.
  PURCHASE_UNIT_CONVERSION_MISSING: ["A line is in a unit other than its item's stock unit, and no conversion between the two is recorded. Request the item again in its stock unit.", "有采购行的单位不是该物料的库存单位，且未记录两者的换算关系。请按库存单位重新请购。"],
  RECEIVING_UNIT_MISMATCH: ["A line on this receipt is in a unit other than its item's stock unit, and no conversion is recorded, so it cannot be posted.", "该收货单有明细的单位不是物料的库存单位，且未记录换算关系，不能过账。"],
  // The shared rules call this "not turned on"; the purchasing pages have
  // always said "try again" here, so they keep it.
  FLOWCHAIN_POSTGRESQL_READ_MODEL_UNAVAILABLE: ["Purchasing records cannot be read right now. Try again shortly.", "采购记录加载失败，请稍后重试。"],
};

const INVALID: ErrorPair = ["Some details are not valid. Check them and try again.", "部分信息无效，请检查后重试。"];
const SERVER_FAILED: ErrorPair = ["The service is unavailable right now. Try again shortly.", "服务暂时不可用，请稍后重试。"];

/** The sentence to show for an error, in the interface language. */
export function procurementErrorText(error: unknown, language: string, fallback: ErrorPair, codes: Record<string, ErrorPair> = {}) {
  const status = typeof (error as { status?: unknown } | null)?.status === "number" ? (error as { status: number }).status : 0;
  const byStatus = status === 400 || status === 422 ? INVALID : status >= 500 ? SERVER_FAILED : fallback;
  return apiErrorView(error, language, byStatus, { ...PURCHASING_CODES, ...codes }).message;
}

/** The error's code and HTTP status for a title attribute, or undefined. */
export function procurementErrorCode(error: unknown) {
  const { code, status } = (error ?? {}) as { code?: unknown; status?: unknown };
  return [typeof code === "string" ? code : "", typeof status === "number" && status ? `HTTP ${status}` : ""].filter(Boolean).join(" · ") || undefined;
}
