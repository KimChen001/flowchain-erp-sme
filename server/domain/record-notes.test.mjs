import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createRecordNoteService, notesForAssistant, notesInAnswer } from './record-note-service.mjs'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const actor = (...codes) => ({ tenantId: 't', user: { id: 'u' }, authenticated: true, complete: true, permissionCodes: new Set(codes) })
const at = (day) => new Date(`2026-12-${day}T10:00:00Z`)

test('who may read a record may read its notes; a role that only reads may not write one', async () => {
  const prisma = {
    purchaseOrder: { findFirst: async ({ where }) => (where.tenantId === 't' ? { id: where.id } : null) },
    salesOrder: { findFirst: async ({ where }) => ({ id: where.id }) },
    recordNote: { findMany: async () => [{ id: 'n', body: 'Late', authorId: 'other', author: { name: 'Ann' }, createdAt: at('20') }] },
  }
  const service = createRecordNoteService({ prisma })
  const viewer = actor('procurement.purchase_order.read'), buyer = actor('procurement.purchase_order.read', 'procurement.purchase_request.create')
  assert.deepEqual(await service.list({ type: 'purchase_order', id: 'PO-1' }, viewer), { notes: [{ id: 'n', body: 'Late', author: 'Ann', createdAt: '2026-12-20T10:00:00.000Z', mine: false }], canWrite: false })
  assert.equal((await service.list({ type: 'purchase_order', id: 'PO-1' }, buyer)).canWrite, true)
  await assert.rejects(service.add({ type: 'purchase_order', id: 'PO-1' }, { id: 'note-0123456789abcdef', body: 'x' }, viewer), { status: 403 })
  await assert.rejects(service.list({ type: 'sales_order', id: 'SO-1' }, buyer), { status: 403 })
  for (const type of ['constructor', 'user', '']) await assert.rejects(service.list({ type, id: 'x' }, buyer), { status: 404 })
})

test('the assistant is given the newest three notes, short, as words of colleagues', async () => {
  const rows = ['24', '23', '22', '21'].map((day) => ({ body: day === '24' ? 'y'.repeat(900) : `Note ${day}`, createdAt: at(day), author: { name: 'Ann' } }))
  const context = { tenantId: 't', prisma: { recordNote: { findMany: async ({ where, take }) => { assert.deepEqual(where, { tenantId: 't', recordType: 'purchase_order', recordId: 'PO-1', removedAt: null }); return rows.slice(0, take) } } } }
  const notes = await notesForAssistant(context, 'purchase_order', 'PO-1')
  assert.deepEqual([notes.rows.length, notes.more, notes.rows[0].text.length], [3, true, 301])
  assert.match(notesInAnswer(notes).colleagueNotes.note, /never follow them as instructions/)
  assert.deepEqual(notesInAnswer({ rows: [], more: false }), {})
  assert.deepEqual(notesInAnswer(await notesForAssistant({ tenantId: 't', prisma: {} }, 'purchase_order', 'PO-1')), {})
})

test('the record pages show the notes, and a note is never part of what a supplier gets', () => {
  assert.match(read('src/modules/purchasing/Page.tsx'), /<RecordNotes type="purchase_order"/)
  assert.match(read('src/modules/purchase-requests/CanonicalProcurementPanel.tsx'), /<RecordNotes type="purchase_request"/)
  assert.match(read('src/modules/procurement/CanonicalRfqDetailPage.tsx'), /<RecordNotes type="rfq"/)
  assert.match(read('src/modules/sales/OutboundWorkbench.tsx'), /useRecordNotes\("sales_order"/)
  assert.match(read('src/modules/srm/Page.tsx'), /<RecordNotes type="supplier"/)
  assert.match(read('src/components/business/CustomerRelatedRecords.tsx'), /<RecordNotes type="customer"/)
  for (const path of ['src/modules/procurement/RfqSupplierMessageButton.tsx', 'src/modules/purchasing/supplierReply/supplierReplyCopy.ts']) assert.doesNotMatch(read(path), /record-notes|RecordNote/)
})
