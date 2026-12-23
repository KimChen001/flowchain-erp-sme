// What the open page shows, for the pages no tool reads: "Explain this page"
// on Demand & forecast had only the page's method to go by, and the answer
// could name no item and no forecast (2026-12-22). Read here with the page's
// own functions and the asking user's access, never taken from the client,
// which sends only the page's id and the item open on it.
import { aiToolRef } from './ai-read-tool-contract.mjs'
import { IMPORTED_SHIPMENTS_NOTE } from './imported-shipped-lines.mjs'
import { readItemDemand } from './item-demand-forecast.mjs'
import { readDemandOverview } from './item-demand-overview.mjs'
import { forecastClientFromEnv } from './reorder-point-forecast.mjs'
import { reportReadAccessFor } from './report-read-access.mjs'

const text = (value) => String(value ?? '').trim()
const share = (value) => (value === null || value === undefined || !Number.isFinite(value) ? null : Math.round(value * 1000) / 10)
// Quantities to one decimal, as the page writes them.
const amount = (value) => (value === null || value === undefined ? null : Math.round(value * 10) / 10)
// The demand types in the words the page shows (itemDemandCopy.ts).
const DEMAND_TYPES = Object.freeze({ smooth: 'Steady', erratic: 'Uneven', intermittent: 'Occasional', lumpy: 'Sporadic', new: 'New' })
const LARGEST = 8
const MOVERS = 3
const LAST_WEEKS = 8
// The page asked the service for the same series when it opened, so the
// client usually holds the answer; a slower one is left to the page.
const FORECAST_WAIT_MS = 6000

const NOT_READ = Object.freeze({
  not_configured: 'No forecast service runs in this workspace, so the page shows the shipments only.',
  not_enough_history: 'Too few weeks of history for a forecast.',
  forecast_unavailable: 'The forecast service did not answer.',
  history_truncated: 'Too many shipment lines to read at once, so the page shows no forecast.',
  warehouse_scope: 'The user sees only some warehouses, and this page covers all of them, so it shows them nothing.',
})
const reasonOf = (code) => NOT_READ[code] || 'The page shows no figures now.'

function overviewFigures(overview) {
  if (overview.status !== 'ok') return { notShown: reasonOf(overview.reason) }
  const row = (entry) => ({
    sku: entry.sku, itemName: text(entry.name).slice(0, 80), class: entry.abc, demandType: DEMAND_TYPES[entry.pattern] || null, unit: entry.unit,
    last13Weeks: amount(entry.recent), earlier13Weeks: amount(entry.previous), changePercent: share(entry.change), weeksWithSales: entry.weeksWithSales, weeksSinceFirstSale: entry.weeks,
    ref: aiToolRef('item', entry.itemId, entry.sku),
  })
  const moved = overview.rows.filter((entry) => entry.change !== null && (entry.abc === 'A' || entry.abc === null)).sort((a, b) => a.change - b.change)
  const classed = overview.abc.status === 'ok'
  return {
    itemsSold: overview.rows.length,
    itemsWithoutSales: overview.itemsWithoutSales,
    ...(overview.includesImportedHistory ? { importedHistory: IMPORTED_SHIPMENTS_NOTE } : {}),
    ...(classed ? { itemsByClass: { A: overview.abc.a, B: overview.abc.b, C: overview.abc.c } } : { itemsByClass: 'Not classed: sales prices are missing or in several currencies.' }),
    itemsByDemandType: Object.fromEntries(Object.entries(DEMAND_TYPES).map(([pattern, name]) => [name, overview.patterns[pattern] || 0])),
    [classed ? 'largestBySalesValue' : 'soldInMostWeeks']: overview.rows.slice(0, LARGEST).map(row),
    fellMost: moved.filter((entry) => entry.change < 0).slice(0, MOVERS).map(row),
    roseMost: moved.filter((entry) => entry.change > 0).slice(-MOVERS).reverse().map(row),
  }
}

function itemFigures(demand, forecast) {
  const { item, weeks, historyWeeks } = demand
  return {
    item: { sku: item.sku, itemName: text(item.name).slice(0, 80), unit: item.unit, ref: aiToolRef('item', item.itemId, item.sku) },
    weeksOfHistory: historyWeeks,
    ...(demand.includesImportedHistory ? { importedHistory: IMPORTED_SHIPMENTS_NOTE } : {}),
    lastWeeks: weeks.slice(-LAST_WEEKS).map((week) => ({ from: week.start, to: week.end, shipped: amount(week.shipped) })),
    ...(forecast?.status === 'ok' ? {
      forecast: {
        nextWeek: { from: forecast.next.start, to: forecast.next.end, expected: amount(forecast.next.median), enoughIn5Of6Weeks: amount(forecast.next.upper) },
        checkedOnPastWeeks: forecast.summary.weeks,
        forecastErrorPercent: share(forecast.summary.wape),
        fourWeekAverageErrorPercent: share(forecast.summary.naiveWape),
        weeksTheUpperLineWasEnough: forecast.summary.coveredWeeks,
      },
    } : { forecast: forecast ? reasonOf(forecast.reason) : 'Not ready yet; the page shows it once it is worked out.' }),
  }
}

/** What the open page shows this user, or null: another page, no access, or it could not be read. */
export async function openPageData(active, { facts, context, wait = FORECAST_WAIT_MS }) {
  if (active?.page !== 'demand' || !facts?.inventory || !context?.actor?.permissionCodes?.has?.('inventory.balance.read')) return null
  const route = context.routeContext || {}
  const access = route.reportReadAccess || reportReadAccessFor(context.actor)
  if (!access.collections.inventoryItems) return null
  const scope = { prisma: context.prisma, tenantId: context.tenantId, warehouseIds: access.warehouseIds ?? null, today: facts.today, timeZone: facts.timezone }
  const itemId = typeof active.pageItem === 'string' && active.pageItem.length <= 120 ? active.pageItem.trim() : ''
  try {
    if (!itemId) return overviewFigures(await readDemandOverview(scope))
    const forecastClient = route.forecastClient !== undefined ? route.forecastClient : forecastClientFromEnv(route.env || process.env)
    const read = readItemDemand({ ...scope, itemId, forecastClient })
    let timer
    const late = new Promise((resolve) => { timer = setTimeout(resolve, wait, null) })
    const full = await Promise.race([read.catch(() => null), late])
    clearTimeout(timer)
    if (full) return itemFigures(full, full.forecast)
    // The weeks without the forecast, which is still being worked out.
    const weeks = await readItemDemand({ ...scope, itemId, forecastClient, withForecast: false })
    return weeks ? itemFigures(weeks, weeks.forecast) : null
  } catch {
    return null
  }
}
