import assert from 'node:assert/strict'
import test from 'node:test'
import { CHANGE_MAX_DAYS, comparedPeriods, explainAmountChange, explainLateDeliveries, partyChanges, shortened } from './change-breakdown.mjs'

const line = (sku, quantity, amount, extra = {}) => ({ sku, itemId: `id-${sku}`, itemName: `Item ${sku}`, unit: 'pcs', quantity, amount, party: 'Acme', ...extra })
const partsOf = (result) => Object.fromEntries(result.parts.map((row) => [row.part, row.amountChange]))
const total = (rows) => Math.round(rows.reduce((value, row) => value + row.amountChange, 0) * 10_000) / 10_000

test('whole months are compared with as many whole months before', () => {
  assert.deepEqual(comparedPeriods({ from: '2026-11-01', to: '2026-11-30' }, '2026-12-19'), {
    now: { from: '2026-11-01', to: '2026-11-30', days: 30 }, before: { from: '2026-10-01', to: '2026-10-31', days: 31 }, basis: 'months_before',
  })
  const quarter = comparedPeriods({ from: '2026-01-01', to: '2026-03-31' }, '2026-12-19')
  assert.deepEqual(quarter.before, { from: '2025-10-01', to: '2025-12-31', days: 92 })
  assert.deepEqual(comparedPeriods({ from: '2024-03-01', to: '2024-03-31' }).before, { from: '2024-02-01', to: '2024-02-29', days: 29 })
})

test('a month still running is compared with the same days of the month before', () => {
  const result = comparedPeriods({ from: '2026-12-01', to: '2026-12-31' }, '2026-12-19')
  assert.deepEqual(result, {
    now: { from: '2026-12-01', to: '2026-12-19', days: 19 }, before: { from: '2026-11-01', to: '2026-11-19', days: 19 }, basis: 'same_days_months_before', endsToday: true,
  })
  // A shorter month before ends on its own last day.
  assert.deepEqual(comparedPeriods({ from: '2026-03-01', to: '2026-03-30' }).before, { from: '2026-02-01', to: '2026-02-28', days: 28 })
})

test('other periods are compared with the same number of days just before, or with the given one', () => {
  assert.deepEqual(comparedPeriods({ from: '2026-11-10', to: '2026-11-16' }).before, { from: '2026-11-03', to: '2026-11-09', days: 7 })
  const given = comparedPeriods({ from: '2026-11-01', to: '2026-11-30', compareFrom: '2025-11-01', compareTo: '2025-11-30' })
  assert.deepEqual([given.before.from, given.before.to, given.basis], ['2025-11-01', '2025-11-30', 'given'])
})

test('a period that cannot be compared is refused', () => {
  for (const args of [
    {}, { from: '2026-11-31', to: '2026-12-01' }, { from: '2026-12-02', to: '2026-12-01' }, { from: 'last month', to: '2026-12-01' },
    { from: '2027-01-01', to: '2027-01-31' }, // not started
    { from: '2026-11-01', to: '2026-11-30', compareFrom: '2026-10-15', compareTo: '2026-11-02' }, // overlap
    { from: '2026-11-01', to: '2026-11-30', compareFrom: '2026-10-01' },
  ]) assert.deepEqual(comparedPeriods(args, '2026-12-19'), { error: 'invalid_period' }, JSON.stringify(args))
  assert.deepEqual(comparedPeriods({ from: '2023-01-05', to: '2026-01-05' }), { error: 'period_too_long' })
  assert.equal(CHANGE_MAX_DAYS, 731)
})

test('one item: a price part and a quantity part that add up to the change', () => {
  const result = explainAmountChange({ now: { lines: [line('A', 120, 1320)] }, before: { lines: [line('A', 100, 1000)] } })
  assert.deepEqual([result.amountNow, result.amountBefore, result.amountChange, result.changePercent], [1320, 1000, 320, 32])
  assert.deepEqual(partsOf(result), { price: 120, quantity: 200 })
  assert.deepEqual(result.items, [{
    sku: 'A', itemId: 'id-A', itemName: 'Item A', unit: 'pcs', amountNow: 1320, amountBefore: 1000, amountChange: 320, parties: ['Acme'], part: 'in_both',
    quantityNow: 120, quantityBefore: 100, unitPriceNow: 11, unitPriceBefore: 10, priceEffect: 120, quantityEffect: 200,
  }])
})

test('the average price is over all the lines of the item in the period', () => {
  const result = explainAmountChange({
    now: { lines: [line('A', 10, 100), line('a', 30, 360, { party: 'Birch' })] },
    before: { lines: [line('A', 40, 400)] },
  })
  assert.deepEqual(partsOf(result), { price: 60 })
  assert.deepEqual(result.items[0].parties, ['Birch', 'Acme'])
})

