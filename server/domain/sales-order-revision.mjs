import { isImportedSalesOrder } from './imported-history.mjs'
import { closedByShipping, openOrderLineUnits } from './sales-order-close.mjs'
import { outboundDecimalString as shown, outboundDecimalUnits as units, outboundOrderStatuses, outboundText as text } from './outbound-transaction-policy.mjs'

// Changing a confirmed sales order (decision OC7,
// docs/order-changes-history-reverse-design.md §2.3): quantities, the price of
// what is not invoiced, added and removed lines, and the promised date. It
// applies at once, since sales orders have no approval.
//   - A quantity cannot go below what shipped, or what is on a shipment that
//     is not posted yet.
//   - Stock reserved beyond the new quantity is released by the same change.
//   - A removed line stays in the database with quantity 0 and
//     metadata.removedAt, because released reservations still point to it.
//   - When nothing is left to ship, the order closes as it does when the last
//     shipment posts.
// Pure: outbound-posting-command-service.mjs reads and writes. The order's
// audit record keeps the values before and after.

export class SalesOrderRevisionError extends Error {
  constructor(code, message, status = 422, details = undefined) {
    super(message)
    this.name = 'SalesOrderRevisionError'
    this.code = code
    this.status = status
    this.details = details
  }
}

const fail = (code, message, status, details) => { throw new SalesOrderRevisionError(code, message, status, details) }
const array = (value) => (Array.isArray(value) ? value : [])
const given = (value) => value !== undefined && value !== null && text(value) !== ''
const SCALE = 10_000n
// The database keeps quantities and amounts as Decimal(18, 4).
const LIMIT = 10n ** 18n
const amountOf = (quantity, price) => (price === null ? null : (quantity * price + SCALE / 2n) / SCALE)
const shownOrNull = (value) => (value === null ? null : shown(value))
const plain = (value) => shown(value).replace(/\.?0+$/, '')
const dayOf = (value) => (value ? new Date(value).toISOString().slice(0, 10) : null)

export const REVISABLE_SALES_ORDER_STATUSES = Object.freeze(['confirmed', 'on_hold'])
export const isSalesOrderLineRemoved = (line) => Boolean(line?.metadata?.removedAt)
export const currentSalesOrderLines = (lines) => array(lines).filter((line) => !isSalesOrderLineRemoved(line))

// Why this order cannot be changed at all, or null.
export function salesOrderRevisionIssue(order) {
  if (order.workflowStatus === 'draft') return { code: 'SALES_ORDER_INVALID_STATE', message: 'A draft is edited, not changed.', status: 409 }
  if (isImportedSalesOrder(order)) return { code: 'SALES_ORDER_IMPORTED_HISTORY', message: 'This order was finished in the system used before, so it is not changed here. Enter a new order instead.', status: 409 }
  if (order.workflowStatus === 'closed') return { code: 'SALES_ORDER_ALREADY_CLOSED', message: 'This sales order is closed.', status: 409 }
  if (!REVISABLE_SALES_ORDER_STATUSES.includes(order.workflowStatus)) return { code: 'SALES_ORDER_INVALID_STATE', message: `A ${order.workflowStatus} sales order cannot be changed.`, status: 409 }
  if (!currentSalesOrderLines(order.lines).some((line) => openOrderLineUnits(line) > 0n)) return { code: 'SALES_ORDER_NOTHING_OPEN', message: 'Everything on this order has shipped. Enter a new order for more.', status: 409 }
  return null
}

function decimal(value, { code, label, field, zero = false }) {
  let parsed
  try { parsed = units(text(value) || 'none') } catch { parsed = -1n }
  if (parsed < 0n || (!zero && parsed === 0n) || parsed >= LIMIT) fail(code, `${label} must be ${zero ? 'zero or more' : 'above 0'}, with at most four decimal places.`, 422, [{ field }])
  return parsed
}

