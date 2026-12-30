// React-free so it can be tested and reused outside components.
import { workspaceCopy } from "../../i18n/workspaceCopy";

// English source copy for the master data tables, with its Chinese
// translation. The adapter still stores a few status tokens in Chinese
// (启用, 冻结, 正常, ...), so those are listed too and either form renders in
// the active language.
const zh: Record<string, string> = {
  "Back to items": "返回物料", "Customer code": "客户编号", "Customer name": "客户名称", "Contact": "联系人", "Phone": "电话", "Address": "地址",
  "Credit status": "信用状态", "Payment terms": "付款条款", "Status": "状态", "Actions": "操作", "View details": "查看详情",
  "Details": "详情", "Yes": "是", "No": "否",
  "No customers yet. Create or import customers to continue.": "暂无客户。请新建或导入客户后继续。",
  "New customer": "新建客户", "Currency": "币种", "Email": "邮箱", "Save customer": "保存客户", "Cancel": "取消",
  // Customer editing (design audit L4-06, L4-18, L4-26).
  "Contact and address": "联系人与地址", "Payment and credit": "付款与信用", "Customer saved": "客户已保存",
  "The code cannot change once the customer exists.": "客户创建后不能修改编号。",
  "Edit": "编辑", "Edit customer": "编辑客户", "Country": "国家或地区", "Not set": "未设置", "Save changes": "保存修改",
  "A restricted customer's sales orders cannot be confirmed.": "信用受限的客户，其销售订单无法确认。",
  "Another customer already has this name: {codes}": "已有客户使用这个名称：{codes}",
  "Another item already has this name: {codes}": "已有物料使用这个名称：{codes}",
  "The SKU cannot change once the item exists.": "物料创建后不能修改 SKU。",
  "Saving…": "正在保存…", "Set inactive": "设为停用", "Set active": "设为启用", "Could not save the customer.": "客户保存失败。",
  "Could not change the customer status.": "客户状态修改失败。",
  "Template name": "模板名称", "Document type": "单据类型", "Default": "默认", "Custom": "自定义", "Last updated": "最近更新时间",
  "Preview": "预览", "Document type: {value}": "单据类型：{value}", "Updated: {value}": "更新时间：{value}",
  "Standard receiving slip": "标准入库单", "Purchase receipt / receiving slip": "采购收货单 / 入库单",
  "Standard delivery note": "标准发货单", "Sales shipment / delivery note": "销售出库单 / 发货单",
  "Standard proof of delivery": "标准签收单", "Proof of delivery": "签收单",
  "Warehouse code": "仓库编码", "Warehouse name": "仓库名称", "Zone": "库区", "Bin": "库位", "Capacity": "容量",
  "Utilization": "利用率", "Temperature requirement": "温控要求", "QA status": "质检状态", "Available": "可用", "Owner": "负责人",
  "Customer": "客户", "Payment term": "付款条款", "Suppliers": "供应商", "Customers": "客户", "Tax code": "税码", "Tax code name": "税码名称", "Tax rate": "税率", "Tax type": "税种", "Region": "区域", "Description": "描述",
  "Term code": "条款编码", "Term name": "条款名称", "Net days": "净账期天数", "Discount rule": "折扣规则", "Due date rule": "到期规则",
  "Due on receipt": "收到发票即到期", "Due {days} days after the invoice date": "发票日期后 {days} 天到期", "Net {days} days": "{days} 天账期",
  "Sales tax": "销售税", "Use tax": "使用税", "VAT": "增值税", "Input VAT": "进项税", "Output VAT": "销项税",
  "Exempt": "免税", "Zero-rated": "零税率",
  "Active": "启用", "Inactive": "停用", "Incomplete": "待完善", "Needs review": "待复核", "Frozen": "冻结",
  "Normal": "正常", "Restricted": "受限", "Pending assessment": "待评估",
  "Your session has expired. Sign in again to view master data.": "登录已失效，请重新登录后查看基础资料。",
  "You do not have permission to view master data.": "当前用户没有查看基础资料的权限。",
  "This master data page could not be found. Refresh and try again.": "未找到该基础资料页面，请刷新后重试。",
  "Master data could not be loaded. Try again later.": "基础资料加载失败，请稍后重试。",
  "Could not connect. Check your network and try again.": "无法连接，请检查网络后重试。",
  "Could not load items. Try again.": "物料加载失败，请重试。", "Could not save the item. Check the fields and try again.": "物料保存失败，请检查填写内容后重试。",
  "{count} incomplete": "{count} 条待完善", "{count} high risk": "{count} 个高风险", "{count} available": "{count} 个可用",
  "{count} need attention": "{count} 个需关注",
  "Export file created": "导出文件已生成",
  "Item name": "物料名称", "Category": "物料分类", "Specification": "规格型号", "Unit": "单位", "Default warehouse": "默认仓库",
  "Default bin": "默认库位", "Safety stock": "安全库存", "Maximum stock": "最大库存", "Reorder point": "再订货点",
  "Lead time (days)": "采购提前期（天）", "Batch managed": "批次管理", "Serial managed": "序列号管理", "QA required": "质检要求",
  "Default supplier": "默认供应商", "Default tax code": "默认税码",
  // The items list page.
  "New item": "新建物料", "Edit item": "编辑物料", "Search items": "搜索物料",
  // The item form.
  "Basic information": "基本信息", "Stock and reordering": "库存与补货", "Purchasing": "采购", "More details": "更多资料", "Brand, barcode, tax code, notes": "品牌、条码、税码、备注",
  "Purchasable": "可采购", "Inventory item": "库存物料", "Save item": "保存物料", "Item saved": "物料已保存",
  "Items": "物料总数", "{count} active": "{count} 个启用", "Inactive items": "停用物料",
  "Kept for history, not offered on new documents": "保留历史记录，新单据中不再提供",
  "No reorder point": "未设再订货点", "Active items the reorder list cannot check": "补货清单无法检查的启用物料",
  "not in the list": "不在列表中",
  "Suppliers for this item are added on each supplier's page, under Supplied items; Set as preferred there makes one the default.": "该物料的供应商在各供应商页面的“可供应物料”中添加；在那里点击“设为首选”即设为默认供应商。",
  "Open suppliers": "打开供应商列表",
  "Warehouses and their locations are added and edited in Settings › Warehouses & access.": "仓库及其库位在“设置 › 仓库与权限”中添加和编辑。",
  "Open Warehouses & access": "打开仓库与权限",
  "No warehouses yet. Add them in Settings › Warehouses & access.": "暂无仓库，请在“设置 › 仓库与权限”中添加。",
  "Bins listed here hold stock. To add a location before stock arrives, use Settings › Warehouses & access.": "这里列出存有库存的库位。如需在到货前新增库位，请到“设置 › 仓库与权限”。",
  "To change what prints, use Settings › Company & workspace › Documents.": "如需修改打印内容，请到“设置 › 公司与工作区 › 单据文件”。",
  "Open document settings": "打开单据设置",
  "No preferred supplier": "无首选供应商", "Active items without a supplier to order from": "没有可下单供应商的启用物料",
  "Item search": "物料查询", "Search items by SKU, name, status, type and category.": "按 SKU、名称、状态、类型和分类查询物料。",
  "Reset": "重置", "Export results": "导出当前结果", "Search": "搜索", "Type": "类型", "Filter by type": "按类型筛选",
  "All types": "全部类型", "Setup gap": "资料缺口", "Filter by setup gap": "按资料缺口筛选", "Filter by category": "按分类筛选", "All categories": "全部分类", "Item list": "物料列表",
  "{total} items, {shown} shown": "共 {total} 个物料，当前显示 {shown} 个", "MOQ": "最小起订量", "Preferred supplier": "首选供应商",
  "No items match these filters": "没有符合筛选条件的物料",
  "Create an item or import a file of items to get started.": "新建物料或导入物料文件即可开始。",
  "Uncategorized": "未分类", "Not set: the reorder list does not check this item": "未设置：补货清单不会检查该物料",
  "View": "查看", "Material": "物料", "Purchase unit": "采购单位",
  // The item detail footer.
  "Created: {by} · {at}": "创建：{by} · {at}", "Updated: {by} · {at}": "更新：{by} · {at}",
  "Safety stock / reorder point": "安全库存 / 再订货点", "Lead time": "提前期", "{count} days": "{count} 天",
  // The reference lists (customers, warehouses, tax codes, payment terms, print templates).
  "All statuses": "全部状态", "All QA statuses": "全部质检状态", "All document types": "全部单据类型",
  "{total} records, {shown} shown": "共 {total} 条，当前显示 {shown} 条", "1 record, {shown} shown": "共 1 条，当前显示 {shown} 条",
  "1 item, {shown} shown": "共 1 个物料，当前显示 {shown} 个", "No records match these filters": "没有符合筛选条件的记录",
  "Customer search": "客户查询", "Code, name, contact or phone": "编号、名称、联系人或电话", "Code, name, zone or owner": "编号、名称、区域或负责人", "Code, name, type or region": "编号、名称、类型或地区", "Code, name or description": "编号、名称或说明", "Template name or document type": "模板名称或单据类型", "Search customers by code, name, contact, phone, address or payment terms.": "按编号、名称、联系人、电话、地址或付款条款查询客户。",
  "Customer list": "客户列表", "Warehouse search": "仓库查询", "Search warehouses by code, name, zone, bin or owner.": "按编码、名称、库区、库位或负责人查询仓库。",
  "Warehouse list": "仓库列表", "No warehouses yet.": "暂无仓库。", "Tax code search": "税码查询",
  "Search tax codes by code, name, type, region or description.": "按编码、名称、税种、区域或描述查询税码。", "Tax code list": "税码列表",
  "No tax codes yet": "暂无税码", "Payment term search": "付款条款查询", "Search payment terms by code, name or description.": "按编码、名称或描述查询付款条款。",
  "Payment term list": "付款条款列表", "No payment terms yet": "暂无付款条款", "Print template search": "打印模板查询",
  "Search templates by name or document type.": "按名称或单据类型查询模板。", "Print template list": "打印模板列表", "No print templates yet.": "暂无打印模板。",
  // Locations / bins.
  "Bin search": "库位查询", "Bins come from posted stock: every bin that holds a stock record is listed, with its warehouse.": "库位来自已过账的库存：列出所有有库存记录的库位及其仓库。",
  "Refresh": "刷新", "Bin or warehouse": "库位或仓库", "Warehouse": "仓库", "All warehouses": "全部仓库", "Bin list": "库位列表",
  "{total} bins, {shown} shown": "共 {total} 个库位，当前显示 {shown} 个", "1 bin, {shown} shown": "共 1 个库位，当前显示 {shown} 个",
  "Read the first {count} stock records; bins beyond them are not listed.": "已读取前 {count} 条库存记录，之后的库位未列出。",
  "Loading bins…": "正在加载库位…", "Could not load the bins.": "库位加载失败。", "Try again": "重试",
  "No bins yet": "暂无库位",
  "A bin is listed once stock is received or opening stock is posted into it.": "库位在收货或期初库存过账后才会列出。",
  "SKUs": "SKU 数", "On hand": "在手", "No bin recorded": "未记录库位", "View stock": "查看库存",
  // Supplier prices: every item-supplier link, read only.
  "Supplier price search": "供应商价格查询",
  "Read only. Search every item's suppliers by item, supplier or supplier SKU.": "只读。按物料、供应商或供应商料号查询所有物料的供应商。",
  "Search supplier prices": "搜索供应商价格", "SKU, item, supplier or supplier SKU": "SKU、物料、供应商或供应商料号",
  "Supplier": "供应商", "All suppliers": "全部供应商", "Filter by supplier": "按供应商筛选",
  "Item": "物料", "All items": "全部物料", "Filter by item": "按物料筛选",
  "Supplier price list": "供应商价格列表", "{total} links, {shown} shown": "共 {total} 条供应关系，当前显示 {shown} 条",
  "1 link, {shown} shown": "共 1 条供应关系，当前显示 {shown} 条",
  "Supplier SKU": "供应商料号", "Reference price": "参考价格", "Preferred": "首选", "Approved": "已批准", "Not approved": "未批准", "Sourcing": "供货资质",
  "Hidden for your role": "你的角色不可见", "Not recorded": "未记录", "Reference prices are hidden for your role.": "你的角色看不到参考价格。",
  "Load {count} more": "再加载 {count} 条", "No supplier prices yet": "暂无供应商价格",
  "Link items to a supplier under Supplied items on the supplier's page, or import a file of item–supplier links.": "在供应商页的“可供应物料”中关联物料，或导入物料–供应商关系文件。",
  "No supplier prices match these filters": "没有符合筛选条件的供应商价格", "Reset the filters to see every link.": "重置筛选即可查看全部供应关系。",
  "Could not load supplier prices.": "供应商价格加载失败。", "Loading supplier prices…": "正在加载供应商价格…", "Loading item…": "正在加载物料…",
  "Not every link could be read at once. Choose a supplier or an item to see all of its links.": "供应关系过多，未能一次全部读取。选择供应商或物料即可查看其全部供应关系。",
};
const en = Object.fromEntries(Object.entries(zh).map(([english, chinese]) => [chinese, english]));

