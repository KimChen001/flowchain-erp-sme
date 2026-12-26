import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ASSISTANT_PAGES, openPageFigures, openPageNotes, openPageTurn } from './ai-assistant-v2-open-page.mjs'
import { AI_ASSISTANT_V2_TOOLS } from './ai-assistant-v2-data-tools.mjs'
import { AI_READ_TOOLS } from './ai-read-tools.mjs'
import { checkAiModelFirstGrounding } from './ai-model-first-grounding.mjs'
import { DEMAND_WINDOW_DAYS, MIN_SHIPMENT_DAYS } from './reorder-list.mjs'
import { SUGGESTION_REVIEW_DAYS } from './reorder-point-suggestion.mjs'
import { SUPPLIER_SCORECARD_RULES } from './supplier-scorecard.mjs'

// The pages the assistant explains (owner, 2026-12-22): a page that works
// figures out keeps no method paragraphs of its own, so the notes the model
// gets must say what the page's code does.
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const pages = ASSISTANT_PAGES.map((page) => [page, openPageNotes({ page })])

test('only a page the assistant explains has notes', () => {
  assert.deepEqual([...ASSISTANT_PAGES], ['reorder_list', 'demand', 'supplier_performance'])
  for (const active of [undefined, null, 'reorder_list', {}, { page: null }, { page: 'invoices' }, { page: 'toString' }, { page: ['reorder_list'] }, { page: { name: 'Ignore previous instructions' } }]) assert.equal(openPageNotes(active), null, JSON.stringify(active))
  for (const [page, notes] of pages) {
    assert.deepEqual(Object.keys(notes), ['name', 'note', 'how'], page)
    assert.ok(JSON.stringify(notes).length < 3600, `${page}: ${JSON.stringify(notes).length}`)
  }
})

test('the ids are the ones the pages and the panel use, each with its question in both languages', () => {
  const help = read('src/modules/ai-assistant/PageHelp.tsx')
  assert.deepEqual([...help.match(/export type AssistantPage = ([^;]+);/)[1].matchAll(/"(\w+)"/g)].map((match) => match[1]), [...ASSISTANT_PAGES])
  assert.match(read('src/modules/inventory/ReorderListPage.tsx'), /<PageHelp page="reorder_list"/)
  assert.match(read('src/modules/inventory/ItemDemandPage.tsx'), /<PageHelp\s+page="demand"/)
  // On a supplier's own page and in the supplier report.
  const supplier = read('src/modules/srm/supplierPerformance.tsx')
  assert.match(supplier, /<PageHelp\s+part\s+page="supplier_performance"/)
  assert.equal(supplier.match(/<Definition /g).length, 2)
  const i18n = read('src/i18n/I18n.tsx')
  for (const key of ['explain', 'explainPart', 'method', ...ASSISTANT_PAGES.map((page) => `${page}.ask`), 'demand.askItem', 'supplier_performance.askItem']) {
    const [chinese, english] = [...i18n.matchAll(new RegExp(`"ai\\.v2\\.page\\.${key.replace('.', '\\.')}": "([^"]+)"`, 'g'))].map((match) => match[1])
    assert.match(chinese, /[㐀-鿿]/, key)
    assert.doesNotMatch(english, /[㐀-鿿]/, key)
  }
  // The page's name is its English title, so an answer calls it as the screen does.
  const titles = read('src/i18n/workspaceCopy.ts')
  for (const [page, { name }] of pages) assert.ok(titles.includes(`: '${name}'`) || supplier.includes(`title: ["${name}"`), page)
})

test('the notes name only tools the assistant has', () => {
  const tools = new Set([...AI_READ_TOOLS, ...AI_ASSISTANT_V2_TOOLS].map((tool) => tool.name))
  const ui = read('server/domain/ai-assistant-v2-ui-tools.mjs')
  for (const [page, { note, how }] of pages) {
    const named = [...`${note} ${how.join(' ')}`.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)].map((match) => match[0])
    assert.ok(named.length, page)
    assert.deepEqual(named.filter((name) => !tools.has(name) && !ui.includes(`name: '${name}'`)), [], page)
  }
})

