import { humanizeAuditCode, isInternalAuditId } from "./auditSummaries.ts";
import { statusCodeLabel } from "./statusLabels.ts";

// An audit entry keeps the record as it was before and after. The audit log
// shows only the fields that differ, by name, with internal ids, versions and
// checksums left out; the whole record stays one click further.

type Pair = readonly [string, string];
const FIELD_LABELS: Record<string, Pair> = {
  name: ["Name", "名称"], description: ["Description", "说明"], code: ["Code", "编码"], number: ["Number", "编号"], status: ["Status", "状态"], active: ["Active", "启用"], enabled: ["On", "启用"],
  role: ["Role", "角色"], roleLabel: ["Role name", "角色名称"], roleIds: ["Roles", "角色"], permissionCodes: ["Permissions", "权限"], authority: ["Access rules", "权限来源"],
  email: ["Email", "邮箱"], phone: ["Phone", "电话"], contact: ["Contact", "联系人"], address: ["Address", "地址"], jobTitle: ["Job title", "职位"], languagePreference: ["Language", "语言"], approvalEmailsEnabled: ["Approval emails", "审批邮件"],
  profileCompletedAt: ["Profile completed", "资料完成时间"], warehouseScopes: ["Warehouse access", "仓库权限"], defaultWarehouseId: ["Default warehouse", "默认仓库"], accessLevel: ["Access", "权限级别"],
  workflowStatus: ["Workflow status", "流程状态"], reservationStatus: ["Reservation status", "预留状态"], fulfillmentStatus: ["Fulfillment status", "履约状态"], postingStatus: ["Posting status", "过账状态"],
  poStatus: ["Purchase order status", "采购订单状态"], poWorkflowStatus: ["Purchase order workflow", "采购订单流程状态"], poFulfillmentStatus: ["Purchase order receiving", "采购订单收货状态"],
  invoiceStatus: ["Invoice status", "发票状态"], payableStatus: ["Payable status", "应付状态"], disputeStatus: ["Dispute status", "争议状态"], matchStatus: ["Match status", "匹配状态"],
  lines: ["Lines", "明细行"], items: ["Items", "物料"], quantity: ["Quantity", "数量"], onHandQuantity: ["On hand", "现有库存"], availableQuantity: ["Available", "可用库存"], reservedQuantity: ["Reserved", "预留数量"],
  unit: ["Unit", "单位"], unitPrice: ["Unit price", "单价"], currency: ["Currency", "币种"], amount: ["Amount", "金额"], total: ["Total", "总额"], totalAmount: ["Total", "总额"], subtotalAmount: ["Subtotal", "小计"], taxAmount: ["Tax", "税额"], originalAmount: ["Original amount", "原金额"], outstandingAmount: ["Outstanding", "未付金额"], approvedCreditAmount: ["Approved credit", "已批准贷项"],
  supplierName: ["Supplier", "供应商"], customerName: ["Customer", "客户"], itemName: ["Item", "物料"], sku: ["SKU", "SKU"], warehouseName: ["Warehouse", "仓库"], paymentTerms: ["Payment terms", "付款条款"],
  invoiceNumber: ["Invoice number", "发票编号"], obligationNumber: ["Payable number", "应付编号"], orderNumber: ["Order number", "订单编号"], documentNumber: ["Document number", "单据编号"],
  invoiceDate: ["Invoice date", "发票日期"], dueDate: ["Due date", "到期日"], expectedDate: ["Expected date", "预计日期"], transactionDate: ["Transaction date", "交易日期"], startDate: ["Start date", "开始日期"], endDate: ["End date", "结束日期"],
  reason: ["Reason", "原因"], comment: ["Comment", "备注"], notes: ["Notes", "备注"], note: ["Note", "备注"], decision: ["Decision", "决定"], tier: ["Tier", "分级"], priority: ["Priority", "优先级"],
  reorderPoint: ["Reorder point", "补货点"], safetyStock: ["Safety stock", "安全库存"], leadTimeDays: ["Lead time (days)", "交期（天）"], minimumOrderQuantity: ["Minimum order", "最小起订量"], preferred: ["Preferred", "首选"],
  resolved: ["Resolved", "已解决"], recordCount: ["Records", "记录数"], fieldCount: ["Fields", "字段数"], rowCount: ["Rows", "行数"], columnCount: ["Columns", "列数"], suggestionCount: ["Suggestions", "建议数"], optionCount: ["Options", "选项数"],
  valid: ["Valid", "有效"], warnings: ["Warnings", "提醒"], errors: ["Errors", "错误"], excluded: ["Excluded", "已排除"], batchType: ["Import type", "导入类型"], recordType: ["Record type", "记录类型"], sourceType: ["Source type", "来源类型"], sourceFormat: ["File format", "文件格式"], selectedSheet: ["Sheet", "工作表"], headerRowNumber: ["Header row", "表头行"],
  entityType: ["Record type", "记录类型"], fieldKey: ["Field", "字段"], dataType: ["Value type", "值类型"], direction: ["Direction", "方向"], counterpartyName: ["Counterparty", "对方"], bankReference: ["Bank reference", "银行参考号"], customerReference: ["Customer reference", "客户参考号"], failureCode: ["Problem", "问题"],
};
// Fields that say nothing to a reader: record ids, versions, checksums, and
// what the server keeps about the request itself.
const HIDDEN_FIELDS = /^(id|tenantId|version|lockVersion|createdAt|updatedAt|request|requestId|authorization|idempotencyKey|commandType|parserVersion|sourceSignature|mimeType|sizeBytes)$|(Hash|Sha256|Signature)$/;
const LISTED_IDS = new Set(["roleIds", "defaultWarehouseId"]);

