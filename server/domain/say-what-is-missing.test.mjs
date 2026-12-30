// A line that needs attention says what is missing, and there is a way to
// settle it (owner's design notes, 12/29, points 2 and 6). These read the
// page sources.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const between = (source, from, to) => {
  const start = source.indexOf(from)
  assert.ok(start >= 0, `${from} is not there`)
  return source.slice(start, source.indexOf(to, start + from.length))
}

test('system readiness names the empty field, the missing warehouse or the details to confirm', () => {
  const settings = read('src/modules/settings/WorkspaceSettings.tsx')
  const view = between(settings, 'if (view === "readiness") {', 'if (view === "warehouse-access") {')
  for (const words of ['Still empty: ', '待填写：', 'No warehouse yet', '还没有可用的仓库', 'Confirm the base currency and timezone', '请确认本位币和时区']) assert.ok(view.includes(words), words)
  // The status comes from what is missing, never from a mark beside it.
  assert.match(view, /status: missing \? "warn" : "pass"/)
  assert.doesNotMatch(view, /profileCompletedAt/)
})

test('company details that came filled in can be confirmed as they are, until a posted record locks them', () => {
  const settings = read('src/modules/settings/WorkspaceSettings.tsx')
  assert.match(settings, /const companyToConfirm = !workspace\.workspaceCompletedAt && !workspace\.baseCurrencyLocked;/)
  assert.match(settings, /state === "saved"\) return confirm \? <button [^>]*data-testid="settings-confirm"/)
  assert.match(settings, /onSave=\{saveWorkspace\} confirm=\{companyToConfirm \?/)
})

test('the purchase request form reads its choices again on coming back, without a refresh button', () => {
  const panel = read('src/modules/purchase-requests/CanonicalProcurementPanel.tsx')
  assert.doesNotMatch(panel, /RefreshCw/)
  const refresh = between(panel, 'const refresh = () => {', 'removeEventListener("visibilitychange"')
  assert.match(refresh, /loadChoices\(\)/)
  // Not the requests: a newer version under the open form would let a save
  // overwrite a change made meanwhile.
  assert.doesNotMatch(between(panel, 'const loadChoices = async () => {', 'const load = async () => {'), /procurement\/requests|setRows/)
})