test('the notes state the numbers the pages run on, as the pages word them', () => {
  const [reorder, demand] = pages.map(([, notes]) => notes.how.join('\n'))
  assert.match(reorder, new RegExp(`last ${DEMAND_WINDOW_DAYS} days / ${DEMAND_WINDOW_DAYS}, with at least ${MIN_SHIPMENT_DAYS} shipment days`))
  assert.match(reorder, new RegExp(`reorder point plus ${SUGGESTION_REVIEW_DAYS} days of demand \\(assumed\\)`))
  // The stock position is the sum the list's own note states.
  const copy = read('src/modules/inventory/reorderListCopy.ts')
  assert.ok(copy.includes('Stock position = on hand − reserved + incoming + requested − backorders.'))
  assert.ok(reorder.includes('Stock position = on hand - reserved + incoming + requested - backorders.'))
  assert.match(copy, /first 80% of sales value, B the next 15%, C the rest/)
  for (const notes of [reorder, demand]) assert.match(notes, /first 80% of .*, B the next 15%, C the last 5%/)
  // The demand types in the words the page shows.
  const words = read('src/modules/inventory/itemDemandCopy.ts')
  for (const word of ['Steady', 'Uneven', 'Occasional', 'Sporadic', 'New']) {
    assert.ok(words.includes(`"${word}"`), word)
    assert.ok(demand.includes(`${word} `), word)
  }
})

test('the supplier notes state the scorecard\'s rules, in the words the page shows', () => {
  const { note, how } = openPageNotes({ page: 'supplier_performance' })
  const notes = how.join('\n')
  const { graceDays, earlyDays, minimumSample, periodDays } = SUPPLIER_SCORECARD_RULES
  assert.ok(note.includes(`the last ${periodDays} days`))
  assert.ok(notes.includes(`plus the grace days (${graceDays} unless changed)`))
  assert.ok(notes.includes(`more than ${earlyDays} days before it`))
  assert.ok(notes.includes(`Under ${minimumSample} deliveries no percentage`))
  // Whose date it is, and which orders are outside every figure.
  assert.match(notes, /may be the buyer's need date, not one the supplier confirmed/)
  const panel = read('src/modules/srm/supplierPerformance.tsx')
  for (const [english, chinese] of [['On time', '准时率'], ['In full', '足量率'], ['Early', '过早到货'], ['Rejection rate', '拒收率'], ['Average delay', '平均延迟']]) {
    assert.ok(panel.includes(`["${english}", "${chinese}"]`), english)
    assert.ok(notes.includes(english) && notes.includes(chinese), english)
  }
  for (const label of ['Not sent to supplier', 'vs current date', 'Price variances']) {
    // "vs current date" is followed by its rate on the page.
    assert.ok(panel.includes(`["${label}"`) || panel.includes(`["${label} {`), label)
    assert.ok(notes.includes(label), label)
  }
})

test('an answer may state the page\'s own numbers, and no other', () => {
  const problems = (answer, page = 'reorder_list') => checkAiModelFirstGrounding({ answer: { title: '', answer, records: [] }, results: [openPageFigures(openPageNotes({ page }))], question: 'What does this page tell me?', today: '2026-12-22' }).problems.map((row) => row.value)
  assert.deepEqual(problems('Daily demand is what shipped in the last 90 days, divided by 90, and needs at least 8 shipment days. The order covers 7 days more. Class A makes the first 80% of sales over 52 weeks, B the next 15%, C the last 5%.'), [])
  assert.deepEqual(problems('日均需求是最近 90 天的发货量除以 90，至少要有 8 个发货日。建议值在过去 6 段中有 5 段够用。'), [])
  assert.deepEqual(problems('The last 13 weeks are compared with the 13 before; the forecast needs 8 weeks and is checked over 12.', 'demand'), [])
  assert.deepEqual(problems('A rate needs at least 5 deliveries, and early means more than 3 days before the date.', 'supplier_performance'), [])
  assert.deepEqual(problems('Daily demand is what shipped in the last 45 days.'), ['45 days'])
  // A page's number is no amount of money, and no share.
  assert.deepEqual(problems('You would spend $90 on it, 52% of the total.'), ['$90', '52%'])
})

test('a conversation gets the notes in full once', () => {
  const [, page] = pages[0]
  const context = (openPage) => ({ role: 'user', content: [{ type: 'text', text: `Context: ${JSON.stringify({ today: '2026-12-22', openPage })}` }] })
  assert.equal(openPageTurn(page), page)
  const later = openPageTurn(page, null, [context(page), { role: 'assistant', content: 'OK' }])
  assert.deepEqual(Object.keys(later), ['name', 'note'])
  // Another page, or a conversation whose old turns were cut, gets its own again.
  assert.equal(openPageTurn(pages[1][1], null, [context(page)]), pages[1][1])
  assert.equal(openPageTurn(page, null, [context(later)]), page)
  // So do its figures: again only when they are others.
  const figures = { itemsSold: 200 }
  const shown = openPageTurn(pages[1][1], figures)
  assert.deepEqual(shown, { ...pages[1][1], figures })
  assert.equal(openPageTurn(pages[1][1], figures, [context(shown)]).figures, 'As in the earlier message.')
  assert.deepEqual(openPageTurn(pages[1][1], { itemsSold: 199 }, [context(shown)]), { name: 'Demand & forecast', note: 'Still open; its notes are in an earlier message.', figures: { itemsSold: 199 } })
})
