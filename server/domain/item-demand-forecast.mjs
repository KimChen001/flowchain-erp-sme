import { addCalendarDays } from '../../shared/purchase-request-prefill.mjs'
import { findManyWithinLimit, requireTenantId } from '../repositories/repository-read-scope.mjs'
import { hasImportedLines, importedShippedLines } from './imported-shipped-lines.mjs'
import { FORECAST_HISTORY_DAYS, periodTotals } from './reorder-point-forecast.mjs'
import { QUANTITY_SCALE, shippedUnitsPerDay } from './reorder-point-suggestion.mjs'

// One item's demand for the Demand & forecast page (Inventory): its posted
// shipments as 7-day totals, and the forecast service's one-week-ahead
// forecast, for next week and for each of the last BACKTEST_WEEKS weeks as it
// would have been made then (the history cut just before that week). Read
// only: nothing is stored, and the reorder point changes only through the
// reorder list's confirm dialog.
//
// The service forecasts one step at a time (tools/forecast-service), so the
// past weeks are asked in the same call as next week: one series per week,
// at the median and at the 5-in-6 level the reorder point uses.
//
//   weeks      non-overlapping 7-day totals ending yesterday, oldest first,
//              from the item's first shipment on (periodTotals), in the
//              item's stock unit; WEEKS_SHOWN of them are returned
//   backtest   per past week: what shipped, the median and 5-in-6 forecasts
//              made before it, and the average of the 4 weeks before it
//   summary    WAPE (sum of |shipped - median| over sum shipped), the same
//              for the 4-week average, and how many weeks shipped no more
//              than the 5-in-6 forecast (the target is 5 of 6)
//
// No forecast, with a reason, when no service is configured, the service
// does not answer, fewer than MIN_FORECAST_WEEKS weeks remain, the shipment
// read was cut short, or the reader sees only some warehouses (shipments are
// read for the whole workspace, as on the reorder list).

export const WEEK_DAYS = 7
export const WEEKS_SHOWN = 52
export const BACKTEST_WEEKS = 12
export const MIN_FORECAST_WEEKS = 8
export const NAIVE_WEEKS = 4
export const UPPER_QUANTILE = 5 / 6
export const DEMAND_SHIPMENT_LINE_LIMIT = 200000
export const ITEM_DEMAND_REASONS = Object.freeze({
  notConfigured: 'not_configured',
  notEnoughHistory: 'not_enough_history',
  unavailable: 'forecast_unavailable',
  truncated: 'history_truncated',
  warehouseScope: 'warehouse_scope',
})

const round = (value) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Math.round(Math.max(0, Number(value)) * 100) / 100)
const sum = (values) => values.reduce((total, value) => total + value, 0)

// The item's 7-day totals ending yesterday, oldest first, as
// { start, end, shipped } in the stock unit.
export function weeklyDemand({ lines = [], stockUnit, today, timeZone, days = FORECAST_HISTORY_DAYS }) {
  const perDay = shippedUnitsPerDay({ lines, stockUnit, today, timeZone, days })
  const totals = periodTotals(perDay, WEEK_DAYS).map((value) => value / QUANTITY_SCALE)
  const yesterday = addCalendarDays(today, -1)
  return totals.map((shipped, index) => {
    const end = addCalendarDays(yesterday, -WEEK_DAYS * (totals.length - 1 - index))
    return { start: addCalendarDays(end, -(WEEK_DAYS - 1)), end, shipped: round(shipped) }
  })
}

export function summarizeBacktest(backtest = []) {
  const rows = backtest.filter((row) => row.median !== null && row.upper !== null)
  const shipped = sum(rows.map((row) => row.actual))
  const naiveRows = rows.filter((row) => row.naive !== null)
  const naiveShipped = sum(naiveRows.map((row) => row.actual))
  return {
    weeks: rows.length,
    wape: shipped > 0 ? sum(rows.map((row) => Math.abs(row.actual - row.median))) / shipped : null,
    naiveWape: naiveShipped > 0 ? sum(naiveRows.map((row) => Math.abs(row.actual - row.naive))) / naiveShipped : null,
    coveredWeeks: rows.filter((row) => row.actual <= row.upper).length,
    coverageTarget: UPPER_QUANTILE,
  }
}

