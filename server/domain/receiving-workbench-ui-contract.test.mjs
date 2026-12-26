import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../../src/modules/receiving/ReceivingPostingWorkbench.tsx', import.meta.url), 'utf8')

test('receiving workbench exposes explicit loading, capability, conflict, post, and reversal states', () => {
  for (const marker of ['receiving-loading', 'receiving-error', 'Post receipt', 'Reverse receipt', 'View reversal', 'Confirm posting', 'Confirm reversal', 'BackToListLink', 'impact-preview', 'reversal-reason', 'Read-only.', 'Unavailable', 'receiving-reconciliation', 'availableActions.primaryAction', 'onNavigate', 'Data was refreshed']) {
    assert.match(source, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), marker)
  }
})

test('receiving workbench keeps the detail page compact: one totals row, no repeated warehouse, matched reconciliation folded', () => {
  // The totals sit in one row under the header facts, without a second posting status.
  assert.match(source, /data-testid="receiving-summary"/)
  assert.doesNotMatch(source, /"Posting status"/)
  // The lines' warehouse column shows only when a line differs from the receipt's warehouse.
  assert.match(source, /\.\.\.\(showLineWarehouse \? \[\[say\("Warehouse", "仓库"\), false\]/)
  // Every balance matching is one line that opens, closed at first, and the
  // totals do not say it a second time. Any difference shows the table at once.
  for (const marker of ['receiving-reconciliation-summary', 'receiving-reconciliation-toggle', 'balances match their movements']) assert.ok(source.includes(marker), marker)
  assert.match(source, /\(allBalancesMatch\s*\? <FoldCard/)
  assert.match(source, /\{reconciliationEntries\.length \? reconciliationTable : /)
  assert.match(source, /grn\.importedHistory \|\| allBalancesMatch \? \[\]/)
  // The related records are buttons in the header card, only those with something to open.
  assert.match(source, /const shownLinks = links\.filter\(\(link\) => link\.count > 0\);/)
  // The timeline is one line, its newest event, until opened.
  assert.match(source, /<FoldCard id="evidence"/)
})

test('receiving workbench maps the stable command error vocabulary without raw database errors', () => {
  for (const code of ['CAPABILITY_NOT_AVAILABLE', 'AUTHENTICATION_REQUIRED', 'PERMISSION_DENIED', 'TENANT_CONTEXT_REQUIRED', 'ACTOR_NOT_PROVISIONED', 'RECEIVING_NOT_FOUND', 'RECEIVING_VALIDATION_FAILED', 'RECEIVING_OVER_RECEIPT', 'RECEIVING_ALREADY_POSTED', 'RECEIVING_VERSION_CONFLICT', 'RECEIVING_CONCURRENT_POSTING_CONFLICT', 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD', 'RECEIVING_ALREADY_REVERSED', 'RECEIVING_REVERSAL_NOT_SAFE']) assert.match(source, new RegExp(code))
  assert.doesNotMatch(source, /P2002|P2034|SQLSTATE|40001|40P01/)
})