test('items in one period only, unsplittable items and amounts off the lines are parts of their own', () => {
  const result = explainAmountChange({
    now: { total: 2000, lines: [line('NEW', 5, 500), line('BOX', 10, 300, { unit: 'box' }), line('NOQTY', null, 80), line('SAME', 10, 100), { amount: 40 }] },
    before: { total: 1000, lines: [line('OLD', 2, 250), line('BOX', 100, 200), line('NOQTY', 3, 60), line('SAME', 10, 100)] },
  })
  assert.deepEqual(partsOf(result), { only_now: 500, only_before: -250, not_split: 160, not_on_lines: 590 })
  assert.equal(total(result.parts), result.amountChange)
  assert.deepEqual(result.items.map((row) => [row.sku, row.part, row.amountChange]), [
    ['NEW', 'only_now', 500], ['OLD', 'only_before', -250], ['BOX', 'not_split', 100], [null, 'not_split', 40], ['NOQTY', 'not_split', 20], ['SAME', 'in_both', 0],
  ])
  // Units differ: neither unit is stated.
  assert.equal(result.items.find((row) => row.sku === 'BOX').unit, null)
})

test('the parts add up to the change for awkward prices and quantities', () => {
  // A fixed sequence, so a failure can be repeated.
  let state = 7
  const next = (limit) => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return state % limit }
  for (let round = 0; round < 200; round += 1) {
    const lines = () => Array.from({ length: next(12) }, () => line(`S${next(6)}`, next(9) ? next(5000) / 7 : null, next(1_000_000) / 100, next(8) ? {} : { unit: 'box' }))
    const now = lines()
    const before = lines()
    const result = explainAmountChange({ now: { lines: now }, before: { lines: before } })
    assert.ok(Math.abs(total(result.parts) - result.amountChange) < 0.0002, `round ${round}`)
    assert.ok(Math.abs(total(result.items) - result.amountChange) < 0.0002, `round ${round}`)
    assert.ok(!result.parts.some((row) => row.part === 'not_on_lines'), `round ${round}: nothing is off the lines`)
  }
})

test('no earlier amount: no percentage, all of it in this period only', () => {
  const result = explainAmountChange({ now: { lines: [line('A', 1, 10)] }, before: {} })
  assert.equal(result.changePercent, null)
  assert.deepEqual(partsOf(result), { only_now: 10 })
  assert.deepEqual(explainAmountChange({}), { amountNow: 0, amountBefore: 0, amountChange: 0, changePercent: null, parts: [], items: [] })
})

test('suppliers or customers are compared by name, largest change first', () => {
  assert.deepEqual(partyChanges([{ name: 'Acme', amount: 900, documents: 3 }, { name: 'Birch', amount: 50, documents: 1 }], [{ name: 'Acme', amount: 1000, documents: 4 }, { name: 'Cedar', amount: 400, documents: 2 }]), [
    { name: 'Cedar', amountNow: 0, amountBefore: 400, documentsNow: 0, documentsBefore: 2, amountChange: -400 },
    { name: 'Acme', amountNow: 900, amountBefore: 1000, documentsNow: 3, documentsBefore: 4, amountChange: -100 },
    { name: 'Birch', amountNow: 50, amountBefore: 0, documentsNow: 1, documentsBefore: 0, amountChange: 50 },
  ])
})

test('a shortened list says what the rest adds up to', () => {
  const rows = [5, 4, -3, 2].map((amountChange) => ({ amountChange }))
  assert.deepEqual(shortened(rows, 2), { rows: rows.slice(0, 2), rest: { count: 2, amountChange: -1 } })
  assert.deepEqual(shortened(rows, 4), { rows, rest: null })
})

test('late deliveries are counted by the original promised date, by supplier', () => {
  const delivery = (originalPromisedDate, daysLate = 0) => ({ originalPromisedDate, onTime: !daysLate, daysLate })
  const now = { from: '2026-11-01', to: '2026-11-30' }
  const before = { from: '2026-10-01', to: '2026-10-31' }
  const result = explainLateDeliveries({
    now, before, minimumSample: 3,
    suppliers: [
      { supplierId: 's1', supplierName: 'Acme', obligations: [delivery('2026-10-05'), delivery('2026-10-06'), delivery('2026-10-07', 2), delivery('2026-11-01', 4), delivery('2026-11-30', 7), delivery('2026-11-15')] },
      { supplierId: 's2', supplierName: 'Birch', obligations: [delivery('2026-10-31', 3), delivery('2026-11-02')] },
      { supplierId: 's3', supplierName: 'Cedar', obligations: [delivery('2026-09-30', 9)] },
    ],
  })
  assert.deepEqual([result.lateNow, result.lateBefore, result.lateChange, result.deliveriesNow, result.deliveriesBefore], [2, 2, 0, 4, 4])
  assert.deepEqual([result.onTimeNowPercent, result.onTimeBeforePercent, result.averageDelayNowDays, result.averageDelayBeforeDays], [50, 50, 5.5, 2.5])
  assert.deepEqual(result.suppliers.map((row) => [row.name, row.lateChange, row.onTimeNowPercent]), [['Acme', 1, 33.3], ['Birch', -1, null]])
})
