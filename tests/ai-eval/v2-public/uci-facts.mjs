// The figures the UCI walkthrough workspace's question set expects, worked out
// from the seed's own plan (scripts/public-data/plan.mjs, built from the local
// extract and the seed day), with the formulas written out here. Nothing is
// read from the assistant's tools or the running server, so a tool that
// computes wrongly fails its case.
//
// Plan shape (buildPublicDataPlan): days, seedDay, items [{ key, sku, name,
// price (selling), purchasePrice, supplierKey, daily, meanDaily, safetyStock,
// reorderPoint, minimumOrderQuantity }], suppliers [{ key, name, tier }],
// customers [{ key, name }], salesOrders [{ index, customerKey, lines: [{
// itemKey, quantity, unitPrice }] }], purchasing { closing: { itemKey: onHand
// }, orders: [{ created, promised, supplierKey, status, scene, closed, lines:
// [{ itemKey, quantity }], receipts: [{ index, lines: [{ itemKey, quantity }]
// }] }] }, payables { invoices, notYetInvoiced } (planSupplierInvoices in
// plan.mjs), requests [{ state, itemKey, supplierKey, quantity, day, needBy
// }] (planPurchaseRequests), rfqs [{ state, itemKey, quantity, award: { day,
// supplierKey, delivery } | null }] (planRfqs) and openSales [{ position,
// state, shipLines }] (planOpenSales; design audit C12). Day index i is the seed day plus (i -
// days); the last day of the data is the day before the seed day.
const DAY_MS = 86400000
const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places
const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0)

export const UCI_HOLDING_RATE = 0.25
export const SCORECARD_PERIOD_DAYS = 90
// The recorded demand window of the assistant's stock tools.
export const DEMAND_WINDOW_DAYS = 90

// today: the workspace's date when the questions are asked (YYYY-MM-DD). The
// seed day by default; a server running a day before or after its seed day
// moves only the figures that count from today (late orders, the last 90
// days of deliveries).
import { PUBLIC_DATA_WORKSPACE_ASSUMPTIONS } from '../../../scripts/public-data/plan.mjs'

