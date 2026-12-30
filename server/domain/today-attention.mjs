// What the assistant opens with when something needs attention (owner,
// 2026-12-22: what needs attention belongs in the assistant, not on a report
// page): a few short facts from Today's own rows, worst first. Each is a code
// with its count, and what is owed when it is money; the panel words it in the
// reader's language and asks about it when it is pressed. Approvals are left
// out: the panel already says how many wait for a decision.
export const TODAY_ATTENTION_FACTS = 3

const cents = (value) => Math.round(value * 100) / 100

// What is owed, per currency; null when the amounts are not the reader's to see.
function owed(rows) {
  const totals = new Map()
  for (const { detail } of rows) {
    const amount = detail?.outstanding
    if (amount === null || amount === undefined || !detail.currency) return null
    totals.set(detail.currency, cents((totals.get(detail.currency) || 0) + amount))
  }
  return [...totals].map(([currency, amount]) => ({ currency, amount }))
}

/** Today's counts with every overdue receivable and payable in them, also
 * those past the rows it read: the page said 100 where the assistant beside it
 * said 559. pastDueTotals as below; a total that could not be read adds none. */
export function withPastDueTotals(work, pastDueTotals = {}) {
  const byKind = { ...work.byKind }
  const overdueByKind = { ...work.overdueByKind }
  let unread = 0
  for (const [kind, totals] of Object.entries(pastDueTotals)) {
    const more = Math.max(0, (totals?.count || 0) - (byKind[kind] || 0))
    if (!more) continue
    byKind[kind] = (byKind[kind] || 0) + more
    overdueByKind[kind] = (overdueByKind[kind] || 0) + more
    unread += more
  }
  return { ...work, byKind, overdueByKind, total: work.total + unread, overdue: work.overdue + unread }
}

const byAmount = (a, b) => b.amount - a.amount || a.currency.localeCompare(b.currency)

// rows: every row of Today's work this reader sees. pastDueTotals: { [kind]:
// { count, amounts } or null } for a kind whose rows were cut at their limit,
// so its count is the database's and never the limit; null when it could not
// be read, and then nothing is said of it.
// itemsShort: Today's count of items short for sales orders (today-work.mjs).
export function todayAttention({ rows = [], itemsShort = 0, pastDueTotals = {} } = {}) {
  const of = (kind) => rows.filter((row) => row.kind === kind)
  const count = (code, found) => ({ code, count: found.length })
  const money = (code, kind) => {
    const totals = kind in pastDueTotals ? pastDueTotals[kind] : { count: of(kind).length, amounts: owed(of(kind)) }
    return { code, count: totals?.count || 0, amounts: totals?.amounts ? [...totals.amounts].sort(byAmount) : null }
  }
  return [
    { code: 'items_short', count: itemsShort },
    count('orders_overdue', of('purchase_order_overdue')),
    money('payables_overdue', 'payable_overdue'),
    money('receivables_overdue', 'receivable_overdue'),
  ].filter((fact) => fact.count).slice(0, TODAY_ATTENTION_FACTS)
}
