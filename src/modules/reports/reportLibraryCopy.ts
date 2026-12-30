import { analyticsCopy } from './analyticsCopy';
import { currentChineseLabel } from '../../i18n/legacyTerms';
// Presentation copy only: report names and other user-owned values stay intact.
const english: Record<string, string> = {
  '标准报表': 'Standard reports', '我的报表': 'My reports', '团队共享': 'Team reports', '最近使用': 'Last opened',
  '报表库': 'Report library', '新建报表': 'New report', '创建报表': 'Create report', '报表': 'Report', '逾期采购订单': 'Overdue purchase orders', '销售订单履约': 'Sales order fulfillment',
  '库存风险': 'Inventory risk', '供应商概览': 'Supplier overview',
  '供应商回复': 'Supplier replies', '导出工作簿': 'Export as a workbook',
  '采购分析': 'Procurement analytics', '销售分析': 'Sales analytics', '库存分析': 'Inventory analytics', '发票分析': 'Invoice analytics', '供应商分析': 'Supplier analytics',
  '采购订单': 'Purchase orders', '销售订单': 'Sales orders', '库存余额': 'Inventory balances', '采购发票': 'Supplier invoices', '供应商': 'Suppliers',
  '采购申请': 'Purchase requests', '询报价': 'RFQs and quotations', '收货': 'Receiving',
  '报表名称': 'Report name', '主题': 'Subject', '创建人': 'Created by', '操作': 'Actions',
  '复制': 'Copy', '删除': 'Delete',
  '例如：华东逾期采购订单': 'For example: Overdue purchase orders', '展示方式': 'Show as', '表格': 'Table', '柱状图': 'Bar chart', '折线图': 'Line chart', '堆叠柱状图': 'Stacked bar chart', '环形图': 'Donut chart',
  '字段': 'Columns', '指标': 'Metrics', '取消': 'Cancel',
  '请填写报表名称': 'Enter a report name', '在报表库中创建': 'Created in the report library',
  '我的报表已创建': 'Report created', '报表已复制': 'Report copied',
  '业务编号': 'Business ID', '单据号': 'Document number', '供应商编号': 'Supplier code', '业务日期': 'Business date', '客户': 'Customer', '金额': 'Amount', '数量': 'Quantity', '状态': 'Status',
  '销售订单数量': 'Sales order count', '未履约销售需求': 'Unfulfilled sales demand', '采购订单金额': 'Purchase order amount', '未结 PO': 'Open POs',
  '在手库存': 'On-hand inventory', '库存风险 SKU': 'Inventory risk SKUs', '采购发票金额': 'Supplier invoice amount', '供应商数量': 'Supplier count',
  '无法加载报表库': 'Could not load the report library', '无法加载报表模板': 'Could not load report templates',
  '无法完成此操作': 'Could not complete this action', '重试': 'Retry',
};

export function reportLibraryCopy(source: string, language: string) {
  const value = currentChineseLabel(source);
  // Metric labels the server writes in English take their Chinese from the analytics copy.
  return language === 'en-US' ? english[value] || value : analyticsCopy(value, language);
}

// A builder column is named by its own entry, keyed by the catalog's field key,
// never through the label lookup above, where 供应商 is the Suppliers subject:
// the column holds one supplier ("Supplier"), the subject lists them all. Of
// the builder's columns only supplier shared a word with a subject name; each
// has its own entry so none can borrow one again. [English, Chinese].
export const REPORT_COLUMN_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  id: ['Business ID', '业务编号'], date: ['Business date', '业务日期'],
  supplier: ['Supplier', '供应商'], customer: ['Customer', '客户'],
  sku: ['SKU', 'SKU'], amount: ['Amount', '金额'],
  quantity: ['Quantity', '数量'], status: ['Status', '状态'],
};

export function reportColumnLabel(field: { key: string; label: string }, language: string) {
  const pair = REPORT_COLUMN_LABELS[field.key];
  return pair ? pair[language === 'en-US' ? 0 : 1] : reportLibraryCopy(field.label, language);
}
