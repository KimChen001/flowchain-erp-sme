import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AGING_BUCKETS, LANDING_WEEKS, ageByCurrency, agingBucket, agingDays, createOperationalFinanceO2cReadService, dueByWeek, landingWeeks } from './operational-finance-o2c-read-service.mjs'
// The shared in-memory stand-in for the Prisma where clauses the landing uses.
import { inMemoryModel } from './test-fixtures/in-memory-prisma.mjs'

// UI review round 8 (2026-11-12): the Payables & receivables overview showed
// eight counts and no money; "52 Overdue receivables" never said how much was
// owed. The landing now returns, per currency and never added across
// currencies, what we owe and are owed in aging buckets, by the aging page's
// own rules, and what falls due week by week.
// Amounts need the records' read permission and finance.amounts.read; without
// them the counts stay and the amounts are null.

const TENANT = 'tenant-finance-landing'
const identity = { authenticated: true, tenantId: TENANT, userId: 'user-1', role: 'manager' }
const FULL = [
  'finance.overview.read', 'finance.payable.read', 'finance.receivable.read', 'finance.amounts.read',
  'finance.partner_snapshot.read', 'finance.supplier_invoice.read',
]
const userWith = (permissions) => ({
  id: 'user-1', tenantId: TENANT, role: 'manager', status: 'active', rolesAssignedAt: new Date('2026-11-01T00:00:00Z'),
  warehouseScopes: [],
  roleAssignments: [{ status: 'active', role: { id: 'role-1', roleKey: 'finance', name: 'Finance', status: 'active', permissions: permissions.map((permissionCode) => ({ permissionCode })) } }],
})

// Today in the workspace (Europe/London) is 2026-11-10.
const NOW = new Date('2026-11-10T12:00:00Z')
const day = (text) => new Date(`${text}T00:00:00.000Z`)
const receivable = (id, currency, due, status, outstanding, disputeStatus = 'none') => ({
  id, tenantId: TENANT, obligationNumber: `AR-${id}`, currency, dueDate: day(due), status, disputeStatus,
  originalAmount: outstanding, outstandingAmount: outstanding, approvedCreditAmount: '0.0000', version: 1,
  customerInvoice: { id: `CI-${id}`, invoiceNumber: `CI-${id}`, customerNameSnapshot: 'Customer' },
})
const payable = (id, currency, due, status, outstanding) => ({
  id, tenantId: TENANT, obligationNumber: `AP-${id}`, currency, dueDate: day(due), status, outstandingAmount: outstanding,
})
function fakePrisma(permissions = FULL) {
  return {
    tenant: { findUnique: async () => ({ timezone: 'Europe/London' }) },
    user: { findFirst: async () => structuredClone(userWith(permissions)) },
    receivableObligation: inMemoryModel([
      receivable('R1', 'GBP', '2026-11-20', 'open', '100.0000'), // not yet due
      receivable('R2', 'GBP', '2026-11-01', 'open', '50.0000'), // 9 days past due
      receivable('R3', 'GBP', '2026-08-01', 'partially_settled', '25.5000'), // 101 days
      receivable('R4', 'GBP', '2026-10-01', 'disputed', '75.0000', 'open'), // owed, disputed: in aging, not "overdue"
      receivable('R5', 'USD', '2026-09-01', 'open', '40.0000'), // 70 days
      receivable('R6', 'GBP', '2026-01-01', 'settled', '0.0000'), // paid
    ]),
    payableObligation: inMemoryModel([
      payable('P1', 'GBP', '2026-11-12', 'approved', '80.0000'), // due in 2 days
      payable('P2', 'GBP', '2026-11-17', 'held', '20.0000'), // due in 7 days
      payable('P3', 'GBP', '2026-11-18', 'export_ready', '30.0000'), // due in 8 days
      payable('P4', 'GBP', '2026-11-05', 'approved', '10.0000'), // 5 days past due
      payable('P5', 'USD', '2026-11-10', 'partially_settled', '60.0000'), // due today
      payable('P6', 'GBP', '2026-09-01', 'settled', '0.0000'),
    ]),
    // One invoice with two open differences (price and amount), one with none:
    // the card counts the invoice once (UI review 11). The held one has its
    // amount and a due date 40 days past (design audit L2-01, f13), and an
    // imported held one has neither due nor invoice date. INV-ONHOLD is a
    // bill whose payable (P2) is on hold from payment: to pay, not held by the
    // match.
    supplierInvoice: inMemoryModel([
      { id: 'INV-HELD', tenantId: TENANT, status: 'exception', currency: 'GBP', invoiceDate: day('2026-09-15'), dueDate: day('2026-10-01'), totalAmount: '300.0000', matchExceptions: [{ status: 'open' }, { status: 'open' }] },
      { id: 'INV-IMPORTED', tenantId: TENANT, status: 'exception', currency: 'USD', invoiceDate: null, dueDate: null, totalAmount: null, amount: '5.0000', matchExceptions: [{ status: 'rejected' }] },
      { id: 'INV-ONHOLD', tenantId: TENANT, status: 'held', currency: 'GBP', invoiceDate: day('2026-10-17'), dueDate: day('2026-11-17'), totalAmount: '20.0000', matchExceptions: [] },
      { id: 'INV-PAID', tenantId: TENANT, status: 'approved', currency: 'GBP', matchExceptions: [{ status: 'approved' }] },
    ]),
    customerInvoice: inMemoryModel([{ tenantId: TENANT, status: 'issued', currency: 'GBP' }]),
    financeMatchException: inMemoryModel([{ tenantId: TENANT, status: 'open' }]),
    supplierCreditMemo: inMemoryModel([]),
    customerCreditNote: inMemoryModel([]),
  }
}
const capabilities = { 'receivable-obligation': { enabled: true } }
const landing = (permissions) => createOperationalFinanceO2cReadService({ prisma: fakePrisma(permissions), capabilities, now: () => NOW }).landing({ identity })
const byCurrency = (rows) => Object.fromEntries(rows.map((row) => [row.currency, row]))
const buckets = (group) => Object.fromEntries(group.buckets.map((row) => [row.bucket, [row.count, row.amount]]))