function promisedDay(value) {
  if (!given(value)) return null
  const day = text(value).slice(0, 10), at = new Date(`${day}T00:00:00.000Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) fail('SALES_ORDER_PROMISED_DATE_INVALID', 'Enter the promised date as a calendar date.', 422, [{ field: 'promisedDate' }])
  return day
}

// Lines are read back ordered by id, and the ids of one order's lines share a
// random part and end in their position: a new line takes the next position.
// After ids of another form (older or imported lines) it extends the last one.
export function nextLineIds(lines, count) {
  const last = array(lines).map((line) => line.id).sort().at(-1) || ''
  const match = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-(\d{4})$/i.exec(last)
  const base = match ? match[1] : last, start = match ? Number(match[2]) : 0
  return Array.from({ length: count }, (_, index) => `${base}-${String(start + index + 1).padStart(4, '0')}`)
}

// order: the stored order with its lines, reservations, and shipments with
//   their lines and allocations.
// input: { lines: [{ salesOrderLineId, quantity?, unitPrice?, remove? }],
//   addedLines: [{ itemId, quantity, unitPrice }], promisedDate? }. A line not
//   named, and a field not given, stay as they are; an empty promised date
//   clears it.
// facts: { invoices: Map(line id → number of an invoice that bills the line and
//   is not cancelled), items: Map(active item id → { id, sku, name, unit }) }.
// Returns { changes, amount, releases, lineWrites, addedLines, promisedDate,
//   statuses, bigger }.
export function planSalesOrderRevision(order, input = {}, facts = {}) {
  const issue = salesOrderRevisionIssue(order)
  if (issue) fail(issue.code, issue.message, issue.status)
  const invoices = facts.invoices || new Map(), items = facts.items || new Map()
  const current = currentSalesOrderLines(order.lines)
  const lines = new Map(current.map((line) => [line.id, line]))
  const nameOf = (line) => text(line.sku) || text(line.itemName)

  // What is on a shipment that is not posted yet, by order line.
  const preparing = new Map()
  for (const shipment of array(order.shipments).filter((entry) => entry.postingStatus === 'unposted' && entry.workflowStatus !== 'cancelled')) {
    for (const line of array(shipment.lines)) {
      const quantity = array(line.allocations).filter((entry) => entry.status === 'allocated').reduce((sum, entry) => sum + units(entry.quantity), 0n)
      const before = preparing.get(line.salesOrderLineId)
      if (quantity > 0n) preparing.set(line.salesOrderLineId, { quantity: (before?.quantity || 0n) + quantity, shipment: before?.shipment || shipment.shipmentNumber })
    }
  }

  const changed = [], removed = [], releases = [], lineWrites = new Map(), named = new Set()
  for (const [index, change] of array(input.lines).entries()) {
    const id = text(change?.salesOrderLineId), at = (field) => `lines.${index}.${field}`
    const line = lines.get(id)
    if (!line) fail('SALES_ORDER_LINE_NOT_FOUND', 'The line is not on this sales order.', 422, [{ field: at('salesOrderLineId') }])
    if (named.has(id)) fail('SALES_ORDER_LINE_DUPLICATED', 'Each line can change once per request.', 422, [{ field: at('salesOrderLineId') }])
    named.add(id)
    const remove = change.remove === true
    const quantityBefore = units(line.orderedQuantity), shipped = units(line.fulfilledQuantity), reserved = units(line.reservedQuantity)
    const priceBefore = given(line.unitPrice) ? units(line.unitPrice) : null
    const quantity = remove ? 0n : given(change.quantity) ? decimal(change.quantity, { code: 'SALES_ORDER_QUANTITY_INVALID', label: 'The quantity', field: at('quantity') }) : quantityBefore
    const unitPrice = !remove && given(change.unitPrice) ? decimal(change.unitPrice, { code: 'SALES_ORDER_PRICE_INVALID', label: 'The unit price', field: at('unitPrice'), zero: true }) : priceBefore
    if (!remove && quantity === quantityBefore && unitPrice === priceBefore) continue
    if (remove && shipped > 0n) fail('SALES_ORDER_LINE_SHIPPED', `Part of ${nameOf(line)} has shipped, so it cannot be removed. Lower its quantity to what shipped instead.`, 409, [{ field: at('remove'), shipped: shown(shipped) }])
    if (quantity < shipped) fail('SALES_ORDER_QUANTITY_BELOW_SHIPPED', `${plain(shipped)} of ${nameOf(line)} have shipped; the quantity cannot go below that.`, 409, [{ field: at('quantity'), shipped: shown(shipped) }])
    const draft = preparing.get(id)
    if (draft && quantity < shipped + draft.quantity) fail('SALES_ORDER_LINE_IN_SHIPMENT', `${plain(draft.quantity)} of ${nameOf(line)} are on shipment ${draft.shipment}, which is not posted. Cancel that shipment first.`, 409, [{ field: at('quantity'), shipment: draft.shipment, quantity: shown(draft.quantity) }])
    if (unitPrice !== priceBefore && invoices.has(id)) fail('SALES_ORDER_PRICE_INVOICED', `${nameOf(line)} is on invoice ${invoices.get(id)} at the current price. For a new price on the rest, lower this line to what shipped and add a line.`, 409, [{ field: at('unitPrice'), invoice: invoices.get(id) }])
    const amount = amountOf(quantity, unitPrice)
    if (amount !== null && amount >= LIMIT) fail('SALES_ORDER_QUANTITY_INVALID', 'The line amount is too large.', 422, [{ field: at('quantity') }])

    // Reserved stock the line no longer needs goes back, the newest
    // reservation first; what is on a shipment stays.
    let extra = reserved - (quantity - shipped)
    if (extra > 0n) {
      const held = array(order.reservations).filter((row) => row.salesOrderLineId === id).sort((a, b) => new Date(b.reservedAt || 0) - new Date(a.reservedAt || 0) || text(b.id).localeCompare(text(a.id)))
      for (const row of held) {
        const free = units(row.reservedQuantity) - units(row.consumedQuantity) - units(row.releasedQuantity) - units(row.allocatedQuantity)
        const take = free < extra ? free : extra
        if (take <= 0n) continue
        releases.push({ reservationId: row.id, quantity: shown(take), expectedReservationVersion: row.version })
        extra -= take
        if (extra === 0n) break
      }
      if (extra > 0n) fail('RESERVATION_QUANTITY_CONFLICT', `The reservations of ${nameOf(line)} do not add up to what the line has reserved.`, 409)
    }
    const about = { salesOrderLineId: id, sku: line.sku, itemName: line.itemName, unit: line.unit }
    if (remove) removed.push({ ...about, quantity: shown(quantityBefore), unitPrice: shownOrNull(priceBefore) })
    else changed.push({ ...about, quantity: { from: shown(quantityBefore), to: shown(quantity) }, unitPrice: { from: shownOrNull(priceBefore), to: shownOrNull(unitPrice) } })
    lineWrites.set(id, { orderedQuantity: shown(quantity), unitPrice: shownOrNull(unitPrice), amount: shownOrNull(amount), removed: remove })
  }

  const ids = nextLineIds(order.lines, array(input.addedLines).length)
  const added = array(input.addedLines).map((entry, index) => {
    const at = (field) => `addedLines.${index}.${field}`
    const item = items.get(text(entry?.itemId))
    if (!item) fail('SALES_ORDER_ITEM_INVALID', 'Choose an active item for the new line.', 422, [{ field: at('itemId') }])
    const quantity = decimal(entry.quantity, { code: 'SALES_ORDER_QUANTITY_INVALID', label: 'The quantity', field: at('quantity') })
    // Confirming an order needs a price on every line; so does adding one later.
    const unitPrice = decimal(entry.unitPrice, { code: 'SALES_ORDER_PRICE_INVALID', label: 'The unit price', field: at('unitPrice'), zero: true })
    const amount = amountOf(quantity, unitPrice)
    if (amount >= LIMIT) fail('SALES_ORDER_QUANTITY_INVALID', 'The line amount is too large.', 422, [{ field: at('quantity') }])
    return { id: ids[index], itemId: item.id, sku: item.sku, itemName: item.name, unit: text(item.unit) || 'EA', orderedQuantity: shown(quantity), unitPrice: shown(unitPrice), amount: shown(amount) }
  })

  const dayBefore = dayOf(order.promisedDate)
  const dayAfter = Object.hasOwn(input, 'promisedDate') && input.promisedDate !== undefined ? promisedDay(input.promisedDate) : dayBefore
  const promisedDate = dayAfter === dayBefore ? null : { from: dayBefore, to: dayAfter }
  if (!changed.length && !removed.length && !added.length && !promisedDate) fail('SALES_ORDER_REVISION_UNCHANGED', 'Nothing was changed.', 422)
  if (!added.length && removed.length === current.length) fail('SALES_ORDER_LINE_REQUIRED', 'An order needs at least one line. Cancel the order instead.', 409, [{ field: 'lines' }])

  const released = new Map()
  for (const row of releases) { const id = array(order.reservations).find((entry) => entry.id === row.reservationId).salesOrderLineId; released.set(id, (released.get(id) || 0n) + units(row.quantity)) }
  const statuses = outboundOrderStatuses([
    ...current.filter((line) => !lineWrites.get(line.id)?.removed).map((line) => ({ orderedQuantity: lineWrites.get(line.id)?.orderedQuantity ?? line.orderedQuantity, reservedQuantity: shown(units(line.reservedQuantity) - (released.get(line.id) || 0n)), fulfilledQuantity: line.fulfilledQuantity })),
    ...added.map((line) => ({ orderedQuantity: line.orderedQuantity, reservedQuantity: '0', fulfilledQuantity: '0' })),
  ])
  // An order's amount is its lines' total only while every line has one.
  const total = (values) => (values.some((value) => value === null || value === undefined) ? null : shown(values.reduce((sum, value) => sum + units(value), 0n)))
  return {
    changes: {
      lines: changed,
      added: added.map((line) => ({ salesOrderLineId: line.id, sku: line.sku, itemName: line.itemName, unit: line.unit, quantity: line.orderedQuantity, unitPrice: line.unitPrice })),
      removed,
      promisedDate,
    },
    amount: {
      from: total(current.map((line) => line.amount)),
      to: total([...current.filter((line) => !lineWrites.get(line.id)?.removed).map((line) => (lineWrites.has(line.id) ? lineWrites.get(line.id).amount : line.amount)), ...added.map((line) => line.amount)]),
    },
    releases,
    lineWrites,
    addedLines: added,
    promisedDate,
    statuses,
    // More of an item, or a new line: the customer must still be one that
    // orders can be confirmed for.
    bigger: added.length > 0 || changed.some((line) => units(line.quantity.to) > units(line.quantity.from)),
  }
}

// What the order row takes when the change applies.
export const revisedOrderData = (order, plan, { actorId, at }) => ({
  ...plan.statuses,
  ...(plan.promisedDate ? { promisedDate: plan.promisedDate.to ? new Date(`${plan.promisedDate.to}T12:00:00.000Z`) : null } : {}),
  // Nothing is left to ship, on hold or not.
  ...closedByShipping({ ...order, workflowStatus: 'confirmed' }, plan.statuses.fulfillmentStatus, { actorId, at }),
})

export const removedLineMetadata = (line, { actorId, at }) => ({ ...(line.metadata || {}), removedAt: at.toISOString(), removedById: actorId, removedQuantity: shown(units(line.orderedQuantity)) })