export function uciFacts(plan, { today = plan.seedDay } = {}) {
  const seed = Date.parse(`${plan.seedDay}T00:00:00Z`)
  const dateOf = (index) => new Date(seed + (index - plan.days) * DAY_MS).toISOString().slice(0, 10)
  const todayIndex = plan.days + Math.round((Date.parse(`${today}T00:00:00Z`) - seed) / DAY_MS)
  const items = new Map(plan.items.map((item) => [item.key, item]))
  const bySku = new Map(plan.items.map((item) => [item.sku, item]))
  const suppliers = new Map(plan.suppliers.map((supplier) => [supplier.key, supplier]))
  const customers = new Map(plan.customers.map((customer) => [customer.key, customer]))
  // The weekly and scene orders, the orders converted purchase requests
  // became (issued the day they were raised, promised by their need-by day)
  // and the order an awarded RFQ became (planRfqs: issued the award day,
  // promised by the awarded quote's delivery day).
  const requests = plan.requests || []
  const rfqs = plan.rfqs || []
  const orders = [
    ...plan.purchasing.orders,
    ...requests.filter((row) => row.state === 'converted').map((row) => ({ created: row.day, promised: row.needBy, supplierKey: row.supplierKey, status: 'issued', request: true, lines: [{ itemKey: row.itemKey, quantity: row.quantity }], receipts: [] })),
    ...rfqs.filter((row) => row.award).map((row) => ({ created: row.award.day, promised: row.award.delivery, supplierKey: row.award.supplierKey, status: 'issued', request: true, rfq: true, lines: [{ itemKey: row.itemKey, quantity: row.quantity }], receipts: [] })),
  ]
  // Open purchase requests (draft, submitted, approved) count in the reorder
  // list's position (design audit C2); an RFQ's request stays approved until
  // its award is ordered (one collecting quotes, one cancelled).
  const openRequests = [
    ...requests.filter((row) => ['draft', 'submitted', 'approved'].includes(row.state)),
    ...rfqs.filter((row) => !row.award).map((row) => ({ state: 'approved', itemKey: row.itemKey, quantity: row.quantity, rfq: true })),
  ]
  const requestedFor = (key) => sum(openRequests.filter((row) => row.itemKey === key), (row) => row.quantity)
  // UCI orders still being filled [assumed]: their lines not shipped are
  // still on hand, reserved (or backordered when the order is not reserved
  // yet), and are not shipped demand.
  const unshipped = (plan.openSales || []).flatMap((row) => {
    const order = plan.salesOrders[row.position]
    return order.lines.filter((_, index) => !row.shipLines.includes(index)).map((line) => ({ itemKey: line.itemKey, quantity: line.quantity, index: order.index, reserved: row.state !== 'not_reserved' }))
  })
  const unshippedFor = (key, pick = () => true) => sum(unshipped.filter((line) => line.itemKey === key && pick(line)), (line) => line.quantity)
  const onHandOf = (key) => plan.purchasing.closing[key] + unshippedFor(key)
  const received = (order, key) => sum(order.receipts, (receipt) => sum(receipt.lines.filter((line) => line.itemKey === key), (line) => line.quantity))
  const ordered = (order, key) => sum(order.lines.filter((line) => line.itemKey === key), (line) => line.quantity)
  const outstanding = (order) => sum(order.lines, (line) => line.quantity - received(order, line.itemKey))
  // Open: issued and not fully received. An order waiting for approval is
  // not with the supplier yet; one closed short (the supplier will not send
  // the rest) is done.
  const open = orders.filter((order) => order.status === 'issued' && !order.closed && outstanding(order) > 0)
  const onOrder = (key) => sum(open, (order) => ordered(order, key) - received(order, key))
  // Orders not yet issued (waiting for approval, or drafts): not on order, but
  // in the reorder list's position since design audit C2.
  const notIssued = orders.filter((order) => ['pending_approval', 'draft'].includes(order.status) && !order.closed)
  const pendingFor = (key) => sum(notIssued, (order) => ordered(order, key))
  // What the business pays for an item [assumed]: the plan's purchase price,
  // a share of the selling price (the item's supplier terms carry it, so the
  // order form, stock value and holding cost use it). A plan without one
  // prices purchases at the selling price.
  const costOf = (row) => row.purchasePrice ?? row.price

  const item = (sku) => {
    const row = bySku.get(sku)
    if (!row) throw new Error(`The plan has no item ${sku}.`)
    const onHand = onHandOf(row.key)
    const incoming = onOrder(row.key)
    const reserved = unshippedFor(row.key, (line) => line.reserved)
    return {
      sku: row.sku,
      name: row.name,
      // The purchase price; the public selling price beside it.
      price: costOf(row),
      sellingPrice: row.price,
      supplier: suppliers.get(row.supplierKey)?.name,
      onHand,
      reserved,
      available: onHand - reserved,
      onOrder: incoming,
      // On hand and on order less what orders still being filled need.
      position: onHand - unshippedFor(row.key) + incoming,
      safetyStock: row.safetyStock,
      reorderPoint: row.reorderPoint,
      minimumOrderQuantity: row.minimumOrderQuantity,
      // The supplier terms' lead time, as the seed writes it.
      leadTimeDays: plan.assumptions?.leadTimeDays ?? PUBLIC_DATA_WORKSPACE_ASSUMPTIONS.leadTimeDays,
      // Shipped a day over the 90 days before today, as the tools read it
      // (the seed's thresholds use the 90 days before the seed day: the same
      // window when the questions are asked on the seed day). 2026-11-11, a
      // day after the seed day: 6.6 a day for 22423, not the seed's 7.24.
      averageDailyDemand: recentDemand(row),
      daysOfStock: onHand / recentDemand(row),
    }
  }
  // Days after the data's last day shipped nothing.
  const recentDemand = (row) => recentHistory(row).shipped / DEMAND_WINDOW_DAYS
  // What shipped over the 90 days before today and on how many days. A plan
  // without daily figures ships its mean every day.
  const recentHistory = (row) => {
    if (!row.daily) return { shipped: row.meanDaily * DEMAND_WINDOW_DAYS, days: DEMAND_WINDOW_DAYS }
    let shipped = 0
    let days = 0
    for (let back = 1; back <= DEMAND_WINDOW_DAYS; back += 1) {
      const index = todayIndex - back
      const quantity = index >= 0 && index < plan.days ? (Number(row.daily[index]) || 0) - unshippedFor(row.key, (line) => line.index === index) : 0
      shipped += quantity
      if (quantity > 0) days += 1
    }
    return { shipped, days }
  }

  // The suggested reorder point: what covered the lead time plus 7 days in 75
  // of the last 90 stretches of that many days, the 90 days wrapping around
  // (docs of the reorder list). None under 8 days with shipments.
  const suggestedPoint = (row) => {
    if (!row.daily || recentHistory(row).days < 8) return null
    const cover = (plan.assumptions?.leadTimeDays ?? PUBLIC_DATA_WORKSPACE_ASSUMPTIONS.leadTimeDays) + 7
    const perDay = Array.from({ length: DEMAND_WINDOW_DAYS }, (_, day) => {
      const index = todayIndex - DEMAND_WINDOW_DAYS + day
      return index >= 0 && index < plan.days ? Math.max(0, (Number(row.daily[index]) || 0) - unshippedFor(row.key, (line) => line.index === index)) : 0
    })
    const sums = perDay.map((_, start) => sum(Array.from({ length: cover }, (_, offset) => perDay[(start + offset) % DEMAND_WINDOW_DAYS]), (value) => value)).sort((left, right) => left - right)
    return Math.ceil(sums[Math.ceil(DEMAND_WINDOW_DAYS * 5 / 6) - 1])
  }

  // Late: issued, promised before today, not fully received.
  const late = open.filter((order) => order.promised < todayIndex).map((order) => ({
    supplier: suppliers.get(order.supplierKey)?.name,
    promised: dateOf(order.promised),
    lines: order.lines.map((line) => ({ sku: items.get(line.itemKey).sku, ordered: line.quantity, received: received(order, line.itemKey), outstanding: line.quantity - received(order, line.itemKey) })),
  }))

  // Reorder: the reorder list's (s, S) rule since design audit C2 and C3
  // (owner "按建议做"; the level is an app default, not a finding), worked
  // out here in ten-thousandths as the list works:
  //   position  on hand - reserved - backorders (the orders still being
  //             filled) + on order + orders not yet issued + open purchase
  //             requests; an item without a reorder point is not checked;
  //   due       the position at the reorder point or below, or above it by
  //             less than a day of demand (its order-by day is today);
  //   level     the reorder point + 7 days of average daily demand over the
  //             90 days before today, with at least 8 shipment days; without
  //             them, the reorder point (no lot sizes are seeded);
  //   quantity  level - position, rounded up, at least the minimum order.
  // Ordering it brings the position to the level, so the item is no longer due.
  const ORDER_UP_TO_DAYS = 7
  const UNITS = 10000
  // Items not due today whose order-by day is within 7 days (on the list
  // "this week", not to order now).
  const reorderSoon = []
  const reorder = plan.items.flatMap((row) => {
    if (!(row.reorderPoint > 0)) return []
    const position = plan.purchasing.closing[row.key] + onOrder(row.key) + pendingFor(row.key) + requestedFor(row.key)
    const { shipped, days } = recentHistory(row)
    const shippedUnits = days >= 8 && shipped > 0 ? Math.round(shipped * UNITS) : null
    const pointUnits = Math.round(row.reorderPoint * UNITS)
    const positionUnits = Math.round(position * UNITS)
    const due = positionUnits <= pointUnits || (shippedUnits !== null && Math.floor(((positionUnits - pointUnits) * DEMAND_WINDOW_DAYS) / shippedUnits) === 0)
    const levelUnits = pointUnits + (shippedUnits === null ? 0 : ORDER_UP_TO_DAYS * Math.round(shippedUnits / DEMAND_WINDOW_DAYS))
    const gap = Math.ceil((levelUnits - positionUnits) / UNITS)
    if (!due && shippedUnits !== null && Math.floor(((positionUnits - pointUnits) * DEMAND_WINDOW_DAYS) / shippedUnits) <= 7) reorderSoon.push(row.sku)
    if (!due || gap <= 0) return []
    // What the list shows beside the quantity: its position, each open
    // order's quantity still to come, each order waiting to be issued and
    // the open requests.
    const incomingLines = [...open.map((order) => ordered(order, row.key) - received(order, row.key)), ...notIssued.map((order) => ordered(order, row.key)), ...openRequests.filter((request) => request.itemKey === row.key).map((request) => request.quantity)].filter((value) => value > 0)
    return [{ sku: row.sku, shortfall: Math.max(0, row.reorderPoint - position), orderUpTo: levelUnits / UNITS, quantity: Math.max(gap, row.minimumOrderQuantity), position, incomingLines }]
  })
  const belowSafetyStock = plan.items.filter((row) => onHandOf(row.key) < row.safetyStock).map((row) => row.sku)

  // Sales by calendar month (YYYY-MM): every order line on its order's day
  // (an order still being filled too), at its own price; line amounts in pence as the invoices hold
  // them. The cost of what was sold is the units at the purchase price, so
  // gross profit is the sales less that cost.
  const lineAmount = (line) => round(line.quantity * line.unitPrice)
  const inMonth = (month) => plan.salesOrders.filter((order) => dateOf(order.index).startsWith(month))
  const month = (value) => {
    const rows = inMonth(value)
    const byItem = new Map()
    const byCustomer = new Map()
    let cost = 0
    for (const order of rows) {
      for (const line of order.lines) {
        cost += line.quantity * costOf(items.get(line.itemKey))
        const entry = byItem.get(line.itemKey) || { sku: items.get(line.itemKey).sku, units: 0, revenue: 0 }
        entry.units += line.quantity
        entry.revenue += lineAmount(line)
        byItem.set(line.itemKey, entry)
        const customer = byCustomer.get(order.customerKey) || { id: order.customerKey, name: customers.get(order.customerKey)?.name, revenue: 0, items: new Map() }
        customer.revenue += lineAmount(line)
        customer.items.set(line.itemKey, (customer.items.get(line.itemKey) || 0) + line.quantity)
        byCustomer.set(order.customerKey, customer)
      }
    }
    const itemRows = [...byItem.values()].map((row) => ({ ...row, revenue: round(row.revenue) }))
    const customerRows = [...byCustomer.values()].map((row) => {
      const [topKey, topUnits] = [...row.items].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0]
      return { id: row.id, name: row.name, revenue: round(row.revenue), topItem: { sku: items.get(topKey).sku, units: topUnits } }
    })
    const revenue = round(sum(itemRows, (row) => row.revenue))
    return {
      orders: rows.length,
      units: sum(itemRows, (row) => row.units),
      revenue,
      cost: round(cost),
      grossProfit: round(revenue - cost),
      grossMarginPercent: revenue ? round((100 * (revenue - cost)) / revenue, 1) : null,
      unitsOf: (sku) => byItem.get(bySku.get(sku)?.key)?.units || 0,
      byUnits: [...itemRows].sort((a, b) => b.units - a.units || a.sku.localeCompare(b.sku)),
      byRevenue: [...itemRows].sort((a, b) => b.revenue - a.revenue || a.sku.localeCompare(b.sku)),
      customers: customerRows.sort((a, b) => b.revenue - a.revenue || String(a.id).localeCompare(String(b.id))),
    }
  }

  // Receivables: each shipment's invoice is due 30 days later and was paid
  // on its due date when that was before the seed day; the rest are open. An
  // order still being filled is invoiced for the lines shipped, if any.
  const openSaleOf = new Map((plan.openSales || []).map((row) => [row.position, row]))
  const invoicedLines = (order, position) => (openSaleOf.has(position) ? order.lines.filter((_, index) => openSaleOf.get(position).shipLines.includes(index)) : order.lines)
  const unpaid = plan.salesOrders.map((order, position) => ({ ...order, lines: invoicedLines(order, position) })).filter((order) => order.index + 30 >= plan.days && order.lines.length)
  const owedBy = new Map()
  for (const order of unpaid) owedBy.set(order.customerKey, (owedBy.get(order.customerKey) || 0) + sum(order.lines, lineAmount))
  const receivables = {
    invoices: unpaid.length,
    total: round(sum(unpaid, (order) => sum(order.lines, lineAmount))),
    largest: [...owedBy].map(([id, amount]) => ({ id, name: customers.get(id)?.name, amount: round(amount) })).sort((a, b) => b.amount - a.amount || String(a.id).localeCompare(String(b.id)))[0],
  }

  // Stock at the purchase price (assumed), and a year of holding it at 25%.
  const stockValue = round(sum(plan.items, (row) => onHandOf(row.key) * costOf(row)))
  const inventory = { value: stockValue, holdingPerYear: round(stockValue * UCI_HOLDING_RATE) }

  // Supplier invoices [assumed] (plan.payables): the three-way match result,
  // what is owed and what was paid. As of today: a matched invoice not paid
  // by the seed day is overdue once its due day has passed.
  const supplierInvoices = plan.payables ? payablesFacts(plan, { dateOf, todayIndex, items, suppliers }) : null

  // Cash by calendar month: customer invoices are paid on their due date (30
  // days after shipping) when that is before the seed day; supplier invoices
  // on the day the plan pays them.
  const cash = (value) => {
    const paidIn = plan.salesOrders.filter((order) => order.index + 30 < plan.days && dateOf(order.index + 30).startsWith(value))
    const received = round(sum(paidIn, (order) => sum(order.lines, lineAmount)))
    const paidOut = supplierInvoices ? supplierInvoices.paidIn(value) : 0
    return { received, paid: paidOut, net: round(received - paidOut) }
  }

  // On-time deliveries (the supplier scorecard's rule): a delivery is an
  // issued order's lines with one promised date in the last 90 days up to
  // today; it is on time when every line's first receipt is on or before
  // that date, late when one came after or nothing came and the date has
  // passed, and not judged yet when nothing came and the date is today or
  // later.
  const onTime = (supplierName) => {
    const supplier = plan.suppliers.find((row) => row.name === supplierName)
    const from = todayIndex - (SCORECARD_PERIOD_DAYS - 1)
    let judged = 0
    let kept = 0
    for (const order of orders) {
      if (order.supplierKey !== supplier.key || order.status !== 'issued') continue
      if (order.promised < from || order.promised > todayIndex) continue
      const firstReceipt = order.receipts.length ? Math.min(...order.receipts.map((receipt) => receipt.index)) : null
      if (firstReceipt === null && order.promised >= todayIndex) continue
      judged += 1
      if (firstReceipt !== null && firstReceipt <= order.promised) kept += 1
    }
    return { judged, onTime: kept, percent: judged ? round((100 * kept) / judged, 1) : null }
  }

  const suppliedBy = (supplierName) => {
    const supplier = plan.suppliers.find((row) => row.name === supplierName)
    return plan.items.filter((row) => row.supplierKey === supplier.key).map((row) => row.sku)
  }
  const lastReceipt = (sku) => {
    const key = bySku.get(sku).key
    let latest = null
    for (const order of orders) for (const receipt of order.receipts) {
      const quantity = sum(receipt.lines.filter((line) => line.itemKey === key), (line) => line.quantity)
      if (quantity > 0 && (!latest || receipt.index > latest.index)) latest = { index: receipt.index, quantity }
    }
    return latest && { date: dateOf(latest.index), quantity: latest.quantity }
  }
  // The purchase requests [assumed] by state (design audit C12), each with
  // the item, supplier and quantity it asks for; rejected and cancelled ones
  // carry the seed's stated reason.
  const REQUEST_STATES = ['draft', 'submitted', 'approved', 'converted', 'rejected', 'cancelled']
  const REQUEST_REASONS = { rejected: 'not needed now', cancelled: 'no longer needed' }
  const requestRow = (row) => ({
    state: row.state, sku: items.get(row.itemKey).sku, name: items.get(row.itemKey).name, supplier: suppliers.get(row.supplierKey)?.name,
    quantity: row.quantity, raised: dateOf(row.day), needBy: dateOf(row.needBy), ...(REQUEST_REASONS[row.state] ? { reason: REQUEST_REASONS[row.state] } : {}),
  })
  const purchaseRequests = {
    total: requests.length,
    byState: Object.fromEntries(REQUEST_STATES.map((state) => [state, requests.filter((row) => row.state === state).map(requestRow)])),
  }
  // The UCI orders still being filled [assumed] (design audit C12): not
  // reserved yet, reserved, or partly shipped, with what is left to ship.
  const ordersBeingFilled = (plan.openSales || []).map((row) => {
    const order = plan.salesOrders[row.position]
    return {
      state: row.state, customerId: order.customerKey, customer: customers.get(order.customerKey)?.name, ordered: dateOf(order.index),
      toShip: order.lines.filter((_, index) => !row.shipLines.includes(index)).map((line) => ({ sku: items.get(line.itemKey).sku, quantity: line.quantity })),
      shipped: order.lines.filter((_, index) => row.shipLines.includes(index)).map((line) => ({ sku: items.get(line.itemKey).sku, quantity: line.quantity })),
    }
  })
  // Supplier tiers [assumed] (design audit L7-37, C12): by share of spend,
  // except a tier the walkthrough scene sets.
  const tiers = plan.suppliers.map((row) => ({ name: row.name, tier: row.tier ?? null, basis: row.tierBasis ?? null, share: row.spendShare ?? null }))

  const waitingForApproval = orders.filter((order) => order.status === 'pending_approval').map((order) => ({
    supplier: suppliers.get(order.supplierKey)?.name,
    lines: order.lines.map((line) => ({ sku: items.get(line.itemKey).sku, quantity: line.quantity, amount: round(line.quantity * costOf(items.get(line.itemKey))) })),
  }))

  return {
    today,
    seedDay: plan.seedDay,
    item,
    late,
    reorder,
    reorderSoon,
    belowSafetyStock,
    month,
    receivables,
    inventory,
    supplierInvoices,
    cash,
    onTime,
    suppliedBy,
    lastReceipt,
    waitingForApproval,
    purchaseRequests,
    ordersBeingFilled,
    tiers,
    supplierCount: plan.suppliers.length,
    // Every item's SKU in the plan's order, and its unit price and minimum
    // order by SKU, for the constraint cases' form checks (an object lists
    // integer-like keys such as 16014 first, so pick from skus).
    skus: plan.items.map((row) => row.sku),
    prices: Object.fromEntries(plan.items.map((row) => [row.sku, costOf(row)])),
    minimums: Object.fromEntries(plan.items.map((row) => [row.sku, row.minimumOrderQuantity])),
    // The reorder point the reorder list suggests, by SKU (suggestedPoint).
    suggestedPoints: Object.fromEntries(plan.items.map((row) => [row.sku, suggestedPoint(row)])),
    scene: plan.scene,
    holdingRate: UCI_HOLDING_RATE,
  }
}

