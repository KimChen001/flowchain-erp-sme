import { buildRuntimeGovernedReport, getRuntimeReportCatalog, reportSalesOrderIds } from '../domain/runtime-report-read-model.mjs'
import { readBusinessContext } from '../services/runtime-business-read-service.mjs'
import { buildOpenPurchaseOrdersReport } from '../domain/open-purchase-orders-report.mjs'
import { readTenantTimezone } from '../domain/tenant-timezone.mjs'
import { createSupplierScorecardReadService } from '../domain/supplier-scorecard.mjs'
import { getPrismaClient } from '../persistence/prisma-client.mjs'
import { ALLOCATION_READ_LIMIT } from '../repositories/repository-read-scope.mjs'
import { reportReadAccess, scopeBusinessContext, sendReadAccessError } from '../domain/report-read-access.mjs'
import { allocationTruncatedSubjects, createReorderListReadService } from '../domain/reorder-list-read-service.mjs'
import { buildRuntimeInventoryAllocation } from '../domain/runtime-inventory-allocation-read-model.mjs'
import { tenantCalendarDay } from '../domain/tenant-calendar-day.mjs'
import { readSalesPromises } from '../domain/sales-promises.mjs'
import { readStockFacts } from '../domain/stock-health.mjs'

// The dashboards with their own subject; any other subject reads as the overview.
const DASHBOARD_SUBJECTS = new Set(['overview', 'procurement', 'sales', 'inventory', 'finance', 'suppliers'])

export async function handleReportsAnalyticsRoute(ctx) {
  try { return await routeReports(ctx) } catch (error) { sendReadAccessError(ctx, error); return true }
}

