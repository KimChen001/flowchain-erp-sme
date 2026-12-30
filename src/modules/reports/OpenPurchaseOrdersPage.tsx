import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ArrowDown, ArrowUp, ChevronsUpDown, X } from 'lucide-react';
import { apiJson } from '../../lib/api-client';
import { useI18n } from '../../i18n/I18n';
import { unitLabel } from '../../i18n/unitLabels';
import { formatCalendarDay, formatLocaleAmount } from '../../lib/format';
import { BusinessEntityLink } from '../../components/business/BusinessEntityLink';
import { exportWorkbookSheets } from '../../lib/excel/excelWorkbookService';
import { A, Card, Field } from '../../components/ui';
import { ListCard, ListSearchCard, ListStateBlock, ListStateRow, ResetButton, RowMenu, StatusChip, listHeadRowStyle, rowMenuItemClass, statusToneOf } from '../../components/ui/listLayout';
import { LoadingList } from '../../components/ui/loading';
import { tableBodyTextClass, thClass, thRightClass } from '../../components/ui/workbenchTable';
import { Reveal } from '../../components/motion/Motion';
import { ListPager } from '../procurement/listPaging';
import { DueStrip, type DueWindow } from './DueStrip';
import { ReportDateInput } from './ReportDateInput';

type Row = { id: string; orderNumber: string; supplier: string; supplierId: string; createdDate: string; dueDate: string; overdueDays: number | null; owner: string; ordered: number | null; received: number | null; remaining: number | null; unit: string; openLines?: number; lineCount?: number; amount: number | null; currency: string; status: string; isOpen: boolean; dataIncomplete: boolean };
type Report = { dueWindows: DueWindow[]; missingData: number; supplierOptions?: { id: string; name: string }[]; asOf: string; generatedAt: string; total: number; page: number; pageSize: number; pages: number; suppliers: string[]; currencies: string[]; rows: Row[]; exportRows?: Row[]; summary: { open: number; overdue: number; incomplete: number; totals: { currency: string; amount: number | null }[] } };
const zh: Record<string, string> = {
  'Enter a valid date range in YYYY-MM-DD format.': '请输入有效的日期范围，格式为 YYYY-MM-DD。',
  'Open orders by due date': '未结订单按到期时间', 'Due': '到期时间', 'Any time': '不限', 'Next 7 days': '7 天内', '8–14 days': '8–14 天', '15–21 days': '15–21 天', '22–28 days': '22–28 天', 'Later': '更晚', 'No date': '无日期',
  'Open purchase orders': '未结采购订单',
  'Export all results': '导出全部结果', 'Refresh': '刷新', 'More': '更多', 'Close': '关闭', 'Columns': '显示列', 'Order date from': '订单开始日期', 'Order date to': '订单结束日期',
  'Supplier': '供应商', 'All suppliers': '全部供应商', 'Currency': '币种', 'All currencies': '全部币种', 'Search PO, supplier or owner': '搜索订单、供应商或负责人',
  'Open orders': '未结订单', 'Overdue': '已逾期', 'Missing data': '资料不完整', 'All orders': '全部订单', 'Order scope': '订单范围',
  'Order amount': '订单金额', 'Unavailable': '暂无数据',
  'PO number': '采购单号', 'Order date': '订单日期', 'Next promised date': '最近承诺交期', 'Days overdue': '逾期天数', 'Ordered': '订购数量', 'Received': '已收数量', 'Remaining': '待收数量', 'Still to receive': '待收货', 'Unit': '单位', 'Owner': '负责人', 'Status': '状态', 'Actions': '操作', 'View order': '查看订单', 'Mixed units': '多种单位', 'Multiple SKUs': '多个 SKU',
  'Draft': '草稿', 'Pending approval': '待审批', 'Approved': '已批准', 'Issued': '已下达', 'Partially received': '部分收货', 'Fully received': '全部收货', 'Cancelled': '已取消', 'Closed': '已关闭', 'Completed': '已完成', 'Rejected': '已驳回', 'Unknown': '未知',
  'Loading report…': '正在加载报表…', 'Could not load report. Please retry.': '无法加载报表，请重试。', 'Could not export report. Please retry.': '无法导出报表，请重试。',
  'No orders match these filters.': '没有符合筛选条件的订单。',
  'Updated': '更新于', 'As of (workspace time)': '统计日期（工作区时间）', 'Metric definitions': '指标说明',
  'Open orders are committed purchase orders (approved, issued or partially received) that still have quantity to receive. Drafts, orders pending approval, and rejected, cancelled or fully received orders are excluded.': '未结订单是已承诺（已批准、已下达或部分收货）且仍有待收数量的采购订单，不含草稿、待审批、已驳回、已取消或已全部收货的订单。',
  'Overdue uses the earliest promised date of an outstanding line, falling back to the order expected date. Missing dates are unknown, not on time.': '逾期按待收货行的最早承诺交期计算，没有行承诺交期则使用订单预计日期；缺少交期不视为准时。',
  'Quantities use recorded purchase order receipts. Quantities of different SKUs or units are not added together. Amount is the full order amount, not the unpaid balance.': '数量来自采购订单已记账收货记录，不同 SKU 或不同单位的数量不相加。金额为完整订单金额，并非未付款余额。',
  'Date filters use the order date, or the creation date when no order date is recorded; orders with neither are left out of a date range. KPIs and exports include every matching order; pagination only changes the displayed rows.': '日期按订单日期筛选，没有订单日期时使用创建日期；两者都没有的订单不计入日期范围。指标与导出包含全部符合条件的订单，分页仅影响显示行。',
  'Purchase orders': '采购订单', 'Report scope': '报表范围', 'Generated at': '生成时间', 'Matching orders': '符合条件的订单', 'FX converted': '已做汇率换算', 'No': '否', 'Field': '字段', 'Definition': '说明', 'Scope': '范围',
};
// The table's columns, Status and the amount first after the order and its
// supplier; the order number opens the order, so there is no separate action
// column, and the table fits a 1440 px screen. "Still to receive" is the remaining quantity of a one-SKU order,
// or how many lines are open on an order of several SKUs, whose quantities are
// never added. The export keeps every field (EXPORT_COLUMNS).
type Column = { key: keyof Row; label: string; numeric?: boolean; sort?: keyof Row };
const columns: Column[] = [
  { key: 'orderNumber', label: 'PO number', sort: 'orderNumber' }, { key: 'supplier', label: 'Supplier', sort: 'supplier' }, { key: 'status', label: 'Status', sort: 'status' },
  { key: 'amount', label: 'Order amount', numeric: true }, { key: 'createdDate', label: 'Order date', sort: 'createdDate' }, { key: 'dueDate', label: 'Next promised date', sort: 'dueDate' },
  { key: 'overdueDays', label: 'Days overdue', numeric: true, sort: 'overdueDays' }, { key: 'remaining', label: 'Still to receive', numeric: true, sort: 'remaining' }, { key: 'owner', label: 'Owner', sort: 'owner' },
];
const EXPORT_COLUMNS: Column[] = [
  { key: 'orderNumber', label: 'PO number' }, { key: 'supplier', label: 'Supplier' }, { key: 'status', label: 'Status' }, { key: 'createdDate', label: 'Order date' }, { key: 'dueDate', label: 'Next promised date' },
  { key: 'overdueDays', label: 'Days overdue', numeric: true }, { key: 'ordered', label: 'Ordered', numeric: true }, { key: 'received', label: 'Received', numeric: true }, { key: 'remaining', label: 'Remaining', numeric: true },
  { key: 'unit', label: 'Unit' }, { key: 'amount', label: 'Order amount', numeric: true }, { key: 'currency', label: 'Currency' }, { key: 'owner', label: 'Owner' },
];
const statusLabels: Record<string, string> = { draft: 'Draft', pending_approval: 'Pending approval', approved: 'Approved', issued: 'Issued', partially_received: 'Partially received', fully_received: 'Fully received', cancelled: 'Cancelled', closed: 'Closed', completed: 'Completed', rejected: 'Rejected' };
const definitions = [
  'Open orders are committed purchase orders (approved, issued or partially received) that still have quantity to receive. Drafts, orders pending approval, and rejected, cancelled or fully received orders are excluded.',
  'Overdue uses the earliest promised date of an outstanding line, falling back to the order expected date. Missing dates are unknown, not on time.',
  'Quantities use recorded purchase order receipts. Quantities of different SKUs or units are not added together. Amount is the full order amount, not the unpaid balance.',
  'Date filters use the order date, or the creation date when no order date is recorded; orders with neither are left out of a date range. KPIs and exports include every matching order; pagination only changes the displayed rows.',
];
// Overdue is a part of the due strip, so it is no button here; orders with
// missing data get one only when there are some.
const SCOPES = [['open', 'Open orders'], ['all', 'All orders'], ['incomplete', 'Missing data']] as const;
// What the filter row holds, and its Reset clears; the scope and the due strip stand by the list.
const FILTERS = ['search', 'supplier', 'supplierId', 'currency', 'from', 'to'];
const DATE_ERROR = 'Enter a valid date range in YYYY-MM-DD format.';
const DUE_NAMES: Record<string, string> = { overdue: 'Overdue', d7: 'Next 7 days', d14: '8–14 days', d21: '15–21 days', d28: '22–28 days', later: 'Later', none: 'No date' };

