import { overdueReceivableWhere } from '../domain/operational-finance-o2c-read-service.mjs'
import { overduePayableWhere } from '../domain/operational-finance-read-service.mjs'
import { databaseClient } from '../domain/today-work-read-service.mjs'

const PAST_DUE = [
  { kind: 'receivable_overdue', subject: 'receivables', model: 'receivableObligation', where: overdueReceivableWhere },
  { kind: 'payable_overdue', subject: 'payables', model: 'payableObligation', where: overduePayableWhere },
]

// Today reads at most 100 overdue receivables and as many payables. Past that
// the count and the amount come from every one of them, by the same rule.
export async function readPastDueTotals(ctx, reader, limitations) {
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

/** The limitations left once a cut kind is counted in full: its earliest rows
 * are listed, as for every long kind, and nothing is missing from its count. */
export function limitationsAfterTotals(limitations, totals) {
  const counted = new Set(PAST_DUE.filter(({ kind }) => totals[kind]).map(({ subject }) => `truncated:${subject}`))
  return limitations.filter((code) => !counted.has(code))
}