test('the overview totals what we owe and are owed per currency, never across currencies', async () => {
  const result = await landing()
  assert.equal(result.timezone, 'Europe/London')
  assert.equal(result.cards.openReceivables, 5)
  assert.equal(result.cards.overdueReceivables, 3)
  assert.equal(result.cards.approvedPayableObligations, 5)
  // Invoices held by a match exception, as the list the card opens
  // (status=exception) shows them: two invoices, not three difference lines.
  assert.equal(result.cards.matchExceptions, 2, 'invoices held by a match exception, not difference lines')
  const owed = byCurrency(result.aging.receivables.groups)
  assert.deepEqual(Object.keys(owed), ['GBP', 'USD'])
  assert.deepEqual([owed.GBP.count, owed.GBP.amount], [4, '250.5000'])
  assert.deepEqual([owed.USD.count, owed.USD.amount], [1, '40.0000'])
  // To pay: every approved payable not paid in full, held or not.
  const toPay = byCurrency(result.aging.payables.groups)
  assert.deepEqual([toPay.GBP.count, toPay.GBP.amount], [4, '140.0000'])
  assert.deepEqual([toPay.USD.count, toPay.USD.amount], [1, '60.0000'])
  assert.equal(result.aging.payables.groups.reduce((sum, row) => sum + row.count, 0), result.cards.approvedPayableObligations)
  for (const block of [result.aging.payables, result.aging.receivables, result.dueWeeks.payables, result.dueWeeks.receivables]) {
    assert.equal(block.readable, true)
    assert.equal(block.amountsVisible, true)
  }
})

test('what falls due is set out by week, this week first, and adds up to what is not yet due', async () => {
  // Tuesday 2026-11-10 in London.
  const { dueWeeks, aging } = await landing()
  assert.equal(dueWeeks.weeks.length, LANDING_WEEKS + 1)
  assert.deepEqual(dueWeeks.weeks[0], { from: '2026-11-10', to: '2026-11-15' })
  assert.deepEqual(dueWeeks.weeks[1], { from: '2026-11-16', to: '2026-11-22' })
  assert.deepEqual(dueWeeks.weeks.at(-1), { from: '2026-12-14', to: null })
  const pay = byCurrency(dueWeeks.payables.groups)
  // Due in 2 days, then in 7 and 8, which are next week; the one past due is
  // in the aging alone.
  assert.deepEqual(pay.GBP.weeks.map((week) => [week.count, week.amount]).slice(0, 3), [[1, '80.0000'], [2, '50.0000'], [0, '0.0000']])
  assert.deepEqual(pay.USD.weeks[0], { count: 1, amount: '60.0000' }, 'due today is this week')
  const owed = byCurrency(dueWeeks.receivables.groups)
  assert.deepEqual(owed.GBP.weeks[1], { count: 1, amount: '100.0000' })
  // Nothing in dollars falls due: the one owed is past due.
  assert.equal(owed.USD, undefined)
  for (const [side, groups] of [['payables', pay], ['receivables', owed]]) {
    for (const group of Object.values(groups)) {
      const current = buckets(byCurrency(aging[side].groups)[group.currency]).current
      assert.deepEqual([group.weeks.reduce((sum, week) => sum + week.count, 0), group.weeks.reduce((sum, week) => sum + Number(week.amount), 0)], [current[0], Number(current[1])], `${side} ${group.currency}`)
    }
  }
})