// The forecasts for `weeks` (weeklyDemand's rows). client: the forecast
// service client (reorder-point-forecast.mjs), whose quantiles(series, q)
// resolves to { values, model } or { values: null, error }.
export async function forecastWeeklyDemand(weeks, { client, backtestWeeks = BACKTEST_WEEKS, minWeeks = MIN_FORECAST_WEEKS } = {}) {
  if (!client) return { status: 'unavailable', reason: ITEM_DEMAND_REASONS.notConfigured }
  const values = weeks.map((week) => week.shipped)
  if (values.length < minWeeks) return { status: 'unavailable', reason: ITEM_DEMAND_REASONS.notEnoughHistory, weeks: values.length, minWeeks }
  const origins = []
  for (let index = Math.max(minWeeks, values.length - backtestWeeks); index < values.length; index += 1) origins.push(index)
  const series = [...origins.map((index) => values.slice(0, index)), values]
  const [median, upper] = await Promise.all([client.quantiles(series, 0.5), client.quantiles(series, UPPER_QUANTILE)])
  if (!Array.isArray(median?.values) || !Array.isArray(upper?.values) || median.values.length !== series.length || upper.values.length !== series.length) {
    return { status: 'unavailable', reason: ITEM_DEMAND_REASONS.unavailable, error: median?.error || upper?.error || 'malformed reply' }
  }
  const backtest = origins.map((index, at) => ({
    start: weeks[index].start,
    end: weeks[index].end,
    actual: values[index],
    median: round(median.values[at]),
    upper: round(upper.values[at]),
    naive: index >= NAIVE_WEEKS ? round(sum(values.slice(index - NAIVE_WEEKS, index)) / NAIVE_WEEKS) : null,
  }))
  const lastEnd = weeks[weeks.length - 1].end
  return {
    status: 'ok',
    model: median.model || upper.model || null,
    next: { start: addCalendarDays(lastEnd, 1), end: addCalendarDays(lastEnd, WEEK_DAYS), median: round(median.values.at(-1)), upper: round(upper.values.at(-1)) },
    backtest,
    summary: summarizeBacktest(backtest),
  }
}

// Reads one item and its posted shipments over FORECAST_HISTORY_DAYS, scoped
// to the tenant, and returns the page's payload; null when there is no such
// withForecast false leaves the forecast out (null) unless there is a reason
// none can be made, so the page can show the weeks before the model answers.
// item.
export async function readItemDemand({ prisma, tenantId, itemId, warehouseIds = null, today, timeZone, forecastClient = null, withForecast = true }) {
  const scopedTenantId = requireTenantId({ tenantId })
  const item = await prisma.item.findFirst({ where: { tenantId: scopedTenantId, id: itemId }, select: { id: true, sku: true, name: true, unit: true } })
  if (!item) return null
  const base = { today, timeZone, item: { itemId: item.id, sku: item.sku, name: item.name, unit: item.unit }, historyDays: FORECAST_HISTORY_DAYS }
  const warehouses = await prisma.warehouse.findMany({ where: { tenantId: scopedTenantId }, select: { id: true } })
  const limited = Array.isArray(warehouseIds) && !(warehouses.length && warehouses.every((row) => warehouseIds.includes(row.id)))
  if (limited) return { ...base, weeks: [], historyWeeks: 0, forecast: { status: 'unavailable', reason: ITEM_DEMAND_REASONS.warehouseScope } }
  let truncated = false
  const from = new Date(`${addCalendarDays(today, -FORECAST_HISTORY_DAYS - 1)}T00:00:00Z`)
  const to = new Date(`${addCalendarDays(today, 1)}T12:00:00Z`)
  const limits = { limit: DEMAND_SHIPMENT_LINE_LIMIT, subject: 'shipment_lines', onTruncated: () => { truncated = true } }
  const [rows, importedLines] = await Promise.all([
    findManyWithinLimit(prisma.shipmentLine, {
      where: { itemId: item.id, shipment: { tenantId: scopedTenantId, postingStatus: 'posted', postedAt: { gte: from, lt: to } } },
      select: { id: true, unit: true, postedQuantity: true, shipment: { select: { postedAt: true } } },
      orderBy: [{ id: 'asc' }],
    }, limits),
    importedShippedLines(prisma, { tenantId: scopedTenantId, itemIds: [item.id], from, to, ...limits }),
  ])
  const lines = rows.map((line) => ({ unit: line.unit, quantity: Number(line.postedQuantity), postedAt: line.shipment?.postedAt?.toISOString?.() || null })).concat(importedLines)
  const weeks = weeklyDemand({ lines, stockUnit: item.unit, today, timeZone })
  const forecast = truncated
    ? { status: 'unavailable', reason: ITEM_DEMAND_REASONS.truncated }
    : withForecast || !forecastClient ? await forecastWeeklyDemand(weeks, { client: forecastClient }) : null
  return { ...base, weeks: weeks.slice(-WEEKS_SHOWN), historyWeeks: weeks.length, ...(hasImportedLines(importedLines) ? { includesImportedHistory: true } : {}), forecast }
}
