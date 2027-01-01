import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { Card, Field, inputStyle } from '../../components/ui';
import { ListSearchCard, ResetButton } from '../../components/ui/listLayout';
import { AuditEntryList } from './AuditEntryList';
import { BusinessEntityLink } from '../../components/business/BusinessEntityLink';
import { businessEntityRouteRegistry, type BusinessEntityType } from '../../components/business/businessEntityRoutes';
import { AUDIT_PAGE, fetchSettingsAudit, type SettingsAuditEntry } from './settingsRuntime';
import WorkspaceSettings from './WorkspaceSettings';
import { useI18n } from '../../i18n/I18n';
import { auditEntityIdText, auditEntityLabel, auditSummaryText } from '../../i18n/auditSummaries';
import CustomFieldsSettings from './CustomFieldsSettings';
import { AiSettings, NumberingSettings, ReviewSettings } from './PolicySettings';

type NavigateFn = (moduleId: string, focusTarget?: { entityType: string; entityId: string } | null) => void;

// Audit modules and actions are stored codes ("ai_skill", "today_priorities");
// they are shown as words, with the code kept as a tooltip.
const AUDIT_MODULES: Record<string, [string, string]> = {
  settings: ['Settings', '设置'], ai: ['AI assistant', 'AI 助手'], ai_skill: ['AI assistant', 'AI 助手'], procurement: ['Purchasing', '采购'],
  purchasing: ['Purchasing', '采购'], receiving: ['Receiving', '收货'], inventory: ['Inventory', '库存'], sales: ['Sales', '销售'],
  finance: ['Payables & receivables', '应付与应收'], master_data: ['Master data', '基础资料'], 'master-data': ['Master data', '基础资料'],
  contracts: ['Contracts', '合同'], reports: ['Reports', '报表'], auth: ['Sign-in', '登录'], workspace: ['Workspace', '工作区'],
  ai_assistant: ['AI assistant', 'AI 助手'], 'ai-assistant': ['AI assistant', 'AI 助手'], 'ai-retrieval': ['AI assistant', 'AI 助手'],
  srm: ['Suppliers', '供应商'], procurement_receiving: ['Receiving', '收货'], sales_outbound: ['Sales', '销售'], returns: ['Returns', '退货'],
  automation: ['Standing instructions', '定时任务'], overview: ['Today', '今日'], 'action-drafts': ['Action drafts', '行动草稿'], 'user-data': ['Data import', '数据导入'], imports: ['Data import', '数据导入'],
  'universal-intake': ['Data import', '数据导入'], evidence: ['Evidence', '证据链'], notifications: ['Notifications', '通知'], 'exception-cases': ['Exception cases', '异常工单'], system: ['System', '系统'],
};
// What an audit row records, by its stored action code, for the row's
// tooltip. A code not listed reads as words in English and has no tooltip in
// Chinese; the row's summary already says what happened.
const AUDIT_ACTIONS: Record<string, [string, string]> = {
  session_created: ['Signed in', '已登录'], sign_in_link_requested: ['Sign-in link requested', '已申请登录链接'],
  sign_in_link_consumed: ['Sign-in link used', '已使用登录链接'], session_logout: ['Signed out', '已退出登录'], sessions_revoked: ['Signed-in sessions ended', '已结束登录会话'],
  profile_settings_updated: ['Profile updated', '已更新个人资料'], workspace_settings_updated: ['Workspace settings updated', '已更新工作区设置'],
  authorization_legacy_role_backfilled: ['Role assignments backfilled', '已补录角色分配'],
  create: ['Created', '已创建'], tier_change: ['Supplier tier changed', '已更改供应商分级'], owner_change: ['Supplier owner changed', '已更改供应商负责人'],
  automation_rule_created: ['Standing instruction set up', '已设置定时任务'], automation_rule_changed: ['Standing instruction changed', '已修改定时任务'],
  automation_rule_switched_on: ['Standing instruction switched on', '已开启定时任务'], automation_rule_switched_off: ['Standing instruction switched off', '已关闭定时任务'],
  automation_run_done: ['Standing instruction ran', '定时任务已运行'], automation_run_failed: ['Standing instruction did not finish', '定时任务没有完成'], automation_run_skipped: ['Standing instruction paused', '定时任务已暂停'],
  purchase_request_created: ['Purchase request created', '已创建采购申请'], purchase_request_updated: ['Purchase request updated', '已更新采购申请'],
  purchase_order_approve: ['Purchase order approved', '已批准采购订单'], purchase_order_issue: ['Purchase order issued', '已下达采购订单'], purchase_order_emailed: ['Purchase order emailed to the supplier', '已用邮件将采购订单发给供应商'],
  purchase_order_promised_dates_revised: ['Promised dates revised', '已修改承诺交期'],
  purchase_order_draft_edited: ['Draft edited', '已修改草稿'],
  purchase_order_line_closed: ['Line remainder closed', '已关闭行剩余数量'],
  purchase_order_revised: ['Purchase order changed', '已修改采购订单'], purchase_order_change_requested: ['Order change sent for approval', '订单变更已提交审批'],
  purchase_order_change_approved: ['Order change approved', '已批准订单变更'], purchase_order_change_rejected: ['Order change rejected', '已驳回订单变更'],
  purchase_order_change_withdrawn: ['Order change withdrawn', '已撤回订单变更'], purchase_order_revision_sent: ['Order revision sent to the supplier', '订单修订版已发给供应商'],
  purchase_order_imported: ['Open purchase order imported', '已导入未完成的采购订单'],
  purchase_order_history_removed: ['Imported order history removed', '已移除导入的历史采购订单'],
  sales_order_imported: ['Past sales order imported', '已导入历史销售订单'], sales_order_history_removed: ['Imported order history removed', '已移除导入的历史销售订单'],
  rejected_goods_replacement_asked: ['Supplier asked to replace rejected goods', '已请供应商补发拒收的货'], rejected_goods_taken_off_order: ['Rejected goods taken off the order', '拒收的货已从订单上减掉'],
  receiving_posted: ['Receipt posted', '收货单已过账'], receiving_reversed: ['Receipt reversed', '收货单已冲销'],
  supplier_invoice_created: ['Supplier invoice created', '已创建采购发票'], supplier_invoice_submitted: ['Supplier invoice submitted', '已提交采购发票'],
  supplier_invoice_matched: ['Supplier invoice matched', '采购发票已匹配'], supplier_invoice_approved: ['Supplier invoice approved', '已批准采购发票'],
  customer_invoice_created: ['Customer invoice created', '已创建销售发票'],
  inventory_adjustment_created: ['Inventory adjustment created', '已创建库存调整单'], inventory_adjustment_ready: ['Inventory adjustment ready', '库存调整单已就绪'],
  inventory_adjustment_posted: ['Inventory adjustment posted', '库存调整单已过账'], inventory_adjustment_reversed: ['Inventory adjustment reversed', '库存调整单已冲销'],
  stock_transfer_created: ['Stock transfer created', '已创建库存调拨'], stock_transfer_posted: ['Stock transfer posted', '库存调拨已过账'],
  cycle_count_created: ['Cycle count created', '已创建循环盘点'], cycle_count_posted: ['Cycle count posted', '循环盘点已过账'],
  create_sales_order_draft: ['Sales order draft created', '销售订单草稿已创建'], revise_sales_order_draft: ['Sales order draft revised', '销售订单草稿已修改'],
  confirm_sales_order: ['Sales order confirmed', '销售订单已确认'], hold_sales_order: ['Sales order put on hold', '销售订单已暂停'],
  resume_sales_order: ['Sales order resumed', '销售订单已恢复'], sales_order_cancelled: ['Sales order cancelled', '销售订单已取消'],
  sales_order_remainder_closed: ['Rest of a sales order closed', '销售订单剩余数量已关闭'], sales_order_reopened: ['Sales order reopened', '销售订单已重新打开'], sales_order_changed: ['Sales order changed', '销售订单已修改'],
  sales_inventory_reserved: ['Stock reserved for a sales order', '已为销售订单预留库存'], sales_reservation_released: ['Stock reservation released', '已释放库存预留'],
  shipment_draft_created: ['Shipment created', '发货单已创建'], shipment_draft_cancelled: ['Shipment cancelled', '发货单已取消'],
  sales_shipment_posted: ['Shipment posted', '发货单已过账'], sales_shipment_reversed: ['Shipment reversed', '发货单已冲销'],
  contract_created: ['Contract created', '已创建合同'], contract_updated: ['Contract updated', '已更新合同'], contract_activated: ['Contract activated', '合同已生效'],
  contract_terminated: ['Contract terminated', '合同已终止'], contract_renewed: ['Contract renewal started', '已开始续签合同'],
  ai_skill_answered: ['Assistant answered', '助手已回答'], ai_tool_invoked: ['Assistant read workspace data', '助手已读取工作区数据'],
  import_batch_committed: ['Data import committed', '数据导入已提交'], user_import_committed: ['Users imported', '已导入用户'],
};
const ACRONYMS: Record<string, string> = { ai: 'AI', po: 'PO', pr: 'PR', rfq: 'RFQ', grn: 'GRN', sku: 'SKU', id: 'ID' };
const humanizeCode = (code: string) => {
  const words = String(code || '').split(/[_.:-]+/).filter(Boolean).map((word) => ACRONYMS[word.toLowerCase()] || word);
  const text = words.join(' ');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
};