test('a week runs Monday to Sunday in the workspace day, and what is far off stands together', () => {
  // Sunday evening in New York, already Monday in London.
  const at = new Date('2026-11-16T02:00:00Z')
  assert.deepEqual(landingWeeks(at, 'America/New_York').slice(0, 2), [{ from: '2026-11-15', to: '2026-11-15' }, { from: '2026-11-16', to: '2026-11-22' }])
  assert.deepEqual(landingWeeks(at, 'Europe/London')[0], { from: '2026-11-16', to: '2026-11-22' })
  const rows = [['2026-11-14', '1'], ['2026-11-15', '2'], ['2026-11-16', '4'], ['2026-12-13', '8'], ['2026-12-20', '16'], ['2027-06-01', '32']]
    .map(([due, outstandingAmount]) => ({ currency: 'USD', dueDate: day(due), outstandingAmount }))
  const totals = (timezone) => dueByWeek(rows, at, timezone).get('USD').map((week) => Number(week.total) / 10000)
  assert.deepEqual(totals('America/New_York'), [2, 4, 0, 0, 8, 48])
  assert.deepEqual(totals('Europe/London'), [4, 0, 0, 8, 16, 32])
})

test('the aging strip uses the aging page buckets and agrees with the aging page', async () => {
  const result = await landing()
  assert.deepEqual(result.aging.receivables.groups.map((group) => group.currency), ['GBP', 'USD'])
  const [gbp, usd] = result.aging.receivables.groups
  assert.deepEqual(buckets(gbp), {
    current: [1, '100.0000'], '1_30': [1, '50.0000'], '31_60': [1, '75.0000'], '61_90': [0, '0.0000'], '90_plus': [1, '25.5000'],
  })
  assert.equal(gbp.amount, '250.5000')
  assert.deepEqual(buckets(usd)['61_90'], [1, '40.0000'])
  // The aging page reads the same receivables into the same buckets.
  const page = await createOperationalFinanceO2cReadService({ prisma: fakePrisma(), capabilities, now: () => NOW }).aging({}, { identity })
  for (const group of page.groups) {
    const strip = result.aging.receivables.groups.find((entry) => entry.currency === group.currency)
    for (const bucket of AGING_BUCKETS) assert.equal(buckets(strip)[bucket][1], group[bucket], `${group.currency} ${bucket}`)
    assert.equal(strip.amount, group.total)
    assert.equal(strip.count, group.count)
  }
  // Payables age by the same days.
  const [payGbp] = result.aging.payables.groups
  assert.deepEqual(buckets(payGbp), {
    current: [3, '130.0000'], '1_30': [1, '10.0000'], '31_60': [0, '0.0000'], '61_90': [0, '0.0000'], '90_plus': [0, '0.0000'],
  })
})

