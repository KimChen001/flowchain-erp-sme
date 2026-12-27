import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { AUTOMATION_PAUSE_REASONS } from './automation-rules.mjs'

// The assistant's list of standing instructions and the lines it says first
// after a run (src/modules/ai-assistant/v2/StandingInstructions.tsx), rendered
// from what GET /api/automation-rules answers. English is the default.

const CJK = /[㐀-鿿]/
const LEFT_OUT = ['set_aside', 'no_supplier', 'purchase_unit', 'no_price', 'other_currency', 'no_lead_time', 'refused', 'limit_drafts', 'limit_amount']

async function loadClient() {
  const directory = await mkdtemp(join(tmpdir(), 'flowchain-instructions-'))
  const result = await build({
    stdin: {
      contents: `
        import { createElement } from 'react'
        import { renderToStaticMarkup } from 'react-dom/server'
        import { InstructionNewsRows, StandingInstructions } from './src/modules/ai-assistant/v2/StandingInstructions.tsx'
        export { instructionNews } from './src/modules/ai-assistant/v2/instructionsClient.ts'
        export { isTranslationKey, translate } from './src/i18n/I18n.tsx'
        export const list = (rules, { failed = false, canInstruct = true } = {}) => renderToStaticMarkup(createElement(StandingInstructions, { list: rules && { rules, canInstruct }, failed, onChanged() {}, onNavigate() {} }))
        export const news = (lines) => renderToStaticMarkup(createElement(InstructionNewsRows, { news: lines, onOpen() {} }))
      `,
      resolveDir: resolve(import.meta.dirname, '../..'), loader: 'tsx', sourcefile: 'standing-instructions-entry.tsx',
    },
    bundle: true, platform: 'node', format: 'cjs', write: false, jsx: 'automatic',
    define: { 'import.meta.env.DEV': 'false' }, logLevel: 'silent', loader: { '.css': 'empty', '.svg': 'empty', '.png': 'empty' },
  })
  const file = join(directory, 'instructions.cjs')
  await writeFile(file, result.outputFiles[0].text)
  try { return (await import(pathToFileURL(file).href)).default } finally { await rm(directory, { recursive: true, force: true }) }
}
const client = await loadClient()

const run = (value = {}) => ({ id: 'run-1', state: 'done', counts: { requests: 2, leftOut: 0 }, leftOut: [], errorCode: null, startedAt: '2026-12-21T13:00:20.000Z', ...value })
const rule = (value = {}) => ({
  id: 'rule-1', template: 'reorder_drafts', parameters: {}, trigger: { frequency: 'weekly', weekday: 1, time: '08:00' }, limits: { drafts: 10, amount: 5000 },
  state: 'on', pauseReason: null, owner: { id: 'u1', name: 'Kim' }, mine: true, lastRun: null, waitingDrafts: { count: 0, documents: [] }, nextRunOn: '2026-12-28', ...value,
})
const words = (html) => html.replace(/<svg.*?<\/svg>/gs, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')

test('the row says what it does, when, how the last run went and what waits', () => {
  const waitingDrafts = { count: 12, documents: [{ id: 'pr-1', number: 'PR-202612-0004', supplierName: 'Acme Supply' }] }
  const html = client.list([rule({ lastRun: run({ counts: { requests: 2, leftOut: 1 } }), waitingDrafts })])
  const said = words(html)
  assert.match(said, /Draft purchase requests for what needs reordering/)
  assert.match(said, /Every Monday at 08:00 · next Dec 28, 2026/)
  // Without a workspace loaded the hour is the machine's.
  assert.match(said, /Last run Dec 21, 2026, \d{1,2}:\d{2}.[AP]M: 2 requests drafted/)
  assert.match(said, /Waiting for you:\|PR-202612-0004\|and 11 more/)
  assert.match(said, /1 item left out/)
  assert.match(said, /Run now\|Change\|Switch off\|Set up another/)
  assert.equal(CJK.test(html), false)
  assert.match(words(client.list([rule({ trigger: { frequency: 'daily', weekday: null, time: '07:30' } })])), /Every day at 07:30 .*Not run yet/)
  assert.match(words(client.list([rule({ lastRun: run({ counts: { requests: 0, leftOut: 0 } }) })])), /nothing to order/)
  assert.match(words(client.list([rule({ lastRun: run({ counts: { requests: 0, leftOut: 3 } }) })])), /nothing drafted\|3 items left out/)
  assert.match(words(client.list([rule({ lastRun: run({ state: 'failed', counts: { requests: 0, leftOut: 0 } }) })])), /did not finish/)
})

test('an administrator can only switch a colleague\'s off, and a paused one says why', () => {
  const colleagues = client.list([rule({ mine: false })])
  assert.match(words(colleagues), /set up by Kim/)
  assert.match(colleagues, /ai-instruction-off/)
  assert.doesNotMatch(colleagues, /ai-instruction-run|ai-instruction-change|ai-instruction-on"/)
  const paused = client.list([rule({ state: 'paused', pauseReason: 'drafts_cancelled', nextRunOn: null, lastRun: run({ state: 'skipped' }) })])
  assert.match(words(paused), /Paused: every draft of the last 3 runs was cancelled\./)
  assert.match(paused, /ai-instruction-on"/)
  assert.doesNotMatch(paused, /ai-instruction-last/)
  const off = client.list([rule({ state: 'off', nextRunOn: null })])
  assert.match(words(off), /switched off/)
  assert.doesNotMatch(off, /ai-instruction-off/)
})

test('nothing set up, and a list that could not be read, each say so', () => {
  assert.match(words(client.list([])), /You have none yet\.\|Set one up/)
  assert.doesNotMatch(client.list([], { canInstruct: false }), /Set one up/, 'a role that may not draft is not offered it')
  assert.match(client.list(null, { failed: true }), /could not be loaded/)
})

test('after a run the assistant says what it left, only to its owner, until it is dealt with', () => {
  const waiting = (count) => ({ waitingDrafts: { count, documents: [] } })
  assert.deepEqual(client.instructionNews(null), [])
  assert.deepEqual(client.instructionNews([rule({ lastRun: run() })]), [], 'its drafts are dealt with')
  assert.deepEqual(client.instructionNews([rule({ mine: false, ...waiting(3) })]), [])
  assert.deepEqual(client.instructionNews([rule(waiting(2)), rule({ state: 'off', ...waiting(1) })]), [{ code: 'ready', count: 3 }])
  assert.deepEqual(client.instructionNews([rule({ lastRun: run({ state: 'failed' }) }), rule({ state: 'paused' })]).map((line) => line.code), ['failed', 'paused'])
  const said = words(client.news([{ code: 'ready', count: 3 }, { code: 'failed', count: 1 }, { code: 'paused', count: 1 }]))
  assert.match(said, /3 reorder drafts are ready to check\|The last reorder drafts run did not finish\|Your reorder drafts are paused/)
  assert.match(words(client.news([{ code: 'ready', count: 1 }])), /1 reorder draft is ready to check/)
})

test('every reason a run gives, and every weekday, has words in both languages', () => {
  const keys = [...LEFT_OUT.map((code) => `reason.${code}`), ...Object.values(AUTOMATION_PAUSE_REASONS).map((code) => `pause.${code}`), ...['daily', 1, 2, 3, 4, 5, 6, 7].map((day) => `days.${day}`)].map((key) => `ai.v2.instructions.${key}`)
  for (const key of keys) {
    assert.equal(client.isTranslationKey(key), true, key)
    assert.match(client.translate('zh-CN', key), CJK, key)
    assert.doesNotMatch(client.translate('en-US', key), CJK, key)
  }
})
