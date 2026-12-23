import test from 'node:test'
import assert from 'node:assert/strict'
import { closableAreas } from './decision-items.mjs'
import { todayReadLimitations } from '../services/today-read-service.mjs'

// Design audit 2026-11-15 (L11-04): the truncations the business context and
// the reorder list reported never reached closableAreas.
const reader = ({ raw = {}, reorder = null, limitations = [] } = {}) => ({
  raw, context: { dataLimitations: [] }, read: { limitations, sources: reorder ? { reorder } : {} },
})
const many = (count) => Array.from({ length: count }, (_, index) => ({ id: `R-${index}` }))

test('every truncation of Today\'s reads is passed on', () => {
  assert.deepEqual(todayReadLimitations(reader()), [])
  assert.deepEqual(todayReadLimitations(reader({ raw: { truncatedSubjects: [{ subject: 'items', limit: 2000 }, { subject: 'purchase_orders', limit: 500 }] } })), ['truncated:items', 'truncated:purchase_orders'])
  // Sales orders cut where every order with open demand was read are history.
  assert.deepEqual(todayReadLimitations(reader({ raw: { truncatedSubjects: [{ subject: 'sales_orders', openDemandComplete: true }] } })), [])
  assert.deepEqual(todayReadLimitations(reader({ reorder: { dataLimitations: ['transfers_not_considered', 'truncated:shipment_lines'] } })), ['truncated:shipment_lines'])
  // So are purchase requests and RFQs cut where every open one was read.
  assert.deepEqual(todayReadLimitations(reader({ raw: { truncatedSubjects: [{ subject: 'purchase_requests', limit: 500, openComplete: true }, { subject: 'rfqs', limit: 500 }] } })), ['truncated:rfqs'])
  // A long list is not a cut one: with 500 orders and supplier invoices read
  // in full, a finished item still closes.
  const long = reader({ raw: { purchaseOrders: many(600), supplierInvoices: many(500), purchaseRequests: many(500) }, limitations: ['truncated:receivables'] })
  assert.deepEqual(todayReadLimitations(long), ['truncated:receivables'])
  assert.ok(closableAreas({ limitations: todayReadLimitations(long) }).has('purchasing'))
})