// Design audit L2-01 (= L7-17), f13: payables and their aging read only the
// payables, which exist once a supplier invoice is approved, so an invoice
// the three-way match held (received, recorded, owed) was in no liability or
// aging figure, however long past its due date. Owner decision 2026-11-15:
// "To pay" stays as it is; the held invoices are a row of their own,
// "Held (match exception)", and count in the payables aging.
test('a supplier invoice held by a match exception is owed: its own row in the payables aging and in its total, never in To pay', async () => {
  const result = await landing()
  // To pay is unchanged: the payables still owed, P2 on hold from payment included.
  assert.equal(result.cards.approvedPayableObligations, 5)
  const toPay = byCurrency(result.aging.payables.groups)
  assert.deepEqual([toPay.GBP.count, toPay.GBP.amount], [4, '140.0000'])
  assert.deepEqual([toPay.USD.count, toPay.USD.amount], [1, '60.0000'])
  // Held (match exception): INV-HELD, 40 days past its due date, and the
  // imported one aged as due today. INV-ONHOLD is not in it.
  const held = byCurrency(result.aging.heldForMatch.groups)
  assert.equal(result.aging.heldForMatch.readable, true)
  assert.deepEqual([held.GBP.count, held.GBP.amount], [1, '300.0000'])
  assert.deepEqual(buckets(held.GBP)['31_60'], [1, '300.0000'])
  assert.deepEqual([held.USD.count, held.USD.amount], [1, '5.0000'])
  assert.deepEqual(buckets(held.USD).current, [1, '5.0000'])
  // The aging's total: To pay and Held together, each amount once.
  const owed = byCurrency(result.aging.payablesWithHeld.groups)
  assert.deepEqual([owed.GBP.count, owed.GBP.amount], [5, '440.0000'])
  assert.deepEqual(buckets(owed.GBP), {
    current: [3, '130.0000'], '1_30': [1, '10.0000'], '31_60': [1, '300.0000'], '61_90': [0, '0.0000'], '90_plus': [0, '0.0000'],
  })
  assert.deepEqual([owed.USD.count, owed.USD.amount], [2, '65.0000'])
  // The held row counts what the Match exceptions card counts.
  assert.equal(result.aging.heldForMatch.groups.reduce((sum, group) => sum + group.count, 0), result.cards.matchExceptions)
  // A reader who may not read supplier invoices gets To pay alone.
  const noBills = await landing(FULL.filter((code) => code !== 'finance.supplier_invoice.read'))
  assert.equal(noBills.aging.heldForMatch.readable, false)
  assert.deepEqual(noBills.aging.heldForMatch.groups, [])
  assert.deepEqual(noBills.aging.payablesWithHeld.groups, noBills.aging.payables.groups)
})

test('ageByCurrency is the aging page rule: agingBucket(agingDays(due))', () => {
  const rows = [
    { currency: 'GBP', dueDate: day('2026-11-10'), outstandingAmount: '1.0000' },
    { currency: 'GBP', dueDate: day('2026-11-09'), outstandingAmount: '2.0000' },
    { currency: 'GBP', dueDate: day('2026-08-11'), outstandingAmount: '4.0000' },
    { currency: 'GBP', dueDate: day('2026-08-12'), outstandingAmount: '8.0000' },
  ]
  for (const row of rows) assert.ok(AGING_BUCKETS.includes(agingBucket(agingDays(row.dueDate, NOW, 'Europe/London'))))
  const group = ageByCurrency(rows, NOW, 'Europe/London').get('GBP')
  // Due today is current; yesterday is 1-30; 91 days is over 90; 90 days is 61-90.
  assert.deepEqual(group.counts, { current: 1, '1_30': 1, '31_60': 0, '61_90': 1, '90_plus': 1 })
  assert.equal(group.total, 150000n)
})