// The supplier invoices of a plan with payables, as of todayIndex. Each one
// is paid by the seed day, held at the match (a difference), or owed: open
// until its due day, overdue after it (nothing is paid after the seed day).
function payablesFacts(plan, { dateOf, todayIndex, items, suppliers }) {
  const invoices = plan.payables.invoices
  const money = (pence) => round(pence / 100)
  const state = (row) => (row.payment === 'paid' || row.payment === 'held' ? row.payment : row.due < todayIndex ? 'overdue' : 'open')
  const view = (row) => ({ number: row.number, supplier: suppliers.get(row.supplierKey)?.name, date: dateOf(row.day), due: dateOf(row.due), total: row.total, rule: row.rule, match: row.match, state: state(row) })
  const inState = (name) => invoices.filter((row) => state(row) === name)
  // What an approved invoice's payable is for: the invoice, less what was
  // not received when a quantity difference was accepted at the received
  // quantity (design audit C12); a held one is counted at the invoice.
  const payable = (row) => row.payablePence ?? row.totalPence
  const tally = (rows, amount = payable) => ({ count: rows.length, total: money(sum(rows, amount)) })
  // A difference names its line: the order price and the invoice price, what
  // was received and what was billed, and what the invoice charges beyond the
  // order and the receipt (over).
  const difference = (row) => {
    const line = row.lines[row.changedLine]
    const price = row.rule === 'price_above_order'
    return {
      ...view(row), kind: price ? 'price' : 'quantity', sku: items.get(line.itemKey).sku,
      orderPrice: line.orderPricePence / 100, invoicePrice: line.unitPricePence / 100, received: line.received, billed: line.quantity,
      over: price ? money((line.unitPricePence - line.orderPricePence) * line.quantity) : money((line.quantity - line.received) * line.orderPricePence),
    }
  }
  // Differences still open at the match; one reviewed within 14 days (design
  // audit L7-14) is approved and paid like a matched invoice.
  const differences = invoices.filter((row) => row.match === 'exception' && !row.resolution).map(difference).sort((a, b) => b.over - a.over || a.number.localeCompare(b.number))
  const open = inState('open')
  const overdue = inState('overdue')
  return {
    count: invoices.length,
    match: { matched: invoices.filter((row) => row.match === 'matched').length, exception: differences.length, reviewed: invoices.filter((row) => row.resolution).length },
    differences,
    // Differences a second person reviewed (design audit C12): approved as
    // billed (a price difference) or accepted at the quantity received (a
    // short delivery), then owed or paid like a matched invoice.
    reviewedDifferences: invoices.filter((row) => row.resolution).map((row) => ({ ...difference(row), decision: row.resolution.decision, reviewed: dateOf(row.resolution.day), payable: money(payable(row)) })).sort((a, b) => a.reviewed.localeCompare(b.reviewed) || a.number.localeCompare(b.number)),
    priceDifferences: differences.filter((row) => row.kind === 'price'),
    quantityDifferences: differences.filter((row) => row.kind === 'quantity'),
    datedBeforeReceipt: invoices.filter((row) => row.rule === 'dated_before_receipt').map(view),
    // Approved and not paid: what the business owes its suppliers.
    owed: tally([...open, ...overdue]),
    open: tally(open),
    overdue: { ...tally(overdue), invoices: overdue.map(view).sort((a, b) => a.due.localeCompare(b.due) || a.number.localeCompare(b.number)) },
    // Not approved: waiting at the three-way match.
    held: tally(inState('held'), (row) => row.totalPence),
    paid: tally(inState('paid')),
    paidIn: (month) => money(sum(invoices.filter((row) => row.payment === 'paid' && dateOf(row.paidDay).startsWith(month)), payable)),
    // Received and not invoiced yet, at the order price.
    notInvoiced: { count: plan.payables.notYetInvoiced.length, total: money(sum(plan.payables.notYetInvoiced, (row) => row.totalPence)) },
  }
}

// The textbook figures for one item (yearly demand from the 90-day average,
// holding cost a unit a year at 25% of its purchase price): the economic order
// quantity at a cost per order (never below the minimum order), and the cost
// per order at which two order sizes cost the same a year.
export function uciEconomics(row, holdingRate = UCI_HOLDING_RATE) {
  const annual = row.averageDailyDemand * 365
  const holding = row.price * holdingRate
  return {
    annual,
    holding,
    eoq: (costPerOrder) => Math.max(row.minimumOrderQuantity, Math.round(Math.sqrt((2 * annual * costPerOrder) / holding))),
    breakEven: (smaller, larger) => (holding * smaller * larger) / (2 * annual),
  }
}
