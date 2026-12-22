import { overdueReceivableWhere } from '../domain/operational-finance-o2c-read-service.mjs'
import { overduePayableWhere } from '../domain/operational-finance-read-service.mjs'
import { todayAttention } from '../domain/today-attention.mjs'
import { databaseClient } from '../domain/today-work-read-service.mjs'

const PAST_DUE = [
  { kind: 'receivable_overdue', subject: 'receivables', model: 'receivableObligation', where: overdueReceivableWhere },
  { kind: 'payable_overdue', subject: 'payables', model: 'payableObligation', where: overduePayableWhere },
]

// Today reads at most 100 overdue receivables and as many payables. Past that
// the count and the amount come from every one of them, by the same rule.
async function readPastDueTotals(ctx, reader, limitations) {
  const cut = PAST_DUE.filter(({ subject }) => limitations.includes(`truncated:${subject}`))
  const totals = {}
  await Promise.all(cut.map(async ({ kind, model, where }) => {
    totals[kind] = null
    try {
      const prisma = await databaseClient(ctx)
      const groups = await prisma[model].groupBy({
        by: ['currency'], where: { tenantId: ctx.identity.tenantId, ...where(reader.now, reader.timeZone) },
        _sum: { outstandingAmount: true }, _count: { _all: true },
      })
      totals[kind] = {
        count: groups.reduce((sum, group) => sum + group._count._all, 0),
        amounts: reader.access.amounts ? groups.map((group) => ({ currency: group.currency, amount: Number(group._sum.outstandingAmount) })) : null,
      }
    } catch (error) { ctx.reportError?.(error) }
  }))
  return totals
}

/** What needs attention for this reader, from the rows Today just read. */
export async function readTodayAttention(ctx, reader, limitations) {
  return todayAttention({ rows: reader.work.all, itemsShort: reader.work.itemsShort, pastDueTotals: await readPastDueTotals(ctx, reader, limitations) })
}
