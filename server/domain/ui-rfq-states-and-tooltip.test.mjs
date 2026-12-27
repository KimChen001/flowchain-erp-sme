import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { STATUS_CHART_COLORS, STATUS_TONE_SHADES, statusToneOf } from '../../src/components/ui/statusTones.ts'

// Procurement look pass (2026-11-22), on top of #443: the RFQ participants'
// states as the status chips of every list, and the supplier performance
// definition kept inside a phone screen. Look only.
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')

test("an RFQ participant's states are status chips in the shared tones", () => {
  // The codes are in the one shared table, by the palette's rules.
  assert.equal(statusToneOf('response_recorded'), 'success')
  assert.equal(statusToneOf('invited_internal'), 'info')
  assert.equal(statusToneOf('no_response'), 'warning')
  assert.equal(statusToneOf('declined'), 'danger')
  assert.equal(statusToneOf('planned'), 'neutral')
  assert.equal(statusToneOf('withdrawn'), 'neutral')
  assert.equal(statusToneOf('closed'), 'neutral')
  // One label, one colour: the Chinese labels the table already knew agree.
  assert.equal(statusToneOf('已拒绝'), statusToneOf('declined'))
  assert.equal(statusToneOf('已撤回'), statusToneOf('withdrawn'))
  // Each new code charts in its tone's family.
  for (const code of ['response_recorded', 'invited_internal', 'no_response', 'declined', 'planned']) {
    assert.ok(STATUS_TONE_SHADES[statusToneOf(code)].includes(STATUS_CHART_COLORS[code]), code)
  }

  const page = read('src/modules/procurement/CanonicalRfqDetailPage.tsx')
  // One list of suppliers: each has one chip for where it stands, "Quoted" once
  // its quote is submitted, and one that says the same is shown once.
  assert.ok(page.includes('<SupplierState supplier={supplier} quotation={quotation} rfqStatus={rfqStatus} awarded={awarded} />'))
  assert.ok(page.includes('chips.push(awarded ? [language === "en-US" ? "Awarded" : "已授标", "awarded"] : quotation.status === "submitted" ? [language === "en-US" ? "Quoted" : "已报价", "response_recorded"]'))
  assert.ok(page.includes('chips.findIndex(([other]) => other === label) === index).map(([label, code]) => <StatusChip key={label} label={label} tone={code === "awarded" ? "success" : statusToneOf(code)} />)'))
  assert.ok(!page.includes('data-testid="rfq-quotations"'))
  // The plain grey and bold lines are gone, and the page keeps no tone table.
  assert.ok(!page.includes('<div className="mt-1 font-medium">{statusLabel(supplier.responseState'))
  assert.doesNotMatch(page, /TONES\b|participantTone/)
  // The comparison page names its suppliers without a quote with the same words.
  const comparison = read('src/modules/procurement/CanonicalRfqComparisonPage.tsx')
  assert.ok(comparison.includes('{localLabel(PARTICIPATION_STATUS_LABELS, participant.status || "", language, participant.statusRaw || tr("状态不可识别", "Unrecognized status"))}'))
  // Every state has its English and Chinese label.
  for (const pair of [
    'planned: ["计划参与", "Planned"]',
    'invited_internal: ["已邀请", "Invited"]',
    'response_recorded: ["已记录响应", "Response recorded"]',
    'no_response: ["暂无响应", "No response"]',
    'declined: ["不报价", "Will not quote"]',
    'withdrawn: ["已撤回", "Withdrawn"]',
    'closed: ["已关闭", "Closed"]',
  ]) assert.ok(page.includes(pair), pair)
})

test('the supplier performance page has no floating panel of method text', () => {
  const panel = read('src/modules/srm/supplierPerformance.tsx')
  // The assistant explains the figures (owner, 2026-12-22). Without it the
  // definition unfolds in the page, so it cannot run past a phone's edge.
  assert.doesNotMatch(panel, /role="tooltip"|useLayoutEffect|definitionTitle/)
  assert.ok(panel.includes('testId="supplier-performance-definition"'))
  // One measure to a paragraph, in both languages.
  const definition = panel.match(/\n  definition: \[\n    "(.*)",\n    "(.*)",\n  \],/)
  assert.deepEqual(definition.slice(1).map((text) => text.split('\\n').length), [9, 9])
})