test('a reader without finance.amounts.read keeps the counts and gets no amount', async () => {
  const result = await landing(FULL.filter((code) => code !== 'finance.amounts.read'))
  assert.equal(result.cards.overdueReceivables, 3)
  assert.equal(result.cards.openReceivables, 5)
  for (const block of [result.dueWeeks.payables, result.dueWeeks.receivables]) {
    assert.equal(block.readable, true)
    assert.equal(block.amountsVisible, false)
    assert.ok(block.groups.length > 0)
    for (const group of block.groups) for (const week of group.weeks) assert.equal(week.amount, null)
  }
  for (const view of [result.aging.receivables, result.aging.payables, result.aging.heldForMatch, result.aging.payablesWithHeld]) {
    assert.equal(view.amountsVisible, false)
    for (const group of view.groups) {
      assert.equal(group.amount, null)
      for (const row of group.buckets) assert.equal(row.amount, null)
    }
  }
  // Bucket counts stay, for the bar.
  assert.deepEqual(buckets(result.aging.receivables.groups[0]).current, [1, null])
  assert.ok(!/"amount":"/.test(JSON.stringify({ aging: result.aging, dueWeeks: result.dueWeeks })), 'no amount in the payload')
})

test('a reader who may not read receivables or payables gets no rows from them, only the overview counts', async () => {
  const noReceivables = await landing(FULL.filter((code) => code !== 'finance.receivable.read'))
  assert.equal(noReceivables.cards.overdueReceivables, 3)
  for (const block of [noReceivables.dueWeeks.receivables, noReceivables.aging.receivables]) {
    assert.equal(block.readable, false)
    assert.equal(block.amountsVisible, false)
  }
  assert.deepEqual(noReceivables.dueWeeks.receivables.groups, [])
  assert.deepEqual(noReceivables.aging.receivables.groups, [])
  // Payables are still readable with their amounts.
  assert.equal(noReceivables.aging.payables.amountsVisible, true)
  assert.equal(byCurrency(noReceivables.aging.payables.groups).GBP.amount, '140.0000')

  const noPayables = await landing(FULL.filter((code) => code !== 'finance.payable.read'))
  assert.equal(noPayables.cards.approvedPayableObligations, 5)
  assert.equal(noPayables.dueWeeks.payables.readable, false)
  assert.deepEqual(noPayables.dueWeeks.payables.groups, [])
  assert.deepEqual(noPayables.aging.payables.groups, [])
  // Held invoices are aged with the payables, so they need its permission too.
  assert.equal(noPayables.aging.heldForMatch.readable, false)
  assert.deepEqual(noPayables.aging.heldForMatch.groups, [])
  assert.deepEqual(noPayables.aging.payablesWithHeld.groups, [])
  assert.equal(noPayables.aging.receivables.amountsVisible, true)

  // No finance.overview.read: no landing at all.
  await assert.rejects(landing(FULL.filter((code) => code !== 'finance.overview.read')), { code: 'PERMISSION_DENIED' })
})

test('the overview page shows amounts per currency, what is owed by days past due, and the counts with something in them', () => {
  const [page, aging, weeks] = ['OperationalFinanceP2pWorkbench', 'AgingOverview', 'DueWeeks'].map((file) => readFileSync(new URL(`../../src/modules/finance/${file}.tsx`, import.meta.url), 'utf8'))
  // Each amount stands once: no row of number cards over the same totals
  // (owner 12/30: never two blocks for the same thing). A total opens the
  // list it counts, with the same filter.
  const landingPage = page.slice(page.indexOf('export function FinanceLanding'), page.indexOf('const LIST_COPY'))
  assert.doesNotMatch(landingPage, /ActionableMetricCard/)
  for (const to of ['/app/finance/payables?status=outstanding', '/app/finance/receivables?status=outstanding'])
    assert.ok(aging.includes(`to="${to}"`), to)
  // Amounts are joined per currency, never summed.
  assert.match(aging, /formatMetric\(Number\(row\.amount\), "currency", row\.currency, \{ locale, language \}\)\)\.join\(" · "\)/)
  // A hidden amount leaves the number of invoices, and the weeks are not drawn.
  assert.match(aging, /whole\.amountsVisible \? shownAmount\(group, group\.currency, true\) : invoices\(group\.count\)/)
  assert.match(weeks, /SIDES\.filter\(\(\[side\]\) => due\[side\]\.amountsVisible\)/)
  assert.match(weeks, /if \(!currencies\.length\) return null/)
  // What is owed: the aging page's buckets in the report palette, linking to the aging page.
  assert.match(aging, /import \{ PALETTE \} from "\.\.\/reports\/charts\/chartOptions"/)
  for (const bucket of ['current', '1_30', '31_60', '61_90', '90_plus']) assert.ok(aging.includes(`["${bucket}", `), bucket)
  assert.match(aging, /`\/app\/finance\/aging\?bucket=\$\{bucket\}/)
  // Held invoices are a part of their own, after what is to pay, opening the
  // supplier invoices held by a match exception; how late they are and why
  // they are held is in the part's tooltip.
  assert.match(aging, /heldLink="\/app\/procurement\/bills\?status=exception"/)
  assert.match(aging, /heldRow: \["Held \(match exception\)", "冻结（匹配例外）"\]/)
  assert.match(aging, /\.\.\.ages, say\("heldNote"\)\]/)
  // A bucket or a count with nothing in it is left out.
  assert.match(aging, /return row\?\.count \? \[\{ key: bucket,/)
  assert.match(page, /data-testid="finance-overview-secondary"/)
  assert.match(page, /\.filter\(\(\[key\]\) => \(data\.cards\[key\] \?\? 0\) > 0\)/)
  // The notice as a caption.
  assert.match(page, /data-testid="finance-overview-notice"/)
  assert.match(page, /\{t\("finance\.noMoneyMoved"\)\}/)
  // The currency card became one line.
  assert.doesNotMatch(page, /t\("finance\.currency"\)/)
  assert.match(page, /data-testid="finance-currency-limitation"/)
})