function Audit() {
  const { t, language, formatDateTime, formatNumber } = useI18n();
  const english = language === 'en-US';
  const moduleName = (code: string) => AUDIT_MODULES[code]?.[english ? 0 : 1] || humanizeCode(code);
  // Entity types (snake_case or class names) as words; session, link and
  // assistant skill ids and uuids are not shown (src/i18n/auditSummaries.ts).
  const entityName = (code: string) => auditEntityLabel(code, language);
  // A record id stays as recorded; an internal one is left out.
  const entityId = (type: string, id: string) => auditEntityIdText(type, id);
  // An action code as words, never the code itself (see AUDIT_ACTIONS).
  const actionName = (code: string) => AUDIT_ACTIONS[code]?.[english ? 0 : 1] || (english ? humanizeCode(code) : undefined);
  // A link from a record (a sales order's Related records) opens its entries:
  // ?entityType=&entityId=, with entityLabel naming it (its document number).
  // The filter is shown and can be removed.
  const [params, setParams] = useSearchParams();
  const recordType = params.get('entityType') || '', recordId = params.get('entityId') || '';
  const recordFilter = recordType && recordId ? { entityType: recordType, entityId: recordId } : null;
  // The record's document number, when the link gave it, names its rows too.
  const recordLabel = params.get('entityLabel') || '';
  const recordName = [entityName(recordType), recordLabel || entityId(recordType, recordId)].filter(Boolean).join(' ');
  const clearRecord = () => { const next = new URLSearchParams(params); for (const key of ['entityType', 'entityId', 'entityLabel']) next.delete(key); setParams(next, { replace: true }); };
  const [entries, setEntries] = useState<SettingsAuditEntry[]>([]); const [query, setQuery] = useState(''); const [module, setModule] = useState('');
  // Whether older entries may be left, and loading them.
  const [older, setOlder] = useState<'none' | 'more' | 'loading' | 'failed'>('none');
  useEffect(() => { let current = true; fetchSettingsAudit(recordFilter || {}).then(rows => { if (!current) return; setEntries(rows); setOlder(rows.length < AUDIT_PAGE ? 'none' : 'more'); }).catch(() => { if (current) { setEntries([]); setOlder('none'); } }); return () => { current = false; }; }, [recordType, recordId]);
  const loadOlder = () => { setOlder('loading'); fetchSettingsAudit(recordFilter || {}, entries[entries.length - 1]).then(rows => { setEntries(shown => [...shown, ...rows]); setOlder(rows.length < AUDIT_PAGE ? 'none' : 'more'); }).catch(() => setOlder('failed')); };
  const filtered = useMemo(() => entries.filter(e => (!module || e.module === module) && (!query || JSON.stringify(e).toLowerCase().includes(query.toLowerCase()))), [entries, query, module]);
  const under = (entry: SettingsAuditEntry) => {
    const type = entry.entity?.type || '', id = entry.entity?.id || '';
    const record = type ? [entityName(type), recordLabel && type === recordType && id === recordId ? recordLabel : entityId(type, id)].filter(Boolean).join(' ') : '';
    return [entry.actor?.name || t('settings.systemActor'), moduleName(entry.module), record].filter(Boolean).join(' · ');
  };
  const link = (entry: SettingsAuditEntry) => {
    const type = entry.entity?.type as BusinessEntityType | undefined;
    return entry.entity?.id && type && type in businessEntityRouteRegistry ? <BusinessEntityLink entityType={type} entityId={entry.entity.id}>{t('settings.openEntity')}</BusinessEntityLink> : null;
  };
  const reset = () => { setQuery(''); setModule(''); clearRecord(); };
  return <div className="space-y-5">
    <ListSearchCard title={t('settings.searchAudit')} activeFilters={(module ? 1 : 0) + (recordFilter ? 1 : 0)} actions={<ResetButton onClick={reset} />}>
      <Field label={t('settings.searchAudit')}><input aria-label={t('settings.searchAudit')} value={query} onChange={e => setQuery(e.target.value)} placeholder={t('settings.auditPlaceholder')} style={inputStyle} /></Field>
      <Field label={t('settings.moduleFilter')}><select aria-label={t('settings.moduleFilter')} value={module} onChange={e => setModule(e.target.value)} style={inputStyle}><option value="">{t('settings.allModules')}</option>{[...new Set(entries.map(e => e.module))].map(x => <option key={x} value={x}>{moduleName(x)}</option>)}</select></Field>
    </ListSearchCard>
    <Card className="overflow-hidden">
      {recordFilter && <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-xs" data-testid="audit-record-filter"><span className="text-slate-500">{english ? 'Showing entries for' : '仅显示此记录的审计条目：'}</span><button type="button" onClick={clearRecord} aria-label={english ? `Remove filter: ${recordName}` : `移除筛选：${recordName}`} className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 font-medium text-blue-700 hover:bg-blue-100">{recordName}<X size={12} aria-hidden /></button></div>}
      <AuditEntryList key={`${recordType}:${recordId}:${module}`} entries={filtered} loaded={entries.length} narrowed={Boolean(query || module)} older={older} onOlder={loadOlder} words={{ summary: (entry) => auditSummaryText(entry, language), action: (entry) => actionName(entry.action), under, link }} />
    </Card>
  </div>;
}

export default function SettingsPage({ initialView = 'company' }: { initialView?: string; onNavigate: NavigateFn }) {
  if (initialView === 'custom-fields') return <CustomFieldsSettings />;
  if (initialView === 'numbering') return <NumberingSettings />;
  if (initialView === 'review') return <ReviewSettings />;
  if (initialView === 'ai') return <AiSettings />;
  if (initialView === 'audit') return <Audit />;
  return <WorkspaceSettings view={initialView} />;
}
