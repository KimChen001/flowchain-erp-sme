import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { addCalendarDays } from '../../shared/purchase-request-prefill.mjs'
import { openPageData } from './ai-assistant-v2-open-page-data.mjs'
import { answerAssistantV2 } from './ai-assistant-v2.mjs'
import { createScriptedModelClient } from './ai-assistant-v2-model/scripted.mjs'
import { checkAiModelFirstGrounding } from './ai-model-first-grounding.mjs'
import { AI_SKILL_TENANT, aiSkillActor, aiSkillScenario } from './test-fixtures/ai-skill-scenario.mjs'

// What the Demand & forecast page shows, as the assistant gets it: read by the
// server with the asking user's access, with the page's own functions.
const TODAY = '2026-03-01'
const ITEMS = [
  { id: 'i-a', sku: 'A-1', name: 'Cake stand', unit: 'pcs' },
  { id: 'i-b', sku: 'B-1', name: 'Paper lantern', unit: 'pcs' },
  { id: 'i-idle', sku: 'IDLE', name: 'Never sold', unit: 'pcs' },
]
// One shipment a week for `amounts`, the last week ending yesterday.
const weekly = (itemId, amounts, unitPrice = 2) => amounts.map((quantity, index) => ({
  id: `${itemId}-${index}`, itemId, unit: 'pcs', postedQuantity: quantity,
  shipment: { postedAt: new Date(`${addCalendarDays('2026-02-28', -7 * (amounts.length - 1 - index) - (index ? 3 : 6))}T17:00:00Z`) },
  salesOrderLine: { unitPrice, salesOrder: { currency: 'GBP' } },
}))
const repeat = (value, n) => Array.from({ length: n }, () => value)
const weeklySums = (lines) => lines.map(({ itemId, unit, postedQuantity, shipment, salesOrderLine }) => ({ itemId, unit, quantity: postedQuantity, postedAt: shipment.postedAt, unitPrice: salesOrderLine.unitPrice, currency: salesOrderLine.salesOrder.currency }))
const LINES = [...weekly('i-a', [...repeat(20, 17), ...repeat(10, 13)], 5), ...weekly('i-b', [...repeat(4, 17), ...repeat(6, 13)])]

function reader({ roleKey = 'workspace-administrator', warehouseIds, forecastClient = null, lines = LINES, calls = [], fail = false } = {}) {
  const read = (name, answer) => async (query) => { calls.push([name, query.where]); if (fail) throw new Error('database'); return answer(query) }
  const actor = aiSkillActor(roleKey)
  if (warehouseIds) actor.readWarehouseIds = new Set(warehouseIds)
  else actor.allWarehouses = true
  return {
    facts: { inventory: { rows: [] }, today: TODAY, timezone: 'America/New_York' },
    context: {
      actor, tenantId: AI_SKILL_TENANT, routeContext: { forecastClient },
      prisma: {
        warehouse: { findMany: read('warehouse', () => [{ id: 'w-1' }, { id: 'w-2' }]) },
        item: { findMany: read('items', () => ITEMS), findFirst: read('item', ({ where }) => ITEMS.find((item) => item.id === where.id) || null) },
        // The item page reads its lines, the overview their weekly sums.
        shipmentLine: { findMany: read('lines', ({ where }) => lines.filter((line) => !where.itemId || where.itemId === line.itemId)) },
        $queryRaw: (_sql, ...values) => read('sums', () => weeklySums(lines))({ where: values }),
      },
    },
  }
}
const service = (options = {}) => ({ quantiles: async (series, q) => {
  if (options.delay) await new Promise((resolve) => setTimeout(resolve, options.delay))
  return options.down ? { values: null, error: 'timeout' } : { values: series.map(() => (q === 0.5 ? 9 : 12)), model: 'timesfm' }
} })

test('the overview reaches the assistant in the page\'s words, with its items as records and no sales value', async () => {
  const calls = []
  const figures = await openPageData({ page: 'demand' }, reader({ calls }))
  assert.deepEqual([figures.itemsSold, figures.itemsWithoutSales, figures.itemsByClass], [2, 1, { A: 1, B: 1, C: 0 }])
  assert.equal(figures.itemsByDemandType.Steady, 2)
  const [largest] = figures.largestBySalesValue
  assert.deepEqual(largest, {
    sku: 'A-1', itemName: 'Cake stand', class: 'A', demandType: 'Steady', unit: 'pcs',
    last13Weeks: 130, earlier13Weeks: 260, changePercent: -50, weeksWithSales: 30, weeksSinceFirstSale: 30,
    ref: { type: 'item', id: 'i-a', label: 'A-1' },
  })
  // Among the A items only: B-1 rose, but it is a B item.
  assert.deepEqual([figures.fellMost.map((row) => row.sku), figures.roseMost], [['A-1'], []])
  assert.doesNotMatch(JSON.stringify(figures), /GBP|unitPrice|"value"/)
  for (const [, where] of calls) assert.ok(JSON.stringify(where).includes(AI_SKILL_TENANT), JSON.stringify(where))
  // The page's words for the types, in both languages.
  const copy = readFileSync(new URL('../../src/modules/inventory/itemDemandCopy.ts', import.meta.url), 'utf8')
  const notes = readFileSync(new URL('./ai-assistant-v2-open-page.mjs', import.meta.url), 'utf8')
  assert.deepEqual(Object.keys(figures.itemsByDemandType), [...copy.matchAll(/^ {4}pattern(?:Smooth|Erratic|Intermittent|Lumpy|New): "([A-Z]\w+)",$/gm)].map((match) => match[1]))
  for (const [, word] of copy.matchAll(/^ {4}pattern(?:Smooth|Erratic|Intermittent|Lumpy|New): "([㐀-鿿]+)",$/gm)) assert.ok(notes.includes(word), word)
})