// Backend tax type codes (TaxCode.taxType). Unknown codes are shown as stored.
const TAX_TYPE_LABELS: Record<string, string> = {
  sales_tax: "Sales tax", use_tax: "Use tax", vat: "VAT", input_vat: "Input VAT", output_vat: "Output VAT",
  exempt: "Exempt", zero_rated: "Zero-rated",
};

export const NOT_PROVIDED = "—";

export function masterDataCopy(value: string, language: string, params: Record<string, string | number> = {}) {
  const translated = language === "en-US"
    ? en[value] || workspaceCopy(value, language)
    : zh[value] || value;
  return Object.entries(params).reduce((text, [key, param]) => text.replaceAll(`{${key}}`, String(param)), translated);
}

export function taxTypeLabel(value: string, language: string) {
  const code = String(value || "").trim();
  if (!code) return NOT_PROVIDED;
  return masterDataCopy(TAX_TYPE_LABELS[code.toLowerCase()] || code, language);
}

// Tax rates are stored as fractions with four decimals (0.0825), so two
// fraction digits in percent keep every stored digit (8.25%).
export function formatPercent(rate: number, locale: string) {
  if (!Number.isFinite(rate)) return NOT_PROVIDED;
  return new Intl.NumberFormat(locale || "en-US", { style: "percent", maximumFractionDigits: 2 }).format(rate);
}

export function dueDateRule(netDays: number, language: string) {
  if (!Number.isFinite(netDays)) return NOT_PROVIDED;
  return netDays === 0
    ? masterDataCopy("Due on receipt", language)
    : masterDataCopy("Due {days} days after the invoice date", language, { days: netDays });
}

// A payment term recorded only as its code ("NET30") reads as its rule; any
// other code is shown as it is. The stored value is never changed.
export function paymentTermLabel(value: string | null | undefined, language: string) {
  const text = String(value ?? "").trim();
  const net = /^NET\s?(\d+)$/i.exec(text);
  return net ? `${masterDataCopy("Net {days} days", language, { days: Number(net[1]) })} (${text})` : text;
}

export function orNotProvided(value: string | null | undefined) {
  const text = String(value ?? "").trim();
  return text || NOT_PROVIDED;
}
