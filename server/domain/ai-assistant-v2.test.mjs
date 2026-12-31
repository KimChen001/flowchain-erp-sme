import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { aiSkillScenario } from './test-fixtures/ai-skill-scenario.mjs'
import { aiCallCostMicros, aiUsagePrices, runWithAiUsageScope } from './ai-usage-meter.mjs'
import { createScriptedModelClient } from './ai-assistant-v2-model/scripted.mjs'
import { createChatCompletionsModelClient } from './ai-assistant-v2-model/chat-completions.mjs'
import { AssistantModelError } from './ai-assistant-v2-model/model-error.mjs'
import { aiSkillText } from './ai-skill-copy.mjs'
import { ASSISTANT_V2_LIMITS, ASSISTANT_V2_SYSTEM, aiFormEstimate, answerAssistantV2 } from './ai-assistant-v2.mjs'
import { AI_ASSISTANT_V2_UI_TOOLS } from './ai-assistant-v2-ui-tools.mjs'
import { AI_ASSISTANT_V2_TOOLS } from './ai-assistant-v2-data-tools.mjs'
import { AI_READ_TOOLS } from './ai-read-tools.mjs'
import { safeParseStreamEvent } from '../../shared/assistant-protocol.mjs'

// The assistant v2 loop (docs/ai-assistant-v2-design.md §3.3, §3.7, §3.9,
// §3.11) against the scripted model client and the fixture workspace: each
// test lists the model's turns in call order, and the client records every
// request the loop sent.

const ENV = Object.freeze({ FLOWCHAIN_AI_PROVIDER_MODEL: 'claude-sonnet-5-5' })
const USAGE = Object.freeze({ input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 3000 })
const say = (...pieces) => pieces.map((piece) => ({ type: 'text_delta', text: piece }))
const call = (id, name, input) => [{ type: 'tool_use_start', id, name }, { type: 'tool_use_end', id, name, input }]
const end = (usage = USAGE) => ({ type: 'message_end', usage })
const OVERDUE = [...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()]
const LAST_ROUND_NOTE = 'No more tool calls are available for this answer, display tools and suggest_followups included. Answer now from these results, in prose.'

// A UI tool as the UI tools module defines one: cards for the records the
// model picks from an earlier result of this answer, by reference.
const showRecords = Object.freeze({
  name: 'show_records',
  kind: 'ui',
  description: 'Shows a few records of an earlier result as cards.',
  inputSchema: { type: 'object', properties: { source: { type: 'string', maxLength: 120 }, refs: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 6 } }, required: ['source', 'refs'], additionalProperties: false },
  build(input, ctx) {
    const stored = ctx.results.get(input.source)
    if (!stored) return { error: { code: 'source_not_found', message: 'No result of this answer has that id.' } }
    const rows = stored.output.rows.filter((row) => input.refs.includes(row.ref.id))
    if (!rows.length) return { error: { code: 'refs_not_in_source', message: 'None of these refs is in that result.' } }
    return { component: 'records', props: { source: input.source, cards: rows.map((row) => ({ ref: row.ref, title: row.supplier })) }, refs: rows.map((row) => row.ref) }
  },
})

// Follow-up chips: the model's own words, as the UI tools module passes them.
const followups = Object.freeze({
  name: 'suggest_followups',
  kind: 'ui',
  description: 'Offers follow-up questions.',
  inputSchema: { type: 'object', properties: { questions: { type: 'array', items: { type: 'string', maxLength: 90 }, maxItems: 3 } }, required: ['questions'], additionalProperties: false },
  build: (input) => ({ component: 'followups', props: { questions: input.questions }, refs: [] }),
})

async function ask(turns, { roleKey = 'workspace-administrator', question = 'Which purchase orders are overdue?', thread = { messages: [], results: new Map() }, uiTools = [showRecords], limits, signal, onEvent, client, body = {}, formNotes = [] } = {}) {
  const scenario = aiSkillScenario({ roleKey })
  const modelClient = client || createScriptedModelClient(turns)
  const events = []
  const metered = []
  const outcome = await runWithAiUsageScope((usage) => { metered.push(usage) }, () => answerAssistantV2({ ...scenario.ctx, env: ENV }, { threadId: 'thr_test', message: question, answerLanguage: 'en-US', ...body }, {
    emit: (event) => { events.push(event); onEvent?.(event) }, signal, modelClient, uiTools, thread, limits, formNotes,
  }))
  return { ...outcome, events, metered, client: modelClient, scenario, thread }
}

const types = (events) => events.map((event) => event.type)
const ofType = (events, type) => events.filter((event) => event.type === type)
const lastToolResults = (request) => request.messages.at(-1).content.filter((block) => block.type === 'tool_result')
// Every event is valid on the wire once the transport numbers it.
const assertProtocol = (events) => events.forEach((event, seq) => assert.ok(safeParseStreamEvent({ v: 2, seq, ...event }).success, JSON.stringify(event).slice(0, 300)))

// 2026-11-05: a short reply ("ok 100", 好) took the interface language and
// flipped the conversation into the other language.
test('a short reply keeps the conversation\'s language, and a clear question sets it', async () => {
  const thread = { messages: [], results: new Map() }
  const language = async (question) => (await ask([[...say('OK.'), end()]], { question, thread })).events[0].language
  assert.equal(await language('LDM-002 这次要加到 100 个，划算吗？'), 'zh-CN')
  for (const reply of ['ok 100', 'yes', 'LDM-002 100']) assert.equal(await language(reply), 'zh-CN', reply)
  assert.equal(await language('What does holding LDM-002 cost a year?'), 'en-US')
  for (const reply of ['好', '嗯', '100']) assert.equal(await language(reply), 'en-US', reply)
  // A whole sentence in the other language switches it.
  assert.equal(await language('行，就 100 个'), 'zh-CN')
  // A new conversation: a short reply's own script, then the interface language.
  const fresh = async (question, ui) => (await ask([[...say('OK.'), end()]], { question, body: { answerLanguage: ui } })).events[0].language
  assert.deepEqual([await fresh('ok 100', 'zh-CN'), await fresh('好', 'en-US'), await fresh('100', 'zh-CN'), await fresh('100', 'en-US')], ['en-US', 'zh-CN', 'zh-CN', 'en-US'])
  // An English opener before Chinese words follows the interface (the owner,
  // 2026-11-12: "show me 85123A 的库存" was answered in English in Chinese).
  assert.deepEqual([await fresh('show me LDM-001 的库存', 'zh-CN'), await fresh('show me LDM-001 的库存', 'en-US')], ['zh-CN', 'en-US'])
})

test('a longer text streams as deltas up to each word break, so no figure leaves in pieces', async () => {
  const long = ['PO-001 is 4 days overdue and PO-008 is 2 days overdue, both with Acme Components. ', 'The older one still has 30 pcs to receive and the newer one ', '40 pcs, so chase PO-001 first.']
  const { events } = await ask([[...say(...long), end()]])
  const deltas = ofType(events, 'text_delta').map((event) => event.text)
  assert.ok(deltas.length >= 2, deltas.join('|'))
  assert.equal(deltas.join(''), long.join(''))
  assert.ok(deltas.every((delta) => !/d$/.test(delta)), deltas.join('|'))
})

test('text streams as deltas in order, the start comes first and the answer last', async () => {
  const { events, body, audit, client } = await ask([[...say('PO-001 is ', '4 days overdue', ' and PO-008 is 2.'), end()]], { question: 'Which purchase orders are overdue? PO-001 and PO-008?' })
  assertProtocol(events)
  assert.equal(events[0].type, 'start')
  assert.equal(events[0].threadId, 'thr_test')
  assert.equal(events[0].language, 'en-US')
  assert.equal(events[0].model, 'scripted')
  assert.equal(events.at(-1).type, 'answer')
  assert.equal(events.at(-1).status, 200)
  // A short text is held until the turn shows what follows it (narration
  // before a lookup is never shown), then sent whole.
  assert.deepEqual(ofType(events, 'text_delta').map((event) => event.text), ['PO-001 is 4 days overdue and PO-008 is 2.'])
  assert.ok(ofType(events, 'text_delta').every((event) => event.partId === 'p1'))
  assert.equal(body.version, 'v2')
  assert.equal(body.intent, 'assistant_v2')
  assert.equal(body.answerSource, 'assistant_v2')
  assert.equal(body.conclusion.summary, 'PO-001 is 4 days overdue and PO-008 is 2.')
  assert.equal(body.conclusion.title, 'PO-001 is 4 days overdue and PO-008 is 2.')
  assert.deepEqual(body.parts, [{ id: 'p1', type: 'text' }])
  assert.deepEqual(body.aiModelAccess, { status: 'on' })
  assert.equal(audit.stopReason, 'end_turn')
  // The first request: the frozen system prompt, the turn's context, then the question alone.
  const [request] = client.requests
  assert.equal(request.system, ASSISTANT_V2_SYSTEM)
  assert.equal(request.maxTokens, ASSISTANT_V2_LIMITS.outputTokens)
  assert.equal(request.messages.length, 2)
  assert.match(request.messages[0].content[0].text, /"answerLanguage":"en-US","today":"2026-09-29"/)
  assert.deepEqual(request.messages[1].content, [{ type: 'text', text: 'Which purchase orders are overdue? PO-001 and PO-008?' }])
  assert.ok(!request.tools.some((tool) => /create|submit|approve|update|delete/.test(tool.name)), 'no write tool is offered')
  assert.ok(request.tools.some((tool) => tool.name === 'suggest_purchase_lines'), 'the v2 data tools are offered')
  assert.deepEqual(request.tools.find((tool) => tool.name === 'show_records').input_schema, showRecords.inputSchema)
})

