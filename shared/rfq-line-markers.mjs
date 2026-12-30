// Facts beside the quotes on an RFQ comparison: the lowest unit price and the
// earliest delivery on each line, the lowest quoted total, and what an award
// at the quoted prices saves against the last price paid. Facts only: the
// comparison still lists suppliers by ID, and nothing here scores, ranks or
// recommends a supplier.
import { decimalString, decimalUnits } from './price-history.mjs'

const SCALE = 10000n
const day = (value) => (value ? String(value).slice(0, 10) : '')
// a / b rounded half away from zero, for positive b.
const divideRounded = (a, b) => (a >= 0n ? (a * 2n + b) / (2n * b) : -((-a * 2n + b) / (2n * b)))

export const rfqMarkerKey = (rfqLineId, supplierId) => `${rfqLineId}:${supplierId}`

const eligibleResponses = (comparison) =>
  (comparison?.responses || []).filter((response) => response.comparisonEligibility === 'eligible' && response.latestRevision)

export const rfqQuotedLine = (response, rfqLineId) =>
  response?.latestRevision?.lines?.find((line) => line.rfqLineId === rfqLineId && line.lineAuthorityState === 'exact_target_rfq_line') || null

// Whether a quote's own last valid day is before the workspace's day. The
// price may no longer stand; awarding it stays the buyer's decision.
export function quoteExpired(validUntil, today) {
  const until = day(validUntil)
  return Boolean(until && today && until < today)
}

// The best value among at least two, unless every one is the same: a marker
// that every quote carries says nothing.
function bestOf(cells, valueOf) {
  if (cells.length < 2) return new Set()
  let best = valueOf(cells[0])
  for (const cell of cells) if (valueOf(cell) < best) best = valueOf(cell)
  const winners = cells.filter((cell) => valueOf(cell) === best)
  return winners.length === cells.length ? new Set() : new Set(winners.map((cell) => cell.supplierId))
}

// Markers only when two or more eligible quotes share one currency (the
// server's side_by_side_available); ties all carry the marker.
export function rfqLineMarkers(comparison) {
  const markers = new Map()
  if (comparison?.comparisonAvailability !== 'side_by_side_available') return markers
  const eligible = eligibleResponses(comparison)
  for (const line of comparison.lines || []) {
    const cells = eligible.flatMap((response) => {
      const quoted = rfqQuotedLine(response, line.rfqLineId)
      if (!quoted) return []
      return [{ supplierId: response.supplierId, price: decimalUnits(quoted.unitPrice), delivery: day(quoted.deliveryDate || response.latestRevision.deliveryDate) }]
    })
    const lowest = bestOf(cells.filter((cell) => cell.price !== null), (cell) => cell.price)
    const earliest = bestOf(cells.filter((cell) => cell.delivery), (cell) => cell.delivery)
    for (const cell of cells) {
      markers.set(rfqMarkerKey(line.rfqLineId, cell.supplierId), { lowestPrice: lowest.has(cell.supplierId), earliestDelivery: earliest.has(cell.supplierId) })
    }
  }
  return markers
}

// The lowest quoted total among eligible quotes in one currency, or null when
// fewer than two can be compared or every total is the same.
export function lowestQuotedTotal(comparison) {
  if (comparison?.comparisonAvailability !== 'side_by_side_available') return null
  const totals = eligibleResponses(comparison).flatMap((response) => {
    const amount = decimalUnits(response.latestRevision.quotedAmount)
    return amount === null ? [] : [{ supplierId: response.supplierId, amount, currency: response.latestRevision.currency || null }]
  })
  const winners = bestOf(totals, (cell) => cell.amount)
  if (!winners.size) return null
  const first = totals.find((cell) => winners.has(cell.supplierId))
  return { supplierIds: [...winners], amount: decimalString(first.amount), currency: first.currency }
}

// What buying at the quoted prices saves (positive) or costs (negative)
// against the last price paid, on the lines that have a comparable earlier
// PO price: (last price paid - quoted unit price) x quoted quantity.
export function savingsAgainstLastPaid(rows = []) {
  let total = 0n
  let comparedLineCount = 0
  let notComparedLineCount = 0
  for (const row of rows) {
    const quantity = decimalUnits(row.quantity)
    const quote = decimalUnits(row.unitPrice)
    const last = decimalUnits(row.lastPaidUnitPrice)
    if (quantity === null || quote === null || last === null) {
      notComparedLineCount += 1
      continue
    }
    total += divideRounded((last - quote) * quantity, SCALE)
    comparedLineCount += 1
  }
  return { amount: comparedLineCount ? decimalString(total) : null, comparedLineCount, notComparedLineCount }
}

// A quoted quantity below the minimum order quantity that the supplier's
// price list records for the item (item-supplier link). False when either is
// missing or the minimum is not above zero. A fact beside the quote, not a
// reason to leave the quote out.
export function belowRecordedMinimum(quotedQuantity, minimum) {
  const quoted = decimalUnits(quotedQuantity)
  const floor = decimalUnits(minimum)
  return quoted !== null && floor !== null && floor > 0n && quoted < floor
}
