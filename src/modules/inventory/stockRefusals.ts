// Why a transfer, count or adjustment could not be saved, posted, reversed or
// cancelled: the server's code, said in the interface language, whether it
// came with a plan or with the refused command. No imports, so tests run it
// under Node (server/domain/stock-order-refusal-words.test.mjs).
type Words = readonly [english: string, chinese: string];

export const STOCK_REFUSALS: Record<string, Words> = {
  ADJUSTMENT_ALREADY_POSTED: ["This adjustment is already posted.", "此调整单已过账。"],
  ADJUSTMENT_ALREADY_REVERSED: ["This adjustment is already reversed.", "此调整单已冲销。"],
  ADJUSTMENT_BALANCE_REQUIRED: ["Choose an existing stock record on each line. Only opening stock and found stock can add an item where there is none.", "请为每一行选择已有的库存记录。只有期初库存和盘盈可以在没有库存记录的位置新增物料。"],
  ADJUSTMENT_BELOW_RESERVED_NOT_SAFE: ["This would take a stock record below what is available or reserved.", "调整后库存会低于可用量或已预留数量。"],
  ADJUSTMENT_INVALID_STATE: ["This adjustment was already posted or cancelled, or is not marked ready. Check where it stands.", "此调整单已过账、已取消或尚未就绪，请查看当前状态。"],
  ADJUSTMENT_NEGATIVE_INVENTORY: ["Opening stock and stock at a new location must be above 0.", "期初库存和新库位的库存必须大于 0。"],
  ADJUSTMENT_NET_ZERO_NOT_ALLOWED: ["The lines for one stock record add up to no change.", "同一库存记录的调整行合计为零。"],
  ADJUSTMENT_OPENING_BALANCE_EXISTS: ["This item already has stock or stock history at this location, so opening stock cannot be recorded. Use another reason to correct it.", "该物料在此库位已有库存或库存历史，不能录入期初库存。请改用其他原因更正。"],
  ADJUSTMENT_REASON_REQUIRED: ["Choose a reason. The reason Other also needs a note.", "请选择原因；选择“其他”时还需填写备注。"],
  ADJUSTMENT_REVERSAL_NOT_SAFE: ["Reversing would take a stock record below what is available or reserved.", "冲销后库存会低于可用量或已预留数量。"],
  COUNT_BALANCE_CHANGED: ["Stock changed after the snapshot was taken. Start a new count.", "快照后库存已变化，请重新建立盘点。"],
  COUNT_BELOW_RESERVED_NOT_SAFE: ["The counted quantity is below what is reserved.", "实盘数量低于已预留数量。"],
  COUNT_INVALID_STATE: ["This count was already submitted, reviewed, posted or cancelled. Check where it stands.", "此盘点已提交、复核、过账或取消，请查看当前状态。"],
  COUNT_LINE_INCOMPLETE: ["Enter a counted quantity on every line.", "请为每一行录入实盘数量。"],
  COUNT_REVERSAL_UNSUPPORTED: ["A posted count cannot be reversed. Post an adjustment instead.", "已过账的盘点不能冲销，请改用库存调整。"],
  COUNT_REVIEW_REQUIRED: ["Review the count before posting it.", "过账前请先复核盘点。"],
  INVENTORY_OPERATIONS_CAPABILITY_NOT_AVAILABLE: ["Changing stock is turned off for this workspace. Ask an administrator to turn it on.", "当前工作区未开启库存操作，请联系管理员开启。"],
  INVENTORY_OPERATIONS_CONCURRENT_TRANSACTION_CONFLICT: ["This stock was being changed by someone else at the same moment. Try again.", "其他人正在同时更改这些库存，请重试。"],
  INVENTORY_OPERATION_INVALID_STATE: ["This transfer was already posted or cancelled, or is not marked ready. Check where it stands.", "此调拨单已过账、已取消或尚未就绪，请查看当前状态。"],
  INVENTORY_OPERATION_VERSION_CONFLICT: ["Someone else changed this first. Check what it says now, then try again.", "其他人先做了更改，请查看最新内容后重试。"],
  STOCK_COUNT_BELOW_RESERVED: ["The count is below what is reserved for orders. Release them on the sales orders first.", "数量低于已为订单预留的数量，请先在销售订单上取消预留。"],
  STOCK_COUNT_INVALID: ["Enter the counted quantity, 0 or more.", "请填写实际数到的数量，0 或更大。"],
  STOCK_COUNT_NOT_FOUND: ["This stock record is no longer there. Reload the page.", "这条库存记录已不存在，请刷新页面。"],
  STOCK_COUNT_SAME: ["The count is what is recorded already.", "数量和系统记录一样，不用改。"],
  STOCK_COUNT_STOCK_MOVED: ["This stock moved a moment ago. Check your count against what is recorded now.", "库存刚刚有变动，请对照现在的记录后再保存。"],
  STOCK_COUNT_WAITING: ["An adjustment of this stock is waiting already. Post or cancel it first.", "这里已有一张待过账的调整单，请先过账或取消它。"],
  TRANSFER_ALREADY_POSTED: ["This transfer is already posted.", "此调拨单已过账。"],
  TRANSFER_ALREADY_REVERSED: ["This transfer is already reversed.", "此调拨单已冲销。"],
  TRANSFER_INSUFFICIENT_AVAILABLE: ["The source location does not have enough stock available.", "调出库位的可用库存不足。"],
  TRANSFER_INVALID_ROUTE: ["Each line needs a target that differs from its source and a quantity above 0.", "每行的调入位置须与调出位置不同，数量须大于 0。"],
  TRANSFER_REVERSAL_NOT_SAFE: ["Reversing would take a stock record below what is available or reserved.", "冲销后库存会低于可用量或已预留数量。"],
  TRANSFER_SOURCE_BALANCE_NOT_FOUND: ["The source location holds no stock of this item.", "调出库位没有此物料的库存。"],
};