test('the open record reaches the model with its number, so an answer never names it by its id', async () => {
  const { client } = await ask([[...say('Two orders are overdue.'), end()]], { body: { activeContext: { moduleId: 'purchase-orders', entityType: 'purchase_order', entityId: 'UCI-PO-00356', entityLabel: 'PO-202611-0015' } } })
  const context = JSON.parse(client.requests[0].messages[0].content[0].text.replace(/^[^{]*/, ''))
  assert.deepEqual(context.openRecord, { moduleId: 'purchase-orders', entityType: 'purchase_order', entityId: 'UCI-PO-00356', label: 'PO-202611-0015' })
  // Without a label the record goes as before.
  const plain = await ask([[...say('Two orders are overdue.'), end()]], { body: { activeContext: { moduleId: 'purchase-orders', entityType: 'purchase_order', entityId: 'UCI-PO-00356' } } })
  assert.equal(JSON.parse(plain.client.requests[0].messages[0].content[0].text.replace(/^[^{]*/, '')).openRecord.label, undefined)
})

test('a report figure the user asked from reaches the model in the turn context, and the fixed prompt stays the same', async () => {
  const report = { dashboard: 'procurement', figure: 'purchase_order_amount', title: 'Committed PO amount', from: '2026-09-01', to: '2026-09-29' }
  const { client } = await ask([[...say('Read with explain_change.'), end()]], { question: 'Why did this change?', body: { activeContext: { moduleId: 'reports', entityType: null, entityId: null, report } } })
  const context = JSON.parse(client.requests[0].messages[0].content[0].text.replace(/^[^{]*/, ''))
  assert.deepEqual(context.openRecord, { moduleId: 'reports', entityType: null, entityId: null })
  assert.equal(context.aboutReport.figure, 'Committed PO amount')
  assert.deepEqual(context.aboutReport.comparedWith, { from: '2026-08-03', to: '2026-08-31' })
  assert.match(context.aboutReport.note, /explain_change/)
  assert.equal(client.requests[0].system, ASSISTANT_V2_SYSTEM)
  assert.ok(!ASSISTANT_V2_SYSTEM.includes('aboutReport'))
  const plain = await ask([[...say('Two orders are overdue.'), end()]], { body: { activeContext: { moduleId: 'reports', entityType: null, entityId: null } } })
  assert.equal('aboutReport' in JSON.parse(plain.client.requests[0].messages[0].content[0].text.replace(/^[^{]*/, '')), false)
})

test('the open page\'s notes reach the model once in the turn context, the answer may state their numbers, and the fixed prompt stays the same', async () => {
  const activeContext = { moduleId: 'inventory', entityType: null, entityId: null, page: 'reorder_list' }
  const contextOf = (request, index = 0) => JSON.parse(request.messages.filter((message) => message.role === 'user' && /openPage|answerLanguage/.test(message.content[0].text || ''))[index].content[0].text.replace(/^[^{]*/, ''))
  const thread = { messages: [], results: new Map() }
  const question = 'What does this reorder list tell me?'
  const words = 'Daily demand is what was shipped in the last 90 days, divided by 90.'
  const first = await ask([[...say(words), end()]], { question, thread, body: { activeContext } })
  const told = contextOf(first.client.requests[0]).openPage
  assert.equal(told.name, 'Reorder list')
  assert.ok(told.how.length > 3)
  assert.equal(first.client.requests[0].system, ASSISTANT_V2_SYSTEM)
  assert.ok(!ASSISTANT_V2_SYSTEM.includes('openPage'))
  const unsupported = (events) => ofType(events, 'flag').flatMap((event) => event.spans).length + ofType(events, 'replace').length
  assert.equal(unsupported(first.events), 0)
  assert.ok(unsupported((await ask([[...say(words), end()]], { question, body: { activeContext: { ...activeContext, page: null } } })).events) > 0, 'the same figures without the page are not supported')
  // The next turn on the page names it only: the notes are still in the conversation.
  const second = await ask([[...say('Start with the first item.'), end()]], { question: 'What should I do first?', thread, body: { activeContext } })
  const contexts = second.client.requests[0].messages.filter((message) => message.role === 'user' && message.content[0]?.text?.includes('"openPage"'))
  assert.equal(contexts.length, 2)
  assert.equal(second.client.requests[0].messages.filter((message) => JSON.stringify(message).includes('Stock position = on hand')).length, 1)
  // Any other page sends nothing.
  const plain = await ask([[...say('Two orders are overdue.'), end()]], { body: { activeContext: { ...activeContext, page: 'invoices' } } })
  assert.equal('openPage' in contextOf(plain.client.requests[0]), false)
})

test('the open page\'s notes are sent again once the turn that held them no longer fits', async () => {
  const activeContext = { moduleId: 'inventory', entityType: null, entityId: null, page: 'reorder_list' }
  const thread = { messages: [], results: new Map() }
  await ask([[...say('It lists what to order.'), end()]], { question: 'What does this reorder list tell me?', thread, body: { activeContext } })
  const notes = (request) => request.messages.filter((message) => JSON.stringify(message).includes('Stock position = on hand')).length
  const big = 'x'.repeat(2400)
  for (let turn = 0; turn < 100; turn += 1) {
    thread.messages.push(
      { role: 'user', content: [{ type: 'text', text: 'Which orders are open?' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: `tu_${turn}`, name: 'list_purchase_orders', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu_${turn}`, content: big }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Here they are.' }] },
    )
  }
  const later = await ask([[...say('Start with the first item.'), end()]], { question: 'What should I do first?', thread, body: { activeContext } })
  assert.ok(later.audit.turnsLeftOut > 0)
  assert.equal(notes(later.client.requests[0]), 1)
})

test('a data tool, then a UI tool on its result: the part shows where the model called it', async () => {
  const { events, body, audit, client, thread } = await ask([
    OVERDUE,
    [...say('Two orders are overdue.'), ...call('tu_show', 'show_records', { source: 'tu_po', refs: ['PO-001', 'PO-008'] }), end()],
    [...say('PO-001 is the oldest.'), end()],
  ])
  assertProtocol(events)
  const order = events.filter((event) => ['tool', 'progress', 'text_delta', 'ui', 'flag'].includes(event.type)).map((event) => `${event.type}:${event.partId || event.name || event.step}${event.state ? `:${event.state}` : ''}`)
  assert.deepEqual(order, [
    'tool:list_purchase_orders:running', 'progress:reading', 'tool:list_purchase_orders:done',
    'progress:writing', 'text_delta:p1', 'flag:p1', 'tool:show_records:running', 'ui:p2', 'tool:show_records:done',
    'progress:writing', 'text_delta:p3', 'flag:p3',
  ])
  assert.equal(ofType(events, 'tool').find((event) => event.state === 'done').rows, 2)
  const ui = ofType(events, 'ui')[0]
  assert.equal(ui.component, 'records')
  assert.equal(ui.schemaVersion, 1)
  assert.deepEqual(ui.props.cards.map((card) => card.ref.id), ['PO-001', 'PO-008'])
  assert.deepEqual(ui.refs.map((ref) => ref.id), ['PO-001', 'PO-008'])
  assert.deepEqual(body.parts, [{ id: 'p1', type: 'text' }, { id: 'p2', type: 'ui', component: 'records' }, { id: 'p3', type: 'text' }])
  assert.equal(body.conclusion.summary, 'Two orders are overdue.\n\nPO-001 is the oldest.')
  assert.deepEqual(body.keyEvidence.map((row) => row.entityId), ['PO-001', 'PO-008'])
  assert.deepEqual(body.navigationLinks.map((row) => row.entityId), ['PO-001', 'PO-008'])
  // The transcript: each assistant message unchanged, each tool result after it.
  const third = client.requests[2].messages
  assert.deepEqual(third.slice(2).map((message) => message.role), ['assistant', 'user', 'assistant', 'user'])
  assert.equal(third[2].content[0].type, 'tool_use')
  assert.equal(JSON.parse(lastToolResults(client.requests[1])[0].content).rows.length, 2)
  assert.deepEqual(JSON.parse(lastToolResults(client.requests[2])[0].content), { shown: 'records', partId: 'p2' })
  assert.equal(thread.messages.length, 7)
  assert.deepEqual([...thread.results.keys()], ['tu_po'])
  // Codes only: no question, no figures, no key that reads like a secret.
  assert.deepEqual(audit.tools, [{ tool: 'list_purchase_orders', status: 'ok' }])
  assert.deepEqual(audit.uiTools, [{ tool: 'show_records', status: 'ok', component: 'records' }])
  assert.equal(audit.rounds, 2)
  assert.equal(audit.modelCalls, 3)
  assert.deepEqual(audit.usage, { input: 12000, output: 150, cacheRead: 9000, cacheWrite: 0 })
  assert.equal(audit.costMicros, 3 * aiCallCostMicros({ inputTokens: 4000, outputTokens: 50, cacheReadTokens: 3000 }, aiUsagePrices(ENV)))
  const keys = []
  JSON.stringify(audit, (key, value) => { keys.push(key); return value })
  assert.ok(!keys.some((key) => /token/i.test(key)))
  assert.doesNotMatch(JSON.stringify(audit), /overdue|PO-00|Acme/)
})

test('invalid tool input goes back to the model as an error result', async () => {
  const { events, audit, client } = await ask([
    [...call('tu_bad', 'list_purchase_orders', { status: 'late', colour: 'red' }), ...call('tu_none', 'show_records', { refs: ['PO-001'] }), ...call('tu_unknown', 'create_purchase_order', { sku: 'LDM-001' }), end()],
    [...say('I could not read that.'), end()],
  ])
  assertProtocol(events)
  const results = lastToolResults(client.requests[1])
  assert.deepEqual(results.map((block) => block.is_error), [true, true, true])
  assert.equal(JSON.parse(results[0].content).error, 'invalid_arguments')
  assert.deepEqual(JSON.parse(results[1].content), { error: 'invalid_arguments', details: ['missing argument source'] })
  assert.equal(JSON.parse(results[2].content).error, 'unknown_tool')
  assert.deepEqual(ofType(events, 'tool').filter((event) => event.state !== 'running').map((event) => `${event.name}:${event.state}`), ['show_records:error', 'list_purchase_orders:error', 'create_purchase_order:error'])
  assert.equal(ofType(events, 'ui').length, 0)
  assert.deepEqual(audit.tools.map((row) => row.status), ['invalid_arguments', 'unknown_tool'])
  // A UI tool whose source is not a result of this answer: the builder's code and message.
  const missing = await ask([[...call('tu_show', 'show_records', { source: 'tu_elsewhere', refs: ['PO-001'] }), end()], [...say('Sorry.'), end()]])
  assert.deepEqual(JSON.parse(lastToolResults(missing.client.requests[1])[0].content), { error: 'source_not_found', details: ['No result of this answer has that id.'] })
  // A part that breaks the protocol is never shown.
  const broken = { ...showRecords, build: () => ({ component: 'records', props: { cards: [] }, refs: [] }) }
  const invalid = await ask([OVERDUE, [...call('tu_show', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), end()], [...say('Done.'), end()]], { uiTools: [broken] })
  assert.equal(JSON.parse(lastToolResults(invalid.client.requests[2])[0].content).error, 'invalid_part')
  assert.equal(ofType(invalid.events, 'ui').length, 0)
})

test('the round limit: after the last round the model must answer, and a further call stops the loop', async () => {
  const { events, audit, client, thread } = await ask([
    OVERDUE,
    [...call('tu_po2', 'list_purchase_orders', {}), end()],
    [...call('tu_po3', 'stock_position', {}), end()],
  ], { limits: { rounds: 2 } })
  assertProtocol(events)
  assert.equal(client.requests.length, 3)
  assert.equal(client.requests[2].messages.at(-1).content.at(-1).text, LAST_ROUND_NOTE)
  assert.equal(audit.rounds, 2)
  assert.equal(audit.stopReason, 'limits')
  assert.deepEqual(ofType(events, 'error'), [{ type: 'error', code: 'limits', retryable: false }])
  assert.equal(events.at(-1).type, 'answer')
  // The refused call still has its result, so the thread stays valid.
  assert.equal(JSON.parse(thread.messages.at(-1).content[0].content).error, 'call_limit')
  // Follow-up chips asked for after the last round do not spoil an answer
  // already written: it ends without an error.
  const chips = await ask([
    OVERDUE,
    [...say('PO-001 is late.'), ...call('tu_more', 'suggest_followups', { questions: ['Which supplier is it?'] }), end()],
  ], { limits: { rounds: 1 }, uiTools: [showRecords, followups] })
  assertProtocol(chips.events)
  assert.equal(ofType(chips.events, 'error').length, 0)
  assert.equal(chips.audit.stopReason, 'end_turn')
  assert.equal(chips.body.conclusion.summary, 'PO-001 is late.')
  assert.equal(chips.client.requests.length, 2)
})

test('the tool call limit: calls past it get an error result, in the order the model wrote them', async () => {
  const { client, audit } = await ask([
    [...call('tu_a', 'list_purchase_orders', {}), ...call('tu_b', 'stock_position', {}), ...call('tu_c', 'list_suppliers', {}), end()],
    [...say('Here is what I found.'), end()],
  ], { limits: { toolCalls: 2 } })
  const results = lastToolResults(client.requests[1])
  assert.deepEqual(results.map((block) => block.tool_use_id), ['tu_a', 'tu_b', 'tu_c'])
  assert.deepEqual(results.map((block) => Boolean(block.is_error)), [false, false, true])
  assert.equal(JSON.parse(results[2].content).error, 'call_limit')
  assert.deepEqual(audit.tools.map((row) => row.tool), ['list_purchase_orders', 'stock_position'])
  assert.equal(client.requests[1].messages.at(-1).content.at(-1).type, 'text', 'the last-round note follows the results')
})

test('the cost ceiling and the monthly cap stop the loop after a model call that crosses them', async () => {
  // 60,000 input and 9,000 output tokens at Sonnet 5.5 prices: 0.21 USD, over the 0.20 ceiling.
  const heavy = { input_tokens: 60000, output_tokens: 9000 }
  const ceiling = await ask([[...say('Let me check.'), ...call('tu_po', 'list_purchase_orders', {}), end(heavy)], [...say('Never sent.'), end()]])
  assertProtocol(ceiling.events)
  assert.equal(ceiling.client.requests.length, 1)
  assert.deepEqual(ofType(ceiling.events, 'notice'), [{ type: 'notice', code: 'cost_ceiling' }])
  assert.equal(ofType(ceiling.events, 'tool').filter((event) => event.state !== 'running').length, 0, 'the round\'s tools never run')
  assert.equal(ceiling.audit.stopReason, 'cost_ceiling')
  assert.equal(ceiling.audit.costMicros, 210000)
  assert.equal(ceiling.metered.length, 1)
  // The narration before the lookup was never shown; the notice says why the answer stopped.
  assert.equal(ceiling.body.conclusion.summary, '')
  assert.equal(ceiling.thread.messages.at(-1).content[0].is_error, true)
})

test('each call is priced before it is made: no call that could pass the ceiling or the cap, and the last call that fits answers in prose', async () => {
  // 40,000 input and 5,000 output tokens at Sonnet 5.5 prices: 0.13 USD,
  // under the 0.20 ceiling, so the round's tools run. The next call would
  // send at least those 40,000 tokens again, with up to 4,000 tokens of
  // output: about 0.12 USD more, which does not fit.
  const big = { input_tokens: 40000, output_tokens: 5000 }
  const ceiling = await ask([[...say('Let me check.'), ...call('tu_po', 'list_purchase_orders', {}), end(big)], [...say('Never sent.'), end()]])
  assertProtocol(ceiling.events)
  assert.equal(ceiling.client.requests.length, 1)
  assert.deepEqual(ofType(ceiling.events, 'tool').filter((event) => event.state === 'done').map((event) => event.name), ['list_purchase_orders'])
  assert.deepEqual(ofType(ceiling.events, 'notice'), [{ type: 'notice', code: 'cost_ceiling' }])
  assert.equal(ceiling.audit.stopReason, 'cost_ceiling')
  assert.equal(ceiling.audit.costMicros, 130000)
  assert.ok(ceiling.audit.costMicros <= ASSISTANT_V2_LIMITS.costCeilingMicros)
  assert.equal(ceiling.body.conclusion.summary, '')
  // The same answer with less left of the monthly cap than of the ceiling.
  const cap = await ask([[...say('Let me check.'), ...call('tu_po', 'list_purchase_orders', {}), end(big)], [...say('Never sent.'), end()]], { limits: { capRemainingMicros: 150000 } })
  assert.deepEqual(ofType(cap.events, 'notice'), [{ type: 'notice', code: 'over_cap_during_answer' }])
  assert.equal(cap.audit.stopReason, 'over_cap_during_answer')
  assert.equal(cap.client.requests.length, 1)
  // Not even the first call fits: nothing is called.
  const none = await ask([[...say('Never sent.'), end()]], { limits: { capRemainingMicros: 3000 } })
  assert.equal(none.client.requests.length, 0)
  assert.deepEqual(ofType(none.events, 'notice'), [{ type: 'notice', code: 'over_cap_during_answer' }])
  assert.equal(none.events.at(-1).type, 'answer')
  // 25,000 input and 1,000 output tokens: 0.06 USD. One more call fits, but
  // not a call after it, so the next call is the last and answers in prose.
  const mid = { input_tokens: 25000, output_tokens: 1000 }
  const last = await ask([[...call('tu_po', 'list_purchase_orders', {}), end(mid)], [...say('PO-001 is the most overdue.'), ...call('tu_more', 'stock_position', {}), end()]])
  assertProtocol(last.events)
  assert.equal(last.client.requests.length, 2)
  assert.equal(last.client.requests[1].messages.at(-1).content.at(-1).text, LAST_ROUND_NOTE)
  assert.equal(last.audit.lastRoundForCost, true)
  assert.equal(ofType(last.events, 'notice').length, 0)
  assert.equal(JSON.parse(last.thread.messages.at(-1).content[0].content).error, 'call_limit', 'a call after the last round is refused')
  assert.equal(last.body.conclusion.summary, 'PO-001 is the most overdue.')
  // Cheap calls leave the answer its rounds.
  const cheap = await ask([OVERDUE, [...say('PO-001 is late.'), end()]])
  assert.equal(cheap.audit.lastRoundForCost, false)
  assert.equal(cheap.client.requests[1].messages.at(-1).content.at(-1).type, 'tool_result')
})

test('the estimate prices as cached only what the provider cached of the last prompt', async () => {
  // Usage as Parley reports a Claude call on the chat path, where only the
  // tools and the system prompt are cached: 12,000 tokens read, 60,000 not
  // (0.125 USD). The next call sends those 60,000 again at the full price,
  // with up to 4,000 tokens of output: it does not fit.
  const chat = await ask([
    [...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end({ input_tokens: 60000, cache_read_input_tokens: 12000, output_tokens: 300 })],
    [...say('Never sent.'), end({ input_tokens: 61000, cache_read_input_tokens: 12000, output_tokens: 2500 })],
  ])
  assertProtocol(chat.events)
  assert.equal(chat.client.requests.length, 1)
  assert.deepEqual(ofType(chat.events, 'notice'), [{ type: 'notice', code: 'cost_ceiling' }])
  assert.equal(chat.audit.costMicros, 125400)
  // A later question of a thread on the chat path, 40,000 tokens a call with
  // a quarter of them cached: one more call fits, not two, so the next call
  // is the last and answers in prose, within the ceiling.
  const later = await ask([
    [...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end({ input_tokens: 30000, cache_read_input_tokens: 10000, output_tokens: 300 })],
    [...say('PO-001 is the most overdue.'), end({ input_tokens: 31000, cache_read_input_tokens: 10000, output_tokens: 1500 })],
  ])
  assert.equal(later.client.requests.length, 2)
  assert.equal(later.audit.lastRoundForCost, true)
  assert.equal(later.client.requests[1].messages.at(-1).content.at(-1).text, LAST_ROUND_NOTE)
  assert.ok(later.audit.costMicros <= ASSISTANT_V2_LIMITS.costCeilingMicros)
  // The same prompt cached whole, as the SDK client caches the conversation,
  // leaves the answer its rounds.
  const sdk = await ask([
    [...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end({ input_tokens: 500, cache_read_input_tokens: 30000, cache_creation_input_tokens: 9500, output_tokens: 300 })],
    [...say('PO-001 is the most overdue.'), end()],
  ])
  assert.equal(sdk.audit.lastRoundForCost, false)
  assert.equal(sdk.client.requests[1].messages.at(-1).content.at(-1).type, 'tool_result')
})

test('a call the provider reports no usage for is metered by estimate, so the ceiling still holds', async () => {
  // Scripted: every call ends without usage, as a stream without its usage chunk.
  const none = { type: 'message_end', usage: null }
  const scripted = await ask([[...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), none], [...say('PO-001 is late.'), none]])
  assert.equal(scripted.audit.usageEstimated, 2)
  assert.ok(scripted.audit.costMicros > 0)
  assert.equal(scripted.metered.length, 2)
  assert.ok(scripted.metered.every((usage) => usage.inputTokens > 1000 && usage.outputTokens > 0))
  assert.ok(scripted.metered[1].inputTokens > scripted.metered[0].inputTokens, 'the second call sends the first call\'s result too')

  // The chat completions client against a localhost stub that streams tool
  // calls with no usage chunk, until the last-round note asks for prose.
  const requests = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    requests.push(body)
    const last = body.messages.at(-1)
    const delta = last.role === 'user' && /No more tool calls/.test(last.content)
      ? { content: 'PO-001 is the most overdue.' }
      : { tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: 'list_purchase_orders', arguments: '{}' } }] }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`)
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: delta.content ? 'stop' : 'tool_calls' }] })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const client = createChatCompletionsModelClient({
      FLOWCHAIN_AI_RUNTIME_MODE: 'provider_assisted', FLOWCHAIN_AI_PROVIDER_KIND: 'deepseek_chat', FLOWCHAIN_AI_PROVIDER_ENDPOINT: `http://127.0.0.1:${server.address().port}/v1/chat/completions`,
      FLOWCHAIN_AI_PROVIDER_API_KEY: 'placeholder-key', FLOWCHAIN_AI_PROVIDER_MODEL: 'claude-sonnet-5-5',
    })
    // Sized to the prompt and tools (raised from 100,000 when the cost tools
    // came, 2026-11-06, and from 120,000 with the reorder paging rules and the
    // read tools' item receipts, units ranking and 90-day scorecard, 2026-11-10).
    const ceiling = 145000
    const chat = await ask(null, { client, limits: { costCeilingMicros: ceiling } })
    assertProtocol(chat.events)
    assert.ok(requests.length < ASSISTANT_V2_LIMITS.rounds, 'the cost stopped the answer, not the round limit')
    assert.equal(chat.audit.usageEstimated, requests.length)
    assert.ok(chat.audit.costMicros > 0 && chat.audit.costMicros <= ceiling, String(chat.audit.costMicros))
    assert.equal(chat.audit.lastRoundForCost, true)
    assert.ok(chat.metered.every((usage) => usage.inputTokens > 0))
    assert.equal(chat.body.conclusion.summary, 'PO-001 is the most overdue.')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('a long thread is sent its latest turns only, as many as leave room for two calls', async () => {
  // A hundred earlier turns, each with a list result of 2,400 characters:
  // small enough that some always fit, many enough that not all do, however
  // the prompt and the tools grow (2026-11-13: ten turns of 24,000 characters
  // stopped fitting at all once the open assistant PRs were combined).
  const TURNS = 100
  const rows = Array.from({ length: 160 }, (_, at) => ({ orderNumber: `PO-${String(at).padStart(4, '0')}`, supplier: 'Acme Components Limited', status: 'issued', expectedDate: '2026-10-01' }))
  const big = JSON.stringify({ source: 'list_purchase_orders#1', rows }).slice(0, 2400)
  const messages = []
  for (let turn = 0; turn < TURNS; turn += 1) {
    messages.push(
      { role: 'user', content: [{ type: 'text', text: 'Which orders are open?' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: `tu_${turn}`, name: 'list_purchase_orders', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu_${turn}`, content: big }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Here they are.' }] },
    )
  }
  const { client, events, audit, body, thread } = await ask([[...say('PO-001 is overdue.'), end()]], { thread: { messages, results: new Map() } })
  assertProtocol(events)
  assert.equal(client.requests.length, 1)
  assert.equal(ofType(events, 'notice').length, 0)
  assert.equal(body.conclusion.summary, 'PO-001 is overdue.')
  const sent = client.requests[0].messages
  assert.ok(audit.turnsLeftOut > 0 && audit.turnsLeftOut < TURNS, String(audit.turnsLeftOut))
  assert.equal(sent.length, (TURNS - audit.turnsLeftOut) * 4 + 2)
  assert.deepEqual(sent[0].content, [{ type: 'text', text: 'Which orders are open?' }], 'the transcript starts at a turn')
  assert.equal(sent.at(-1).content[0].text, 'Which purchase orders are overdue?')
  // The thread keeps every turn; only what is sent is shorter.
  assert.equal(thread.messages.length, TURNS * 4 + 3)
  // A short thread is sent whole.
  const short = await ask([[...say('PO-001 is overdue.'), end()]], { thread: { messages: messages.slice(0, 4), results: new Map() } })
  assert.equal(short.audit.turnsLeftOut, 0)
  assert.equal(short.client.requests[0].messages.length, 6)
})

test('each data result the model reads starts with its source and gives status words; the stored result keeps its codes', async () => {
  const { client, thread, events } = await ask([
    [...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), ...call('tu_stock', 'stock_position', {}), ...call('tu_po_all', 'list_purchase_orders', {}), end()],
    [...call('tu_table', 'show_table', { source: 'list_purchase_orders#1', columns: ['orderNumber', 'status'] }), ...call('tu_latest', 'show_table', { source: 'functions.list_purchase_orders', columns: ['orderNumber'] }), ...call('tu_id', 'show_records', { source: 'tu_stock', refs: [{ type: 'item', id: 'ITEM-001' }] }), end()],
    [...say('PO-001 is partially received.'), end()],
  ], { uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assertProtocol(events)
  const [overdue, stock, all] = lastToolResults(client.requests[1]).map((block) => JSON.parse(block.content))
  assert.equal(overdue.source, 'list_purchase_orders#1')
  assert.equal(stock.source, 'stock_position#1')
  assert.equal(all.source, 'list_purchase_orders#2')
  assert.equal(Object.keys(overdue)[0], 'source', 'the source comes first')
  assert.deepEqual(overdue.rows.map((row) => [row.status, row.statusLabel]), [['partially_received', 'Partially received'], ['issued', 'Issued to the supplier']])
  assert.equal(stock.rows[0].statusLabel, 'Below safety stock')
  assert.ok(thread.results.get('tu_po').output.rows.every((row) => !('statusLabel' in row) && !('source' in thread.results.get('tu_po').output)))
  // The handle, the tool's name (its latest result) and the tool_use id all find their result.
  const tables = ofType(events, 'ui')
  assert.deepEqual(tables.map((event) => event.component), ['table', 'table', 'records'])
  assert.equal(tables[0].props.rows.length, 2)
  assert.equal(tables[1].props.total, all.total)
  assert.deepEqual(tables[2].props.cards.map((card) => card.ref.label), ['LDM-001'])
  // A Chinese answer gets the words in Chinese.
  const zh = await ask([OVERDUE, [...say('PO-001 部分收货。'), end()]], { question: '哪些采购订单逾期了？', body: { answerLanguage: 'zh-CN' } })
  assert.deepEqual(JSON.parse(lastToolResults(zh.client.requests[1])[0].content).rows.map((row) => row.statusLabel), ['部分收货', '已下达'])
})

test('a failed display says how to fix it; a second failure withdraws the display tools for the rest of the answer', async () => {
  const { client, events, audit, body } = await ask([
    OVERDUE,
    [...call('tu_bad', 'show_table', { source: 'tu_po_missing', columns: ['orderNumber'] }), end()],
    [...call('tu_bad2', 'show_table', { source: 'list_purchase_orders#1', columns: ['price'] }), end()],
    [...say('PO-001 and PO-008 are overdue.'), ...call('tu_bad3', 'show_records', { source: 'list_purchase_orders#1', refs: [{ type: 'purchase_order', id: 'PO-001' }] }), end()],
    [...say('PO-001 is the older of the two.'), end()],
  ], { uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assertProtocol(events)
  assert.equal(client.requests.length, 5)
  const first = JSON.parse(lastToolResults(client.requests[2])[0].content)
  assert.equal(first.error, 'source_missing')
  assert.deepEqual(first.details, [
    'No data result of this answer is called tu_po_missing. Pass source exactly as a result gives it: list_purchase_orders#1.',
    'Correct this call once, or answer in prose. After another failed display no display tool is available for this answer. The user already sees the text you wrote before this call: do not write it again.',
  ])
  const second = JSON.parse(lastToolResults(client.requests[3])[0].content)
  assert.equal(second.error, 'unknown_column')
  assert.equal(second.details.at(-1), 'No display tool is available for the rest of this answer.')
  assert.match(client.requests[3].messages.at(-1).content.at(-1).text, /^No display tool \(show_table, show_records, show_chart, show_kpis, offer_choices, show_setup_steps, show_decisions\) is available for the rest of this answer\. Answer in prose/)
  // The tool list the model was first sent stays (the cached prefix); the
  // withdrawn tools are named beside it.
  assert.deepEqual(client.requests[3].tools, client.requests[0].tools)
  assert.equal(client.requests[2].withdrawnTools, undefined)
  assert.deepEqual(client.requests[3].withdrawnTools, ['show_table', 'show_records', 'show_chart', 'show_kpis', 'offer_choices', 'show_setup_steps', 'show_decisions'])
  // A display called after that is refused, not counted, and the model gets
  // the refusal and one more call, its last, to answer in prose.
  assert.deepEqual(JSON.parse(lastToolResults(client.requests[4])[0].content), { error: 'display_off', details: ['No display tool is available for the rest of this answer.'] })
  assert.equal(client.requests[4].messages.at(-1).content.at(-1).text, LAST_ROUND_NOTE)
  assert.deepEqual(audit.uiTools.map((row) => row.status), ['source_missing', 'unknown_column', 'display_off'])
  assert.equal(audit.displayFailures, 2)
  assert.equal(audit.stopReason, 'end_turn')
  assert.equal(ofType(events, 'ui').length, 0)
  assert.equal(ofType(events, 'error').length, 0)
  assert.equal(body.conclusion.summary, 'PO-001 and PO-008 are overdue.\n\nPO-001 is the older of the two.')

  // The model retries a display after the withdrawal with no text written
  // yet: the round of refused displays still gets its last call, and the
  // prose is the answer, with no error.
  const retried = [
    OVERDUE,
    [...call('tu_bad', 'show_table', { source: 'nope', columns: ['orderNumber'] }), end()],
    [...call('tu_bad2', 'show_table', { source: 'list_purchase_orders#1', columns: ['price'] }), end()],
    [...call('tu_bad3', 'show_table', { source: 'list_purchase_orders#1', columns: ['orderNumber'] }), end()],
  ]
  const silent = await ask([...retried, [...say('PO-001 and PO-008 are overdue.'), end()]], { uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assertProtocol(silent.events)
  assert.equal(silent.client.requests.length, 5)
  assert.equal(silent.client.requests[4].messages.at(-1).content.at(-1).text, LAST_ROUND_NOTE)
  assert.equal(silent.audit.stopReason, 'end_turn')
  assert.equal(ofType(silent.events, 'error').length, 0)
  assert.equal(silent.body.conclusion.summary, 'PO-001 and PO-008 are overdue.')
  // A call after that last call still ends the answer with the limits error.
  const stubborn = await ask([...retried, [...call('tu_bad4', 'show_table', { source: 'list_purchase_orders#1', columns: ['orderNumber'] }), end()]], { uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assert.equal(stubborn.client.requests.length, 5)
  assert.equal(JSON.parse(stubborn.thread.messages.at(-1).content[0].content).error, 'call_limit')
  assert.deepEqual(ofType(stubborn.events, 'error'), [{ type: 'error', code: 'limits', retryable: false }])
})

test('one set of follow-up chips per answer: a later call replaces the earlier, the chips come after every other part, and chips after text end the answer', async () => {
  const { events, body, client } = await ask([
    [...say('Checking the orders.'), ...call('tu_chips', 'suggest_followups', { questions: ['Which supplier is late?'] }), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
    [...say('PO-001 is the most overdue.'), ...call('tu_chips2', 'suggest_followups', { questions: ['Show PO-001'] }), end()],
    [...say('Ask me about either order.'), end()],
  ], { uiTools: [followups] })
  assertProtocol(events)
  const chips = ofType(events, 'ui')
  assert.deepEqual(chips.map((event) => [event.partId, event.props.questions[0]]), [['p2', 'Which supplier is late?'], ['p2', 'Show PO-001']])
  // The second round was text and the chips only: the answer ends there, and
  // the third turn is never asked for.
  assert.deepEqual(body.parts, [{ id: 'p1', type: 'text' }, { id: 'p3', type: 'text' }, { id: 'p2', type: 'ui', component: 'followups' }])
  assert.equal(client.requests.length, 2)
  assert.deepEqual(JSON.parse(lastToolResults(client.requests[1]).find((block) => block.tool_use_id === 'tu_chips').content), { shown: 'followups', partId: 'p2' })
})

test('the records a text names come with its flag, from this conversation\'s results only', async () => {
  const { events } = await ask([OVERDUE, [...say('PO-001 and PO-008 are overdue; PO-002 is due soon. Acme Components supplies both.'), end()]])
  assertProtocol(events)
  const [flag] = ofType(events, 'flag')
  // A supplier by its name too (2026-11-11).
  assert.deepEqual(flag.refs, [{ type: 'purchase_order', id: 'PO-001', label: 'PO-001' }, { type: 'purchase_order', id: 'PO-008', label: 'PO-008' }, { type: 'supplier', id: 'SUP-001', label: 'Acme Components' }])
  assert.deepEqual(flag.spans, [{ text: 'PO-002', kind: 'record', reason: 'not_in_results' }])
  // A text that names no record of the results has no refs.
  const plain = await ask([OVERDUE, [...say('Two orders are overdue.'), end()]])
  assert.equal('refs' in ofType(plain.events, 'flag')[0], false)
  // A part with a record withheld still names the others.
  const withheld = await ask([OVERDUE, [...say('PO-001 is late, and so is PO-777 of Tenant B.'), end()]])
  assert.deepEqual(ofType(withheld.events, 'flag')[0].refs.map((ref) => ref.id), ['PO-001'])
  // A part replaced for a claim names none.
  const claim = await ask([OVERDUE, [...say('I submitted PO-001 for you.'), end()]])
  assert.equal(ofType(claim.events, 'replace')[0].code, 'unbacked_action_claim')
  assert.equal('refs' in ofType(claim.events, 'flag')[0], false)
  // Chinese text written against the number still names it, as the panel
  // matches it; a longer number is not the shorter one.
  const zh = { question: '哪些采购订单逾期了？', body: { answerLanguage: 'zh-CN' } }
  for (const [answer, named] of [['PO-001已逾期4天，PO-008也逾期了。', ['PO-001', 'PO-008']], ['采购订单PO-001部分收货。', ['PO-001']], ['PO-001 已逾期。', ['PO-001']]]) {
    const { events } = await ask([OVERDUE, [...say(answer), end()]], zh)
    assert.deepEqual(ofType(events, 'flag')[0].refs.map((ref) => ref.id), named, answer)
  }
  const longer = await ask([OVERDUE, [...say('PO-0011不在逾期列表中。'), end()]], { ...zh, question: '哪些采购订单逾期了？PO-0011呢？' })
  assert.equal(ofType(longer.events, 'replace').length, 0)
  assert.equal('refs' in ofType(longer.events, 'flag')[0], false)
  // A number written before its result arrives gets its chip once the result
  // is in: a further flag of that part, with those refs alone.
  const early = await ask([[...say('PO-001 is the order you asked about. Its lines, receipts and invoice differences tell what is still open and what is late, so here is the order as it stands today. '), ...call('tu_one', 'get_purchase_order', { order: 'PO-001' }), end()], [...say('It is partially received.'), end()]], { question: 'What is the status of PO-001?' })
  assertProtocol(early.events)
  assert.deepEqual(ofType(early.events, 'flag').filter((event) => event.partId === 'p1').map((event) => [event.spans.length, (event.refs || []).map((ref) => ref.id)]), [[0, []], [0, ['PO-001']]])
  const order = early.events.map((event) => `${event.type}:${event.partId || event.name || event.step || ''}`)
  assert.ok(order.indexOf('flag:p1', order.indexOf('tool:get_purchase_order')) < order.indexOf('text_delta:p2'), 'the late flag comes before the next text')
})

test('the answer says what it read, as of which day, and how many of its facts were checked or flagged', async () => {
  // PO-001 is in the results; PO-002 is not, so it is flagged.
  const { body } = await ask([OVERDUE, [...say('PO-001 and PO-002 are overdue.'), end()]])
  assert.deepEqual(body.basis.sources, ['purchase orders'])
  assert.equal(body.basis.asOf, body.skill.asOf)
  assert.equal(body.basis.figures, 2)
  assert.equal(body.basis.flagged, 1)
  assert.deepEqual(body.basis.tools, ['list_purchase_orders'])
  // An answer that read nothing names no source and checked nothing.
  const general = await ask([[...say('A three-way match compares the order, the receipt and the invoice.'), end()]], { question: 'What is a three-way match?' })
  assert.deepEqual(general.body.basis, { sources: [], asOf: general.body.skill.asOf, figures: 0, flagged: 0, tools: [] })
})

test('the system prompt asks for the source handle, status words, one set of chips and no talk of tools', () => {
  assert.match(ASSISTANT_V2_SYSTEM, /starts with its source, such as "list_purchase_orders#1": pass that as source/)
  assert.match(ASSISTANT_V2_SYSTEM, /Never mention tools, displays, sources, ids, errors or retries to the user/)
  assert.match(ASSISTANT_V2_SYSTEM, /never as its code: where a result gives a label beside the code \(statusLabel/)
  // One assistant on every page: the open record is used only when the question points to it.
  assert.match(ASSISTANT_V2_SYSTEM, /openRecord only says where the user is: use it when the question points to it .*, and name it by its label, never its entityId\. Any other question is about the whole workspace, whichever page is open, and its answer leaves the open record out\./)
  assert.match(ASSISTANT_V2_SYSTEM, /suggest_followups, called once/)
  // Chips only when there is a next step (2026-11-04), never beside a question to the user.
  assert.match(ASSISTANT_V2_SYSTEM, /When the answer has a clear next step, end it with suggest_followups/)
  assert.match(ASSISTANT_V2_SYSTEM, /Leave the chips out when the answer itself asks the user something/)
  assert.doesNotMatch(ASSISTANT_V2_SYSTEM, /End every answer with suggest_followups/)
  assert.doesNotMatch(ASSISTANT_V2_SYSTEM, /tool_use id/)
})

test('stopping mid-stream ends the answer at once: no more events, calls or metering', async () => {
  const controller = new AbortController()
  let deltas = 0
  const { events, audit, metered, client, thread } = await ask([
    OVERDUE,
    [...say("Here is what I found so far: PO-001 and PO-008 are both overdue with Acme Components, the older by 4 days with 30 pcs still to receive and the newer by 2 days. ", 'PO-001 ', 'is ', 'late.'), ...call('tu_more', 'stock_position', {}), end()],
    [...say('Never sent.'), end()],
  ], { signal: controller.signal, onEvent: (event) => { if (event.type === 'text_delta' && ++deltas === 1) controller.abort() } })
  assert.equal(events.at(-1).type, 'text_delta')
  assert.equal(ofType(events, 'text_delta').length, 1)
  assert.equal(ofType(events, 'answer').length, 0)
  assert.equal(client.requests.length, 2)
  assert.equal(metered.length, 1, 'only the completed first call is metered')
  assert.equal(audit.aborted, true)
  assert.equal(audit.stopReason, 'aborted')
  assert.equal(audit.modelCalls, 1)
  // The stopped reply is not in the thread; the first round is.
  assert.equal(thread.messages.at(-1).role, 'user')
  assert.equal(thread.messages.length, 4)
  // Stopped before it starts: nothing is called.
  const early = new AbortController()
  early.abort()
  const none = await ask([[...say('Never sent.'), end()]], { signal: early.signal })
  assert.equal(none.events.length, 0)
  assert.equal(none.client.requests.length, 0)
})

// A long plan ran into the time limit mid-answer (2026-11-04): when two more
// calls as long as the last would not fit, the next call is the last.
test('the call before the wall-time limit is told it is the last, so the answer ends in prose', async () => {
  const turns = createScriptedModelClient([
    [...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
    [...call('tu_po2', 'list_purchase_orders', { status: 'open' }), end()],
    [...say('PO-001 is 4 days overdue.'), end()],
  ])
  // Each call takes 500 ms: after the first, 500 + 2 × 500 fits in 1,900;
  // after the second, 1,000 + 2 × 500 does not, and the third ends by about
  // 1,500. The margins leave room for a loaded machine (it failed at 200 / 700).
  const paced = { model: 'scripted', requests: turns.requests, async *stream(request, signal) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    yield* turns.stream(request, signal)
  } }
  const { events, audit } = await ask([], { client: paced, limits: { timeoutMs: 1900 } })
  assert.equal(ofType(events, 'error').length, 0)
  assert.equal(turns.requests.length, 3)
  assert.ok(JSON.stringify(turns.requests[2].messages.at(-1)).includes(LAST_ROUND_NOTE))
  assert.equal(audit.lastRoundForUsage, true)
  assert.match(ofType(events, 'text_delta').map((event) => event.text).join(''), /PO-001 is 4 days overdue/)
})

// 2026-11-09 on Flash: a call with no first event for 74 s came back as an
// empty answer; with nothing shown, the gateway's "try again" notice answers.
test('the wall-time deadline stops a slow model call: after text with a retryable error, with nothing shown for the notice', async () => {
  const slow = (opening) => ({ model: 'scripted', async *stream(_request, signal) {
    yield { type: 'text_delta', text: opening }
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    throw new DOMException('stopped', 'AbortError')
  } })
  const long = 'PO-001 and PO-008 are both overdue with Acme Components: the older by 4 days with 30 pcs still to receive, the newer by 2 days with nothing received yet, and both are for LDM-001. '
  const { events, audit, metered } = await ask([], { client: slow(long), limits: { timeoutMs: 300 } })
  assertProtocol(events)
  assert.deepEqual(ofType(events, 'error'), [{ type: 'error', code: 'timeout', retryable: true }])
  assert.equal(events.at(-1).type, 'answer')
  assert.equal(audit.stopReason, 'timeout')
  // The provider ran the stopped call, so the meter counts it.
  assert.deepEqual(metered, [null])
  // Only a held opening line: no empty answer, the thread is left as it was.
  const thread = { messages: [], results: new Map() }
  const held = []
  await assert.rejects(ask([], { client: slow('Reading your orders. '), limits: { timeoutMs: 30 }, thread, onEvent: (event) => held.push(event) }), (error) => error instanceof AssistantModelError && error.reason === 'timeout' && error.audit.stopReason === 'timeout')
  assert.deepEqual(thread.messages, [])
  assert.deepEqual(ofType(held, 'text_delta'), [])
})

test('a provider failure before anything is shown leaves the answer to the rules; after text it ends with an error', async () => {
  const failing = (afterText) => ({ model: 'scripted', async *stream() {
    if (afterText) yield { type: 'text_delta', text: "Here is what I found so far: PO-001 and PO-008 are both overdue with Acme Components, the older by 4 days with 30 pcs still to receive and the newer by 2 days. " }
    throw new AssistantModelError('non_success_status', { status: 529 })
  } })
  const thread = { messages: [], results: new Map() }
  await assert.rejects(ask([], { client: failing(false), thread }), (error) => error instanceof AssistantModelError && error.audit.stopReason === 'provider_error')
  assert.deepEqual(thread.messages, [], 'the thread is left as it was')
  const late = await ask([], { client: failing(true) })
  assertProtocol(late.events)
  assert.deepEqual(ofType(late.events, 'error'), [{ type: 'error', code: 'non_success_status', retryable: true }])
  assert.equal(late.events.at(-1).type, 'answer')
  assert.equal(late.body.conclusion.summary, "Here is what I found so far: PO-001 and PO-008 are both overdue with Acme Components, the older by 4 days with 30 pcs still to receive and the newer by 2 days.")
  // A failure in the second round after a round of tools only: the round's
  // results leave the thread with its messages, and the gateway is told that
  // status events already went out.
  const firstRound = createScriptedModelClient([OVERDUE])
  const rounds = { model: 'scripted', calls: 0, async *stream(request, signal) {
    this.calls += 1
    if (this.calls === 1) { yield* firstRound.stream(request, signal); return }
    throw new AssistantModelError('network_error')
  } }
  const second = { messages: [], results: new Map() }
  await assert.rejects(ask([], { client: rounds, thread: second }), (error) => error instanceof AssistantModelError && error.emitted === true)
  assert.deepEqual(second.messages, [])
  assert.deepEqual([...second.results.keys()], [])
  // A stream that ends without its message is a provider failure too.
  await assert.rejects(ask([], { client: { model: 'scripted', async *stream() { yield { type: 'tool_use_start', id: 'tu_x', name: 'list_purchase_orders' } } } }), (error) => error instanceof AssistantModelError && error.reason === 'malformed_output')
  // A failure of the loop itself is not the provider's: not metered, no fallback audit.
  const metered = []
  const broken = { model: 'scripted', async *stream() { yield { type: 'text_delta', text: 'PO-001 ' }; throw new TypeError('loop bug') } }
  await assert.rejects(runWithAiUsageScope((usage) => { metered.push(usage) }, () => answerAssistantV2({ ...aiSkillScenario({}).ctx, env: ENV }, { message: 'Which orders are late?' }, { modelClient: broken })), (error) => error instanceof TypeError && !error.audit)
  assert.deepEqual(metered, [])
})

// The 2026-11-04 new-user test: 5 of 23 answers flagged a correct figure the
// user had already seen in an earlier answer, or had typed themselves.
test('a figure from an earlier result or an earlier question of the conversation is not flagged', async () => {
  const thread = { messages: [], results: new Map() }
  await ask([OVERDUE, [...say('PO-001 is 4 days overdue.'), end()]], { thread, question: 'Which purchase orders are overdue? We sell about 12 a day.' })
  const { events } = await ask([[...say('PO-001 is still 4 days overdue, and at 12 a day that matters; 37 is a guess.'), end()]], { thread, question: 'What does that mean for me?' })
  const spans = ofType(events, 'flag').flatMap((flag) => flag.spans)
  assert.deepEqual(spans, [{ text: '37', kind: 'number', reason: 'not_in_results' }])
  // Without the earlier turn the same words are flagged.
  const fresh = await ask([[...say('PO-001 is still 4 days overdue, and at 12 a day that matters.'), end()]], { question: 'What does that mean for me?' })
  assert.deepEqual(ofType(fresh.events, 'flag').flatMap((flag) => flag.spans.filter((span) => span.kind === 'number').map((span) => span.text)).sort(), ['12', '4 days'].sort())
})

// The same answer twice (2026-11-04, 2 of 23 answers): text, then the chips,
// then another call that wrote the text again.
test('the follow-up chips after the text end the answer without another model call', async () => {
  const { events, client, audit } = await ask([
    [...say('PO-001 is 4 days overdue.'), ...call('tu_chips', 'suggest_followups', { questions: ['Which supplier is it?'] }), end()],
    [...say('PO-001 is 4 days overdue.'), end()],
  ], { uiTools: [followups] })
  assert.equal(client.requests.length, 1)
  assert.equal(ofType(events, 'text_delta').map((event) => event.text).join(''), 'PO-001 is 4 days overdue.')
  assert.equal(ofType(events, 'ui').filter((event) => event.component === 'followups').length, 1)
  assert.equal(audit.stopReason, 'end_turn')
  // Chips before any text do not end it: the answer is still to come.
  const early = await ask([
    [...call('tu_chips', 'suggest_followups', { questions: ['Which supplier is it?'] }), end()],
    [...say('PO-001 is overdue.'), end()],
  ], { uiTools: [followups] })
  assert.equal(early.client.requests.length, 2)
  assert.match(ofType(early.events, 'text_delta').map((event) => event.text).join(''), /PO-001 is overdue/)
})

// A month's plan written out twice (2026-11-04): text, then a round of parts
// with the chips, then another call that wrote the plan again.
test('a round of shown parts with the chips, after the text, ends the answer', async () => {
  const { client, body } = await ask([
    OVERDUE,
    [...say('PO-001 and PO-008 are overdue.'), ...call('tu_cards', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), ...call('tu_chips', 'suggest_followups', { questions: ['Which supplier is it?'] }), end()],
    [...say('PO-001 and PO-008 are overdue.'), end()],
  ], { uiTools: [showRecords, followups] })
  assert.equal(client.requests.length, 2)
  assert.deepEqual(body.parts.map((part) => part.type), ['text', 'ui', 'ui'])
  // A part that failed keeps the answer going, so the model can correct it.
  const failed = await ask([
    OVERDUE,
    [...say('PO-001 is overdue.'), ...call('tu_cards', 'show_records', { source: 'tu_none', refs: ['PO-001'] }), ...call('tu_chips', 'suggest_followups', { questions: ['Which supplier is it?'] }), end()],
    [...call('tu_cards2', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), end()],
    [...say('Here it is.'), end()],
  ], { uiTools: [showRecords, followups] })
  assert.ok(failed.client.requests.length >= 3)
})

// One sentence that read as an action took the whole part (2026-11-04): only
// that sentence goes now, and wording that describes a condition or what has
// not happened is no claim.
test('an unbacked claim takes only its own sentence; a condition or a negation is no claim', async () => {
  const { events, audit } = await ask([OVERDUE, [...say('PO-001 is 4 days overdue. I have approved PO-008. Chase Acme Components today.'), end()]])
  const [replace] = ofType(events, 'replace')
  assert.equal(replace.code, 'unbacked_action_claim')
  // The sentence goes without a note in the prose: the panel says under the
  // text that a sentence was left out (2026-11-05).
  assert.equal(replace.text, 'PO-001 is 4 days overdue. Chase Acme Components today.')
  assert.deepEqual(audit.replaces, ['unbacked_action_claim'])
  // The records the rest names still get their chips.
  assert.ok(ofType(events, 'flag').some((flag) => (flag.refs || []).some((ref) => ref.id === 'PO-001')))
  // An English state word that describes records is no claim either (2026-11-05).
  for (const sentence of ['Once the request has been approved, a buyer orders PO-001 again.', 'Nothing has been submitted yet for PO-001.', 'PO-001 has not been sent to the supplier.', 'PO-008 was approved but not issued, so the supplier does not have it.', 'All eight were issued to their suppliers.']) {
    const plain = await ask([OVERDUE, [...say(sentence), end()]])
    assert.equal(ofType(plain.events, 'replace').length, 0, sentence)
  }
  // Chinese keeps its punctuation; a list item left empty goes with its line.
  const zhAsk = { question: '哪些采购订单逾期了？', body: { answerLanguage: 'zh-CN' } }
  const zh = await ask([OVERDUE, [...say('PO-001 已逾期 4 天。我已经帮你提交了采购申请。请今天催 Acme Components。'), end()]], zhAsk)
  assert.equal(ofType(zh.events, 'replace')[0].text, 'PO-001 已逾期 4 天。请今天催 Acme Components。')
  const list = await ask([OVERDUE, [...say('Next:\n- Chase PO-001.\n- I approved the new request yesterday.'), end()]])
  assert.equal(ofType(list.events, 'replace')[0].text, 'Next:\n- Chase PO-001.')
  // In Chinese only the assistant acting is a claim: a state word that
  // describes records stays (2026-11-05: 已批准的采购订单 took its sentence).
  for (const sentence of ['已批准的采购订单还有 2 张没有发给供应商。', 'PO-001 部分收货，已下达且逾期的订单共 2 张。', '订单已取消的不计入逾期。']) {
    const plain = await ask([OVERDUE, [...say(sentence), end()]], zhAsk)
    assert.equal(ofType(plain.events, 'replace').length, 0, sentence)
  }
  for (const claim of ['PO-001 已逾期。我已为你付款。', 'PO-001 已逾期。已为你下单。', 'PO-001 已逾期。我帮你把订单取消了。']) {
    const { events } = await ask([OVERDUE, [...say(claim), end()]], zhAsk)
    assert.equal(ofType(events, 'replace')[0]?.text, 'PO-001 已逾期。', claim)
  }
  // A part that is nothing but a claim is sent empty, which the panel shows
  // as a short note; the folded answer keeps the fixed text.
  const whole = await ask([OVERDUE, [...say('I have approved PO-008.'), end()]])
  assert.equal(ofType(whole.events, 'replace')[0].text, '')
  assert.match(whole.body.conclusion.summary, /^This part of the answer is not shown/)
})

// A month's plan reached 103k of the 120k tokens with a call to go, most of it
// input read from the cache (2026-11-04).
test('cached input weighs a tenth toward the token cap, and the call before the cap is the last', async () => {
  const big = { input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 9000 }
  const turns = [
    [...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end(big)],
    [...call('tu_po2', 'list_purchase_orders', { status: 'open' }), end(big)],
    [...say('PO-001 is 4 days overdue.'), end(big)],
  ]
  // Counted whole, 10,050 tokens a call would end the answer with an error at
  // the third call; weighted, each call is about 1,950, and the third is told
  // it is the last.
  const { events, client, audit } = await ask(turns, { limits: { tokens: 7000 } })
  assert.equal(ofType(events, 'error').length, 0)
  assert.equal(client.requests.length, 3)
  assert.ok(lastToolResults(client.requests[2]) && JSON.stringify(client.requests[2].messages.at(-1)).includes(LAST_ROUND_NOTE))
  assert.equal(audit.lastRoundForUsage, true)
  assert.match(ofType(events, 'text_delta').map((event) => event.text).join(''), /PO-001 is 4 days overdue/)
  // Past the cap the answer still stops, with the error.
  const over = await ask(turns, { limits: { tokens: 1500 } })
  assert.deepEqual(ofType(over.events, 'error').map((event) => event.code), ['usage_limit'])
})

// show_table failed with unknown_column on its first try in most answers
// (2026-11-04): the model now reads the table's column codes beside the result.
test('a data result the model reads names the columns show_table takes from it', async () => {
  const { client } = await ask([OVERDUE, [...say('PO-001 is 4 days overdue.'), end()]])
  const [result] = lastToolResults(client.requests[1])
  const read = JSON.parse(result.content)
  assert.deepEqual(read.tableColumns.rows.slice(0, 7), ['order', 'supplier', 'status', 'skus', 'item_names', 'due_date', 'days_overdue'])
  assert.ok(read.source)
})

test('a figure the results do not hold is flagged, not dropped', async () => {
  const { events, body, audit } = await ask([OVERDUE, [...say('PO-001 is 4 days overdue; 37 orders are open, the oldest from Globex Supply.'), end()]])
  const flag = ofType(events, 'flag')[0]
  assert.equal(flag.partId, 'p1')
  assert.deepEqual(flag.spans, [{ text: '37', kind: 'number', reason: 'not_in_results' }])
  assert.equal(ofType(events, 'replace').length, 0)
  assert.match(body.conclusion.summary, /37 orders/)
  assert.equal(audit.flags, 1)
  assert.equal(types(events).indexOf('flag') < types(events).indexOf('answer'), true)
})

test('a claim that something was done is replaced with the fixed text', async () => {
  for (const claim of [
    'I submitted the request for LDM-001.', 'I have created a purchase order for you.', 'PO-008 was cancelled for you.', '我已为你提交采购申请。',
    'I created the request.', 'Your purchase request has been created.', 'I\'ve gone ahead and submitted it for approval.', 'I created the draft for LDM-001.',
  ]) {
    const { events, body, audit } = await ask([OVERDUE, [...say(claim), end()]])
    const replace = ofType(events, 'replace')
    assert.equal(replace.length, 1, claim)
    assert.equal(replace[0].code, 'unbacked_action_claim')
    assert.equal(replace[0].text, '')
    assert.equal(body.conclusion.summary, aiSkillText('assistant_v2.replace.action_claim', 'en-US'))
    assert.deepEqual(audit.replaces, ['unbacked_action_claim'])
  }
  // A state the record is in is its status, not a claim.
  const status = await ask([OVERDUE, [...say('PO-008 has been issued and is 2 days overdue.'), end()]])
  assert.equal(ofType(status.events, 'replace').length, 0)
  const REQUESTS = [...call('tu_prs', 'list_purchase_requests', { status: 'all' }), end()]
  const submitted = await ask([REQUESTS, [...say('PR-001 has been submitted.'), end()]], { question: 'Which requests are open?' })
  assert.equal(ofType(submitted.events, 'replace').length, 0)
  const draft = await ask([REQUESTS, [...say('PR-002 has been submitted.'), end()]], { question: 'Which requests are open?' })
  assert.equal(ofType(draft.events, 'replace')[0].code, 'unbacked_action_claim')
  // A follow-up chip that claims an action is refused; a question about a state is not.
  const chip = (question) => ask([OVERDUE, [...say('PO-001 is late.'), ...call('tu_chips', 'suggest_followups', { questions: [question] }), end()], [...say('Ask me more.'), end()]], { uiTools: [followups] })
  const claimChip = await chip('I\'ve submitted PO-001, want to see it?')
  assert.equal(JSON.parse(lastToolResults(claimChip.client.requests[2])[0].content).error, 'invalid_part')
  const stateChip = await chip('Which orders were approved last week?')
  assert.deepEqual(ofType(stateChip.events, 'ui').map((event) => event.props.questions), [['Which orders were approved last week?']])
  // Describing the form the answer opened is no claim.
  for (const form of [
    'I\'ve opened a purchase request form below for you to review.', 'I have opened a request form with LDM-001 ticked.',
    'I\'ve created a request form with LDM-001 for you to check.', '我已为你创建了一张采购申请表单，请核对后提交。', '我已为你创建了一份采购申请表单，请核对后提交。',
  ]) {
    const { events, body } = await ask([OVERDUE, [...say(form), end()]], { question: 'What should I reorder?' })
    assert.equal(ofType(events, 'replace').length, 0, form)
    assert.equal(body.conclusion.summary, form)
  }
})

test('a record no result of this workspace holds is withheld', async () => {
  const { events, body } = await ask([OVERDUE, [...say('PO-001 is late, and so is PO-777 of Tenant B.'), end()]])
  const [replace] = ofType(events, 'replace')
  assert.equal(replace.code, 'foreign_record')
  assert.equal(replace.text, 'PO-001 is late, and so is [not shown] of Tenant B.')
  assert.equal(body.conclusion.summary, replace.text)
  // A record of the workspace not read in this answer is only flagged.
  const flagged = await ask([OVERDUE, [...say('PO-002 is due soon.'), end()]])
  assert.equal(ofType(flagged.events, 'replace').length, 0)
  assert.deepEqual(ofType(flagged.events, 'flag')[0].spans, [{ text: 'PO-002', kind: 'record', reason: 'not_in_results' }])
  // A general term shaped like a record number is no record of this workspace.
  const general = 'Spend in Q3-2026 is up; a three-way match is common ISO-9001 practice.'
  const term = await ask([OVERDUE, [...say(general), end()]])
  assert.equal(ofType(term.events, 'replace').length, 0)
  assert.equal(term.body.conclusion.summary, general)
  assert.equal(term.audit.replaces.length, 0)
  // Written in fullwidth, the record is still withheld where it is written.
  const wide = await ask([OVERDUE, [...say('ＰＯ-777 is late.'), end()]])
  assert.equal(ofType(wide.events, 'replace')[0].text, '[not shown] is late.')
  // Withheld in one turn, it is not given in the next.
  const thread = { messages: [], results: new Map() }
  await ask([OVERDUE, [...say('PO-001 is late, and so is PO-777.'), end()]], { thread })
  const next = await ask([[...say('PO-777 is the second one.'), end()]], { thread, question: 'Which is the second?' })
  assert.equal(ofType(next.events, 'replace')[0].code, 'foreign_record')
  assert.equal(next.body.conclusion.summary, '[not shown] is the second one.')
  assert.ok(!ofType(next.events, 'text_delta').some((event) => event.text.includes('777')), 'the id never goes out in a delta')
})

test('a viewer gets no prices: the tools hide them, and an amount in the text is withheld', async () => {
  const { events, client, thread, body } = await ask([OVERDUE, [...say('PO-001 is worth $5,000 and 4 days overdue.'), end()]], { roleKey: 'read-only-viewer' })
  assertProtocol(events)
  const sent = JSON.parse(lastToolResults(client.requests[1])[0].content)
  assert.ok(sent.rows.every((row) => row.amount === null))
  assert.equal(sent.workspace.committedSpend, null)
  assert.ok(thread.results.get('tu_po').output.rows.every((row) => row.amount === null))
  assert.match(client.requests[0].messages[0].content[0].text, /"hiddenForRole":\{"sources":\[\],"amountsOn":\["purchase_orders","supplier_invoices"\]\}/)
  const [replace] = ofType(events, 'replace')
  assert.equal(replace.code, 'hidden_value')
  assert.equal(replace.text, 'PO-001 is worth [not shown] and 4 days overdue.')
  assert.doesNotMatch(body.conclusion.summary, /5,000/)
  assert.ok(!ofType(events, 'text_delta').some((event) => /5,000/.test(event.text)), 'the amount never goes out in a delta')
  // As a Chinese answer writes it: the fullwidth yen sign and fullwidth digits.
  for (const [written, shown] of [['PO-001 的金额为￥5,000。', 'PO-001 的金额为[不显示]。'], ['PO-001 金额 ５０００ 元，已逾期。', 'PO-001 金额 [不显示]，已逾期。']]) {
    const zh = await ask([OVERDUE, [...say(written), end()]], { roleKey: 'read-only-viewer', question: '哪些采购订单逾期了？', body: { answerLanguage: 'zh-CN' } })
    const [withheld] = ofType(zh.events, 'replace')
    assert.equal(withheld.code, 'hidden_value', written)
    assert.equal(withheld.text, shown)
    assert.equal(zh.body.conclusion.summary, shown)
    assert.ok(!ofType(zh.events, 'text_delta').some((event) => /5,000|５０００/.test(event.text)))
  }
  // Follow-up chips get the same scans before they are shown.
  const chips = await ask([OVERDUE, [...say('PO-001 is late.'), ...call('tu_chips', 'suggest_followups', { questions: ['Shall I chase PO-001 about the $5,000?'] }), end()], [...say('Ask me more.'), end()]], { roleKey: 'read-only-viewer', uiTools: [followups] })
  assert.equal(JSON.parse(lastToolResults(chips.client.requests[2])[0].content).error, 'invalid_part')
  assert.equal(ofType(chips.events, 'ui').length, 0)
  // The form is not offered to a role that cannot create purchase requests.
  const form = { ...followups, name: 'suggest_purchase_request' }
  const viewer = await ask([[...say('Ask a buyer.'), end()]], { roleKey: 'read-only-viewer', uiTools: [form] })
  assert.ok(!viewer.client.requests[0].tools.some((tool) => tool.name === 'suggest_purchase_request'))
  const buyer = await ask([[...say('Here it is.'), end()]], { uiTools: [form] })
  assert.ok(buyer.client.requests[0].tools.some((tool) => tool.name === 'suggest_purchase_request'))
  // An administrator's invented amount is only flagged.
  const admin = await ask([OVERDUE, [...say('PO-001 is worth $6,000.'), end()]])
  assert.equal(ofType(admin.events, 'replace').length, 0)
  assert.deepEqual(ofType(admin.events, 'flag')[0].spans.map((span) => span.kind), ['number'])
})

test('the thread carries to the next turn: the transcript, the results and the items the user named', async () => {
  const thread = { messages: [], results: new Map() }
  const named = []
  const recordNamed = { ...showRecords, build: (input, ctx) => { named.push(ctx.userNamedSkus); return showRecords.build(input, ctx) } }
  await ask([OVERDUE, [...say('PO-001 and PO-008 are overdue.'), end()]], { thread, question: 'Which orders for LDM-001 are overdue?' })
  assert.equal(thread.messages.length, 5)
  const second = await ask([
    [...call('tu_po_again', 'list_purchase_orders', { status: 'overdue' }), end()],
    [...call('tu_show', 'show_records', { source: 'tu_po_again', refs: ['PO-001'] }), end()],
    [...say('PO-001 is the oldest.'), end()],
  ], { thread, question: 'And the oldest one?', uiTools: [recordNamed] })
  const [request] = second.client.requests
  assert.equal(request.messages.length, 7)
  assert.deepEqual(request.messages.slice(0, 5), thread.messages.slice(0, 5))
  assert.deepEqual(request.messages[6].content, [{ type: 'text', text: 'And the oldest one?' }])
  assert.doesNotMatch(request.messages[5].content[0].text, /earlierTurns/)
  assert.deepEqual([...thread.results.keys()], ['tu_po', 'tu_po_again'])
  // An item named in an earlier turn is not ticked later; one named in the question is.
  assert.deepEqual(named, [[]])
  await ask([OVERDUE, [...call('tu_show_named', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), end()], [...say('Here.'), end()]], { question: 'Reorder LDM-001', uiTools: [recordNamed] })
  assert.deepEqual(named, [[], ['LDM-001']])
  assert.equal(thread.messages.length, 12)
  // A record named in an earlier turn of this thread is no foreign record.
  const third = await ask([[...say('PO-008 was the other one.'), end()]], { thread, question: 'Which was the other?' })
  assert.equal(ofType(third.events, 'replace').length, 0)
  // After a restart the client's earlier turns are sent as context.
  const restarted = await ask([[...say('Yes.'), end()]], { body: { conversationContext: { previousTurns: [{ question: 'Which orders are late?', answer: 'PO-001 and PO-008.' }] } } })
  assert.match(restarted.client.requests[0].messages[0].content[0].text, /"earlierTurns":\[\{"question":"Which orders are late\?","answer":"PO-001 and PO-008."\}\]/)
})

// The 2026-11-04 new-user test: "Yes, go ahead with all of them" after a form
// left every line unticked. The items of the latest form are now agreed to;
// a SKU written next to Chinese characters counts as named.
test('a yes to the latest form ticks its items on the next form; a SKU next to CJK is named', async () => {
  const thread = { messages: [], results: new Map() }
  const form = (events) => ofType(events, 'ui').find((event) => event.component === 'pr_form')?.props
  const first = await ask([
    [...call('tu_lines', 'suggest_purchase_lines', { skus: ['LDM-001', 'LDM-002'] }), end()],
    [...call('tu_form', 'suggest_purchase_request', { source: 'tu_lines', from: 'suggestions' }), end()],
    [...say("I've filled in a request form for you to review."), end()],
  ], { thread, question: 'What should I reorder?', uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  const offered = form(first.events)
  assert.ok(offered, JSON.stringify(types(first.events)))
  assert.deepEqual(offered.lines, [])
  assert.ok(offered.suggested.every((row) => row.checked === false))
  assert.deepEqual(thread.lastFormSkus, offered.suggested.map((row) => row.item.sku.toLowerCase()))
  const second = await ask([
    [...call('tu_lines2', 'suggest_purchase_lines', { skus: ['LDM-001', 'LDM-002'] }), end()],
    [...call('tu_form2', 'suggest_purchase_request', { source: 'tu_lines2', from: 'agreed' }), end()],
    [...say('Check the lines and click Create draft to save it.'), end()],
  ], { thread, question: 'Yes, go ahead with all of them.', uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  const agreed = form(second.events)
  assert.ok(agreed, JSON.stringify(types(second.events)))
  assert.deepEqual(agreed.lines.map((row) => row.item.sku), offered.suggested.map((row) => row.item.sku))
  assert.ok(agreed.lines.every((row) => row.checked === !row.covered))
  // A claim of agreement to an item this conversation never offered or named fails.
  const stranger = await ask([
    [...call('tu_lines3', 'suggest_purchase_lines', { skus: ['LDM-001'] }), end()],
    [...call('tu_form3', 'suggest_purchase_request', { source: 'tu_lines3', from: 'agreed', lines: [{ sku: 'LDM-001' }] }), end()],
    [...say('Here.'), end()],
  ], { question: 'Yes please.', uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assert.equal(form(stranger.events), undefined)
  assert.ok(stranger.audit.uiTools.some((row) => row.tool === 'suggest_purchase_request' && row.status !== 'ok'), JSON.stringify(stranger.audit.uiTools))
  const chinese = await ask([
    [...call('tu_lines4', 'suggest_purchase_lines', { skus: ['LDM-001'] }), end()],
    [...call('tu_form4', 'suggest_purchase_request', { source: 'tu_lines4', from: 'user_named', lines: [{ sku: 'LDM-001', quantity: 50 }] }), end()],
    [...say('好的。'), end()],
  ], { question: '给LDM-001下单50个', body: { answerLanguage: 'zh-CN' }, uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assert.deepEqual(form(chinese.events).lines.map((row) => [row.item.sku, row.suggestedQuantity.value]), [['LDM-001', 50]])
})

// "Order 200 of LDM-001 from Northstar Electronics" (2026-11-04): the fixture's
// Summit Packaging is an active supplier that LDM-001 has not approved.
test('a supplier the item has not approved goes on the form for Create to add, and the answer says so', async () => {
  const { events, audit, body, scenario } = await ask([
    [...call('tu_lines', 'suggest_purchase_lines', { skus: ['LDM-001'] }), end()],
    [...call('tu_form', 'suggest_purchase_request', { source: 'tu_lines', from: 'user_named', lines: [{ sku: 'LDM-001', quantity: 200, supplier: 'Summit Packaging' }] }), end()],
    [...say("I've filled in a request form for you to review. Summit Packaging isn't an approved supplier for LDM-001 yet; clicking Create adds it. Enter its price in the form."), end()],
  ], { question: 'Order 200 of LDM-001 from Summit Packaging', uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assertProtocol(events)
  const form = ofType(events, 'ui').find((event) => event.component === 'pr_form')
  assert.ok(form, JSON.stringify(audit.uiTools))
  assert.deepEqual(form.props.lines[0].supplier, { id: 'SUP-002', name: 'Summit Packaging', source: 'user_named', link: 'new' })
  assert.deepEqual([form.props.lines[0].suggestedQuantity.value, form.props.canLinkSuppliers], [200, true])
  assert.ok(form.refs.some((ref) => ref.type === 'supplier' && ref.id === 'SUP-002'))
  // Saying what Create will do is no claim, and nothing is written while answering.
  assert.equal(ofType(events, 'replace').length, 0)
  assert.match(body.conclusion.summary, /clicking Create adds it/)
  assert.ok(scenario.calls.prisma.every(([, method]) => !/^(create|update|upsert|delete)/.test(method)))
  assert.match(ASSISTANT_V2_SYSTEM, /when the user clicks Create the form adds it as an approved supplier of the item, then creates the request/)
  assert.match(ASSISTANT_V2_SYSTEM, /a colleague with master data access can add the supplier/)
})

test('answering writes no business record: every read goes through the read-only stand-ins', async () => {
  const { scenario, audit } = await ask([
    [...call('tu_lines', 'suggest_purchase_lines', {}), ...call('tu_prs', 'list_purchase_requests', { status: 'all' }), ...call('tu_po', 'list_purchase_orders', {}), end()],
    [...say('Here are the lines I suggest.'), end()],
  ], { question: 'What should I reorder?' })
  assert.ok(audit.tools.every((row) => row.status === 'ok'), JSON.stringify(audit.tools))
  const writes = /^(create|update|upsert|delete|\$execute|\$transaction)/
  assert.ok(scenario.calls.prisma.every(([, method]) => !writes.test(method)))
  assert.ok(scenario.calls.repositories.every(([name]) => /\.(list|snapshot)/.test(name)), JSON.stringify(scenario.calls.repositories))
})

test('pasted rows reach the model whole, and the setup card is built from them in the loop for a role that may add records', async () => {
  const rows = Array.from({ length: 40 }, (_, index) => `PART-${100 + index} Bracket ${index + 1}, pcs, reorder point ${10 + index}`)
  const question = `Add these items:\n${rows.join('\n')}`
  assert.ok(question.length > 1200 && question.length <= ASSISTANT_V2_LIMITS.question)
  assert.equal(ASSISTANT_V2_LIMITS.question, 8000)
  const items = [0, 1, 2].map((index) => ({ sku: `PART-${100 + index}`, name: `Bracket ${index + 1}`, unit: 'pcs', reorderPoint: 10 + index }))
  const { events, client, audit } = await ask([
    [...say('I\'ve put your first items in a card for you to check and create.'), ...call('tu_card', 'suggest_setup_records', { items }), end()],
    [...say('Create them when they look right.'), end()],
  ], { question, uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assertProtocol(events)
  assert.equal(client.requests[0].messages[1].content[0].text, question)
  const [card] = ofType(events, 'ui')
  assert.equal(card.component, 'setup_form')
  assert.deepEqual(card.props.items.map((row) => [row.sku.value, row.reorderPoint.value, row.problems.length]), [['PART-100', 10, 0], ['PART-101', 11, 0], ['PART-102', 12, 0]])
  assert.equal(card.props.formId.split(':')[0], 'thr_test')
  assert.equal(ofType(events, 'replace').length, 0)
  assert.deepEqual(audit.uiTools, [{ tool: 'suggest_setup_records', status: 'ok', component: 'setup_form' }])
  const offered = (request) => request.tools.map((entry) => entry.name)
  for (const name of ['setup_status', 'show_setup_steps', 'suggest_setup_records']) assert.ok(offered(client.requests[0]).includes(name), name)
  // A value the user did not write goes back to the model to correct.
  const made = await ask([
    [...call('tu_card', 'suggest_setup_records', { items: [{ sku: 'PART-999', name: 'Bracket', unit: 'pcs' }] }), end()],
    [...say('Which items should I add?'), end()],
  ], { question, uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assert.equal(JSON.parse(lastToolResults(made.client.requests[1])[0].content).error, 'not_typed')
  // A role that may add neither suppliers nor items is not offered the card.
  const viewer = await ask([[...say('Someone with master data access can add them.'), end()]], { roleKey: 'read-only-viewer', question, uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assert.ok(!offered(viewer.client.requests[0]).includes('suggest_setup_records'))
  assert.ok(offered(viewer.client.requests[0]).includes('setup_status'))
})

test('saying a supplier or item was created is replaced; putting rows in a card for the user is no claim', async () => {
  for (const claim of ['I added your 3 suppliers.', 'I have created the items BOLT-M8 and NUT-M8 for you.', 'We\'ve set up your suppliers.', '我已为你添加了供应商。', '我已创建物料 BOLT-M8。']) {
    const { events } = await ask([[...say(claim), end()]], { question: 'Add supplier Northwind Metals and item BOLT-M8 and NUT-M8' })
    assert.deepEqual(ofType(events, 'replace').map((event) => event.code), ['unbacked_action_claim'], claim)
  }
  for (const card of ['I\'ve added your suppliers to a card for you to check.', 'I\'ve put your 3 suppliers in a card for you to check and create.', '我已把你的供应商放进卡片，请核对后创建。', '我已为你添加了供应商到卡片中，请核对。']) {
    const { events, body } = await ask([[...say(card), end()]], { question: 'Add supplier Northwind Metals' })
    assert.equal(ofType(events, 'replace').length, 0, card)
    assert.equal(body.conclusion.summary, card)
  }
})

test('saying a reorder point was set is replaced; pointing to the card or to what the user did is no claim', async () => {
  for (const claim of ['I\'ve set the reorder point of LDM-001 to 310 pcs.', 'I updated the reorder points.', '我已把 LDM-001 的再订货点改为 310。', '已为你将 LDM-001 的再订货点调整为 310。']) {
    const { events } = await ask([[...say(claim), end()]], { question: 'Set the reorder point of LDM-001 to 310' })
    assert.deepEqual(ofType(events, 'replace').map((event) => event.code), ['unbacked_action_claim'], claim)
  }
  for (const fine of ['你已将 LDM-001 的再订货点设为 310。', '您刚刚把 LDM-001 的再订货点改为 310。', 'I\'ve set the reorder point to 310 in the card below; save it if it looks right.', 'You can change the reorder point of LDM-001 to 310 in the card below.', '可以在下面的卡片里把 LDM-001 的再订货点改为 310。']) {
    const { events } = await ask([[...say(fine), end()]], { question: 'Set the reorder point of LDM-001 to 310' })
    assert.equal(ofType(events, 'replace').length, 0, fine)
  }
})

// 2026-12-23: a sales order's card was dropped, its line id (LOCAL-DEMO-SOL-001)
// being shaped like a record number no result held.
test('an order change card is shown whatever ids its order and lines have, and the answer says whether it needs approval', async () => {
  const props = {
    cardId: 'thr_test:msg_1:p2', ref: { type: 'purchase_order', id: 'PO-404', label: 'PO-404' }, party: 'Acme', currency: 'USD', promisedDate: null, approval: true, reason: null,
    lines: [{ lineId: 'PO-404-LINE-001', itemId: null, sku: 'LDM-001', name: 'Load Cell', unit: 'pcs', quantity: { from: 40, to: 50 }, unitPrice: null }],
  }
  const card = { name: 'suggest_order_change', kind: 'ui', description: 'Shows a change to an order.', inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false }, build: () => ({ component: 'order_change', props, refs: [props.ref] }) }
  const { events, client } = await ask([[...say('Check the change in the card below.'), ...call('tu_change', 'suggest_order_change', {}), end()], [end()]], { question: 'Make that 50', uiTools: [card] })
  assertProtocol(events)
  assert.deepEqual(ofType(events, 'ui').map((event) => event.props), [props])
  assert.deepEqual(JSON.parse(lastToolResults(client.requests[1])[0].content), { shown: 'order_change', partId: 'p2', needsApproval: true })
})

test('saying an order was changed is replaced; pointing to the card or to what the user did is no claim', async () => {
  for (const claim of ['I\'ve updated PO-001 to 50 pcs.', 'I changed the order.', 'I have just revised the sales order.', '我已把订单 PO-001 的数量改为 50。', '已为你修改订单 PO-001。']) {
    const { events } = await ask([[...say(claim), end()]], { question: 'Change PO-001 to 50 pcs' })
    assert.deepEqual(ofType(events, 'replace').map((event) => event.code), ['unbacked_action_claim'], claim)
  }
  for (const fine of ['You changed PO-001: 40 to 50 pcs.', '你已把订单 PO-001 的数量改为 50。', 'I\'ve put the change to PO-001 in the card below; check it and save.', 'I\'ve updated the order in the card below.', '可以在下面的卡片里修改订单 PO-001。', 'The supplier changed the order date.']) {
    const { events } = await ask([[...say(fine), end()]], { question: 'Change PO-001 to 50 pcs' })
    assert.equal(ofType(events, 'replace').length, 0, fine)
  }
})

test('the system prompt sets the setup rules apart, after the purchase request rule', () => {
  const setup = ASSISTANT_V2_SYSTEM.indexOf('Setting up the workspace:')
  assert.ok(setup > ASSISTANT_V2_SYSTEM.indexOf('call suggest_purchase_lines, then suggest_purchase_request'))
  assert.ok(setup < ASSISTANT_V2_SYSTEM.indexOf('The answer:'))
  for (const rule of [/call setup_status, then show_setup_steps/, /FlowChain has an import: never say you cannot tell whether it has one/, /call suggest_setup_records with them\. Pass only values the user wrote/, /Never say a supplier or item was created, added or saved/, /up to 8,000 characters/]) assert.match(ASSISTANT_V2_SYSTEM, rule)
})

// A live run on 2026-11-05: prose dates, amounts and quantities did not match
// the cards, Chinese answers had ASCII punctuation and English narration, and
// the answer sentence came after the table.
test('the text is written as the app shows it: workspace dates and amounts, full-width punctuation in Chinese', async () => {
  const zhAsk = { question: '哪些采购订单逾期了？', body: { answerLanguage: 'zh-CN' } }
  const { events, body } = await ask([OVERDUE, [...say('PO-001 的承诺日期是 2026-10-30(已逾期),差异 200 ', 'USD,还剩 1200 pcs 未收!'), end()]], zhAsk)
  assertProtocol(events)
  const shown = ofType(events, 'text_delta').map((event) => event.text).join('')
  assert.equal(shown, 'PO-001 的承诺日期是 Oct 30, 2026（已逾期），差异 $200，还剩 1,200 件未收！')
  assert.equal(body.conclusion.summary, shown)
  // No piece leaves a figure parted from its currency.
  assert.ok(ofType(events, 'text_delta').every((event) => !/\d\s$/.test(event.text)), JSON.stringify(ofType(events, 'text_delta')))
  // English keeps its punctuation; its dates and amounts are rewritten too.
  const en = await ask([OVERDUE, [...say('PO-001 was due 2026-10-30 (Amount: 5,000 USD).'), end()]])
  assert.equal(ofType(en.events, 'text_delta').map((event) => event.text).join(''), 'PO-001 was due Oct 30, 2026 (Amount: $5,000).')
  // The follow-up questions read the same way.
  const chips = await ask([OVERDUE, [...say('PO-001 已逾期。'), ...call('tu_chips', 'suggest_followups', { questions: ['PO-001 会影响哪些销售订单?'] }), end()]], { ...zhAsk, uiTools: [followups] })
  assert.deepEqual(ofType(chips.events, 'ui')[0].props.questions, ['PO-001 会影响哪些销售订单？'])
})

// 2026-11-08: English narration with a Chinese fragment in it opened a Chinese
// answer, because only text with no Chinese at all counted as English.
test('a Chinese answer leaves out English narration that quotes a Chinese word; Chinese with English names stays', async () => {
  const narration = 'The cake rack in the records is most likely the Regency Cakestand 3 Tier (SKU-123). I cannot see a SKU named 蛋糕架 itself, so I am working from that match. Let me pull its stock position and check the 60 figure.'
  const { events, body } = await ask([
    [...say(narration), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
    [...say('建议订 60 个 Regency Cakestand 3 Tier，因为 PO-001 已逾期 4 天。'), end()],
  ], { question: '为什么建议订 60 个蛋糕架？', body: { answerLanguage: 'zh-CN' } })
  const shown = ofType(events, 'text_delta').map((event) => event.text).join('')
  assert.doesNotMatch(shown, /Let me pull|working from that match/)
  assert.match(body.conclusion.summary, /建议订 60 个 Regency Cakestand 3 Tier/)
  // The same narration as its own paragraph above the answer, in one text.
  const joined = await ask([[...say(`${narration}\n\n`, '建议订 60 个，因为 PO-001 已逾期 4 天。'), end()]], { question: '为什么建议订 60 个蛋糕架？', body: { answerLanguage: 'zh-CN' } })
  assert.doesNotMatch(ofType(joined.events, 'text_delta').map((event) => event.text).join(''), /Let me pull/)
  assert.match(joined.body.conclusion.summary, /建议订 60 个/)
})

test('a Chinese answer leaves out English narration before a tool call', async () => {
  const { events, body } = await ask([
    [...say('The item is LDM-002 Temperature Sensor. I will fill in the form.'), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
    [...say('PO-001 已逾期 4 天。'), end()],
  ], { question: '哪些采购订单逾期了？', body: { answerLanguage: 'zh-CN' } })
  assertProtocol(events)
  assert.ok(ofType(events, 'text_delta').every((event) => /[㐀-鿿]/.test(event.text) || !/[A-Za-z]{3,} [A-Za-z]{3,}/.test(event.text)), JSON.stringify(ofType(events, 'text_delta')))
  assert.doesNotMatch(body.conclusion.summary, /fill in the form/)
  assert.deepEqual(body.parts.map((part) => part.type), ['text'])
  // English narration in an English answer still shows; text with Chinese in it too.
  // In English too, a short text before a lookup is narration and is left
  // out (2026-11-07: "I'll pull the reorder list first." opened answers on Haiku).
  const en = await ask([[...say('Let me check the orders.'), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()], [...say('PO-001 is late.'), end()]])
  assert.equal(ofType(en.events, 'text_delta').map((event) => event.text).join(''), 'PO-001 is late.')
  assert.equal(en.body.conclusion.summary, 'PO-001 is late.')
  // A short text before a display is the answer, and stays.
  const shown = await ask([OVERDUE, [...say('Two orders are overdue.'), ...call('tu_show', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), end()], [...say('Chase PO-001 first.'), end()]])
  assert.match(shown.body.conclusion.summary, /^Two orders are overdue./)
})

// 2026-11-07 on Haiku: a Chinese answer opened with its English reasoning.
test('a Chinese answer does not open with a paragraph of English prose; an English draft in quotes stays', async () => {
  const zh = { question: '如果预算减少 20%，补货计划怎么变？', body: { answerLanguage: 'zh-CN' } }
  const reasoning = await ask([[...say('The current baseline is the reorder list, but I do not know the user budget, so I will treat the list as the base.\n\n', '预算减少后，建议先保住逾期风险最高的物料。'), end()]], zh)
  const shown = ofType(reasoning.events, 'text_delta').map((event) => event.text).join('')
  assert.equal(shown, '预算减少后，建议先保住逾期风险最高的物料。')
  const draft = await ask([[...say('> Dear Acme team, please confirm the new delivery date for the remaining items on our order.\n\n', '以上是给 Acme 的英文草稿，请核对后自己发送。'), end()]], { ...zh, question: '帮我用英文写一封催货邮件' })
  assert.match(ofType(draft.events, 'text_delta').map((event) => event.text).join(''), /^> Dear Acme team/)
  // Nor a paragraph of English prose after its Chinese, at the end or between
  // (2026-11-07: a Chinese chase email ended "Before sending, check that…").
  const trailing = await ask([[...say('> Acme 您好：请确认剩余物料的交货日期。\n\n', '请核对后自己发送。\n\n', 'Before sending, check that the quantities still match what you expect, and add your name.'), end()]], { ...zh, question: '给 Acme 写一封催货邮件' })
  const trailingText = ofType(trailing.events, 'text_delta').map((event) => event.text).join('')
  assert.doesNotMatch(trailingText, /Before sending/)
  assert.match(trailingText, /请核对后自己发送。/)
  assert.doesNotMatch(trailing.body.conclusion.summary, /Before sending/)
  const between = await ask([[...say('第一段是中文。\n\n', 'This paragraph is English reasoning about what the user may want next time.\n\n', '第二段也是中文。'), end()]], zh)
  assert.equal(ofType(between.events, 'text_delta').map((event) => event.text).join('').replace(/\s+/g, ''), '第一段是中文。第二段也是中文。')
  // Asked for English, the English stays.
  const wanted = await ask([[...say('这是英文版：\n\n', 'Please confirm the new delivery date for the remaining items on our order.'), end()]], { ...zh, question: '用英文写吧' })
  assert.match(ofType(wanted.events, 'text_delta').map((event) => event.text).join(''), /Please confirm the new delivery date/)
})

// 2026-11-07 on Haiku: an answer ended empty after its only text was held.
test('held narration: the model is told it was not shown, and an answer that ends without text shows it after all', async () => {
  const { client, body, events } = await ask([
    [...say('PO-001 and PO-008 are overdue.'), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
    [end()],
  ])
  assert.match(client.requests[1].messages.at(-1).content.map((block) => block.text || '').join(' '), /not shown to the user/)
  assert.equal(body.conclusion.summary, 'PO-001 and PO-008 are overdue.')
  assert.equal(ofType(events, 'text_delta').map((event) => event.text).join(''), 'PO-001 and PO-008 are overdue.')
})

test('a date the user typed is not flagged as unmatched', async () => {
  const { events } = await ask([OVERDUE, [...say('PO-001 is late; you need it by 2026-11-20, and Nov 20 is 3 weeks away.'), end()]], { question: 'Which orders are late? We need them by Nov 20.' })
  const spans = ofType(events, 'flag').flatMap((flag) => flag.spans)
  assert.ok(!spans.some((span) => span.kind === 'date'), JSON.stringify(spans))
  // A date the user did not type still is.
  const other = await ask([OVERDUE, [...say('PO-001 arrives 2026-12-24.'), end()]], { question: 'When does PO-001 arrive?' })
  assert.ok(ofType(other.events, 'flag').flatMap((flag) => flag.spans).some((span) => span.kind === 'date'))
})

test('the model reads display strings and the words for codes; a chart of a table\'s rows is not drawn again', async () => {
  const { client, events, audit } = await ask([
    OVERDUE,
    [...say('Two orders are overdue.'), ...call('tu_table', 'show_table', { source: 'list_purchase_orders#1', columns: ['orderNumber', 'amount'] }), ...call('tu_chart', 'show_chart', { source: 'list_purchase_orders#1', kind: 'bar', x: 'orderNumber', series: ['amount'] }), end()],
    [...say('PO-001 is the older one.'), end()],
  ], { uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assertProtocol(events)
  const [read] = lastToolResults(client.requests[1]).map((block) => JSON.parse(block.content))
  const row = read.rows[0]
  assert.match(row.dueDateText, /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/)
  assert.match(row.amountText, /^\$[\d,]+\.\d{2}$/)
  assert.deepEqual(ofType(events, 'ui').map((event) => event.component), ['table'])
  assert.deepEqual(audit.uiTools.map((entry) => entry.status), ['ok', 'skipped'])
  assert.equal(audit.displayFailures, 0)
  assert.equal(JSON.parse(lastToolResults(client.requests[2]).find((block) => block.tool_use_id === 'tu_chart').content).shown, null)
})

test('an item the user names by its name is ticked on the form', async () => {
  const { events } = await ask([
    [...call('tu_lines', 'suggest_purchase_lines', { skus: ['LDM-002'] }), end()],
    [...say('I\'ve filled in a request form for you to review.'), ...call('tu_form', 'suggest_purchase_request', { source: 'tu_lines', from: 'user_named', lines: [{ sku: 'LDM-002', quantity: 50 }] }), end()],
    [...say('Check the line, then click Create draft request.'), end()],
  ], { question: 'I need 50 temperature sensors', uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  const form = ofType(events, 'ui').find((event) => event.component === 'pr_form')?.props
  assert.deepEqual(form.lines.map((row) => [row.item.sku, row.checked, row.suggestedQuantity.value]), [['LDM-002', true, 50]])
})

// 2026-11-07: a budget plan ended at "Six SKUs: 019, 272, …" above its form,
// because the chips came in the same round as the form.
test('chips called beside a request form do not end the answer: the words about the form come after it', async () => {
  const { client, body } = await ask([
    [...call('tu_lines', 'suggest_purchase_lines', { skus: ['LDM-002'] }), end()],
    [...say('Six lines.'), ...call('tu_form', 'suggest_purchase_request', { source: 'tu_lines', from: 'suggestions' }), ...call('tu_chips', 'suggest_followups', { questions: ['Show the reorder list'] }), end()],
    [...say('Tick the items you want, then click Create draft request.'), end()],
  ], { question: 'What should I order?', uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assert.equal(client.requests.length, 3)
  assert.match(body.conclusion.summary, /Tick the items you want, then click Create draft request\./)
  // Once text is on screen, the model is told to go on from it, not write it
  // again (2026-11-07: a plan written out three times); before any text, not.
  const shown = (request) => request.messages.at(-1).content.some((block) => block.type === 'text' && /already sees the text you wrote/.test(block.text))
  assert.deepEqual([shown(client.requests[1]), shown(client.requests[2])], [false, true])
})

// 2026-11-07 (public-data scene): the form's call failed for its source; the
// model fetched the lines and wrote "the form is open below" without calling it again.
test('a failed form call is named in each later round until the form is shown', async () => {
  const { client, body } = await ask([
    [...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), ...call('tu_form', 'suggest_purchase_request', { source: 'tu_po', from: 'suggestions' }), end()],
    [...call('tu_lines', 'suggest_purchase_lines', { skus: ['LDM-002'] }), end()],
    [...call('tu_form2', 'suggest_purchase_request', { source: 'tu_lines', from: 'suggestions' }), end()],
    [...say('Tick the items you want, then click Create draft request.'), end()],
  ], { question: 'What should I order?', uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  const notShown = (request) => request.messages.at(-1).content.some((block) => block.type === 'text' && /No suggest_purchase_request card is shown in this answer/.test(block.text))
  assert.deepEqual(client.requests.slice(1).map(notShown), [true, true, false])
  assert.match(body.conclusion.summary, /Tick the items you want/)
})

// 2026-11-07 (public-data scene): a confirmed order read its lines and said
// "I've filled in a request form" without calling the form.
test('lines read for an order with no form yet are named as not shown until the form is', async () => {
  const { client } = await ask([
    [...call('tu_lines', 'suggest_purchase_lines', { skus: ['LDM-002'] }), end()],
    [...call('tu_form', 'suggest_purchase_request', { source: 'tu_lines', from: 'user_named', lines: [{ sku: 'LDM-002', quantity: 60 }] }), end()],
    [...say('Check the line, then click Create draft request.'), end()],
  ], { question: 'Confirm: order 60 of LDM-002', uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  const notShown = (request) => request.messages.at(-1).content.some((block) => block.type === 'text' && /No purchase request form is shown in this answer yet/.test(block.text))
  assert.deepEqual(client.requests.slice(1).map(notShown), [true, false])
  // A role that cannot create requests is not told to open one.
  const viewer = await ask([
    [...call('tu_lines', 'suggest_purchase_lines', { skus: ['LDM-002'] }), end()],
    [...say('A buyer can create the request.'), end()],
  ], { roleKey: 'read-only-viewer', question: 'Confirm: order 60 of LDM-002', uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  assert.ok(!viewer.client.requests.slice(1).some(notShown))
})

// 2026-11-07 (Haiku): a budget answer ended with the chips' call written out
// as text, 「suggest_followups（{"questions":[…]}）」.
test('a tool call written out as text is never shown', async () => {
  const written = 'PO-001 is the most overdue order (4 days late).\n\nsuggest_followups({"questions":["Draft a follow-up to Acme","Show PO-001"]})'
  const { events, body, audit } = await ask([OVERDUE, [...say(written.slice(0, 60), written.slice(60)), end()]], { uiTools: [showRecords, followups] })
  const shown = events.filter((event) => event.type === 'text_delta').map((event) => event.text).join('')
  assert.equal(shown.trim(), 'PO-001 is the most overdue order (4 days late).')
  assert.doesNotMatch(body.conclusion.summary, /suggest_followups/)
  assert.ok(audit.replaces.includes('tool_call_text'))
  // A parenthesis in plain words is untouched.
  const plain = await ask([OVERDUE, [...say('PO-001 is the most overdue order (4 days late).'), end()]], { uiTools: [showRecords, followups] })
  assert.match(plain.body.conclusion.summary, /\(4 days late\)\./)
})

// 2026-11-07 (Haiku): after long English results a Chinese answer was written
// in English headings and bullets.
test('each round of results in a Chinese answer says to write in Chinese; an English answer is not told', async () => {
  const zhNote = (request) => request.messages.at(-1).content.some((block) => block.type === 'text' && /answerLanguage is zh-CN/.test(block.text))
  const zh = await ask([OVERDUE, [...say('PO-001 逾期最久。'), end()]], { question: '哪些采购订单逾期了？', body: { answerLanguage: 'zh-CN' } })
  assert.equal(zhNote(zh.client.requests[1]), true)
  const en = await ask([OVERDUE, [...say('PO-001 is the most overdue.'), end()]])
  assert.equal(zhNote(en.client.requests[1]), false)
  // Nor when the user asked for English.
  const wanted = await ask([OVERDUE, [...say('PO-001 is the most overdue.'), end()]], { question: '用英文回答：哪些采购订单逾期了？', body: { answerLanguage: 'zh-CN' } })
  assert.equal(zhNote(wanted.client.requests[1]), false)
})

// 2026-11-07: a short first sentence before a slow model's stall never showed,
// because short text waits as possible narration.
test('a short text is shown once the model pauses; narration right before a call is still held', async () => {
  const slow = await ask([[...say('Here is the start of it. '), { type: 'pause', ms: 400 }, ...say('And the rest.'), end()]], { limits: { narrationWaitMs: 100 } })
  const deltas = ofType(slow.events, 'text_delta').map((event) => event.text)
  assert.equal(deltas[0].trim(), 'Here is the start of it.')
  assert.match(slow.body.conclusion.summary, /Here is the start of it\. And the rest\./)
  const quick = await ask([[...say('Checking the orders.'), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()], [...say('PO-001 is the most overdue.'), end()]], { limits: { narrationWaitMs: 100 } })
  assert.doesNotMatch(ofType(quick.events, 'text_delta').map((event) => event.text).join(''), /Checking the orders/)
})

// 2026-11-08 on DeepSeek: a SKU given a name the records never gave it.
test('a name the answer gives a SKU that the records do not is replaced with the record\'s name', async () => {
  const { events, body, audit } = await ask([[...say("LDM-001 'Turbo Widget Deluxe' style item needs a look."), end()]], { question: 'What needs a look?' })
  const replaced = ofType(events, 'replace').find((event) => event.code === 'item_name')
  assert.ok(replaced, JSON.stringify(ofType(events, 'replace')))
  assert.doesNotMatch(body.conclusion.summary, /Turbo Widget Deluxe/)
  assert.ok(audit.replaces.includes('item_name'))
})

// 2026-11-07: a reorder answer ended at its opening line and the chips.
test('chips in a round with no text do not end the answer on an earlier opening line', async () => {
  const { client, body } = await ask([
    [...say('Checking the orders.'), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
    [...call('tu_chips', 'suggest_followups', { questions: ['Show PO-001'] }), end()],
    [...say('PO-001 is the most overdue.'), end()],
  ])
  assert.equal(client.requests.length, 3)
  assert.match(body.conclusion.summary, /PO-001 is the most overdue\./)
})

// 2026-11-11 on Flash, the conversation cases.
test('a price "we paid" is no claim, and a decimal point never ends the sentence a claim takes out', async () => {
  const price = await ask([[...say('Here is how that comes out:\n\n- **What we sell it for:** about £2.75 a piece.\n- **What we paid:** £2.95 per pcs from Acme Components.\n\nSo it sells below cost.'), end()]], { question: 'What is our margin on LDM-001?' })
  assert.ok(!ofType(price.events, 'replace').some((event) => event.code === 'unbacked_action_claim'), JSON.stringify(ofType(price.events, 'replace')))
  assert.match(price.body.conclusion.summary, /What we paid:\*\* £2\.95 per pcs/)
  // A real claim still goes, as its whole sentence: "£2.95" stays one figure.
  const claim = await ask([[...say('LDM-001 costs £2.95 each. We paid the invoice of £2.95 yesterday. Nothing else is due.'), end()]], { question: 'Is anything due?' })
  const replaced = ofType(claim.events, 'replace').find((event) => event.code === 'unbacked_action_claim')
  assert.ok(replaced)
  assert.equal(replaced.text, 'LDM-001 costs £2.95 each. Nothing else is due.')
})

test('text pointing to a card no part shows gets one more round to show it', async () => {
  const { client, body, audit } = await ask([
    OVERDUE,
    [...say('PO-001 is waiting for approval. You can approve or reject it in the card with your own click.'), end()],
    [...call('tu_cards', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), end()],
    [end()],
  ])
  assert.ok(client.requests.length >= 3)
  assert.match(client.requests[2].messages.at(-1).content.map((block) => block.text || '').join(' '), /none is shown in this answer/)
  assert.ok(!client.requests.slice(3).some((request) => /none is shown in this answer/.test(JSON.stringify(request.messages.at(-1)))), 'once only')
  assert.deepEqual(body.parts.map((part) => part.type), ['text', 'ui'])
  assert.equal(audit.stopReason, 'end_turn')
  // Once only, and not without such words.
  const plain = await ask([OVERDUE, [...say('PO-001 is the most overdue.'), end()]])
  assert.equal(plain.client.requests.length, 2)
})

// 2026-11-11 on Flash, a £500 budget: "I've filled in a purchase request form
// for you to review, with both lines ticked … then click **Create draft
// request**." after optimize_order_plan, with no form called.
test('text saying it filled in a form, or naming a button in bold, gets one more round when no form is shown', async () => {
  for (const words of ["I've filled in a purchase request form for you to review, with both lines ticked.", 'Set the suppliers, then click **Create draft request**.', '我按 60 件给你填了一张采购申请单。']) {
    const { client } = await ask([OVERDUE, [...say(`PO-001 is the most overdue. ${words}`), end()], [end()]])
    assert.ok(client.requests.length >= 3, words)
    assert.match(client.requests[2].messages.at(-1).content.map((block) => block.text || '').join(' '), /none is shown in this answer/, words)
  }
})

// 2026-12-31 on Flash: "都拿出来让我锁" answered with the orders and "锁库由你在各自
// 的销售订单页面操作", with no card called.
test('text sending the user to a page for a step they asked for gets one more round to show the card', async () => {
  const uiTools = AI_ASSISTANT_V2_UI_TOOLS
  const last = (client) => client.requests.at(-1).messages.at(-1).content.map((block) => block.text || '').join(' ')
  for (const [question, words] of [
    ['还没锁库存的销售订单，都拿出来让我锁', '锁库由你在各自的销售订单页面操作。'],
    ['Let me approve PO-001', 'You can do that on its page.'],
    ['Let me approve PO-001', 'Open the purchase order page to go on.'],
  ]) {
    const { client } = await ask([OVERDUE, [...say(`PO-001 is the most overdue. ${words}`), end()], [end()]], { question, uiTools })
    assert.equal(client.requests.length, 3, words)
    assert.match(last(client), /sends the user to a page for a step/, words)
  }
  // Not for a question that asks for no step, or for text that names no page.
  for (const [question, words] of [['Which order is the most overdue?', 'See it on its page.'], ['Let me approve PO-001', 'It is waiting for a manager.']]) {
    const { client } = await ask([OVERDUE, [...say(`PO-001 is the most overdue. ${words}`), end()]], { question, uiTools })
    assert.equal(client.requests.length, 2, words)
  }
})

// 2026-12-31: an answer added a form's lines up itself.
test('a form\'s total is what its ticked lines come to, and there is none when a price or the currency is open', () => {
  const line = (value, unitPrice, currency = 'GBP', checked = true) => ({ checked, suggestedQuantity: { value }, estimatedUnitPrice: { value: unitPrice, currency } })
  assert.deepEqual(aiFormEstimate({ lines: [line(120, 0.55), line(3, 1.1)], suggested: [line(500, 9, 'GBP', false)] }), { estimatedTotal: 69.3, currency: 'GBP' })
  for (const lines of [[], [line(10, 1, 'GBP', false)], [line(10, null)], [line(10, 1), line(10, 1, 'USD')], [line(10, 1, null)]]) assert.equal(aiFormEstimate({ lines }), null)
})

// 2026-11-11: the text said 78 pcs while the form held 60. The model reads
// back each line as the form shows it.
test('a shown form tells the model each line\'s quantity, where it came from and whether it is ticked', async () => {
  const { client, events } = await ask([
    [...call('tu_lines', 'suggest_purchase_lines', { skus: ['LDM-001', 'LDM-002'] }), end()],
    [...call('tu_form', 'suggest_purchase_request', { source: 'tu_lines', from: 'user_named', lines: [{ sku: 'LDM-001', quantity: 30 }] }), end()],
    [...say('Here is the form.'), end()],
  ], { question: 'Order 30 of LDM-001', uiTools: AI_ASSISTANT_V2_UI_TOOLS })
  const form = ofType(events, 'ui').find((event) => event.component === 'pr_form').props
  const results = client.requests[2].messages.at(-1).content.filter((block) => block.type === 'tool_result')
  const shown = JSON.parse(results.map((block) => (typeof block.content === 'string' ? block.content : block.content.map((part) => part.text).join(''))).join(''))
  assert.deepEqual(shown.lines, [...form.lines, ...form.suggested].map((row) => ({ sku: row.item.sku, quantity: row.suggestedQuantity.value, source: row.suggestedQuantity.source, supplier: row.supplier?.name ?? null, ticked: row.checked })))
  assert.deepEqual(shown.lines[0], { sku: 'LDM-001', quantity: 30, source: 'user_named', supplier: form.lines[0].supplier.name, ticked: false })
  // No line is ticked, so there is no total to say.
  assert.equal(shown.tickedTotal, undefined)
  // Two lines may be said in the text; the lines of a long form are left to it.
  assert.equal(shown.say, undefined)
  assert.ok(shown.lines[0].supplier)
})

// 2026-11-11 on Flash: "Show me the supplier of the oldest one" read nothing
// again and named Acme Home Goods with no link.
test('a follow-up links the supplier and records it names from the conversation\'s earlier results', async () => {
  const thread = { messages: [], results: new Map() }
  await ask([OVERDUE, [...say('PO-001 and PO-008 are overdue.'), end()]], { thread })
  const { events } = await ask([[...say('The oldest is PO-001, from Acme Components.'), end()]], { thread, question: 'Show me the supplier of the oldest one' })
  const linked = ofType(events, 'flag').flatMap((event) => event.refs || [])
  assert.ok(linked.some((ref) => ref.type === 'supplier' && /Acme Components/.test(ref.label)), JSON.stringify(linked))
  assert.ok(linked.some((ref) => ref.type === 'purchase_order' && ref.label === 'PO-001'))
  assertProtocol(events)
})

// 2026-11-11 on Flash: "Assorted Colour Bird Ornament (UCI-ITEM-84879)".
test('an internal record id in the text is replaced with the number people see', async () => {
  const { events, body, audit } = await ask([
    [...call('tu_stock', 'stock_position', {}), end()],
    [...say('LDM-001 (ITEM-001) is below its reorder point; Acme Components (SUP-001) supplies it.'), end()],
  ], { question: 'What is low?' })
  const replaced = ofType(events, 'replace').find((event) => event.code === 'record_label')
  assert.ok(replaced, JSON.stringify(ofType(events, 'replace')))
  assert.match(body.conclusion.summary, /LDM-001 \(LDM-001\) is below/)
  assert.match(body.conclusion.summary, /\(SUP-001\)/, 'a supplier code beside its name stays')
  assert.ok(audit.replaces.includes('record_label'))
  assertProtocol(events)
})

// 2026-11-09 on Flash, the UCI question set: the answer, then a round of
// chips alone, then a call that said where the answer was or wrote it again.
const WRITTEN = 'PO-001 and PO-008 are overdue. PO-001 is the oldest, so chase it first with its supplier today, and check PO-008 after it, since both hold stock you need this week.'
test('chips alone after an answer written in an earlier round end it', async () => {
  const { client, body, audit } = await ask([
    OVERDUE,
    [...say(WRITTEN), ...call('tu_cards', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), end()],
    [...call('tu_chips', 'suggest_followups', { questions: ['Which supplier is it?'] }), end()],
    [...say('Your answer is above.'), end()],
  ], { uiTools: [showRecords, followups] })
  assert.equal(client.requests.length, 3)
  assert.equal(audit.stopReason, 'end_turn')
  assert.doesNotMatch(body.conclusion.summary, /Your answer is above/)
  assert.deepEqual(body.parts.map((part) => part.type), ['text', 'ui', 'ui'])
})

test('a part that says the shown answer again is left out; one that says something new is shown', async () => {
  const again = 'To sum up: PO-001 and PO-008 are overdue. PO-001 is the oldest, so chase it first with its supplier today, then check PO-008, since both hold stock you need this week.'
  const repeated = await ask([OVERDUE, [...say(WRITTEN), ...call('tu_cards', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), end()], [...say(again), end()]])
  const sent = (outcome) => ofType(outcome.events, 'text_delta').map((event) => event.text).join('')
  assert.doesNotMatch(sent(repeated), /To sum up/)
  assert.doesNotMatch(repeated.body.conclusion.summary, /To sum up/)
  assert.ok(repeated.audit.replaces.includes('repeated_text'))
  assertProtocol(repeated.events)
  // Streamed in pieces, it waits while it repeats and is never sent.
  const pieces = again.match(/.{1,20}/g)
  const streamed = await ask([OVERDUE, [...say(WRITTEN), ...call('tu_cards', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), end()], [...say(...pieces), end()]])
  assert.doesNotMatch(sent(streamed), /To sum up/)
  // New words after the cards are shown, and stream once they differ.
  const next = 'The cards show each order\'s supplier. If PO-001 slips another week, the stock it brings runs short before the next delivery, so ask for a firm date in the same call and note it on the order.'
  const added = await ask([OVERDUE, [...say(WRITTEN), ...call('tu_cards', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), end()], [...say(...next.match(/.{1,20}/g)), end()]])
  assert.match(sent(added), /firm date/)
  assert.match(added.body.conclusion.summary, /firm date/)
  // A short closing line is no repeat, and text after an opening line is not held.
  const closing = await ask([OVERDUE, [...say(WRITTEN), ...call('tu_cards', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), end()], [...say('Chase PO-001 first.'), end()]])
  assert.match(sent(closing), /Chase PO-001 first\./)
  const opening = await ask([[...say('Two orders are overdue.'), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()], [...say(again), end()]])
  assert.match(opening.body.conclusion.summary, /To sum up/)
})

// 2026-11-09 on Flash through OpenCode: "I'll look at what's flagged for
// today." opened about 1 in 3 answers, a longer pause not helping: a blank
// line after it, or a pause before the call, let it out.
test('a short text already shown is taken back when a call that reads follows', async () => {
  for (const [label, opening] of [
    ['a blank line', [...say("I'll look at what's flagged for today.\n\n")]],
    ['the pause', [...say("I'll look at what's flagged for today. "), { type: 'pause', ms: 300 }]],
  ]) {
    const { events, body, client, audit } = await ask([
      [...opening, ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
      [...say('PO-001 is the most overdue.'), end()],
    ], { limits: { narrationWaitMs: 100 } })
    assert.ok(ofType(events, 'text_delta').some((event) => /flagged for today/.test(event.text)), `${label}: shown first`)
    const replaced = ofType(events, 'replace').find((event) => event.code === 'narration')
    assert.ok(replaced, `${label}: ${JSON.stringify(ofType(events, 'replace'))}`)
    assert.equal(replaced.text, '')
    assert.doesNotMatch(body.conclusion.summary, /flagged for today/)
    assert.match(body.conclusion.summary, /PO-001 is the most overdue\./)
    assert.match(client.requests[1].messages.at(-1).content.map((block) => block.text || '').join(' '), /not shown to the user/)
    assert.ok(audit.replaces.includes('narration'))
    assertProtocol(events)
  }
  // Before a display tool it stays: the line above the cards. So does text of
  // two paragraphs, or two sentences' length, before a read.
  const shown = await ask([
    OVERDUE,
    [...say('PO-001 is the most overdue.\n\n'), ...call('tu_cards', 'show_records', { source: 'tu_po', refs: ['PO-001'] }), end()],
    [end()],
  ], { limits: { narrationWaitMs: 100 } })
  assert.ok(!ofType(shown.events, 'replace').some((event) => event.code === 'narration'))
  assert.match(shown.body.conclusion.summary, /PO-001 is the most overdue\./)
  // Up to twice as long, it is narration when it says it is about to look
  // (2026-11-10 on Flash, 165 characters before three more reads).
  const looking = 'The three overdue purchase orders matter most, and two of them are for the same item — but I need to see whether the open sales orders actually depend on that stock.'
  const longer = await ask([
    [...say(looking), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
    [...say('PO-001 is the most overdue.'), end()],
  ], { limits: { narrationWaitMs: 100 } })
  assert.ok(ofType(longer.events, 'replace').some((event) => event.code === 'narration' && event.text === ''))
  assert.doesNotMatch(longer.body.conclusion.summary, /I need to see/)
  const statement = 'The three overdue purchase orders matter most, and two of them are for the same item, 85123A, which is already below its safety stock with 48 pcs available today.'
  const kept = await ask([
    [...say(statement), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
    [...say('PO-001 is the most overdue.'), end()],
  ], { limits: { narrationWaitMs: 100 } })
  assert.ok(!ofType(kept.events, 'replace').some((event) => event.code === 'narration'))
  // An answer written before reading that ends by saying it will look
  // something up goes whole (2026-11-11 on Flash: 264, then 168 after reading).
  const early = await ask([
    [...say('**Only the remaining line would bring PO-001\'s item to 264 pcs available.**\n\nLet me confirm which order that is and what it still owes you.'), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
    [...say('PO-001 is the most overdue.'), end()],
  ], { limits: { narrationWaitMs: 100 } })
  assert.ok(ofType(early.events, 'replace').some((event) => event.code === 'narration' && event.text === ''))
  assert.doesNotMatch(early.body.conclusion.summary, /264/)
  const paragraphs = await ask([
    [...say('Two orders are overdue.\n\nPO-001 is the older one.\n\n'), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
    [...say('PO-001 is the most overdue.'), end()],
  ], { limits: { narrationWaitMs: 100 } })
  assert.ok(!ofType(paragraphs.events, 'replace').some((event) => event.code === 'narration'))
  // An answer that ends with no other text puts the line back.
  const alone = await ask([
    [...say('PO-001 and PO-008 are overdue.\n\n'), ...call('tu_po', 'list_purchase_orders', { status: 'overdue' }), end()],
    [end()],
  ], { limits: { narrationWaitMs: 100 } })
  const replaces = ofType(alone.events, 'replace').filter((event) => event.code === 'narration')
  assert.deepEqual(replaces.map((event) => event.text.trim()), ['', 'PO-001 and PO-008 are overdue.'])
  assert.equal(alone.body.conclusion.summary, 'PO-001 and PO-008 are overdue.')
})

test('the system prompt asks for the answer first, display strings, whole record numbers and the app\'s terms', () => {
  for (const rule of [
    /write its one-sentence answer as text before any show_\* or suggest_purchase_request call/,
    /copy that string as it is, in any answer language/,
    /never write a code such as po_overdue/,
    /whole \(PO-202611-0014, never PO-0014 or 0014\)/,
    /Do not add codes the user did not ask for/,
    /Do not narrate what you are about to look up/,
    /with offer_choices the buttons ask it, so do not ask it again in the text/,
    /Headings and labels in sentence case/,
    /采购订单、采购申请、收货单、物料、询价单、采购发票、销售发票/,
    /full-width punctuation/,
    /with nothing ticked, "tick the items you want, then click Create draft request"/,
  ]) assert.match(ASSISTANT_V2_SYSTEM, rule)
  assert.doesNotMatch(ASSISTANT_V2_SYSTEM, /Copy figures as the tools give them/)
})

// The showcase data is gone (owner, 2026-11-07: public data only), so no
// example the model reads names its items or orders.
test('no example the model reads names a showcase item or order', () => {
  const visible = [
    ASSISTANT_V2_SYSTEM,
    JSON.stringify(AI_ASSISTANT_V2_UI_TOOLS.map((tool) => ({ name: tool.name, description: tool.description, input: tool.inputSchema }))),
    JSON.stringify([...AI_READ_TOOLS, ...AI_ASSISTANT_V2_TOOLS].map((tool) => ({ name: tool.name, description: tool.description, input: tool.schema }))),
  ]
  // Nor the showcase items' or suppliers' names (Flow Controller, Temperature Sensor).
  for (const text of visible) assert.doesNotMatch(text, /LDM|LOCAL-DEMO|PO-020\b|Flow Controller|Temperature Sensor|Northstar|Summit Packaging/)
})

// A live re-check on 2026-11-05: "What approvals are pending?" lost both
// tables (the model named amountText and statusLabel) and its 4 was marked.
test('a count that adds up the lists\' totals is checked, and a table named by display strings shows', async () => {
  const { events } = await ask([
    [...call('tu_pos', 'list_purchase_orders', { status: 'overdue' }), ...call('tu_prs', 'list_purchase_requests', { status: 'all' }), end()],
    [...say('You have 4 items to look at.'), ...call('tu_table', 'show_table', { source: 'list_purchase_orders#1', columns: ['orderNumber', 'statusLabel', 'amountText'] }), end()],
    [...say('Start with the oldest.'), end()],
  ], { uiTools: AI_ASSISTANT_V2_UI_TOOLS, question: 'What needs a look?' })
  assertProtocol(events)
  assert.deepEqual(ofType(events, 'ui').map((event) => event.component), ['table'])
  const spans = ofType(events, 'flag').flatMap((flag) => flag.spans)
  const totals = ofType(events, 'tool').filter((event) => event.rows !== undefined).map((event) => event.rows)
  assert.equal(totals.reduce((sum, value) => sum + value, 0), 4, JSON.stringify(totals))
  assert.ok(!spans.some((span) => span.text === '4'), JSON.stringify(spans))
})

test('the system prompt asks for judgement on broad questions, limits only when asked to act, and drafts as quotes', () => {
  for (const rule of [
    /lead with the one to three things that matter most, each with why/,
    /Say what you cannot do only then, when the user asks for such a step/,
    /as "> " quoted lines, in the language the user asked in/,
    /weighs its terms \(item_suppliers: lead time, minimum order, reference price\)/,
  ]) assert.match(ASSISTANT_V2_SYSTEM, rule)
})

test('a note of the user\'s step in a record card backs "you approved PR-001"; without it, or for another step, the words are replaced', async () => {
  const approved = { action: { type: 'purchase_request', action: 'approve', id: 'PR-001', number: 'PR-001', status: 'approved', created: [] } }
  const ordered = { action: { type: 'purchase_request', action: 'create_po', id: 'PR-001', number: 'PR-001', status: 'converted', created: [{ type: 'purchase_order', number: 'PO-AB12CD34', status: 'approved' }] } }
  const replaced = async (answer, formNotes = [], question = 'Did PR-001 go through?') => ofType((await ask([[...say(answer), end()]], { question, formNotes })).events, 'replace').map((event) => event.code)
  for (const answer of ['You approved PR-001; status: approved.', 'PR-001 has been approved, so it can be ordered.', '你已批准 PR-001。']) {
    assert.deepEqual(await replaced(answer, [approved]), [], answer)
    assert.deepEqual(await replaced(answer), ['unbacked_action_claim'], answer)
  }
  // The assistant never approves; the note backs only its step.
  assert.deepEqual(await replaced('I approved PR-001.', [approved]), ['unbacked_action_claim'])
  assert.deepEqual(await replaced('我已批准 PR-001。', [approved]), ['unbacked_action_claim'])
  assert.deepEqual(await replaced('You rejected PR-001.', [approved]), ['unbacked_action_claim'])
  assert.deepEqual(await replaced('You submitted PR-002 for approval.', [approved]), ['unbacked_action_claim'])
  // An order the user's click created, named with its request (the check does not read PO-AB12CD34 as a number).
  assert.deepEqual(await replaced('PO-AB12CD34 has been created from PR-001.', [ordered], 'Is PR-001 ordered?'), [])
  assert.deepEqual(await replaced('PO-AB12CD34 has been created from PR-001.', [approved], 'Is PR-001 ordered?'), ['unbacked_action_claim'])
  // A question or a condition is no claim; a status the results give backs the words.
  assert.deepEqual(await replaced('Have you approved PR-001 yet? Once you approved it, a buyer can order it.'), [])
  const REQUESTS = [...call('tu_prs', 'list_purchase_requests', { status: 'all' }), end()]
  const { events } = await ask([REQUESTS, [...say('You submitted PR-001; it is waiting for approval.'), end()]], { question: 'Where is PR-001?' })
  assert.deepEqual(ofType(events, 'replace'), [])
})

test('the prompt offers the record card for the steps it takes, and keeps every other step in the app', () => {
  assert.match(ASSISTANT_V2_SYSTEM, /with a card from offer_record_actions: submit a draft purchase request for approval, approve or reject a submitted one, turn an approved one into a purchase order, approve a purchase order or mark it issued, submit, match or approve a supplier invoice and review its differences, submit, approve or issue a customer invoice, confirm, reserve \(预留, 锁库存\) or ship a sales order, open an RFQ, record its quotes, award it and order from it\./)
  assert.match(ASSISTANT_V2_SYSTEM, /When the user asks for one of these, or an answer leads to one as the next step \("PR-0231 is approved and ready to order"\), read the record with a data tool, then call offer_record_actions/)
  assert.match(ASSISTANT_V2_SYSTEM, /An RFQ's invitation is copied from its card for the user to send/)
  assert.match(ASSISTANT_V2_SYSTEM, /Paying, sending or emailing, cancelling, withdrawing, deleting and every other step: explain that the user does it themselves in the app/)
  assert.match(ASSISTANT_V2_SYSTEM, /Never say a step is done before such a note; a card you just showed is not done/)
  assert.doesNotMatch(ASSISTANT_V2_SYSTEM, /When the user asks you to approve, pay, send, issue, cancel or delete something/)
})

// 2026-11-12: answers sent users to the "cancel action" of an issued order,
// and to 催货 and 改期 buttons. The prompt lists the app's buttons, and a
// button the app does not have is marked like a figure no result holds.
test('the prompt lists the app\'s buttons, and a button the app does not have is flagged', async () => {
  assert.match(ASSISTANT_V2_SYSTEM, /Close PO \/ 关闭采购订单/)
  assert.match(ASSISTANT_V2_SYSTEM, /Copy follow-up \/ 复制催货信息/)
  const { events } = await ask([OVERDUE, [...say('PO-001 is overdue. Open it and click **Cancel order**, or click **Close PO**.'), end()]])
  assertProtocol(events)
  const [flag] = ofType(events, 'flag')
  assert.deepEqual(flag.spans, [{ text: 'Cancel order', kind: 'name', reason: 'not_an_app_button' }])
  const fine = await ask([OVERDUE, [...say('PO-001 is overdue. Open it and click **Close PO**.'), end()]])
  assert.deepEqual(ofType(fine.events, 'flag')[0].spans, [])
})

// Audit 2026-11-15 (L5-01): one SKU with a regex character made the
// grounding check throw, and every answer failed with a 503 after its model
// calls. A check that throws now leaves the part unflagged: the answer is
// sent, the audit counts the failure, and the part is not counted as checked.
test('a grounding check that throws leaves the answer unflagged, counted in the audit, instead of failing it', async () => {
  // An earlier result whose SKU throws when the check reads it.
  const broken = {}
  Object.defineProperty(broken, 'sku', { enumerable: false, get() { throw new Error('check failed') } })
  const thread = { messages: [], results: new Map([['tu_old', { tool: 'stock_position', output: { rows: [broken] } }]]) }
  const { events, audit } = await ask([[...say('PO-001 and PO-008 are overdue.'), end()]], { thread })
  assertProtocol(events)
  assert.equal(ofType(events, 'error').length, 0)
  assert.match(ofType(events, 'text_delta').map((event) => event.text).join(''), /PO-001 and PO-008 are overdue\./)
  assert.equal(ofType(events, 'answer').length, 1)
  assert.ok(audit.checkFailures >= 1)
  // The part's figures are not counted as checked; the same answer with a
  // check that runs counts its two order numbers.
  const checkedFigures = (answerEvents) => ofType(answerEvents, 'answer')[0].body?.basis?.figures
  assert.equal(checkedFigures(events), 0)
  const normal = await ask([[...say('PO-001 and PO-008 are overdue.'), end()]])
  assert.ok(checkedFigures(normal.events) > 0)
  assert.equal(normal.audit.checkFailures, 0)
})

// Design audit 2026-11-15 (L5-15): an answer read the whole business context
// for its facts, then again for the record search (and the reorder list, the
// order plan and Today's decisions). The loop now hands its read to the tools.
test('an answer reads the business context once, for its facts and its tools', async () => {
  const { scenario, events } = await ask([[...call('tu_find', 'search_records', { query: 'PO-001' }), end()], [...say('PO-001 is open.'), end()]], { question: 'Find PO-001' })
  assert.equal(ofType(events, 'tool').filter((event) => event.name === 'search_records' && event.state === 'done').length, 1)
  assert.equal(scenario.calls.repositories.filter(([name]) => name === 'procurementRuntime.snapshot').length, 1)
})

// 2026-11-20 question set: a buyer asking for last month's margin was told
// "the gross_profit report isn't offered to me", and the month it had asked
// about was flagged. The money sources the role cannot see are named in
// hiddenForRole, and a month the user wrote is theirs.
test('the money sources a role cannot see are named for the model, and a month the user wrote is not flagged', async () => {
  const question = 'What was our gross margin in October 2026?'
  const reply = "Your role can't see customer invoices and margins, so I can't give the margin for October 2026. Someone whose role can see customer invoices and margins can help."
  const buyer = await ask([[...say(reply), end()]], { roleKey: 'procurement-specialist', question })
  assertProtocol(buyer.events)
  const context = JSON.parse(buyer.client.requests[0].messages[0].content[0].text.replace(/^[^{]*/, ''))
  assert.deepEqual(context.hiddenForRole.sources.filter((source) => ['customer_invoices_and_margins', 'receivables', 'supplier_payables'].includes(source)), ['customer_invoices_and_margins', 'receivables', 'supplier_payables'])
  assert.deepEqual(ofType(buyer.events, 'flag').flatMap((event) => event.spans), [])
  // A role that may see them gets none of them; another month is still flagged.
  const admin = await ask([[...say('The margin for November 2026 is not in the results.'), end()]], { question })
  assert.doesNotMatch(admin.client.requests[0].messages[0].content[0].text, /customer_invoices_and_margins|receivables|supplier_payables/)
  assert.deepEqual(ofType(admin.events, 'flag').flatMap((event) => event.spans.map((span) => span.text)), ['November 2026'])
})
