import test from 'node:test';
import assert from 'node:assert/strict';
import { createDbProcurementRuntimeRepository } from '../repositories/db-procurement-runtime-repository.mjs';
import { createBusinessReadContextService } from '../services/business-read-context-service.mjs';
import { buildRuntimeGovernedReport } from './runtime-report-read-model.mjs';
import { buildRuntimeInventoryAllocation } from './runtime-inventory-allocation-read-model.mjs';

test('reporting inventory does not combine pieces, boxes and rolls into one stock total', () => {
  const report = buildRuntimeGovernedReport({ inventoryItems: [{ sku: 'A', onHandQuantity: 20, unit: 'pcs' }, { sku: 'B', onHandQuantity: 3, unit: 'box' }] }, { subject: 'inventory' });
  assert.equal(report.kpis.find(row => row.id === 'inventory_on_hand').value, null);
  assert.ok(report.limitations.includes('inventory_units_mixed'));
  assert.deepEqual(report.details.map(row => row.quantity), [20, 3]);
});

test('report runtime loads tenant-scoped requests, RFQs, receipts and invoice amounts instead of empty placeholders', async () => {
  const queries = [];
  const prisma = Object.fromEntries(Object.entries({
    purchaseRequest: [{ id: 'PR', status: 'submitted', currency: 'USD', amount: 40, lines: [] }],
    rfq: [{ id: 'RFQ', title: 'Widgets', status: 'active', sourceRequestId: 'PR', lines: [] }],
    supplierQuotation: [{ rfqId: 'RFQ' }, { rfqId: 'RFQ' }],
  }).map(([key, rows]) => [key, { findMany: async query => { queries.push(query); return rows; } }]));
  // Purchase orders, receipts and supplier invoices are read in SQL.
  const stored = {
    '"PurchaseOrder"': [{ id: 'PO', status: 'fully_received', currency: 'USD', amount: '120.0000' }],
    '"ReceivingDocument"': [{ id: 'GRN', poId: 'PO', status: 'received', postingStatus: 'unposted' }],
    '"SupplierInvoice"': [{ id: 'INV', relatedPoId: 'PO', relatedGrnId: 'GRN', totalAmount: '120.5000', currency: 'USD', status: 'submitted' }],
  };
  prisma.$queryRaw = async (statement, tenantId) => {
    const table = Object.keys(stored).find(name => statement.join('?').includes(`FROM ${name} `));
    if (!table) return [];
    queries.push({ where: { tenantId } });
    return stored[table];
  };
  const procurementRuntime = createDbProcurementRuntimeRepository({ prisma });
  const context = await createBusinessReadContextService({ repositories: { procurementRuntime } }).read({ tenantId: 'tenant-a' });
  assert.equal(queries.length, 6);
  for (const query of queries) assert.equal(query.where.tenantId, 'tenant-a');
  assert.equal(context.purchaseRequests[0].id, 'PR');
  assert.equal(context.rfqs[0].id, 'RFQ');
  assert.equal(context.rfqs[0].quoted, 2);
  assert.equal(context.receipts[0].poId, 'PO');
  assert.equal(context.supplierInvoices[0].receiptId, 'GRN');
  assert.ok(!context.dataLimitations.includes('invoice_runtime_has_no_records'));
  const report = buildRuntimeGovernedReport(context, { subject: 'finance' });
  assert.equal(report.kpis[0].value, 120.5);
  assert.equal(report.dataScope.currencyCode, 'USD');
});

