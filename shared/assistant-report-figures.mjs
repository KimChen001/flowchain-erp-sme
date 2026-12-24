// The report figures the assistant can be asked about ("Ask about this" on a
// KPI or a chart), each with what it is about. The dashboard shows the button
// for these ids only, the panel picks its starter questions by topic, and the
// server tells the model which tools read the figure (ai-assistant-v2-about-
// report.mjs). A figure no tool of the assistant can read has no topic, so it
// has no button: 'overview_activity' counts records by month.
const FIGURES = {
  purchase_spend: ['purchase_order_amount', 'procurement_spend_trend', 'procurement_supplier_pareto', 'procurement_spend_treemap', 'supplier_spend_treemap', 'overview_suppliers'],
  sales_orders: ['sales_order_amount', 'sales_order_count', 'sales_order_trend', 'sales_customer_pareto'],
  purchases_and_sales: ['overview_purchases_and_sales'],
  open_orders: ['open_po_count', 'overdue_open_po_count', 'procurement_po_status', 'procurement_lifecycle', 'procurement_value_bridge'],
  deliveries: ['on_time_receipt_rate', 'supplier_on_time', 'supplier_performance_matrix', 'supplier_scorecard', 'procurement_receipt_calendar'],
  supplier_invoices: ['invoice_amount', 'invoice_match_rate', 'invoices_awaiting_match', 'invoices_with_exception', 'finance_invoice_trend', 'finance_match_rate', 'finance_match_outcome', 'finance_invoice_flow', 'finance_variance_by_supplier', 'finance_invoice_status'],
  stock: ['inventory_on_hand', 'inventory_risk_sku', 'out_of_stock_sku', 'negative_atp_sku', 'low_stock_sku', 'overview_stock_status', 'inventory_on_hand_by_sku', 'inventory_stock_position', 'inventory_available_to_promise', 'inventory_stock_status', 'inventory_risk_matrix'],
  stock_value: ['stock_value', 'stock_cover_days', 'stock_unsold_value', 'inventory_value_by_cover', 'inventory_value_by_class', 'inventory_value_beyond'],
  sales_promises: ['shipped_on_time_rate', 'overdue_sales_order_count', 'sales_promised_dates'],
  open_sales: ['open_sales_demand', 'order_fulfillment_rate', 'sales_fulfillment', 'sales_shipped_in_full', 'sales_open_demand', 'sales_order_status'],
  suppliers: ['supplier_count', 'active_supplier_count', 'supplier_activity_heatmap'],
}

export const REPORT_FIGURE_TOPICS = Object.freeze(Object.keys(FIGURES))
const TOPIC_OF = new Map(Object.entries(FIGURES).flatMap(([topic, ids]) => ids.map((id) => [id, topic])))

/** What a report figure is about, or '' when the assistant cannot read it. */
export const reportFigureTopic = (figure) => TOPIC_OF.get(String(figure ?? '')) || ''

/** Stock is as it stands today: the dashboard's dates do not apply to it. */
export const reportFigureHasDates = (figure) => Boolean(reportFigureTopic(figure)) && !['stock', 'stock_value'].includes(reportFigureTopic(figure))