test('an open item gives its weeks and its forecast, with how past forecasts did', async () => {
  const figures = await openPageData({ page: 'demand', pageItem: 'i-a' }, reader({ forecastClient: service() }))
  assert.deepEqual(figures.item, { sku: 'A-1', itemName: 'Cake stand', unit: 'pcs', ref: { type: 'item', id: 'i-a', label: 'A-1' } })
  assert.equal(figures.weeksOfHistory, 30)
  assert.equal(figures.lastWeeks.length, 8)
  assert.deepEqual(figures.lastWeeks.at(-1), { from: '2026-02-22', to: '2026-02-28', shipped: 10 })
  // 10 shipped a week, 9 forecast: 10% off. The 4-week average still held weeks
  // of 20 at first: 7.5, 5 and 2.5 over, of 120 shipped.
  assert.deepEqual(figures.forecast, {
    nextWeek: { from: '2026-03-01', to: '2026-03-07', expected: 9, enoughIn5Of6Weeks: 12 },
    checkedOnPastWeeks: 12, forecastErrorPercent: 10, fourWeekAverageErrorPercent: 12.5, weeksTheUpperLineWasEnough: 12,
  })
  // An answer may state them.
  const { problems } = checkAiModelFirstGrounding({ answer: { title: '', answer: 'A-1 shipped 10 pcs last week. The forecast for next week is 9 pcs, and 12 pcs would be enough in most weeks; past forecasts were 10% off.', records: [] }, results: [figures], question: 'What does this tell me?', today: TODAY })
  assert.deepEqual(problems, [])
})

test('without a forecast the weeks still come, with the reason in words', async () => {
  const read = (options, active = { page: 'demand', pageItem: 'i-a' }) => openPageData(active, { ...reader(options), wait: 40 })
  const [none, down, slow] = await Promise.all([read({}), read({ forecastClient: service({ down: true }) }), read({ forecastClient: service({ delay: 400 }) })])
  assert.match(none.forecast, /No forecast service runs/)
  assert.match(down.forecast, /did not answer/)
  assert.match(slow.forecast, /Not ready yet/)
  for (const figures of [none, down, slow]) assert.equal(figures.lastWeeks.length, 8)
  // A reader of some warehouses sees what the page tells them.
  assert.deepEqual(await read({ warehouseIds: ['w-1'] }, { page: 'demand' }), { notShown: 'The user sees only some warehouses, and this page covers all of them, so it shows them nothing.' })
})

test('nothing is read for another page, an unknown item, or a user who may not see stock', async () => {
  const calls = []
  for (const active of [null, {}, { page: 'reorder_list' }, { page: 'invoices' }, 'demand']) assert.equal(await openPageData(active, reader({ calls })), null)
  const viewer = reader({ calls })
  viewer.context.actor.permissionCodes = new Set(['purchasing.order.read'])
  assert.equal(await openPageData({ page: 'demand' }, viewer), null)
  assert.deepEqual(calls, [])
  assert.equal(await openPageData({ page: 'demand', pageItem: 'someone-elses' }, reader()), null)
  assert.equal(await openPageData({ page: 'demand' }, reader({ fail: true })), null)
  assert.equal(await openPageData({ page: 'demand', pageItem: 'i-a' }, reader({ fail: true })), null)
})

test('the figures go with the question, and the answer names them without a warning', async () => {
  const scenario = aiSkillScenario()
  scenario.actor.allWarehouses = true
  const [first] = scenario.data.items
  scenario.data.shipmentLines = weekly(first.id, repeat(37, 90)).map((line) => ({ ...line, unit: first.unit }))
  const words = `${first.sku} is the item that sells most.`
  const events = []
  const thread = { messages: [], results: new Map() }
  const client = createScriptedModelClient([[{ type: 'text', text: words }, { type: 'end', stopReason: 'end_turn' }]])
  await answerAssistantV2({ ...scenario.ctx, env: { FLOWCHAIN_AI_ASSISTANT_MODE: 'assistant_v2' } }, { threadId: 'thr_page', message: 'What does this page tell me?', answerLanguage: 'en-US', activeContext: { moduleId: 'inventory', page: 'demand' } }, { emit: (event) => events.push(event), modelClient: client, uiTools: [], thread })
  const context = JSON.parse(client.requests[0].messages[0].content[0].text.replace(/^[^{]*/, ''))
  assert.equal(context.openPage.name, 'Demand & forecast')
  assert.equal(context.openPage.figures.largestBySalesValue?.[0]?.sku ?? context.openPage.figures.soldInMostWeeks[0].sku, first.sku)
  // Kept with the conversation, for a later question about them.
  assert.deepEqual([...thread.results.keys()], ['open_page:Demand & forecast'])
})