test('received and rejected POs are not open; draft and cancelled sales do not inflate attention or demand', () => {
  const context = {
    purchaseOrders: ['fully_received', 'rejected', 'issued', 'partially_received', 'cancelled'].map((status, i) => ({ id: `PO-${i}`, status, currency: 'USD', lines: [] })),
    salesOrders: ['draft', 'cancelled', 'confirmed'].map((workflowStatus, i) => ({ id: `SO-${i}`, sku: 'SKU', workflowStatus, status: workflowStatus === 'cancelled' ? 'cancelled' : 'shortage_risk', statusLabel: '中文标签', orderedQty: 10, fulfilledQty: 0, reservedQty: 0, currency: 'USD' })),
    inventoryItems: [{ sku: 'SKU', onHandQuantity: 5, reservedQuantity: 0 }], items: [], suppliers: [], supplierInvoices: [],
  };
  const overview = buildRuntimeGovernedReport(context, { subject: 'overview' });
  assert.equal(buildRuntimeGovernedReport(context, { subject: 'procurement' }).kpis.find(row => row.id === 'open_po_count').value, 2);
  assert.equal(overview.attention.find(row => row.id === 'open_orders').count, 2);
  assert.equal(overview.attention.find(row => row.id === 'unfulfilled_sales').count, 1);
  const sales = buildRuntimeGovernedReport(context, { subject: 'sales' });
  assert.equal(sales.kpis.find(row => row.id === 'open_sales_demand').value, 10);
  assert.deepEqual(sales.details.map(row => row.status), ['draft', 'cancelled', 'shortage_risk']);
  assert.equal(buildRuntimeInventoryAllocation(context).availability[0].shortage, 5);
});

test('report pages describe their scope in customer-facing terms', async () => {
  const { dateRangeLabel } = await import('../../src/modules/reports/reportWorkbook.ts');
  const { analyticsCopy } = await import('../../src/modules/reports/analyticsCopy.ts');
  const context = {
    items: [{ sku: 'A', itemName: 'Valve', unit: 'pcs' }], inventoryItems: [{ sku: 'A', onHandQuantity: 4, reservedQuantity: 0, unit: 'pcs' }],
    purchaseOrders: [], salesOrders: [], suppliers: [], supplierInvoices: [], dataLimitations: ['warehouse_runtime_not_connected', 'bin_runtime_not_connected', 'receipt_runtime_has_no_records'],
  };
  const inventory = buildRuntimeGovernedReport(context, { subject: 'inventory' });
  // No date range and no company: nothing to show as "— — —".
  assert.deepEqual([inventory.dataScope.from, inventory.dataScope.to, inventory.dataScope.company], ['', '', null]);
  const english = value => analyticsCopy(value, 'en-US');
  assert.equal(dateRangeLabel('', '', english), 'All dates');
  assert.equal(dateRangeLabel('2026-09-01', '', english), 'From 2026-09-01');
  assert.equal(dateRangeLabel('', '2026-09-30', english), 'Through 2026-09-30');
  assert.equal(dateRangeLabel('2026-09-01', '2026-09-30', english), '2026-09-01 — 2026-09-30');
  assert.equal(dateRangeLabel('', '', value => analyticsCopy(value, 'zh-CN')), '全部日期');
  // The page shows each day in the workspace date format; the export keeps YYYY-MM-DD.
  const { formatCalendarDay } = await import('../../src/lib/format.ts');
  const day = (value) => formatCalendarDay(value, 'en-US');
  assert.equal(dateRangeLabel('2026-08-09', '2026-11-06', english, day), 'Aug 9, 2026 — Nov 6, 2026');
  assert.equal(dateRangeLabel('2026-09-01', '', english, day), 'From Sep 1, 2026');
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../../src/modules/reports/BiDashboard.tsx', import.meta.url), 'utf8');
  assert.match(source, /dateRangeLabel\(report\.dataScope\.from, report\.dataScope\.to, copy, \(day\) => formatCalendarDay\(day, locale\)\)/);
  // Inventory rows name the item and its unit; the SKU is the business ID, and the risk column says so.
  assert.deepEqual(inventory.details[0], { id: 'A', itemName: 'Valve', unit: 'pcs', quantity: 4, reserved: 0, available: 4, shortage: 0, availableToPromise: 4, stockStatus: 'ok', status: 'low' });
  assert.deepEqual(inventory.columnDefinitions.filter(column => ['id', 'status'].includes(column.key)).map(column => column.label), ['SKU', 'Risk']);
  // Warehouse and bin notes belong on the inventory dashboard only.
  assert.ok(inventory.warnings.includes('warehouse_runtime_not_connected'));
  const procurement = buildRuntimeGovernedReport(context, { subject: 'procurement' });
  assert.ok(!procurement.warnings.some(code => ['warehouse_runtime_not_connected', 'bin_runtime_not_connected'].includes(code)));
  assert.ok(procurement.warnings.includes('receipt_runtime_has_no_records'));
});
