import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runEach, sharedTotal, tickRange } from '../../src/components/bulk/runEach.ts'

// Ticked rows of the request and order lists: one step on several records.

const refusal = (status) => Object.assign(new Error('refused'), { status })

test('each record is sent on its own, in order, and a refused one holds none of the others back', async () => {
  const sent = [], progress = []
  const result = await runEach(['a', 'b', 'c'], async (id) => {
    sent.push(id)
    if (id === 'b') throw refusal(409)
  }, (finished) => progress.push(finished))
  assert.deepEqual(sent, ['a', 'b', 'c'])
  assert.deepEqual(progress, [1, 2, 3])
  assert.deepEqual(result.done, ['a', 'c'])
  assert.deepEqual(result.refused.map((entry) => entry.record), ['b'])
  assert.deepEqual(result.left, [])
})

test('a server that cannot be reached, fails, or asks to sign in again stops the run', async () => {
  for (const error of [new TypeError('Failed to fetch'), refusal(500), refusal(401), refusal(429)]) {
    const sent = []
    const result = await runEach(['a', 'b', 'c', 'd'], async (id) => {
      sent.push(id)
      if (id === 'b') throw error
    })
    assert.deepEqual(sent, ['a', 'b'])
    assert.deepEqual(result.done, ['a'])
    assert.deepEqual(result.left, ['c', 'd'])
  }
})

test('Shift takes every box between the last one clicked and this one', () => {
  const order = ['a', 'b', 'c', 'd', 'e']
  assert.deepEqual(tickRange(order, 'b', 'd', true), ['b', 'c', 'd'])
  assert.deepEqual(tickRange(order, 'd', 'b', true), ['b', 'c', 'd'])
  assert.deepEqual(tickRange(order, 'b', 'd', false), ['d'])
  // The last one clicked is on another page, or none was.
  assert.deepEqual(tickRange(order, 'z', 'd', true), ['d'])
  assert.deepEqual(tickRange(order, '', 'd', true), ['d'])
})

test('a total shows only for amounts that are all known and in one currency', () => {
  assert.deepEqual(sharedTotal([{ amount: 10, currency: 'USD' }, { amount: 2.5, currency: 'USD' }]), { amount: 12.5, currency: 'USD' })
  assert.equal(sharedTotal([{ amount: 10, currency: 'USD' }, { amount: 2.5, currency: 'GBP' }]), null)
  assert.equal(sharedTotal([{ amount: 10, currency: 'USD' }, { amount: null, currency: 'USD' }]), null)
  assert.equal(sharedTotal([{ amount: 10, currency: 'USD' }]), null)
  assert.equal(sharedTotal([]), null)
})

test('the lists take the step from the rules of the detail page and send the version read', () => {
  const requests = readFileSync(new URL('../../src/modules/purchase-requests/CanonicalProcurementPanel.tsx', import.meta.url), 'utf8')
  const orders = readFileSync(new URL('../../src/modules/purchasing/Page.tsx', import.meta.url), 'utf8')
  const rules = readFileSync(new URL('../../src/modules/purchasing/components/PurchaseOrderWorkflowActions.tsx', import.meta.url), 'utf8')
  assert.match(requests, /stepOf: \(pr\) => \{\s+const actions = actionsFor\(pr\);/)
  assert.match(requests, /"POST", \{ expectedVersion: pr\.version, reason: "" \}\)/)
  assert.match(orders, /stepOf: entryRules\.nextStep,/)
  assert.match(orders, /expectedVersion: order\.version, reason: ""/)
  const sales = readFileSync(new URL('../../src/modules/sales/OutboundWorkbench.tsx', import.meta.url), 'utf8')
  assert.match(sales, /permissions\?\.has\("sales_order\.submit"\) && row\.workflowStatus === "draft"/)
  assert.match(sales, /expectedOrderVersion: row\.version, idempotencyKey: key\(\)/)
  // Approve only for someone the server says may approve this order.
  assert.match(rules, /\(step !== "approve" \|\| order\.canApprove === true\)/)
})
