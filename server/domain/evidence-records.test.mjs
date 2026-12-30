import test from 'node:test'
import assert from 'node:assert/strict'
import { statusToneOf } from '../../src/components/ui/statusTones.ts'
import { EVIDENCE_ROWS_SHOWN, evidenceRows, foldsEvidence } from '../../src/components/evidence/evidenceRecords.ts'

const anchor = { id: 'SO-1', type: 'sales_order' }
// The stock's own status carries its risk (低库存), and the server makes a
// signal of it that names the item.
const item = (id, status = 'active') => [{ id, type: 'item', status: 'active' }, { id, type: 'inventory_item', status }]
const signal = (label, ...affectedNodes) => ({ label, affectedNodes })

test('an item and its stock are one line that opens the stock, and what is at risk comes first', () => {
  const { rows, signals } = evidenceRows({ anchor, nodes: [anchor, ...item('A'), ...item('B', '低库存'), ...item('C')], riskSignals: [signal('低库存', 'B')] })
  assert.deepEqual(signals, [])
  assert.deepEqual(rows.map((row) => [row.type, row.node.id, row.node.type, row.state]), [
    ['item', 'B', 'inventory_item', '低库存'], ['item', 'A', 'inventory_item', ''], ['item', 'C', 'inventory_item', ''],
  ])
  // Without the right to see stock, the line opens the item.
  assert.equal(evidenceRows({ anchor, nodes: [anchor, { id: 'A', type: 'item', status: 'active' }] }).rows[0].node.type, 'item')
})

test('stock just above its safety stock is said to be near it, not an exception', () => {
  const { rows } = evidenceRows({ anchor, nodes: [anchor, ...item('A', '异常')], riskSignals: [signal('异常', 'A')] })
  assert.equal(rows[0].state, '接近安全库存')
  assert.deepEqual(['低库存', '接近安全库存', '缺货'].map(statusToneOf), ['warning', 'warning', 'danger'])
})

test('other records keep a line each with their status', () => {
  const { rows } = evidenceRows({ anchor, nodes: [anchor, { id: 'PO-1', type: 'purchase_order', status: 'issued' }, { id: 'S-1', type: 'supplier', status: 'active' }] })
  assert.deepEqual(rows.map((row) => [row.type, row.state]), [['purchase_order', 'issued'], ['supplier', '']])
})

test('a warning that is not about one listed item stays above the list', () => {
  const nodes = [anchor, ...item('A', '低库存'), { id: 'PO-1', type: 'purchase_order', status: 'blocked' }]
  const { rows, signals } = evidenceRows({ anchor, nodes, riskSignals: [signal('低库存', 'A'), signal('缺货', 'SO-1'), signal('blocked', 'PO-1'), signal('低库存', 'X'), signal('异常')] })
  assert.deepEqual(signals.map((row) => row.affectedNodes), [['SO-1'], ['PO-1'], ['X'], []])
  assert.deepEqual(rows.map((row) => row.state), ['blocked', '低库存'])
})

test('what an order was shipped and invoiced with comes before its items', () => {
  const nodes = [anchor, ...item('A'), ...item('B', '低库存'), { id: 'DN-1', type: 'shipment', status: 'posted' }, { id: 'AR-1', type: 'customer_invoice', status: 'to_be_paid' }]
  const { rows } = evidenceRows({ anchor, nodes, riskSignals: [signal('低库存', 'B')] })
  assert.deepEqual(rows.map((row) => row.node.id), ['DN-1', 'AR-1', 'B', 'A'])
})

test('a list folds only when that saves more than two lines', () => {
  assert.equal(foldsEvidence(EVIDENCE_ROWS_SHOWN + 2), false)
  assert.equal(foldsEvidence(EVIDENCE_ROWS_SHOWN + 3), true)
})