export function OpenPurchaseOrdersPage() {
  const { language, locale, timezone, formatDateTime } = useI18n();
  const english = language !== 'zh-CN';
  // A recorded day (YYYY-MM-DD) in the workspace date format, read as that
  // calendar day; the export keeps the stored value.
  const day = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? formatCalendarDay(value, locale) : value;
  const t = (value: string) => english ? value : zh[value] || value;
  // Whole sentences with their figures, English and Chinese.
  const say = (englishText: string, chineseText: string) => english ? englishText : chineseText;
  const count = new Intl.NumberFormat(locale);
  const [params, setParams] = useSearchParams();
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState('');
  const [revision, setRevision] = useState(0);
  const [exporting, setExporting] = useState(false);
  // Opened from the page's menu: which columns the table shows, or what the figures count.
  const [panel, setPanel] = useState<'' | 'columns' | 'definitions'>('');
  const dataParams = new URLSearchParams(params);
  dataParams.delete('hiddenColumns');
  const query = dataParams.toString();
  const scope = params.get('scope') || (params.get('overdue') === 'true' ? 'overdue' : 'open');
  const hidden = (params.get('hiddenColumns') || '').split(',');
  const due = scope === 'overdue' ? 'overdue' : params.get('due') || '';
  const visible = columns.filter(column => column.key === 'orderNumber' || !hidden.includes(column.key));
  const number = (value: number | null) => value === null ? t('Unavailable') : value.toLocaleString(locale, { maximumFractionDigits: 4 });
  const money = (value: number | null, currency: string) => {
    if (value === null || !/^[A-Z]{3}$/.test(currency)) return t('Unavailable');
    return formatLocaleAmount(value, currency, locale);
  };
  // What is still to receive: the quantity of a one-SKU order in its unit, or
  // the lines still open on an order of several SKUs or units.
  const severalItems = (row: Row) => row.unit === 'multiple_skus' || row.unit === 'mixed';
  const stillToReceive = (row: Row) => {
    if (severalItems(row) && Number.isFinite(row.openLines)) {
      const open = Number(row.openLines);
      return say(`${count.format(open)} ${open === 1 ? 'line' : 'lines'} open`, `${count.format(open)} 行未收`);
    }
    if (severalItems(row)) return t(row.unit === 'mixed' ? 'Mixed units' : 'Multiple SKUs');
    if (row.remaining === null) return t('Unavailable');
    return `${number(row.remaining)}${row.unit && !severalItems(row) ? ` ${unitLabel(row.unit, language, row.remaining)}` : ''}`;
  };
  useEffect(() => {
    let active = true;
    setLoading(true); setError('');
    const dates = ['from', 'to'].map(key => new URLSearchParams(query).get(key) || '');
    const validDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
    if (dates.some(value => value && !validDay(value)) || (dates[0] && dates[1] && dates[0] > dates[1])) {
      setError(DATE_ERROR); setLoading(false); return;
    }
    apiJson<Report>(`/api/reports/open-purchase-orders?${query}`).then(value => { if (active) setReport(value); }).catch(() => { if (active) setError('Could not load report. Please retry.'); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, revision]);
  // The report keeps its own address: without `view` a link's last filter,
  // once cleared, would leave the dashboard in its place.
  const update = (edit: (next: URLSearchParams) => void, keepPage = false) => {
    const next = new URLSearchParams(params); if (!keepPage) next.delete('page');
    edit(next); next.set('view', 'orders');
    setParams(next, { replace: true });
  };
  const change = (key: string, value: string) => update(next => { if (value) next.set(key, value); else next.delete(key); }, key === 'hiddenColumns');
  const choose = (scopeKey: string, dueKey = '') => update(next => {
    for (const key of ['overdue', 'status', 'due']) next.delete(key);
    next.set('scope', scopeKey); if (dueKey) next.set('due', dueKey);
  });
  const chooseDue = (key: string) => key === due ? choose('open') : key === 'overdue' ? choose('overdue') : choose('open', key);
  // The supplier filter: by id; an older link's supplier name gives way to it.
  const chooseSupplier = (value: string) => update(next => { next.delete('supplier'); if (value) next.set('supplierId', value); else next.delete('supplierId'); });
  const supplierOptions = report?.supplierOptions || (report?.suppliers || []).map(name => ({ id: name, name }));
  // With one currency there is nothing to choose; a link that names one keeps it.
  const chooseCurrency = (report?.currencies || []).length > 1 || Boolean(params.get('currency'));
  const supplierLabel = supplierOptions.find(option => option.id === params.get('supplierId'))?.name || params.get('supplier') || '';
  const sort = (key: string) => update(next => {
    next.set('sort', key);
    next.set('direction', params.get('sort') === key && params.get('direction') === 'asc' ? 'desc' : 'asc');
  });
  const cell = (row: Row, key: keyof Row) => key === 'status' ? t(statusLabels[row.status] || 'Unknown') : key === 'unit' ? row.unit === 'mixed' ? t('Mixed units') : row.unit === 'multiple_skus' ? t('Multiple SKUs') : row.unit || t('Unavailable') : row[key] === null || row[key] === '' ? t('Unavailable') : row[key];
  const exportAll = async () => {
    setExporting(true); setExportError('');
    try {
      const exportParams = new URLSearchParams(params); exportParams.set('export', 'true');
      const result = await apiJson<Report>(`/api/reports/open-purchase-orders?${exportParams}`);
      const exportColumns = EXPORT_COLUMNS.filter(column => column.key === 'orderNumber' || !hidden.includes(column.key));
      const rows = (result.exportRows || []).map(row => Object.fromEntries(exportColumns.map(column => [t(column.label), cell(row, column.key)])));
      await exportWorkbookSheets('Open-Purchase-Orders', [
        { name: t('Purchase orders'), rows: rows.length ? rows : [{ [t('Scope')]: t('No orders match these filters.') }] },
        { name: t('Report scope'), rows: [{ [t('Generated at')]: result.generatedAt, [t('As of (workspace time)')]: result.asOf, [t('Matching orders')]: result.total, [t('Scope')]: t(({ open: 'Open orders', all: 'All orders', overdue: 'Overdue', incomplete: 'Missing data' } as Record<string, string>)[scope]), [t('Due')]: t(DUE_NAMES[due] || 'Any time'), [t('Order date from')]: params.get('from') || '', [t('Order date to')]: params.get('to') || '', [t('Supplier')]: supplierLabel || t('All suppliers'), [t('Currency')]: params.get('currency') || t('All currencies'), [t('Search PO, supplier or owner')]: params.get('search') || '', [t('FX converted')]: t('No') }] },
        { name: t('Metric definitions'), rows: definitions.map(value => ({ [t('Definition')]: t(value) })) },
      ], timezone);
    } catch { setExportError('Could not export report. Please retry.'); } finally { setExporting(false); }
  };
  const narrowed = FILTERS.filter(key => params.get(key)).length;
  // Between a phone and a wide screen the order date stands under the number,
  // the owner under the supplier and the days late under the promised date, and
  // on a tablet what is still to receive under the status, so the table fits.
  // A column that is hidden stays hidden there too.
  const shown = (key: string) => visible.some(column => column.key === key);
  const upToLaptop = 'sm:max-[1359px]:hidden';
  const under: Record<string, string> = { createdDate: upToLaptop, owner: shown('supplier') ? upToLaptop : '', overdueDays: shown('dueDate') ? upToLaptop : '', remaining: shown('status') ? 'sm:max-lg:hidden' : '' };
  const secondLine = (row: Row, key: string) => {
    const late = Number(row.overdueDays) || 0;
    const text = key === 'orderNumber' && shown('createdDate') && row.createdDate ? day(String(row.createdDate))
      : key === 'supplier' && shown('owner') && row.owner ? row.owner
      : key === 'dueDate' && shown('overdueDays') && late > 0 ? say(`${count.format(late)} ${late === 1 ? 'day' : 'days'} late`, `逾期 ${count.format(late)} 天`)
      : key === 'status' && shown('remaining') ? (severalItems(row) ? stillToReceive(row) : say(`${stillToReceive(row)} to receive`, `待收 ${stillToReceive(row)}`)) : '';
    return text ? <span className={`hidden text-xs font-normal ${key === 'status' ? 'pt-1 sm:max-lg:block' : 'sm:max-[1359px]:block'} ${key === 'dueDate' ? 'text-red-700' : 'text-slate-500'}`}>{text}</span> : null;
  };
  const totals = report ? report.summary.totals.map(total => money(total.amount, total.currency)) : [];
  return <section className="space-y-3" data-testid="open-purchase-orders-report">
    {/* The tab above names the page. */}
    <h1 className="sr-only">{t('Open purchase orders')}</h1>
    <ListSearchCard
      title={t('Search PO, supplier or owner')}
      activeFilters={narrowed - (params.get('search') ? 1 : 0)}
      actions={<>
        {narrowed > 0 && <ResetButton onClick={() => update(next => FILTERS.forEach(key => next.delete(key)))} />}
        <RowMenu label={t('More')} testId="report-more">
          <button type="button" className={rowMenuItemClass} disabled={loading || exporting || !report} onClick={() => void exportAll()}>{t('Export all results')}</button>
          <button type="button" className={rowMenuItemClass} onClick={() => setRevision(value => value + 1)}>{t('Refresh')}</button>
          <button type="button" className={rowMenuItemClass} onClick={() => setPanel('columns')}>{t('Columns')}</button>
          <button type="button" className={rowMenuItemClass} onClick={() => setPanel('definitions')}>{t('Metric definitions')}</button>
        </RowMenu>
      </>}
    >
      <Field label={t('Search PO, supplier or owner')}><input type="search" placeholder={t('Search PO, supplier or owner')} value={params.get('search') || ''} onChange={event => change('search', event.target.value)} /></Field>
      {/* A supplier is chosen by its id and shown by its current name, so a
          renamed supplier's older orders stay under it. */}
      <Field label={t('Supplier')}><select value={params.get('supplierId') || ''} onChange={event => chooseSupplier(event.target.value)}><option value="">{t('All suppliers')}</option>{supplierOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select></Field>
      {chooseCurrency && <Field label={t('Currency')}><select value={params.get('currency') || ''} onChange={event => change('currency', event.target.value)}><option value="">{t('All currencies')}</option>{(report?.currencies || []).map(value => <option key={value} value={value}>{value}</option>)}</select></Field>}
      <div className="flex items-center gap-1 text-xs text-slate-600"><span className="mr-0.5">{t('Order date')}</span><ReportDateInput className="h-8 w-24 !px-1 text-xs max-md:h-9" label={t('Order date from')} value={params.get('from') || ''} language={language} onChange={value => change('from', value)} /><span aria-hidden="true">–</span><ReportDateInput className="h-8 w-24 !px-1 text-xs max-md:h-9" label={t('Order date to')} value={params.get('to') || ''} language={language} onChange={value => change('to', value)} /></div>
    </ListSearchCard>
    {/* On request only, as on the dashboard: the table's columns, and what the figures count. */}
    <Reveal open={panel !== ''}><Card className="p-4" data-testid={panel === 'columns' ? 'open-po-columns' : 'metric-definitions'}>
      <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">{t(panel === 'columns' ? 'Columns' : 'Metric definitions')}</h2><button type="button" aria-label={t('Close')} onClick={() => setPanel('')} className="-mr-1 rounded-lg p-1.5 hover:bg-slate-100 max-sm:p-2.5"><X size={15} /></button></div>
      {panel === 'columns'
        ? <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">{columns.filter(column => column.key !== 'orderNumber').map(column => <label key={column.key} className="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" checked={!hidden.includes(column.key)} onChange={() => change('hiddenColumns', hidden.includes(column.key) ? hidden.filter(key => key !== column.key).join(',') : [...hidden.filter(Boolean), column.key].join(','))} />{t(column.label)}</label>)}</div>
        : <ul className="mt-2 list-disc space-y-1 pl-4 text-xs" style={{ color: A.sub }}>{definitions.map(value => <li key={value}>{t(value)}</li>)}</ul>}
    </Card></Reveal>
    {exportError && <p role="alert" className="px-1 text-xs" style={{ color: A.danger }}>{t(exportError)}</p>}
    {error ? <Card><ListStateBlock state="error" title={t(error)} onRetry={error === DATE_ERROR ? undefined : () => setRevision(value => value + 1)} /></Card>
      // The orders on screen stay there while a filter is applied to them.
      : !report ? <LoadingList figures={0} label={t('Loading report…')} testId="open-po-loading" /> : <div className={`space-y-3 transition-opacity duration-200 ${loading ? 'opacity-60' : ''}`} aria-busy={loading} data-testid="open-po-figures">
      {/* Also with no open order, while a part is chosen: the strip says what narrows the list. */}
      {(due || report.dueWindows.some(window => window.orders > 0)) && <DueStrip title={t('Open orders by due date')} windows={report.dueWindows} chosen={due} name={key => t(DUE_NAMES[key] || key)} format={value => count.format(value)} onChoose={chooseDue} />}
      <ListCard
        title={t('Open purchase orders')}
        left={<div className="flex rounded-lg p-0.5" style={{ background: A.gray5 }} role="group" aria-label={t('Order scope')}>{SCOPES.filter(([key]) => key !== 'incomplete' || report.missingData > 0 || scope === 'incomplete').map(([key, label]) => { const active = scope === key || (key === 'open' && scope === 'overdue'); return <button key={key} type="button" aria-pressed={active} onClick={() => choose(key)} className="whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition-colors" style={active ? { background: A.white, color: A.label, boxShadow: '0 1px 3px rgba(0,0,0,0.1)' } : { color: A.sub }}>{t(label)}{key === 'incomplete' ? ` ${count.format(report.missingData)}` : ''}</button>; })}</div>}
        right={<span className="text-xs tabular-nums" style={{ color: A.sub }} data-testid="open-po-total">{say(`${count.format(report.total)} ${report.total === 1 ? 'result' : 'results'}`, `${count.format(report.total)} 条结果`)}{totals.map(total => <span key={total} title={t('Order amount')}>{' · '}{total}</span>)}</span>}
      >
        <div className="overflow-x-auto"><table className={`w-full min-w-[600px] text-left sm:max-2xl:[&_:is(th,td)]:!px-2 sm:max-2xl:[&_tr>:first-child]:!pl-4 ${tableBodyTextClass}`} data-testid="open-po-table"><thead><tr style={listHeadRowStyle}>{visible.map(column => {
          const sortable = Boolean(column.sort);
          const sorted = column.sort && params.get('sort') === column.sort ? params.get('direction') === 'asc' ? 'ascending' : 'descending' : 'none';
          const SortIcon = sorted === 'ascending' ? ArrowUp : sorted === 'descending' ? ArrowDown : ChevronsUpDown;
          return <th key={column.key} aria-sort={sorted} className={`${column.numeric ? thRightClass : thClass} ${column.key === 'orderNumber' ? 'sticky left-0 z-20 bg-white' : ''} ${under[column.key] || ''}`} style={{ color: '#6b7280' }}>
            {sortable ? <button className={`inline-flex items-center gap-1 hover:text-slate-900 ${column.numeric ? 'flex-row-reverse' : ''}`} onClick={() => sort(String(column.sort))}>{t(column.label)}<SortIcon size={12} className={sorted === 'none' ? 'opacity-40' : 'text-blue-600'} aria-hidden /></button> : <span className="font-medium">{t(column.label)}</span>}
          </th>;
        })}</tr></thead><tbody>{!report.rows.length && <ListStateRow colSpan={visible.length} state="empty" detail={t('No orders match these filters.')} testId="open-po-empty" />}{report.rows.map(row => <tr key={row.id} className="border-t border-slate-100 transition-colors hover:bg-blue-50/40">{visible.map(column => <td key={column.key} className={`px-3 py-3 ${column.key === 'supplier' ? 'min-w-[9rem] max-w-[14rem]' : 'whitespace-nowrap'} ${column.numeric ? 'text-right tabular-nums' : ''} ${column.key === 'orderNumber' ? 'sticky left-0 bg-white z-10 font-medium' : ''} ${column.key !== 'overdueDays' ? '' : row.overdueDays ? 'text-red-700 font-semibold' : 'max-sm:!hidden'} ${under[column.key] || ''}`}>{column.key === 'orderNumber' ? <BusinessEntityLink entityType="purchase_order" entityId={row.id} number={row.orderNumber} returnLabel={t('Open purchase orders')}>{row.orderNumber}</BusinessEntityLink> : column.key === 'amount' ? money(row.amount, row.currency) : column.key === 'status' ? <StatusChip label={String(cell(row, column.key))} tone={statusToneOf(row.status)} /> : column.key === 'remaining' ? stillToReceive(row) : (column.key === 'createdDate' || column.key === 'dueDate') && row[column.key] ? day(String(row[column.key])) : column.key === 'overdueDays' && !row.overdueDays ? '' : column.numeric ? number(row[column.key] as number | null) : String(cell(row, column.key))}{secondLine(row, column.key)}</td>)}</tr>)}</tbody></table></div>
        <ListPager page={report.page} pageSize={report.pageSize} total={report.total} onPage={value => update(next => next.set('page', String(value)))} testId="open-po-pager" />
      </ListCard>
    </div>}
  </section>;
}