async function routeReports(ctx) {
  const { req, res, url, send, readBody } = ctx
  // The business read context as the signed-in reader may see it, and the
  // unscoped context for each SKU's reserved and available quantity.
  // Inventory is read in the reader's warehouses only, so availability counts
  // every order's demand against the stock the reader may see.
  const readerContext = async (subject, input = {}, everyRow = false) => {
    const access = await reportReadAccess(ctx)
    const context = await readBusinessContext(ctx, { warehouseIds: access.warehouseIds })
    const scoped = scopeBusinessContext(context, access)
    const salesOrderGroups = await salesOrderSummary(subject, context, access)
    const details = salesOrderGroups && subject === 'sales' ? await salesOrderDetails(salesOrderGroups, input, everyRow, access) : null
    return { context: salesOrderGroups ? { ...scoped, salesOrderGroups, ...details } : scoped, allocationContext: context, warehouseIds: access.warehouseIds, access }
  }
  // A dashboard shows the first rows of its table and counts the rest. Every
  // row goes only with a download (export: true, as the open purchase orders
  // report has it): thousands of orders made each answer several megabytes.
  const answer = ({ exportRows, ...report }, wanted) => send(res, 200, wanted ? { ...report, exportRows } : report)
  // The context reads the latest 500 sales orders. When there are more, the
  // sales figures of the overview and sales dashboards (order count, amounts,
  // months, customers, status and shipping) come from the database's totals
  // over every order instead (summarizeOrdersForReport), so they are true. Left
  // out when the reader cannot read sales orders, or the totals cannot be
  // read: the dashboard then counts the orders read and says they were cut off.
  const salesOrderSummary = async (subject, context, access) => {
    const dashboard = DASHBOARD_SUBJECTS.has(subject) ? subject : 'overview'
    if (!['overview', 'sales'].includes(dashboard) || !access.collections.salesOrders || !ctx.identity?.tenantId) return null
    if (!(context.truncatedSubjects || []).some((entry) => entry?.subject === 'sales_orders')) return null
    const repository = ctx.repositories?.salesOrders
    if (typeof repository?.summarizeOrdersForReport !== 'function') return null
    try {
      const groups = await repository.summarizeOrdersForReport({ tenantId: ctx.identity.tenantId, timeZone: await readTenantTimezone(ctx) })
      return Array.isArray(groups) ? groups : null
    } catch {
      return null
    }
  }
  // The orders the sales dashboard's table lists, read for it: a customer's or
  // a month's orders were missing from the table when they were not among the
  // latest 500. A download reads every one, up to ALLOCATION_READ_LIMIT.
  // Without them the table lists the orders read, and the notice says so.
  const salesOrderDetails = async (groups, input, everyRow, access) => {
    const repository = ctx.repositories.salesOrders
    if (typeof repository.listOrdersByIds !== 'function' || !groups.every((group) => Array.isArray(group.orderIds))) return null
    const ids = reportSalesOrderIds(groups, input, { everyRow })
    try {
      const orders = await repository.listOrdersByIds({ tenantId: ctx.identity.tenantId, ids: ids.slice(0, ALLOCATION_READ_LIMIT) })
      return { salesOrderDetails: scopeBusinessContext({ salesOrders: orders }, access).salesOrders, salesOrderDetailsWhole: ids.length <= ALLOCATION_READ_LIMIT }
    } catch {
      return null
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/reports/open-purchase-orders') {
    if (ctx.repositories && !ctx.identity?.tenantId) { send(res, 403, { error: 'Workspace identity is required.' }); return true }
    const access = await reportReadAccess(ctx)
    if (!access.collections.purchaseOrders) { send(res, 403, { code: 'PERMISSION_DENIED', message: 'Your role cannot view purchase orders.', details: { permission: 'procurement.purchase_order.read' } }); return true }
    const repository = ctx.repositories?.procurementRuntime
    const rows = repository?.listForReport
      ? await repository.listForReport({ tenantId: ctx.identity?.tenantId })
      : !ctx.repositories && ctx.db ? (await readBusinessContext(ctx)).purchaseOrders : null
    const visibleRows = rows && !access.prices ? scopeBusinessContext({ purchaseOrders: rows }, { ...access, collections: {} }).purchaseOrders : rows
    if (!rows) { send(res, 503, { error: 'Purchase order reporting is unavailable.' }); return true }
    try {
      send(res, 200, buildOpenPurchaseOrdersReport(visibleRows, Object.fromEntries(url.searchParams.entries()), ctx.reportNow || new Date(), { timeZone: await readTenantTimezone(ctx) }))
    } catch (error) {
      if (error.code !== 'REPORT_DATE_RANGE_INVALID') throw error
      send(res, 422, { error: error.message, code: error.code })
    }
    return true
  }

  // Supplier delivery scorecard, measured against each line's original
  // promised date. ?from&to (YYYY-MM-DD, default the last 90 days), graceDays,
  // supplierId. The service checks the reader's permissions.
  if (req.method === 'GET' && url.pathname === '/api/reports/supplier-scorecard') {
    if (!ctx.identity?.authenticated || !ctx.identity.tenantId) { send(res, 401, { code: 'TENANT_CONTEXT_REQUIRED', message: 'An authenticated tenant context is required.' }); return true }
    try {
      const service = ctx.repositories?.supplierScorecard || createSupplierScorecardReadService({ prisma: await getPrismaClient(ctx.env || process.env) })
      send(res, 200, await service.read(Object.fromEntries(url.searchParams.entries()), { identity: ctx.identity }))
    } catch (error) {
      if (!error?.status) throw error
      send(res, error.status, { code: error.code || 'SUPPLIER_SCORECARD_FAILED', message: error.message, details: Array.isArray(error.details) ? error.details : [] })
    }
    return true
  }
  // Overdue counts use the workspace's calendar day. On-time deliveries count the
  // receipts in the reader's warehouses, as the supplier scorecard does.
  const reportOptions = async (allocationContext, warehouseIds) => ({ now: ctx.reportNow || new Date(), timeZone: await readTenantTimezone(ctx), allocationContext, warehouseIds })
  // The overview adds the reorder list's "order now" count, read as the
  // reorder list and Today read it, so the three agree. It is left out when
  // the reader cannot see stock or sees only some warehouses (the list does
  // not judge items then), or the database cannot be read.
  const overviewOptions = async (reader, subject) => {
    const options = await reportOptions(reader.allocationContext, reader.warehouseIds)
    if (subject === 'inventory') return { ...options, stockFacts: await stockFacts(reader, options) }
    if (subject === 'sales') return { ...options, salesPromises: await salesPromises(reader, options) }
    if (DASHBOARD_SUBJECTS.has(subject) && subject !== 'overview') return options
    const [reorder, promises] = await Promise.all([reorderSummary(reader, options), salesPromises(reader, options)])
    return { ...options, reorder, salesPromises: promises }
  }
  const reportPrisma = async () => {
    const env = ctx.env || process.env
    return ctx.reportsPrisma || ctx.inventoryPrisma || (env.DATABASE_URL ? await getPrismaClient(env) : null)
  }
  // What the inventory dashboard needs to value stock: each item's price and
  // selling pace. Without them it shows its quantity figures.
  const stockFacts = async ({ access }, { now, timeZone }) => {
    if (!access.collections.inventoryItems || !access.prices || !ctx.identity?.tenantId) return null
    try {
      const prisma = await reportPrisma()
      return prisma ? await readStockFacts({ prisma, tenantId: ctx.identity.tenantId, prices: access.prices, warehouseIds: access.warehouseIds ?? null, today: tenantCalendarDay(now, timeZone), timeZone }) : null
    } catch {
      return null
    }
  }
  // Orders judged against their promised dates, for the sales dashboard and
  // the overview. Without them the sales dashboard shows its figures on open
  // demand and shipping.
  const salesPromises = async ({ access }, { now, timeZone }) => {
    if (!access.collections.salesOrders || !ctx.identity?.tenantId) return null
    try {
      const prisma = await reportPrisma()
      return prisma ? await readSalesPromises({ prisma, tenantId: ctx.identity.tenantId, today: tenantCalendarDay(now, timeZone), timeZone }) : null
    } catch {
      return null
    }
  }
  const reorderSummary = async ({ allocationContext, access }, { now, timeZone }) => {
    if (!access.collections.inventoryItems || !ctx.identity?.tenantId) return null
    try {
      const prisma = await reportPrisma()
      if (!prisma) return null
      const list = await createReorderListReadService({ prisma }).read({
        tenantId: ctx.identity.tenantId,
        warehouseIds: access.warehouseIds ?? null,
        today: tenantCalendarDay(now, timeZone),
        timeZone,
        allocationRows: buildRuntimeInventoryAllocation(allocationContext).availability,
        showPurchaseOrders: Boolean(access.collections.purchaseOrders),
        showPurchaseRequests: Boolean(access.collections.purchaseRequests),
        truncatedSubjects: allocationTruncatedSubjects(allocationContext),
      })
      // The rows let the overview judge each item as the inventory warnings do
      // (shared/inventory-stock-signals.mjs).
      return list.scope?.kind === 'all_warehouses' ? { orderNow: list.summary.orderNow, rows: list.rows, notJudged: list.notJudged || [] } : null
    } catch {
      return null
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/reports-analytics') {
    const reader = await readerContext('overview')
    answer(buildRuntimeGovernedReport(reader.context, { subject: 'overview' }, await overviewOptions(reader, 'overview')), url.searchParams.get('export') === 'true')
    return true
  }

  if (req.method === 'GET' && url.pathname === '/api/reports/catalog') {
    send(res, 200, getRuntimeReportCatalog())
    return true
  }

  if (req.method === 'POST' && url.pathname === '/api/reports/query') {
    const body = await readBody(req)
    const reader = await readerContext(body?.subject, body, body?.export === true)
    answer(buildRuntimeGovernedReport(reader.context, body, await overviewOptions(reader, body?.subject)), body?.export === true)
    return true
  }

  const dashboardMatch = url.pathname.match(/^\/api\/reports\/(overview|procurement|sales|inventory|finance|suppliers)$/)
  if (req.method === 'GET' && dashboardMatch) {
    const { export: everyRow, ...filters } = Object.fromEntries(url.searchParams.entries())
    const reader = await readerContext(dashboardMatch[1], { subject: dashboardMatch[1], filters }, everyRow === 'true')
    answer(buildRuntimeGovernedReport(reader.context, { subject: dashboardMatch[1], filters }, await overviewOptions(reader, dashboardMatch[1])), everyRow === 'true')
    return true
  }

  return false
}
