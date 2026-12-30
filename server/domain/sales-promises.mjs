import { requireTenantId } from '../repositories/repository-read-scope.mjs'

// Whether customers got their orders when they were promised, for the sales
// report: one outcome per order, judged against the promised date the order
// has now.
//
//   on_time   every line's ordered quantity had shipped by that day, from the
//             posted shipments (a reversed one does not count)
//   late      shipped in full, after that day
//   overdue   that day has passed and something is still to ship
//   short     that day has passed and the rest will not ship: a closed order
//   waiting   that day is still to come, shipped already or not (counting the
//             early ones alone would make every coming month look perfect), or
//             is today with something still to ship
//   undated   shipped in full, but a line records more than its shipments show
//             (an order brought in from another system), so no day is known
//
// A finished order imported from the system used before (source
// history_import) has no shipments: each line keeps the quantity and the day it
// left (importedShippedOn, a calendar day at 12:00 UTC), and is judged by them.
//
// The rate is on_time over the first four; waiting and undated orders are left
// out, as are drafts, cancelled orders and orders without a promised date. A
// shipment's day is in the workspace timezone. As on the supplier scorecard, a
// rate needs MIN_PROMISED_ORDERS orders. Read only: nothing is stored.

export const MIN_PROMISED_ORDERS = 5
export const ON_TIME = 'On time and in full'
export const SHIPPED_LATE = 'Shipped late'
export const NOT_IN_FULL = 'Not shipped in full'
const SERIES_OF = Object.freeze({ on_time: ON_TIME, late: SHIPPED_LATE, overdue: NOT_IN_FULL, short: NOT_IN_FULL })

const text = (value) => String(value ?? '').trim()

// Orders counted by promised day, customer, currency and outcome, over every
// order of the workspace however many the report's list reads.
export async function readSalesPromises({ prisma, tenantId, today, timeZone }) {
  const scopedTenantId = requireTenantId({ tenantId })
  const rows = await prisma.$queryRaw`
    WITH shipped AS (
      SELECT l."salesOrderLineId" AS line_id,
        sum(l."postedQuantity") AS quantity,
        sum(l."postedQuantity") FILTER (WHERE to_char((s."postedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') <= to_char(o."promisedDate", 'YYYY-MM-DD')) AS by_promise
      FROM "ShipmentLine" l
      JOIN "ShipmentDocument" s ON s.id = l."shipmentId"
      JOIN "SalesOrder" o ON o.id = s."salesOrderId"
      WHERE s."tenantId" = ${scopedTenantId} AND s."postingStatus" = 'posted' AND s."postedAt" IS NOT NULL AND o."promisedDate" IS NOT NULL
      GROUP BY l."salesOrderLineId"
    ), orders AS (
      SELECT o.id,
        to_char(o."promisedDate", 'YYYY-MM-DD') AS day,
        o."customerName" AS customer,
        o.currency,
        o."workflowStatus" = 'closed' AS closed,
        bool_and(COALESCE(s.by_promise, CASE WHEN to_char(l."importedShippedOn", 'YYYY-MM-DD') <= to_char(o."promisedDate", 'YYYY-MM-DD') THEN l."fulfilledQuantity" END, 0) >= l."orderedQuantity") AS on_time,
        bool_and(l."fulfilledQuantity" >= l."orderedQuantity") AS in_full,
        bool_or(l."importedShippedOn" IS NULL AND l."fulfilledQuantity" > COALESCE(s.quantity, 0)) AS undated
      FROM "SalesOrder" o
      JOIN "SalesOrderLine" l ON l."salesOrderId" = o.id AND l."orderedQuantity" > 0
      LEFT JOIN shipped s ON s.line_id = l.id
      WHERE o."tenantId" = ${scopedTenantId} AND o."promisedDate" IS NOT NULL AND o."workflowStatus" NOT IN ('draft', 'cancelled', 'canceled')
      GROUP BY o.id
    ), judged AS (
      SELECT id, day, customer, currency,
        CASE
          WHEN day > ${today} THEN 'waiting'
          WHEN on_time THEN 'on_time'
          WHEN in_full AND undated THEN 'undated'
          WHEN in_full THEN 'late'
          WHEN day >= ${today} THEN 'waiting'
          WHEN closed THEN 'short'
          ELSE 'overdue'
        END AS outcome
      FROM orders
    )
    SELECT day, customer, currency, outcome, count(*)::int AS orders, array_agg(id) AS order_ids
    FROM judged
    GROUP BY day, customer, currency, outcome`
  return (rows || []).map((row) => ({
    day: text(row.day),
    // The name the order list gives an order without a recorded customer.
    customer: text(row.customer) || '未命名客户',
    currency: text(row.currency).toUpperCase(),
    outcome: text(row.outcome),
    count: Number(row.orders) || 0,
    // The group's orders, so a status chosen in the report can narrow it.
    orderIds: row.order_ids || [],
  }))
}

// The overdue orders above as a filter of the order list, so the count and the
// list it opens are the same orders.
export const overdueSalesOrderWhere = (today) => ({
  promisedDate: { lt: new Date(`${today}T00:00:00Z`) },
  workflowStatus: { notIn: ['draft', 'cancelled', 'canceled', 'closed'] },
  fulfillmentStatus: { not: 'fully_fulfilled' },
  lines: { some: { orderedQuantity: { gt: 0 } } },
})

// The report's figures over those counts. The dates choose orders by promised
// day; the overdue count is as of today, so the dates do not apply to it.
// orders, when given, is the set of order ids to count: the ones with the
// status chosen in the report. Null without any promised order: the
// workspace does not record promised dates, or they could not be read.
export function summarizeSalesPromises(groups, { from = '', to = '', customer = '', currency = '' } = {}, orders = null) {
  if (!Array.isArray(groups) || !groups.length) return null
  const chosen = groups
    .filter((row) => (!customer || row.customer === customer) && (!currency || row.currency === currency))
    .map((row) => orders ? { ...row, count: row.orderIds.filter((id) => orders.has(id)).length } : row)
    .filter((row) => row.count > 0)
  const count = (rows) => rows.reduce((sum, row) => sum + row.count, 0)
  const judged = chosen.filter((row) => SERIES_OF[row.outcome] && (!from || row.day >= from) && (!to || row.day <= to))
  const total = count(judged)
  const onTime = count(judged.filter((row) => row.outcome === 'on_time'))
  const months = new Map()
  for (const row of judged) {
    const name = row.day.slice(0, 7)
    if (!months.has(name)) months.set(name, { name, [ON_TIME]: 0, [SHIPPED_LATE]: 0, [NOT_IN_FULL]: 0 })
    months.get(name)[SERIES_OF[row.outcome]] += row.count
  }
  return {
    total,
    onTime,
    rate: total >= MIN_PROMISED_ORDERS ? Math.round((onTime / total) * 1000) / 10 : null,
    overdue: count(chosen.filter((row) => row.outcome === 'overdue')),
    months: [...months.values()].sort((a, b) => a.name.localeCompare(b.name)),
  }
}
