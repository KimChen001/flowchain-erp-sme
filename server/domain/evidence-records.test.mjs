import test from 'node:test'
import assert from 'node:assert/strict'
import { EVIDENCE_ROWS_SHOWN, evidenceRows, foldsEvidence } from '../../src/components/evidence/evidenceRecords.ts'

const anchor = { id: 'SO-1', type: 'sales_order' }
const item = (id, riskLabel = '') => [{ id, type: 'item', status: 'active' }, { id, type: 'inventory_item', status: 'active', riskLabel }]

test('an item and its stock are one line that opens the stock, and what is at risk comes first', () => {
  const { rows } = evidenceRows({ anchor, nodes: [anchor, ...item('A'), ...item('B', '低库存'), ...item('C')] })
  assert.deepEqual(rows.map((row) => [row.type, row.node.id, row.node.type, row.state]), [
    ['item', 'B', 'inventory_item', '低库存'], ['item', 'A', 'inventory_item', ''], ['item', 'C', 'inventory_item', ''],
  ])
  // Without the right to see stock, the line opens the item.
  assert.equal(evidenceRows({ anchor, nodes: [anchor, { id: 'A', type: 'item', status: 'active' }] }).rows[0].node.type, 'item')
})

test('other records keep a line each with their status', () => {
  const { rows } = evidenceRows({ anchor, nodes: [anchor, { id: 'PO-1', type: 'purchase_order', status: 'issued' }, { id: 'S-1', type: 'supplier', status: 'active' }] })
  assert.deepEqual(rows.map((row) => [row.type, row.state]), [['purchase_order', 'issued'], ['supplier', '']])
})

test('a warning a line shows is not said again above the list', () => {
  const nodes = [anchor, ...item('A', '低库存'), ...item('B')]
  const of = (...affectedNodes) => ({ label: 'x', affectedNodes })
  const { signals } = evidenceRows({ anchor, nodes, riskSignals: [of('A'), of('SO-1'), of('B'), of()] })
  assert.deepEqual(signals.map((signal) => signal.affectedNodes), [['SO-1'], ['B'], []])
})

test('a list folds only when that saves more than two lines', () => {
  assert.equal(foldsEvidence(EVIDENCE_ROWS_SHOWN + 2), false)
  assert.equal(foldsEvidence(EVIDENCE_ROWS_SHOWN + 3), true)
})
