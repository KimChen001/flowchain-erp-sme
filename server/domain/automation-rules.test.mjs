import assert from 'node:assert/strict'
import test from 'node:test'
import { allDraftsCancelled, automationFingerprint, parseAutomationSpec, planAutomationRequests, stillSetAside } from './automation-rules.mjs'

// Standing instructions (docs/ai-onboarding-and-automation-design.md §4): what
// one may say, and what a run makes and leaves out. The runs themselves are
// tested over PostgreSQL in tests/postgres/automation-rules.test.mjs.

const weekly = { template: 'reorder_drafts', trigger: { frequency: 'weekly', weekday: 1, time: '08:00' } }
const field = (name) => (error) => error.code === 'AUTOMATION_RULE_INVALID' && error.status === 400 && error.details.field === name

test('an instruction is a template with typed values and the limits of a run', () => {
  assert.deepEqual(parseAutomationSpec({ ...weekly, note: 'dropped' }), { template: 'reorder_drafts', parameters: {}, trigger: { frequency: 'weekly', weekday: 1, time: '08:00' }, limits: { drafts: 10, amount: 5000 } })
  // A weekday means nothing to a daily instruction, so it is not kept.
  assert.deepEqual(parseAutomationSpec({ ...weekly, trigger: { frequency: 'daily', weekday: 3, time: '23:59' }, limits: { drafts: 2, amount: 750.5 } }).trigger, { frequency: 'daily', weekday: null, time: '23:59' })
  for (const [name, input] of [
    ['template', { ...weekly, template: 'send_orders' }],
    ['template', null],
    ['parameters', { ...weekly, parameters: { supplier: 'acme' } }],
    ['trigger.frequency', { ...weekly, trigger: { frequency: 'hourly', time: '08:00' } }],
    ['trigger.time', { ...weekly, trigger: { ...weekly.trigger, time: '24:00' } }],
    ['trigger.weekday', { ...weekly, trigger: { frequency: 'weekly', time: '08:00' } }],
    ['trigger.weekday', { ...weekly, trigger: { ...weekly.trigger, weekday: 8 } }],
    ['limits.drafts', { ...weekly, limits: { drafts: 0 } }],
    ['limits.drafts', { ...weekly, limits: { drafts: '5' } }],
    ['limits.amount', { ...weekly, limits: { amount: 5001 } }],
    ['limits.amount', { ...weekly, limits: { amount: Number.NaN } }],
  ]) assert.throws(() => parseAutomationSpec(input), field(name), name)
})

test('a dry run counts for one instruction, one person and one workspace', () => {
  const spec = parseAutomationSpec(weekly)
  const mine = { tenantId: 't', ownerId: 'kim' }
  const print = automationFingerprint(spec, mine)
  // The order the database gives the keys back in does not matter.
  assert.equal(automationFingerprint({ limits: { amount: 5000, drafts: 10 }, trigger: { time: '08:00', weekday: 1, frequency: 'weekly' }, parameters: {}, template: 'reorder_drafts' }, mine), print)
  assert.notEqual(automationFingerprint(spec, { ...mine, ownerId: 'lee' }), print)
  assert.notEqual(automationFingerprint(spec, { ...mine, tenantId: 'u' }), print)
  assert.notEqual(automationFingerprint(parseAutomationSpec({ ...weekly, limits: { drafts: 9 } }), mine), print)
})

const line = (sku, supplierId, quantity, unitPrice) => ({ itemId: `id-${sku}`, sku, itemName: sku, supplierId, supplierName: supplierId, quantity, unitPrice })

test('requests are one per supplier, kept whole, and within both limits', () => {
  const lines = [line('A', 'acme', 3, 0.1), line('B', 'bolt', 100, 60), line('C', 'acme', 1, 0.2), line('D', 'crane', 10, 10)]
  const plan = planAutomationRequests(lines, { limits: { drafts: 10, amount: 5000 } })
  // 3 x 0.10 + 0.20 is 0.50 exactly. Bolt's 6,000 is over; Crane still goes.
  assert.deepEqual(plan.requests.map((request) => [request.supplierId, request.amount, request.lines.map((entry) => entry.sku)]), [['acme', 0.5, ['A', 'C']], ['crane', 100, ['D']]])
  assert.deepEqual(plan.leftOut.map((entry) => [entry.sku, entry.reason]), [['B', 'limit_amount']])
  assert.deepEqual(plan.limitsHit, ['limit_amount'])
  // Exactly the limit is within it.
  assert.equal(planAutomationRequests([line('A', 'acme', 50, 100)], { limits: { drafts: 1, amount: 5000 } }).requests.length, 1)
  const few = planAutomationRequests(lines, { limits: { drafts: 1, amount: 5000 } })
  assert.deepEqual([few.requests.length, few.leftOut.map((entry) => entry.reason)], [1, ['limit_drafts', 'limit_drafts']])
  // What an earlier try of the same run drafted counts in both limits.
  assert.equal(planAutomationRequests(lines, { limits: { drafts: 2, amount: 5000 }, made: [{ amount: 1 }] }).requests.length, 1)
  assert.deepEqual(planAutomationRequests([line('D', 'crane', 10, 10)], { limits: { drafts: 9, amount: 150 }, made: [{ amount: 50.01 }] }).limitsHit, ['limit_amount'])
})

test('an item set aside on Today stays out until its decision has run out', () => {
  const today = '2026-12-23'
  const entry = { shortfall: 15, requests: [] }
  const decided = (decision, extra = {}) => ({ kind: 'reorder_now', state: 'decided', decision, snapshot: { decidedOn: '2026-12-20', shortfall: 15 }, ...extra })
  assert.equal(stillSetAside(undefined, entry, today), false)
  assert.equal(stillSetAside(decided('not_needed'), entry, today), true)
  assert.equal(stillSetAside(decided('not_needed'), { ...entry, shortfall: 30 }, today), false, 'the shortfall doubled')
  assert.equal(stillSetAside(decided('not_now', { returnOn: '2026-12-24' }), entry, today), true)
  assert.equal(stillSetAside(decided('not_now', { returnOn: today }), entry, today), false)
  assert.equal(stillSetAside(decided('covered'), { ...entry, requests: [{ status: 'submitted' }] }, today), true)
  assert.equal(stillSetAside(decided('covered'), { ...entry, requests: [{ status: 'draft' }] }, today), false, 'a draft covers nothing')
})

test('only three runs in a row with every draft cancelled pause a rule', () => {
  const runs = (...lists) => lists.map((documentIds) => ({ documentIds }))
  const statuses = new Map([['a', 'cancelled'], ['b', 'cancelled'], ['c', 'cancelled'], ['d', 'submitted'], ['e', 'cancelled']])
  assert.equal(allDraftsCancelled(runs(['a'], ['b'], ['c', 'e']), statuses), true)
  assert.equal(allDraftsCancelled(runs(['a'], ['b']), statuses), false)
  assert.equal(allDraftsCancelled(runs(['a'], ['c', 'd'], ['b']), statuses), false)
  assert.equal(allDraftsCancelled(runs(['a'], ['b'], ['c'], ['d']), statuses), true, 'older runs do not count')
  assert.equal(allDraftsCancelled(runs(['a'], ['b'], ['gone']), statuses), false, 'a draft that cannot be read was not cancelled')
})
