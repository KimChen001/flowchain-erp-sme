// The fields of an item, in the order its page lists them, with their labels
// (translated by useMasterDataCopy). The item page and the item form share
// them. No item ID: the server makes it (design audit L4-20).
export const ITEM_FIELDS = [
  ["sku", "SKU 编码"],
  ["itemName", "物料名称"],
  ["shortName", "简称"],
  ["itemType", "物料类型"],
  ["category", "分类"],
  ["brand", "品牌"],
  ["specification", "规格型号"],
  ["baseUnit", "基本单位"],
  ["purchaseUnit", "采购单位"],
  ["defaultWarehouseId", "默认仓库"],
  ["taxCodeId", "税码"],
  ["safetyStock", "安全库存"],
  ["reorderPoint", "再订货点"],
  ["orderUpToLevel", "补货目标库存"],
  ["lotSize", "订货批量"],
  ["minimumOrderQuantity", "最小起订量"],
  ["purchaseLeadTimeDays", "采购提前期（天）"],
  ["barcode", "条码"],
  ["manufacturerPartNumber", "制造商料号"],
  ["comments", "管理备注"],
] as const;

export const ITEM_FIELD_LABELS: Record<string, string> = Object.fromEntries(ITEM_FIELDS);