export type AuditValueText = { count: (n: number) => string; changed: (text: string) => string; yes: string; no: string; dateTime: (iso: string) => string; number: (n: number) => string };
export type AuditChange = { field: string; label: string; before: string; after: string };
type Fields = Record<string, unknown>;

const isRecord = (value: unknown): value is Fields => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const empty = (value: unknown) => value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length);
const same = (left: unknown, right: unknown) => (empty(left) && empty(right)) || JSON.stringify(left) === JSON.stringify(right);

function label(field: string, language: string) {
  const pair = FIELD_LABELS[field];
  return pair ? pair[language === "en-US" ? 0 : 1] : humanizeAuditCode(field);
}

function valueText(field: string, value: unknown, language: string, text: AuditValueText): string {
  if (empty(value)) return "—";
  if (typeof value === "boolean") return value ? text.yes : text.no;
  if (typeof value === "number") return text.number(value);
  if (Array.isArray(value)) {
    const words = value.every((entry) => typeof entry === "string" || typeof entry === "number") && !value.some((entry) => isInternalAuditId(String(entry)));
    return words && value.length <= 6 ? value.map((entry) => valueText(field, entry, language, text)).join(", ") : text.count(value.length);
  }
  if (isRecord(value)) return text.count(Object.keys(value).length);
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw) && !Number.isNaN(new Date(raw).getTime())) return text.dateTime(raw);
  if (/status$|^decision$|^role$|^accessLevel$/i.test(field)) return statusCodeLabel(raw, language) || humanizeAuditCode(raw);
  return raw;
}

// The fields that differ between the record before and after, one level into
// a nested record. Nothing before: what was recorded.
export function auditChanges(before: unknown, after: unknown, language: string, text: AuditValueText, depth = 0): AuditChange[] {
  const left = isRecord(before) ? before : {};
  const right = isRecord(after) ? after : {};
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap((field) => {
    const [was, is] = [left[field], right[field]];
    if (HIDDEN_FIELDS.test(field) || same(was, is)) return [];
    if (depth === 0 && (isRecord(was) || empty(was)) && (isRecord(is) || empty(is))) {
      return auditChanges(was, is, language, text, 1).map((change) => ({ ...change, field: `${field}.${change.field}`, label: `${label(field, language)} · ${change.label}` }));
    }
    // An internal id names nothing a person knows; one that is a choice still says it changed.
    if (/Id$/.test(field) && [was, is].every((value) => empty(value) || isInternalAuditId(String(value))) && !LISTED_IDS.has(field)) return [];
    const show = (value: unknown) => (!empty(value) && typeof value === "string" && isInternalAuditId(value) ? text.count(1) : valueText(field, value, language, text));
    const [from, to] = [show(was), show(is)];
    return [{ field, label: label(field, language), before: from, after: from === to ? text.changed(to) : to }];
  });
}
