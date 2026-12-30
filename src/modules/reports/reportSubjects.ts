// What a report can be about: its name, the page that draws it, what its id
// column holds, and the columns that page has for it. Of the catalog's eight
// columns a box is offered only for these; any other would change nothing.
// Import-free, so Node tests can read it (report-builder-subjects.test.mjs).
export type ReportSubject = { label: string; route: string; id: string; columns: string[] };

export const REPORT_SUBJECTS: Record<string, ReportSubject> = {
  purchase_orders: { label: "采购订单", route: "/app/reports/procurement", id: "单据号", columns: ["id", "date", "supplier", "amount", "quantity", "status"] },
  sales_orders: { label: "销售订单", route: "/app/reports/sales", id: "单据号", columns: ["id", "date", "customer", "sku", "amount", "quantity", "status"] },
  inventory_balances: { label: "库存余额", route: "/app/reports/inventory", id: "SKU", columns: ["id", "quantity", "status"] },
  supplier_invoices: { label: "采购发票", route: "/app/reports/finance", id: "单据号", columns: ["id", "date", "supplier", "amount", "status"] },
  suppliers: { label: "供应商", route: "/app/reports/suppliers", id: "供应商编号", columns: ["id", "supplier", "status"] },
};
