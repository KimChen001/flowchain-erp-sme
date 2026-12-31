import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { PROGRESS_STEPS, STREAM_EVENT_TYPES, UI_COMPONENTS, parsePartProps, prFormRowSchema, safeParsePartProps, safeParseStreamEvent, safeParseStreamLine } from '../../shared/assistant-protocol.mjs'
import { sanitizeSuggestionTrail } from '../../shared/prefill-suggestions.mjs'

// The assistant v2 stream protocol and answer parts (docs/ai-assistant-v2-design.md
// §3.7, §4, §4.1). The parts are rendered as the browser would: esbuild bundles
// the client modules and react-dom/server renders them.

const CJK = /[㐀-鿿]/
const root = resolve(import.meta.dirname, '../..')

async function loadClient() {
  const directory = await mkdtemp(join(tmpdir(), 'flowchain-assistant-v2-parts-'))
  const entry = `
    import { createElement } from 'react'
    import { renderToStaticMarkup } from 'react-dom/server'
    import { AnswerParts } from './src/modules/ai-assistant/v2/parts/AnswerParts.tsx'
    import { StreamingText } from './src/modules/ai-assistant/v2/parts/StreamingText.tsx'
    import { RecordBatchPart, batchTotal } from './src/modules/ai-assistant/v2/parts/RecordBatchPart.tsx'
    export { withoutCardRepeats } from './src/modules/ai-assistant/v2/parts/AnswerParts.tsx'
    export { batchTotal }
    export const recordBatch = (props) => renderToStaticMarkup(createElement(RecordBatchPart, { onNavigate: navigate, ...props }))
    import { PurchaseRequestFormPart, addedFormRow, createFormRequest, draftRequestBody, initialFormLines, newSupplierLinkBody, newSupplierOption, supplierNamesLinked } from './src/modules/ai-assistant/v2/parts/PurchaseRequestFormPart.tsx'
    const navigate = () => {}
    export const text = (props) => renderToStaticMarkup(createElement(StreamingText, { onNavigate: navigate, ...props }))
    export const answer = (props) => renderToStaticMarkup(createElement(AnswerParts, { threadId: 'thr_7f2c', messageId: 'msg_19', onNavigate: navigate, onFollowUp: () => {}, onChoose: () => {}, ...props }))
    export const form = (props) => renderToStaticMarkup(createElement(PurchaseRequestFormPart, { partId: 'p2', threadId: 'thr_7f2c', messageId: 'msg_19', onNavigate: navigate, ...props }))
    import { SetupStepsPart } from './src/modules/ai-assistant/v2/parts/SetupStepsPart.tsx'
    import { SetupRecordsPart, createSetupRecords, initialSetupDrafts, itemBody, itemIssues, itemSupplierBody, setupCreatedRecords, supplierBody, supplierIssues } from './src/modules/ai-assistant/v2/parts/SetupRecordsPart.tsx'
    export const steps = (props) => renderToStaticMarkup(createElement(SetupStepsPart, { onNavigate: navigate, ...props }))
    export const setupCard = (props) => renderToStaticMarkup(createElement(SetupRecordsPart, { partId: 'p3', onNavigate: navigate, ...props }))
    export { addedFormRow, createFormRequest, draftRequestBody, initialFormLines, newSupplierLinkBody, newSupplierOption, supplierNamesLinked, createSetupRecords, initialSetupDrafts, itemBody, itemIssues, itemSupplierBody, setupCreatedRecords, supplierBody, supplierIssues }
    import { RecordActionsPart, cardActions, recordActionErrorText, recordNow, runRecordAction } from './src/modules/ai-assistant/v2/parts/RecordActionsPart.tsx'
    export const recordCard = (props) => renderToStaticMarkup(createElement(RecordActionsPart, { onNavigate: navigate, ...props }))
    export { cardActions, recordActionErrorText, recordNow, runRecordAction }
    import { ReorderPointsPart, saveReorderPoint } from './src/modules/ai-assistant/v2/parts/ReorderPointsPart.tsx'
    export const pointCard = (props) => renderToStaticMarkup(createElement(ReorderPointsPart, { onNavigate: navigate, ...props }))
    export { saveReorderPoint }
    import { OrderChangePart, orderChangeActionId, orderChangeStart, promisedLinesNow, savePromisedDate, tickedStill } from './src/modules/ai-assistant/v2/parts/OrderChangePart.tsx'
    export const changeCard = (props) => renderToStaticMarkup(createElement(OrderChangePart, { onNavigate: navigate, ...props }))
    export { orderChangeActionId, orderChangeStart, promisedLinesNow, savePromisedDate, tickedStill }
    import { StaticRouter } from 'react-router'
    import InvoiceActionsCard from './src/modules/ai-assistant/v2/parts/InvoiceActionsCard.tsx'
    import CustomerInvoiceActionsCard from './src/modules/ai-assistant/v2/parts/CustomerInvoiceActionsCard.tsx'
    export const customerInvoiceCard = (props) => renderToStaticMarkup(createElement(StaticRouter, { location: '/' }, createElement(CustomerInvoiceActionsCard, { onNavigate: navigate, ...props })))
    import RfqActionsCard from './src/modules/ai-assistant/v2/parts/RfqActionsCard.tsx'
    export { requestNote } from './src/modules/ai-assistant/v2/parts/RfqInvitationsPart.tsx'
    export { quoteDeliveryDay } from './src/modules/procurement/rfqFormat.ts'
    export const rfqCard = (props) => renderToStaticMarkup(createElement(StaticRouter, { location: '/' }, createElement(RfqActionsCard, { onNavigate: navigate, ...props })))
    import SalesOrderActionsCard from './src/modules/ai-assistant/v2/parts/SalesOrderActionsCard.tsx'
    export const salesOrderCard = (props) => renderToStaticMarkup(createElement(StaticRouter, { location: '/' }, createElement(SalesOrderActionsCard, { onNavigate: navigate, ...props })))
    export const invoiceCard = (props) => renderToStaticMarkup(createElement(StaticRouter, { location: '/' }, createElement(InvoiceActionsCard, { onNavigate: navigate, ...props })))
  `
  const result = await build({
    stdin: { contents: entry, resolveDir: root, loader: 'tsx', sourcefile: 'assistant-v2-parts-entry.tsx' },
    bundle: true, platform: 'node', format: 'cjs', write: false, jsx: 'automatic',
    define: { 'import.meta.env.DEV': 'false' }, logLevel: 'silent', loader: { '.css': 'empty', '.svg': 'empty', '.png': 'empty' },
  })
  const file = join(directory, 'parts.cjs')
  await writeFile(file, result.outputFiles[0].text)
  try {
    return (await import(pathToFileURL(file).href)).default
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const count = (markup, pattern) => (markup.match(pattern) || []).length

// Scenario S4 of the design, as its JSON example streams it.
const S4_LINES = [
  '{"v":2,"seq":0,"type":"start","threadId":"thr_7f2c","messageId":"msg_19","model":"claude-sonnet-5-5","language":"en-US"}',
  '{"v":2,"seq":1,"type":"tool","id":"toolu_01","name":"suggest_purchase_lines","state":"running"}',
  '{"v":2,"seq":2,"type":"progress","step":"reading","sources":["inventory"]}',
  '{"v":2,"seq":3,"type":"tool","id":"toolu_01","name":"suggest_purchase_lines","state":"done","rows":3}',
  '{"v":2,"seq":4,"type":"text_delta","partId":"p1","text":"Three items reach their reorder point before Friday. "}',
  '{"v":2,"seq":5,"type":"text_delta","partId":"p1","text":"Tick the ones you want and I will fill in a request."}',
  '{"v":2,"seq":6,"type":"ui","partId":"p2","component":"pr_form","schemaVersion":1,"props":{"formId":"msg_19:p2","source":"toolu_01","suggested":[{"item":{"id":"itm_42","sku":"SKU-1007","name":"Corrugated box 40x30","unit":"pcs"},"onHand":120,"safetyStock":200,"reorderPoint":300,"suggestedQuantity":{"value":600,"source":"reorder_gap_raised_to_moq"},"supplier":{"id":"sup_3","name":"Acme Packaging","source":"preferred"},"needByDate":{"value":"2026-11-20","source":"lead_time","leadTimeDays":14},"estimatedUnitPrice":{"value":0.42,"currency":"USD","source":"reference_price"},"covered":null,"checked":false}],"lines":[],"canCreate":true},"refs":[{"type":"item","id":"itm_42","label":"SKU-1007"}]}',
  '{"v":2,"seq":7,"type":"ui","partId":"p3","component":"followups","schemaVersion":1,"props":{"questions":["Which of these already have an open request?","Show the stock projection for SKU-1007"]},"refs":[]}',
  '{"v":2,"seq":8,"type":"flag","partId":"p1","spans":[]}',
  '{"v":2,"seq":9,"type":"answer","status":200,"body":{"answerSource":"assistant_v2","language":"en-US","conclusion":{"title":"Three items to reorder","summary":"Three items reach their reorder point before Friday. ..."},"parts":[{"id":"p1","type":"text"},{"id":"p2","type":"ui","component":"pr_form"},{"id":"p3","type":"ui","component":"followups"}],"keyEvidence":[{"type":"item","id":"itm_42","label":"SKU-1007"}],"aiModelAccess":{"status":"on"}}}',
]

const ref = (type, id, label = id) => ({ type, id, label })
const item = (id, sku, name) => ({ id, sku, name, unit: 'pcs' })
const row = (over = {}) => ({
  item: item('itm_42', 'SKU-1007', 'Corrugated box 40x30'),
  onHand: 120, safetyStock: 200, reorderPoint: 300,
  suggestedQuantity: { value: 600, source: 'reorder_gap_raised_to_moq' },
  supplier: { id: 'sup_3', name: 'Acme Packaging', source: 'preferred' },
  needByDate: { value: '2026-11-20', source: 'lead_time', leadTimeDays: 14, shortWeekOf: '2026-11-16' },
  orderByDate: '2026-11-06',
  estimatedUnitPrice: { value: 0.42, currency: 'USD', source: 'reference_price' },
  warehouse: { id: 'WH-1', label: 'Main warehouse' },
  covered: null,
  checked: false,
  ...over,
})
const formProps = (over = {}) => ({
  formId: 'msg_19:p2', source: 'toolu_01', canCreate: true, lines: [],
  suggested: [
    row(),
    row({ item: item('itm_43', 'SKU-1010', 'Packing tape 48mm'), covered: { ref: ref('purchase_request', 'PR-0228') } }),
    // A suggestion the server marked ticked is still shown unticked.
    row({ item: item('itm_44', 'SKU-1022', 'Stretch film'), checked: true }),
  ],
  ...over,
})

const tableProps = {
  title: 'Overdue purchase orders',
  columns: [{ code: 'order', kind: 'ref' }, { code: 'supplier', kind: 'text' }, { code: 'promised_date', kind: 'date' }, { code: 'days_overdue', kind: 'number' }, { code: 'remaining_quantity', kind: 'quantity' }, { code: 'amount', kind: 'money' }, { code: 'status', kind: 'status' }],
  rows: [
    { order: ref('purchase_order', 'PO-020'), supplier: 'Acme Packaging', promised_date: '2026-10-28', days_overdue: 5, remaining_quantity: 1234, amount: { amount: 1500, currency: 'USD' }, status: { code: 'overdue' } },
    { order: ref('purchase_order', 'PO-021'), supplier: 'Delta Metals', promised_date: '2026-10-30', days_overdue: 3, remaining_quantity: 40, amount: { amount: null, currency: 'USD' }, status: { code: 'issued' } },
  ],
  total: 12, more: true, listRoute: { moduleId: 'procurement:orders', query: { view: 'overdue' } },
}
const recordsProps = {
  emphasis: 'overdue',
  cards: [
    { ref: ref('purchase_order', 'PO-020'), title: 'Acme Packaging', status: { code: 'overdue' }, date: { kind: 'overdue', days: 3 }, figures: [{ code: 'remaining_quantity', value: 40, unit: 'quantity', unitLabel: 'pcs' }] },
    { ref: ref('purchase_request', 'PR-0231'), status: { code: 'pending_approval' }, date: { kind: 'waiting', days: 1 } },
  ],
}
const kpisProps = { tiles: [{ code: 'open_purchase_orders', value: 14, unit: 'count' }, { code: 'spend_this_month', value: null, unit: 'money', currency: 'USD', hidden: true }] }
const chartProps = { kind: 'line', title: 'Monthly spend', x: { code: 'month', values: ['2026-09', '2026-10'] }, series: [{ code: 'spend', values: [1200, 1800] }], unit: 'money', currency: 'USD', reportRoute: { moduleId: 'reports' } }
const choicesProps = { promptCode: 'pick_item', options: [ref('item', 'itm_42', 'SKU-1007'), ref('item', 'itm_43', 'SKU-1010')] }
const ui = (id, component, props, refs = []) => ({ id, type: 'ui', component, schemaVersion: 1, props, refs })
const everyPart = () => [
  { id: 'p1', type: 'text', text: 'PO-020 is **3 days late**; see the table.' },
  ui('p2', 'table', tableProps, [ref('purchase_order', 'PO-020'), ref('purchase_order', 'PO-021')]),
  ui('p3', 'records', recordsProps),
  ui('p4', 'kpis', kpisProps),
  ui('p5', 'chart', chartProps),
  ui('p6', 'choices', choicesProps),
  ui('p7', 'pr_form', formProps(), [ref('item', 'itm_42', 'SKU-1007')]),
  ui('p8', 'followups', { questions: ['Which supplier is most late?'] }),
]

test('the protocol accepts the design example and every event type, and lists the names', () => {
  for (const line of S4_LINES) {
    const result = safeParseStreamLine(line)
    assert.ok(result.success, `${line.slice(0, 60)}: ${result.success ? '' : JSON.stringify(result.error.issues)}`)
  }
  assert.deepEqual([...STREAM_EVENT_TYPES], ['start', 'progress', 'tool', 'text_delta', 'ui', 'flag', 'replace', 'notice', 'error', 'answer'])
  assert.deepEqual([...UI_COMPONENTS], ['table', 'records', 'chart', 'kpis', 'choices', 'pr_form', 'followups', 'citations', 'setup_steps', 'setup_form', 'record_actions', 'record_batch', 'decisions', 'reorder_points', 'rfq_invitations', 'order_change', 'invoice_actions', 'sales_order_actions', 'rfq_actions'])
  const envelope = { v: 2, seq: 3 }
  for (const event of [
    { ...envelope, type: 'flag', partId: 'p1', spans: [{ text: '600', kind: 'number', reason: 'not_in_tool_results' }] },
    // The records the text names, as the server found them in this answer's results.
    { ...envelope, type: 'flag', partId: 'p1', spans: [], refs: [{ type: 'purchase_order', id: 'PO-020', label: 'PO-020' }] },
    { ...envelope, type: 'replace', partId: 'p1', text: 'Nothing was approved.', code: 'unbacked_action_claim' },
    { ...envelope, type: 'notice', code: 'over_cap_during_answer' },
    { ...envelope, type: 'error', code: 'withheld', retryable: false },
    { ...envelope, type: 'answer', status: 409, body: { code: 'AI_OVER_CAP', error: 'x' } },
  ]) assert.ok(safeParseStreamEvent(event).success, event.type)
  for (const [component, props] of [['table', tableProps], ['records', recordsProps], ['kpis', kpisProps], ['chart', chartProps], ['choices', choicesProps], ['pr_form', formProps()], ['citations', { passages: [{ id: 'ps_1', title: 'Supplier manual', excerpt: 'Deliveries arrive on weekdays.' }] }]]) {
    assert.ok(safeParseStreamEvent({ ...envelope, type: 'ui', partId: 'p2', component, schemaVersion: 1, props, refs: [] }).success, component)
  }
  // The old progress and answer fields are kept, so the existing NDJSON parser reads a v2 stream.
  const progress = JSON.parse(S4_LINES[2])
  assert.deepEqual([progress.type, progress.step, progress.sources], ['progress', 'reading', ['inventory']])
  assert.deepEqual([...PROGRESS_STEPS], ['reading', 'writing', 'checking'])
  const final = parsePartProps('followups', JSON.parse(S4_LINES[7]).props)
  assert.equal(final.questions.length, 2)
})

test('the protocol rejects malformed events and props', () => {
  const start = JSON.parse(S4_LINES[0])
  const form = JSON.parse(S4_LINES[6])
  const malformed = [
    { ...start, v: 1 },
    { ...start, v: undefined },
    { ...start, seq: -1 },
    { ...start, language: 'fr-FR' },
    { v: 2, seq: 1, type: 'thinking' },
    { v: 2, seq: 1, type: 'text_delta', text: 'no part id' },
    { v: 2, seq: 1, type: 'progress', step: 'guessing' },
    { v: 2, seq: 1, type: 'notice', code: 'something_else' },
    { v: 2, seq: 1, type: 'replace', partId: 'p1', text: 'x', code: 'any_reason' },
    { v: 2, seq: 1, type: 'error', code: 'withheld' },
    { ...form, component: 'iframe' },
    { ...form, schemaVersion: 2 },
    { ...form, props: { ...form.props, formId: undefined } },
    { ...form, props: { ...form.props, suggested: [{ ...form.props.suggested[0], estimatedUnitPrice: { value: -1, currency: 'USD', source: 'reference_price' } }] } },
    // A price hidden for the role, or missing, carries no value; a reference price carries one.
    { ...form, props: { ...form.props, suggested: [{ ...form.props.suggested[0], estimatedUnitPrice: { value: 0.42, currency: 'USD', source: 'masked' } }] } },
    { ...form, props: { ...form.props, suggested: [{ ...form.props.suggested[0], estimatedUnitPrice: { value: 0.42, currency: 'USD', source: 'missing' } }] } },
    { ...form, props: { ...form.props, suggested: [{ ...form.props.suggested[0], estimatedUnitPrice: { value: null, currency: null, source: 'reference_price' } }] } },
    { ...form, refs: [{ type: 'item', id: 'itm_42' }] },
    { v: 2, seq: 1, type: 'flag', partId: 'p1', spans: [], refs: [{ type: 'purchase_order', id: 'PO-020' }] },
    { v: 2, seq: 1, type: 'flag', partId: 'p1', spans: [], refs: 'PO-020' },
  ]
  for (const event of malformed) assert.equal(safeParseStreamEvent(event).success, false, JSON.stringify(event).slice(0, 120))
  assert.equal(safeParseStreamLine('{"v":2,').success, false)
  // One currency per chart, one value per x value.
  assert.equal(safeParsePartProps('chart', { ...chartProps, currency: undefined }).success, false)
  assert.equal(safeParsePartProps('chart', { ...chartProps, unit: 'count' }).success, false)
  assert.equal(safeParsePartProps('chart', { ...chartProps, series: [{ code: 'spend', values: [1] }] }).success, false)
  assert.equal(safeParsePartProps('chart', { ...chartProps, series: [{ code: 'spend', currency: 'EUR', values: [1, 2] }] }).data?.series[0].currency, undefined, 'a series carries no currency of its own')
  assert.equal(safeParsePartProps('followups', { questions: ['x'.repeat(91)] }).success, false)
  assert.equal(safeParsePartProps('followups', { questions: ['a', 'b', 'c', 'd'] }).success, false)
  assert.equal(safeParsePartProps('kpis', { tiles: [kpisProps.tiles[0]] }).success, false)
  assert.equal(safeParsePartProps('kpis', { tiles: [kpisProps.tiles[0], { ...kpisProps.tiles[1], value: 1800 }] }).success, false, 'a hidden tile carries no value')
  assert.equal(safeParsePartProps('table', { ...tableProps, total: 1 }).success, false)
  assert.equal(safeParsePartProps('table', { ...tableProps, listRoute: { moduleId: 'https://example.com' } }).success, false)
  assert.equal(safeParsePartProps('records', { cards: [] }).success, false)
  assert.equal(safeParsePartProps('mystery', {}).success, false)
})

test('every part renders in English with no Chinese', async () => {
  const client = await loadClient()
  const markup = client.answer({ parts: everyPart(), language: 'en-US' })
  assert.doesNotMatch(markup, CJK)
  for (const testId of ['ai-v2-text', 'ai-v2-table', 'ai-v2-records', 'ai-v2-kpis', 'ai-v2-chart', 'ai-v2-choices', 'ai-v2-pr-form', 'ai-v2-followups']) assert.match(markup, new RegExp(`data-testid="${testId}"`), testId)
  // Labels by column code, figures through the workspace formatters, statuses in the palette.
  for (const text of ['Days overdue', 'Promised', 'Remaining', '1,234', '$1,500.00', 'Oct 28, 2026', 'Show all 12', '3 days overdue', 'Waiting 1 day', 'Pending approval', 'Not available for your role', 'View in Reports', 'Which item do you mean?', 'Tick a line to create a request']) assert.ok(markup.includes(text), text)
  assert.match(markup, /data-testid="ai-v2-status" data-tone="danger"[^>]*>Overdue</)
  assert.match(markup, /data-testid="ai-v2-status" data-tone="warning"[^>]*>Pending approval</)
  // A hidden amount is a dash, never $0.
  assert.doesNotMatch(markup, /\$0\.00/)
  // The chart loads on its own; until then it holds its place.
  assert.match(markup, /data-testid="ai-v2-chart"[^]*Loading chart…/)
  assert.match(markup, /data-testid="ai-follow-up-chip"[^>]*>Which supplier is most late\?</)
})

test('a Chinese answer gets Chinese labels on the English interface', async () => {
  const client = await loadClient()
  const markup = client.answer({ parts: everyPart(), language: 'zh-CN' })
  for (const label of ['逾期天数', '承诺交期', '供应商', '逾期 3 天', '已等待 1 天', '待审批', '你的角色无权查看', '在报表中心查看', '你指的是哪个物料？', '采购申请', '建议补货的物料', '全部加入', '仍要采购', '查看全部 12 条', '勾选物料后创建申请']) assert.ok(markup.includes(label), label)
  for (const label of ['Days overdue', 'Not available for your role', 'Show all', 'Order anyway', 'Add all suggested', 'Which item do you mean?']) assert.ok(!markup.includes(label), label)
  // Numbers and amounts keep the workspace locale.
  assert.ok(markup.includes('1,234') && markup.includes('$1,500.00'))
})

test('record codes become chips once, only for the refs given, and flags are underlined', async () => {
  const client = await loadClient()
  const markup = client.text({
    text: 'PO-020 holds SKU-1007. PO-020 is late, and PO-999 is not one of yours. About 600 pcs remain.',
    refs: [ref('purchase_order', 'PO-020'), ref('item', 'itm_42', 'SKU-1007'), ref('supplier', 'sup_3', 'Acme Packaging')],
    flags: [{ text: '600', kind: 'number', reason: 'not_in_tool_results' }],
  })
  assert.equal(count(markup, /data-testid="ai-record-chip"/g), 2)
  assert.equal(count(markup, /data-business-id="PO-020"/g), 1)
  assert.equal(count(markup, /data-business-id="itm_42"[^>]*>SKU-1007</g), 1)
  assert.doesNotMatch(markup, /data-business-id="PO-999"/)
  assert.match(markup, /PO-999 is not one of yours/)
  assert.match(markup, /<span data-testid="ai-flag" data-flag-kind="number" title="Not matched to your records" class="[^"]*decoration-dotted[^"]*"[^>]*>600<\/span>/)
  // A Chinese answer's flag says so in Chinese.
  assert.match(client.text({ text: '约 600 件', flags: [{ text: '600', kind: 'number', reason: 'x' }], language: 'zh-CN' }), /title="未与记录核对"/)
})

test('the text keeps lists, bold and code, and drops images and links to other sites', async () => {
  const client = await loadClient()
  const markup = client.text({ text: 'First **check** the `PO-020` line.\n\n![chart](https://evil.example/x.png)\n- Read [the guide](https://evil.example/guide)\n- Or visit https://evil.example/raw or <http://evil.example/a>\n\n1. one\n2. two' })
  assert.doesNotMatch(markup, /<img|href=|evil\.example|https?:/)
  assert.match(markup, /<p>First <strong class="font-semibold">check<\/strong> the <code[^>]*>PO-020<\/code> line\.<\/p>/)
  assert.match(markup, /<ul class="list-disc[^"]*"><li>Read the guide<\/li><li>Or visit or<\/li><\/ul>/)
  assert.match(markup, /<ol start="1" class="list-decimal[^"]*"><li>one<\/li><li>two<\/li><\/ol>/)
  // A bold marker still open while the text streams is not shown.
  assert.doesNotMatch(client.text({ text: 'Three items are **below' }), /\*\*/)
})

// A longer answer may split into parts under short headings (2026-11-04).
test('a heading line is a section title, not a plain line with its hashes', async () => {
  const client = await loadClient()
  const markup = client.text({ text: '## Order now\n- LDM-002: 1,735\n\n### 下一步\nCheck the form.' })
  assert.match(markup, /<p data-testid="ai-v2-text-heading" class="pt-1 font-semibold">Order now<\/p>/)
  assert.match(markup, /<p data-testid="ai-v2-text-heading" class="pt-1 font-semibold">下一步<\/p>/)
  assert.match(markup, /<li>LDM-002: 1,735<\/li>/)
  assert.doesNotMatch(markup, />#+ /)
})

// A typed table shows as a table, not a run of pipes (2026-11-04).
test('a pipe table in the text is a table with its first row as the header', async () => {
  const client = await loadClient()
  const markup = client.text({ text: 'The plan:\n\n| SKU | Order |\n|---|---:|\n| LDM-002 | **1,677** |\n| LDM-006 | 1,114 |\n\nCheck it.' })
  assert.match(markup, /<table data-testid="ai-v2-text-table"/)
  assert.match(markup, /<th[^>]*>SKU<\/th><th[^>]*>Order<\/th>/)
  assert.match(markup, /<td[^>]*>LDM-002<\/td><td[^>]*><strong class="font-semibold">1,677<\/strong><\/td>/)
  assert.doesNotMatch(markup, /\||---/)
  assert.match(markup, /<p>Check it\.<\/p>/)
})

test('the form ticks nothing for the user, and a covered row needs "Order anyway"', async () => {
  const client = await loadClient()
  const markup = client.form({ props: formProps() })
  assert.doesNotMatch(markup, CJK)
  assert.equal(count(markup, /data-testid="ai-v2-pr-row"/g), 3)
  assert.equal(count(markup, /data-checked="true"/g), 0)
  assert.doesNotMatch(markup, /checked=""/)
  for (const text of ['On hand 120', 'Safety stock 200', 'Suggested 600 pcs', 'Order by Nov 6, 2026', 'Add all suggested', 'Add an item']) assert.ok(markup.includes(text), text)
  const rows = markup.split('data-testid="ai-v2-pr-row"').slice(1)
  const covered = rows.find((value) => value.includes('data-covered="true"'))
  assert.match(covered, /<input type="checkbox" data-testid="ai-v2-pr-tick" disabled=""/)
  assert.match(covered, /Already requested: <button[^>]*data-business-id="PR-0228"[^>]*>PR-0228<\/button>/)
  assert.match(covered, /data-testid="ai-v2-pr-order-anyway"[^>]*>Order anyway</)
  for (const open of rows.filter((value) => value.includes('data-covered="false"'))) assert.doesNotMatch(open, /disabled=""[^>]*aria-label="Order/)
  // One primary button; with nothing ticked it is off and says what to do
  // first (2026-11-05). No Submit before the request exists.
  assert.equal(count(markup, /data-primary="true"/g), 1)
  assert.match(markup, /data-testid="ai-v2-pr-create" data-primary="true" disabled=""[^>]*>Tick a line to create a request</)
  // The quantity label keeps the unit in full-width parentheses in Chinese,
  // worded for the form's language (2026-11-05: "数量（pcs）"); the stored
  // code is what the request records.
  const ticked = (language, unit = 'pcs') => client.form({ props: formProps({ suggested: [], lines: [row({ item: { ...item('itm_42', 'SKU-1007', 'Corrugated box 40x30'), unit }, checked: true, suggestedQuantity: { value: 5, source: 'user_named' } })] }), language })
  assert.match(ticked('en-US'), />Quantity \(pcs\)</)
  assert.match(ticked('zh-CN'), />数量（件）</)
  assert.match(ticked('en-US', 'box'), />Quantity \(boxes\)</)
  assert.match(ticked('zh-CN', 'box'), />数量（箱）</)
  assert.match(ticked('zh-CN', 'drum'), />数量（桶）</)
  // A unit the labels do not list shows as stored.
  assert.match(ticked('zh-CN', 'tote'), />数量（tote）</)
  assert.match(client.form({ props: formProps(), language: 'zh-CN' }), /建议 600 件/)
  assert.doesNotMatch(markup, /Submit for approval|data-testid="ai-v2-pr-submit"/)
})

test('a form of many ticked lines shows one row each, and opens a line that keeps Create off', async () => {
  const client = await loadClient()
  const named = (n, over = {}) => row({ item: item(`itm_${n}`, `SKU-2${n}`, `Item ${n}`), checked: true, suggestedQuantity: { value: n, source: 'user_named' }, ...over })
  const many = client.form({ props: formProps({ suggested: [], lines: [named(11), named(12), named(13), named(14, { estimatedUnitPrice: { value: null, currency: null, source: 'missing' } })] }) })
  assert.equal(count(many, /data-testid="ai-v2-pr-brief"/g), 3)
  assert.equal(count(many, /data-testid="ai-v2-pr-line-fields"/g), 1)
  assert.equal(count(many, /data-field="quantity"/g), 4)
  assert.match(many, /aria-label="Quantity of SKU-211"[^>]*value="11"/)
  assert.match(many, /aria-label="Edit SKU-211"/)
  // One supplier and one date are said once, above the lines (2026-12-31:
  // ten lines repeated them); lines that differ each say their own.
  assert.match(many, /data-testid="ai-v2-pr-shared"[^>]*>Acme Packaging · needed by Nov 20, 2026</)
  assert.match(many, /data-testid="ai-v2-pr-brief"[^>]*><span>\$0\.42</)
  const mixed = client.form({ props: formProps({ suggested: [], lines: [named(11), named(12), named(13), named(14, { needByDate: { ...row({}).needByDate, value: '2026-12-02' } })] }) })
  assert.match(mixed, /data-testid="ai-v2-pr-shared"[^>]*>Acme Packaging</)
  assert.match(mixed, /<span>Nov 20, 2026 · \$0\.42</)
  assert.match(mixed, /<span>Dec 2, 2026 · \$0\.42</)
  // Three lines keep every field in view.
  const few = client.form({ props: formProps({ suggested: [], lines: [named(11), named(12), named(13)] }) })
  assert.equal(count(few, /data-testid="ai-v2-pr-brief"/g), 0)
  assert.equal(count(few, /data-testid="ai-v2-pr-line-fields"/g), 3)
})

test('a named item arrives ticked; a missing price, a masked price or an unclear supplier turn create off', async () => {
  const client = await loadClient()
  const named = (over) => formProps({ suggested: [], lines: [row({ checked: true, suggestedQuantity: { value: 5, source: 'user_named' }, ...over })] })
  const ready = client.form({ props: named({}) })
  assert.equal(count(ready, /data-checked="true"/g), 1)
  assert.match(ready, /data-testid="ai-v2-pr-create" data-primary="true"[^>]*>Create draft request \(1 line\)</)
  assert.doesNotMatch(ready, /data-testid="ai-v2-pr-create" data-primary="true" disabled=""/)
  for (const text of ['Preferred supplier', 'Lead time 14 days', 'Stock runs short in week of Nov 16, 2026', '$0.42', 'Reference price', 'Main warehouse', 'You asked for this']) assert.ok(ready.includes(text), text)

  const missing = client.form({ props: named({ estimatedUnitPrice: { value: null, currency: null, source: 'missing' } }) })
  assert.match(missing, /data-testid="ai-v2-pr-create" data-primary="true" disabled=""/)
  assert.match(missing, /No reference price/)
  assert.match(missing, /data-testid="ai-v2-pr-blocked"[^]*no price you can use/)
  assert.match(missing, /data-testid="ai-v2-pr-open-full-form"[^>]*>Open full form</)
  assert.equal(count(missing, /data-primary="true"/g), 1)

  const masked = client.form({ props: named({ estimatedUnitPrice: { value: null, currency: null, source: 'masked' } }) })
  assert.match(masked, /Price hidden for your role/)
  assert.match(masked, /data-testid="ai-v2-pr-create" data-primary="true" disabled=""/)

  const unclear = client.form({ props: named({ supplier: null, suppliers: [{ id: 'sup_3', name: 'Acme Packaging', preferred: true }, { id: 'sup_4', name: 'Delta Packaging', preferred: true }] }) })
  assert.match(unclear, /<option value="" selected="">Choose a supplier<\/option>/)
  assert.match(unclear, /Choose a supplier for each ticked line\./)
  assert.match(unclear, /data-testid="ai-v2-pr-create" data-primary="true" disabled=""/)
})

test('every field of a ticked line says where its value came from', async () => {
  const client = await loadClient()
  const named = (over) => formProps({ suggested: [], lines: [row({ checked: true, suggestedQuantity: { value: 5, source: 'user_named' }, ...over })] })
  const fieldsOf = (markup) => markup.split('data-testid="ai-v2-pr-field"').slice(1).map((block) => [block.match(/^ data-field="(\w+)"/)[1], block.split('data-testid="ai-v2-pr-search"')[0]])
  const chip = (markup, field) => fieldsOf(markup).find(([name]) => name === field)[1].match(/data-testid="ai-v2-pr-source"[^>]*>([^<]+)</)?.[1]
  const ready = client.form({ props: named({}) })
  const fields = fieldsOf(ready)
  assert.deepEqual(fields.map(([field]) => field), ['quantity', 'needBy', 'supplier', 'price', 'warehouse'])
  for (const [field, block] of fields) assert.equal(count(block, /data-testid="ai-v2-pr-source"/g), 1, field)
  assert.deepEqual(['quantity', 'supplier', 'needBy', 'price', 'warehouse'].map((field) => chip(ready, field)), ['You asked for this', 'Preferred supplier', 'Lead time 14 days', 'Reference price', 'Item default'])
  const other = client.form({ props: named({ supplier: { id: 'sup_3', name: 'Acme Packaging', source: 'only_approved' }, needByDate: { value: '2026-11-03', source: 'today', leadTimeDays: null } }) })
  assert.deepEqual([chip(other, 'supplier'), chip(other, 'needBy')], ['Only approved supplier', 'Today (no lead time recorded)'])
  const asked = client.form({ props: named({ supplier: { id: 'sup_3', name: 'Acme Packaging', source: 'user_named' }, needByDate: { value: '2026-11-30', source: 'user_named', leadTimeDays: 14 } }) })
  assert.deepEqual([chip(asked, 'supplier'), chip(asked, 'needBy')], ['You asked for this', 'You asked for this'])
  // Where a value came from is plain text; only a date past the short week is a coloured label.
  assert.doesNotMatch(ready.replace(/data-testid="ai-v2-pr-short-week"[^>]*>/g, ''), /rounded-full/)
  // The choices mark the preferred supplier once there is one to tell it from.
  assert.doesNotMatch(ready, /Acme Packaging \(preferred\)/)
  const two = client.form({ props: named({ suppliers: [{ id: 'sup_3', name: 'Acme Packaging', preferred: true }, { id: 'sup_4', name: 'Delta Packaging', preferred: false }] }) })
  assert.match(two, />Acme Packaging \(preferred\)<\/option>/)
  const chinese = client.form({ props: named({}), language: 'zh-CN' })
  for (const text of ['首选供应商', '物料默认仓库', '按你的要求']) assert.ok(chinese.includes(text), text)
})

test('"Open full form" carries the line that turned create off, and says so when several are ticked', async () => {
  const client = await loadClient()
  const props = formProps({ suggested: [], lines: [
    row({ checked: true }),
    row({ item: item('itm_43', 'SKU-1010', 'Packing tape 48mm'), checked: true, estimatedUnitPrice: { value: null, currency: null, source: 'masked' } }),
  ] })
  const markup = client.form({ props })
  assert.match(markup, /data-testid="ai-v2-pr-create" data-primary="true" disabled=""/)
  assert.match(markup, /data-testid="ai-v2-pr-handoff-line"[^>]*>The full form opens with SKU-1010 only.</)
  assert.doesNotMatch(client.form({ props: formProps({ suggested: [], lines: [row({ checked: true })] }) }), /ai-v2-pr-handoff-line/)
})

test('an item added from the search reads the reference price the item suppliers read sends as a string', async () => {
  const client = await loadClient()
  const catalog = { itemId: 'itm_50', sku: 'SKU-2001', itemName: 'Pallet wrap', purchaseUnit: 'roll', defaultWarehouseId: 'WH-1' }
  const added = client.addedFormRow(catalog, [
    { id: 'sup_3', name: 'Acme Packaging', preferred: true, referencePrice: '0.42', currency: 'USD', leadTimeDays: 14 },
    { id: 'sup_4', name: 'Delta Packaging', preferred: false, referencePrice: null, currency: null, leadTimeDays: null },
  ], '2026-11-02')
  assert.deepEqual(added.estimatedUnitPrice, { value: 0.42, currency: 'USD', source: 'reference_price' })
  assert.deepEqual(added.supplier, { id: 'sup_3', name: 'Acme Packaging', source: 'preferred' })
  assert.deepEqual(added.suppliers.map((supplier) => supplier.unitPrice), [0.42, null])
  assert.deepEqual(added.needByDate, { value: '2026-11-16', source: 'lead_time', leadTimeDays: 14 })
  // The row the client builds meets the same protocol the server's rows do.
  assert.ok(prFormRowSchema.safeParse(added).success)
  const masked = client.addedFormRow(catalog, [{ id: 'sup_3', name: 'Acme Packaging', preferred: true, referencePrice: null, currency: 'USD', leadTimeDays: 14, restrictedFields: ['referencePrice'] }], '2026-11-02')
  assert.deepEqual(masked.estimatedUnitPrice, { value: null, currency: null, source: 'masked' })
  assert.ok(prFormRowSchema.safeParse(masked).success)
  const addedProps = formProps({ suggested: [], lines: [added] })
  const lines = client.initialFormLines(addedProps, 'p2')
  const body = client.draftRequestBody([{ ...lines[0], quantity: '10' }], addedProps, { threadId: 'thr_7f2c', messageId: 'msg_19', partId: 'p2' })
  assert.deepEqual([body.lines[0].estimatedUnitPrice, body.lines[0].estimatedAmount, body.lines[0].currency], [0.42, 4.2, 'USD'])
})

// Design audit A5 follow-up: the item list gives the recorded purchase unit
// and the stock unit; an item added from the search is requested in the stock
// unit, which the server accepts (no conversion between units is recorded).
test('an item added from the search is requested in its stock unit, not its purchase unit', async () => {
  const client = await loadClient()
  const sources = [{ id: 'sup_3', name: 'Acme Packaging', preferred: true, referencePrice: '0.42', currency: 'USD', leadTimeDays: 14 }]
  const boxed = client.addedFormRow({ itemId: 'itm_60', sku: 'BOX-1', itemName: 'Carton', purchaseUnit: 'pcs', baseUnit: 'box', stockUnit: 'box' }, sources, '2026-11-02')
  assert.equal(boxed.item.unit, 'box')
  const props = formProps({ suggested: [], lines: [boxed] })
  const body = client.draftRequestBody([{ ...client.initialFormLines(props, 'p3')[0], quantity: '10' }], props, { threadId: 'thr_7f2c', messageId: 'msg_20', partId: 'p3' })
  assert.equal(body.lines[0].unitSnapshot, 'box')
  // No stock unit recorded: the purchase unit, as the server keeps it.
  assert.equal(client.addedFormRow({ itemId: 'itm_61', sku: 'WRAP-1', purchaseUnit: 'roll', baseUnit: 'pcs', stockUnit: '' }, sources, '2026-11-02').item.unit, 'roll')
})

test('the receipt has Submit as its one primary button, and submitting says when approvers get an email', async () => {
  const client = await loadClient()
  const draft = client.form({ props: formProps(), receipt: { id: 'PR-0231', version: 1, status: 'draft' } })
  assert.match(draft, /data-testid="ai-v2-pr-receipt" data-status="draft"/)
  assert.match(draft, /data-business-id="PR-0231"[^>]*>PR-0231<\/button><span>created \(draft\)<\/span>/)
  assert.equal(count(draft, /data-primary="true"/g), 1)
  assert.match(draft, /data-testid="ai-v2-pr-submit" data-primary="true"[^>]*>Submit for approval</)
  assert.match(draft, /data-testid="ai-v2-pr-cancel"[^>]*>Cancel draft</)
  assert.doesNotMatch(draft, /data-testid="ai-v2-pr-create"/)
  const submitted = client.form({ props: formProps(), receipt: { id: 'PR-0231', version: 2, status: 'submitted' } })
  assert.equal(count(submitted, /data-primary="true"/g), 0)
  // The submit answer cannot tell whether an email went out (approval emails
  // may be off), so the note states the condition rather than claiming it.
  assert.match(submitted, /<p data-testid="ai-v2-pr-emailed"[^>]*>Approvers get an email when approval emails are turned on for this workspace\.</)
  assert.match(submitted, /data-testid="ai-v2-pr-withdraw"[^>]*>Withdraw</)
  assert.doesNotMatch(submitted, /Submit for approval/)
  assert.match(client.form({ props: formProps(), receipt: { id: 'PR-0231', version: 1, status: 'draft' }, language: 'zh-CN' }), />提交审批</)
})

test('create posts the classic form body with one key per form and an assistant suggestion trail', async () => {
  const client = await loadClient()
  const props = formProps()
  const lines = client.initialFormLines(props, 'p2')
  const ticked = [{ ...lines[0], checked: true }]
  const body = client.draftRequestBody(ticked, props, { threadId: 'thr_7f2c', messageId: 'msg_19', partId: 'p2' })
  assert.equal(body.idempotencyKey, 'ai-form:thr_7f2c:msg_19:p2')
  // The same form sends the same payload again, so a second click creates nothing new.
  assert.deepEqual(client.draftRequestBody(ticked, props, { threadId: 'thr_7f2c', messageId: 'msg_19', partId: 'p2' }), body)
  assert.deepEqual(Object.keys(body.lines[0]).sort(), ['commodityId', 'currency', 'estimatedAmount', 'estimatedUnitPrice', 'internalLineComment', 'itemId', 'itemNameSnapshot', 'lineBasis', 'lineId', 'needByDate', 'quantity', 'serviceEndDate', 'serviceStartDate', 'sku', 'sourceType', 'specificationSnapshot', 'supplierId', 'supplierOverride', 'targetWarehouseId', 'unitSnapshot'])
  assert.deepEqual({ ...body.lines[0], lineId: undefined }, {
    lineId: undefined, sourceType: 'catalog_item', lineBasis: 'quantity', itemId: 'itm_42', sku: 'SKU-1007', supplierId: 'sup_3', itemNameSnapshot: 'Corrugated box 40x30', unitSnapshot: 'pcs',
    specificationSnapshot: '', commodityId: '', quantity: 600, estimatedUnitPrice: 0.42, estimatedAmount: 252, currency: 'USD', targetWarehouseId: 'WH-1', needByDate: '2026-11-20',
    serviceStartDate: '', serviceEndDate: '', internalLineComment: '', supplierOverride: null,
  })
  // No department from the form: the server takes the requester's own (design audit L5-24).
  assert.deepEqual([body.departmentId, body.defaultCurrency, body.defaultNeedByDate], ['', 'USD', '2026-11-20'])
  const trail = sanitizeSuggestionTrail(body.suggestionTrail)
  assert.equal(trail.origin, 'ai_assistant')
  assert.deepEqual(trail.fields.find((field) => field.field === 'lines.0.quantity'), { field: 'lines.0.quantity', source: 'record', ref: 'toolu_01', outcome: 'accepted' })
  const edited = client.draftRequestBody([{ ...ticked[0], quantity: '650' }], props, { threadId: 'thr_7f2c', messageId: 'msg_19', partId: 'p2' })
  assert.equal(sanitizeSuggestionTrail(edited.suggestionTrail).fields.find((field) => field.field === 'lines.0.quantity').outcome, 'edited')
  assert.deepEqual(trail.fields.find((field) => field.field === 'lines.0.supplierId'), { field: 'lines.0.supplierId', source: 'default', ref: 'toolu_01', outcome: 'accepted' })
  // A supplier the user named is theirs, not a suggestion.
  const namedProps = formProps({ suggested: [], lines: [row({ checked: true, supplier: { id: 'sup_3', name: 'Acme Packaging', source: 'user_named' } })] })
  const namedBody = client.draftRequestBody(client.initialFormLines(namedProps, 'p2'), namedProps, { threadId: 'thr_7f2c', messageId: 'msg_19', partId: 'p2' })
  assert.equal(sanitizeSuggestionTrail(namedBody.suggestionTrail).fields.some((field) => field.field === 'lines.0.supplierId'), false)
})

// "Order 200 of SKU-1007 from Northstar Electronics": a supplier of the
// workspace the item has not approved yet, which Create adds (2026-11-04).
const ACME = { id: 'sup_3', name: 'Acme Packaging', preferred: true, leadTimeDays: 14, unitPrice: 0.42, currency: 'USD' }
const NORTHSTAR = { id: 'sup_9', name: 'Northstar Electronics', preferred: false, leadTimeDays: null, unitPrice: null, currency: 'USD', link: 'new' }
const newSupplierProps = (over = {}, rowOver = {}) => formProps({
  suggested: [],
  lines: [row({
    checked: true, suggestedQuantity: { value: 200, source: 'user_named' },
    supplier: { id: 'sup_9', name: 'Northstar Electronics', source: 'user_named', link: 'new' }, suppliers: [ACME, NORTHSTAR],
    needByDate: { value: '2026-11-04', source: 'today', leadTimeDays: null, shortWeekOf: null }, estimatedUnitPrice: { value: null, currency: null, source: 'missing' },
    ...rowOver,
  })],
  canLinkSuppliers: true, workspaceCurrency: 'USD',
  ...over,
})
const IDS = { threadId: 'thr_7f2c', messageId: 'msg_19', partId: 'p2' }

test('a supplier the item has not approved says Create adds it, and asks for its price and why not the preferred one', async () => {
  const client = await loadClient()
  const props = newSupplierProps()
  assert.ok(safeParsePartProps('pr_form', props).success)
  // The marker is only "new".
  assert.equal(safeParsePartProps('pr_form', newSupplierProps({}, { supplier: { id: 'sup_9', name: 'Northstar Electronics', source: 'user_named', link: 'approved' } })).success, false)
  const markup = client.form({ props })
  assert.doesNotMatch(markup, CJK)
  assert.match(markup, /data-testid="ai-v2-pr-new-supplier" data-linked="false"[^>]*>.*Northstar Electronics isn&#x27;t an approved supplier for SKU-1007 yet\. Create adds it\.</)
  assert.match(markup, /<option value="sup_9" selected="">Northstar Electronics \(not yet approved\)<\/option>/)
  assert.match(markup, /<option value="__other_supplier__">Another supplier…<\/option>/)
  // Its price, currency and lead time are the user's to give; the currency starts as the workspace's.
  assert.match(markup, /data-testid="ai-v2-pr-new-terms"/)
  assert.match(markup, /Currency<\/span><select [^>]*><option value="USD" selected="">USD<\/option>/)
  assert.doesNotMatch(markup, /data-testid="ai-v2-pr-price-unavailable"/)
  // SKU-1007 prefers Acme Packaging, so the reason is asked here: the full form cannot pick Northstar.
  assert.match(markup, /data-testid="ai-v2-pr-reason"[^]*Why not the preferred supplier \(Acme Packaging\)\?/)
  assert.match(markup, /data-testid="ai-v2-pr-create" data-primary="true" disabled=""/)
  assert.match(markup, /data-testid="ai-v2-pr-blocked"[^]*For each new supplier, enter a unit price and choose a currency/)
  const chinese = client.form({ props, language: 'zh-CN' })
  for (const text of ['Northstar Electronics 还不是 SKU-1007 的批准供应商。点击创建时会将其添加为批准供应商。', 'Northstar Electronics（尚未批准）', '其他供应商…', '为什么不选首选供应商（Acme Packaging）？', '币种']) assert.ok(chinese.includes(text), text)
  // A role that may not add approved suppliers is not offered another one.
  assert.doesNotMatch(client.form({ props: formProps({ suggested: [], lines: [row({ checked: true })] }) }), /Another supplier/)
  // Given in the chat, the price fills in; an item with no preferred supplier needs no reason.
  const priced = client.form({ props: newSupplierProps({}, { suppliers: [{ ...ACME, preferred: false }, { ...NORTHSTAR, unitPrice: 4.2, leadTimeDays: 9 }] }) })
  assert.match(priced, /type="number"[^>]*value="4\.2"/)
  assert.doesNotMatch(priced, /data-testid="ai-v2-pr-reason"/)
  assert.doesNotMatch(priced, /data-testid="ai-v2-pr-create" data-primary="true" disabled=""/)
})

test('Create adds the new supplier to the item first, then creates the request with its price and reason', async () => {
  const client = await loadClient()
  const props = newSupplierProps()
  const [first] = client.initialFormLines(props, 'p2')
  const ticked = [{ ...first, terms: { price: '4.2', currency: 'usd', leadTime: '9' }, override: { reasonCode: 'lead_time', note: '' } }]
  const posts = []
  const post = async (url, body) => {
    posts.push([url, body])
    return url === '/api/procurement/requests' ? { id: 'PR-0300', version: 1, status: 'draft' } : { relationship: { relationshipId: 'ISR-1' } }
  }
  const outcome = await client.createFormRequest({ ticked, props, ids: IDS, post })
  assert.deepEqual(posts.map(([url]) => url), ['/api/master-data/items/itm_42/suppliers', '/api/procurement/requests'])
  // Approved, not preferred, with what the user gave, as the setup card links an item.
  assert.deepEqual(posts[0][1], { supplierId: 'sup_9', preferred: false, approved: true, active: true, leadTimeDays: 9, referencePrice: 4.2, currency: 'USD' })
  assert.deepEqual(client.newSupplierLinkBody(ticked[0]), posts[0][1])
  // The request as the form always posts it, with the supplier, its price and the reason.
  const body = posts[1][1]
  assert.deepEqual(body, client.draftRequestBody(ticked, props, IDS))
  assert.deepEqual([body.lines[0].supplierId, body.lines[0].quantity, body.lines[0].estimatedUnitPrice, body.lines[0].estimatedAmount, body.lines[0].currency], ['sup_9', 200, 4.2, 840, 'USD'])
  assert.deepEqual(body.lines[0].supplierOverride, { reasonCode: 'lead_time', note: null })
  assert.equal(body.idempotencyKey, 'ai-form:thr_7f2c:msg_19:p2')
  // A supplier the user named is theirs, not a suggestion; the trail keeps what was suggested.
  const trail = sanitizeSuggestionTrail(body.suggestionTrail)
  assert.equal(trail.fields.some((field) => field.field === 'lines.0.supplierId' || field.field === 'lines.0.estimatedUnitPrice'), false)
  assert.deepEqual(trail.fields.find((field) => field.field === 'lines.0.needByDate'), { field: 'lines.0.needByDate', source: 'default', ref: 'toolu_01', outcome: 'accepted' })
  // The link it created is reported, so the server can say the click added it.
  assert.deepEqual(outcome, { status: 'created', linked: { [first.key]: 'sup_9' }, created: { id: 'PR-0300', version: 1, status: 'draft' }, added: ['ISR-1'] })
  // The request fails after the supplier was added: the form names the
  // supplier it added, since that stays (design audit L5-24).
  const failed = await client.createFormRequest({ ticked, props, ids: IDS, post: async (url, body) => { if (url === '/api/procurement/requests') throw Object.assign(new Error('no'), { status: 422, code: 'VALIDATION_FAILED' }); return post(url, body) } })
  assert.equal(failed.status, 'request_failed')
  assert.deepEqual(client.supplierNamesLinked(ticked, failed.linked), [NORTHSTAR.name])
  assert.deepEqual(client.supplierNamesLinked(ticked, {}), [])
  // A retry after a failed request does not add the supplier again.
  posts.length = 0
  await client.createFormRequest({ ticked, props, ids: IDS, post, linked: outcome.linked })
  assert.deepEqual(posts.map(([url]) => url), ['/api/procurement/requests'])
  // A link already there is fine: the request goes on.
  posts.length = 0
  const conflict = await client.createFormRequest({ ticked, props, ids: IDS, post: async (url, body) => { if (url !== '/api/procurement/requests') { posts.push([url]); throw Object.assign(new Error('linked'), { status: 409, code: 'RELATIONSHIP_EXISTS' }) } return post(url, body) } })
  assert.equal(conflict.status, 'created')
  // A link that was already there is not one the form added.
  assert.deepEqual(conflict.added, [])
  assert.deepEqual(posts.map(([url]) => url), ['/api/master-data/items/itm_42/suppliers', '/api/procurement/requests'])
  // An approved supplier creates the request alone, as before.
  posts.length = 0
  const plainProps = formProps({ suggested: [], lines: [row({ checked: true })] })
  await client.createFormRequest({ ticked: client.initialFormLines(plainProps, 'p2'), props: plainProps, ids: IDS, post })
  assert.deepEqual(posts.map(([url]) => url), ['/api/procurement/requests'])
  assert.equal(posts[0][1].lines[0].supplierOverride, null)
})

test('a supplier picked from "Another supplier…" is added the same way, and a failed link stops the create', async () => {
  const client = await loadClient()
  const props = formProps({ suggested: [], lines: [row({ checked: true, suggestedQuantity: { value: 50, source: 'user_named' }, suppliers: [ACME] })], canLinkSuppliers: true, workspaceCurrency: 'USD' })
  // From the Suppliers list: its own currency, else the workspace's.
  const option = client.newSupplierOption({ id: 'sup_9', supplierName: 'Northstar Electronics', status: 'active', defaultCurrency: null }, 'USD')
  assert.deepEqual(option, NORTHSTAR)
  assert.equal(client.newSupplierOption({ id: 'sup_8', name: 'Rhine Parts', defaultCurrency: 'eur' }, 'USD').currency, 'EUR')
  const [first] = client.initialFormLines(props, 'p2')
  const line = { ...first, added: [option], supplierId: 'sup_9', terms: { price: '3', currency: 'USD', leadTime: '' }, override: { reasonCode: 'other', note: 'Acme is out of stock' } }
  const posts = []
  const failing = async (url, body) => {
    posts.push([url, body])
    if (url !== '/api/procurement/requests') throw Object.assign(new Error('denied'), { status: 403, code: 'PERMISSION_DENIED' })
    return { id: 'PR-0301', version: 1, status: 'draft' }
  }
  const failed = await client.createFormRequest({ ticked: [line], props, ids: IDS, post: failing })
  // Nothing is created without the link, and the line it failed on is named.
  assert.deepEqual(posts.map(([url]) => url), ['/api/master-data/items/itm_42/suppliers'])
  assert.deepEqual(posts[0][1], { supplierId: 'sup_9', preferred: false, approved: true, active: true, leadTimeDays: null, referencePrice: 3, currency: 'USD' })
  assert.deepEqual([failed.status, failed.key, failed.linked, failed.failure.code], ['link_failed', first.key, {}, 'PERMISSION_DENIED'])
  // With the link made, the request carries the supplier the user changed to, with the reason.
  posts.length = 0
  const done = await client.createFormRequest({ ticked: [line], props, ids: IDS, post: async (url, body) => { posts.push([url, body]); return url === '/api/procurement/requests' ? { id: 'PR-0301', version: 1, status: 'draft' } : {} } })
  assert.equal(done.status, 'created')
  const body = posts[1][1]
  assert.deepEqual([body.lines[0].supplierId, body.lines[0].estimatedUnitPrice, body.lines[0].supplierOverride], ['sup_9', 3, { reasonCode: 'other', note: 'Acme is out of stock' }])
  // The suggested supplier was changed: the trail says so, as for any other supplier.
  assert.equal(sanitizeSuggestionTrail(body.suggestionTrail).fields.find((field) => field.field === 'lines.0.supplierId').outcome, 'edited')
})

test('the answer renders parts in order, chips text from the parts\' refs, and ignores unknown or malformed parts', async () => {
  const client = await loadClient()
  const parts = [
    { id: 'p1', type: 'text', text: 'SKU-1007 reaches its reorder point before Friday.' },
    ui('p2', 'pr_form', formProps(), [ref('item', 'itm_42', 'SKU-1007')]),
    ui('p3', 'mystery', { anything: true }),
    ui('p4', 'table', { columns: [] }),
    ui('p5', 'citations', { passages: [{ id: 'ps_1', title: 'Supplier manual', excerpt: 'Deliveries arrive on weekdays.' }] }),
    ui('p6', 'followups', { questions: ['Which of these already have an open request?'] }),
  ]
  const markup = client.answer({ parts })
  assert.deepEqual([...markup.matchAll(/data-part-id="(p\d)" data-component="([a-z_]+)"/g)].map((match) => `${match[1]}:${match[2]}`), ['p2:pr_form', 'p6:followups'])
  assert.match(markup, /<p><span><button[^>]*data-testid="ai-record-chip"[^>]*data-business-id="itm_42"[^>]*>SKU-1007<\/button><\/span> reaches its reorder point/)
  assert.doesNotMatch(markup, /Supplier manual|anything/)
  // Next questions only under the latest answer.
  assert.doesNotMatch(client.answer({ parts, latest: false }), /data-testid="ai-v2-followups"/)
})

test('a text part chips the records the server found it names, and the follow-up chips render last, once', async () => {
  const client = await loadClient()
  const chips = (id, question) => ui(id, 'followups', { questions: [question] })
  const markup = client.answer({ parts: [
    { id: 'p1', type: 'text', text: 'PO-020 and PO-021 are overdue; PO-999 is not in your records.', refs: [ref('purchase_order', 'PO-020'), ref('purchase_order', 'PO-021')] },
    chips('p2', 'Which supplier is it?'),
    { id: 'p3', type: 'text', text: 'PO-021 is the older one.' },
    chips('p4', 'Show PO-020'),
  ] })
  assert.equal(count(markup, /data-business-id="PO-020"/g), 1)
  // One chip per record and text part: PO-021 again in the later part.
  assert.equal(count(markup, /data-business-id="PO-021"/g), 2)
  assert.doesNotMatch(markup, /data-business-id="PO-999"/)
  assert.equal(count(markup, /data-testid="ai-v2-followups"/g), 1)
  assert.doesNotMatch(markup, /Which supplier is it\?/)
  assert.ok(markup.lastIndexOf('PO-021 is the older one.') < markup.indexOf('data-testid="ai-v2-followups"'), 'the chips come after the text')
})

// The setup checklist and card, as the server builds them for a workspace
// with items and suppliers but no customers yet.
const stepsProps = {
  source: 'toolu_setup',
  steps: [
    { id: 'items', done: true, count: 3 }, { id: 'suppliers', done: true, count: 2 },
    { id: 'customers', done: false, count: 0, route: { moduleId: 'master-data:import', query: { type: 'customers' } } },
    { id: 'opening_stock', done: false, count: 0, blocked: 'unavailable' }, { id: 'teammates', done: false, count: 0, blocked: 'permission' },
  ],
  done: 2, total: 5,
  gaps: { checked: 3, unit: 1, preferredSupplier: 1, thresholds: 0 },
}
const typed = (value) => ({ value, source: 'user_typed' })
const none = { value: null, source: 'not_given' }
const supplierRow = (key, name, over = {}) => ({ key, name: typed(name), code: { value: null, source: 'generated' }, contact: none, email: none, phone: none, paymentTerms: { value: null, label: null, typed: null, source: 'not_given' }, problems: [], ...over })
const itemRow = (key, sku, name, over = {}) => ({
  key, sku: typed(sku), name: typed(name), unit: typed('box'), category: none, safetyStock: none, reorderPoint: none, referencePrice: none, leadTimeDays: none,
  currency: { value: null, source: 'not_given' }, preferredSupplier: { supplierId: null, rowKey: null, name: null, typed: null, source: 'not_given' }, problems: [], ...over,
})
const setupProps = (over = {}) => ({
  formId: 'thr_7f2c:msg_19:p3',
  suppliers: [
    supplierRow('s1', 'Northwind Metals', { email: typed('sales@northwind.example'), paymentTerms: { value: 'NET30', label: 'Net 30', typed: 'Net 30', source: 'user_typed' } }),
    supplierRow('s2', 'Acme Components', { problems: [{ field: 'name', code: 'duplicate_existing', blocking: true, ref: ref('supplier', 'SUP-001', 'Acme Components') }] }),
  ],
  items: [
    itemRow('i1', 'BOLT-M8', 'Hex bolt M8', { reorderPoint: typed(40), referencePrice: typed(12.5), leadTimeDays: typed(7), currency: typed('USD'), preferredSupplier: { supplierId: null, rowKey: 's1', name: 'Northwind Metals', typed: 'Northwind Metals', source: 'user_typed' } }),
    itemRow('i2', 'LDM-001', 'Flow Controller', { unit: none, problems: [{ field: 'sku', code: 'duplicate_existing', blocking: true, ref: ref('item', 'ITEM-001', 'LDM-001') }, { field: 'unit', code: 'required', blocking: true }] }),
    itemRow('i3', 'NUT-M8', 'Hex nut M8', { currency: { value: 'USD', source: 'default' }, preferredSupplier: { supplierId: 'SUP-001', rowKey: null, name: 'Acme Components', typed: 'Acme Components', source: 'user_typed' } }),
  ],
  codeSeed: { prefix: 'SUP-', next: 3, width: 3 },
  paymentTerms: [{ code: 'DUE', label: 'Due on receipt' }, { code: 'NET30', label: 'Net 30' }],
  supplierOptions: [{ id: 'SUP-001', name: 'Acme Components', currency: null }, { id: 'SUP-002', name: 'Summit Packaging', currency: 'EUR' }],
  workspaceCurrency: 'USD',
  canCreateSuppliers: true,
  canCreateItems: true,
  ...over,
})

test('the setup parts pass the protocol, and malformed setup props are refused', () => {
  assert.ok(safeParsePartProps('setup_steps', stepsProps).success)
  assert.ok(safeParsePartProps('setup_form', setupProps()).success)
  const bad = [
    ['setup_steps', { ...stepsProps, steps: [{ id: 'payroll', done: false, count: 0 }] }],
    ['setup_steps', { ...stepsProps, steps: [{ ...stepsProps.steps[2], route: { moduleId: 'https://example.com' } }] }],
    ['setup_form', setupProps({ suppliers: [], items: [] })],
    ['setup_form', setupProps({ suppliers: Array.from({ length: 13 }, (_, index) => supplierRow(`s${index + 1}`, 'A')), items: Array.from({ length: 13 }, (_, index) => itemRow(`i${index + 1}`, 'B', 'B')) })],
    ['setup_form', setupProps({ items: [itemRow('i1', 'X', 'Y', { preferredSupplier: { supplierId: 'SUP-001', rowKey: 's1', name: 'Z', typed: null, source: 'user_typed' } })] })],
    ['setup_form', setupProps({ codeSeed: { prefix: 'SUP-1', next: 3, width: 3 } })],
    ['setup_form', setupProps({ suppliers: [supplierRow('s1', 'A', { problems: [{ field: 'name', code: 'made_up', blocking: true }] })] })],
  ]
  for (const [component, props] of bad) assert.equal(safeParsePartProps(component, props).success, false, JSON.stringify(props).slice(0, 120))
})

test('the setup checklist lists every step in order, links an open step the user may do, and says what blocks the rest', async () => {
  const client = await loadClient()
  const markup = client.steps({ props: stepsProps })
  assert.doesNotMatch(markup, CJK)
  for (const text of ['Set up your workspace', '2 of 5 steps done', '1. Import items', 'Done (3)', '3. Import customers', 'Not started', 'Not turned on in this workspace', 'Ask an administrator', 'Of 3 items, 1 have no unit']) assert.ok(markup.includes(text), text)
  assert.equal(count(markup, /data-testid="ai-v2-setup-open"/g), 1)
  assert.match(markup, /data-testid="ai-v2-setup-open" data-route="master-data:import"[^>]*>Open import page</)
  assert.deepEqual([...markup.matchAll(/data-step="(\w+)" data-done="(\w+)"/g)].map((match) => `${match[1]}:${match[2]}`), ['items:true', 'suppliers:true', 'customers:false', 'opening_stock:false', 'teammates:false'])
  const chinese = client.steps({ props: stepsProps, language: 'zh-CN' })
  for (const text of ['设置工作区', '已完成 2/5 步', '导入客户', '打开导入页面', '请联系管理员']) assert.ok(chinese.includes(text), text)
})

test('the setup card shows every row editable, where each value came from and what blocks Create', async () => {
  const client = await loadClient()
  const markup = client.setupCard({ props: setupProps() })
  assert.doesNotMatch(markup, CJK)
  for (const text of ['New suppliers and items', 'Nothing is saved until you click Create', 'Suppliers', 'Items', 'Next free code', 'Already exists:', 'Required', 'Northwind Metals (in this card)', 'Default: USD', 'Not recorded']) assert.ok(markup.includes(text), text)
  // A supplier without a code gets the next free one; the user's values are kept as typed.
  assert.match(markup, /value="SUP-003"/)
  assert.match(markup, /value="sales@northwind.example"/)
  assert.match(markup, /data-business-id="SUP-001"/)
  assert.equal(count(markup, /data-testid="ai-v2-setup-row"/g), 5)
  // Rows with blocking problems turn Create off and say why; it is the only primary button.
  assert.match(markup, /data-testid="ai-v2-setup-blocked"/)
  assert.match(markup, /data-testid="ai-v2-setup-create" data-primary="true" disabled=""[^>]*>Create 5 records</)
  assert.equal(count(markup, /data-primary="true"/g), 1)
  const chinese = client.setupCard({ props: setupProps(), language: 'zh-CN' })
  for (const text of ['新增供应商和物料', '下一个可用编号', '已存在：', '必填', '创建 5 条记录']) assert.ok(chinese.includes(text), text)
  // A role that may not add suppliers sees them unticked, with why.
  const itemsOnly = client.setupCard({ props: setupProps({ canCreateSuppliers: false }) })
  assert.match(itemsOnly, /Your role cannot add suppliers\./)
  assert.equal(count(itemsOnly, /data-type="supplier" data-included="false"/g), 2)
})

test('the card checks rows again as the user edits them: unticking or fixing a row clears what blocked it', async () => {
  const client = await loadClient()
  const props = setupProps()
  const drafts = client.initialSetupDrafts(props)
  assert.deepEqual(drafts.suppliers.map((draft) => draft.code), ['SUP-003', 'SUP-004'])
  assert.deepEqual(drafts.items.map((draft) => draft.supplier), ['row:s1', 'none', 'id:SUP-001'])
  const supplierCodes = (draft) => client.supplierIssues(draft, props.suppliers.find((row) => row.key === draft.key), drafts.suppliers).map((issue) => issue.code)
  assert.deepEqual(supplierCodes(drafts.suppliers[1]), ['duplicate_existing'])
  assert.deepEqual(supplierCodes({ ...drafts.suppliers[1], name: 'Acme Components Ltd' }), [])
  assert.deepEqual(supplierCodes({ ...drafts.suppliers[0], email: 'not an email' }), ['email_invalid'])
  const itemCodes = (draft, items = drafts.items, suppliers = drafts.suppliers) => client.itemIssues(draft, props.items.find((row) => row.key === draft.key), items, suppliers).map((issue) => `${issue.field}:${issue.code}`)
  assert.deepEqual(itemCodes(drafts.items[1]), ['sku:duplicate_existing', 'unit:required'])
  assert.deepEqual(itemCodes({ ...drafts.items[1], sku: 'LDM-100', unit: 'pcs' }), [])
  assert.deepEqual(itemCodes({ ...drafts.items[0], reorderPoint: '-1', leadTimeDays: '1.5' }), ['reorder_point:negative', 'lead_time_days:whole_number'])
  assert.deepEqual(itemCodes({ ...drafts.items[0], supplier: 'none' }), ['reference_price:needs_supplier'])
  // An item whose card supplier is unticked cannot be linked to it.
  assert.deepEqual(itemCodes(drafts.items[0], drafts.items, drafts.suppliers.map((draft) => (draft.key === 's1' ? { ...draft, include: false } : draft))), ['preferred_supplier:supplier_excluded'])
  // The bodies are the ones the Suppliers and Items pages post.
  assert.deepEqual(client.supplierBody(drafts.suppliers[0]), { supplierCode: 'SUP-003', supplierName: 'Northwind Metals', status: 'active', contactName: '', telephone: '', email: 'sales@northwind.example', paymentTermsId: 'NET30' })
  assert.deepEqual(client.itemBody(drafts.items[0]), { sku: 'BOLT-M8', itemName: 'Hex bolt M8', baseUnit: 'box', purchaseUnit: 'box', category: '', itemType: 'material', status: 'active', purchasable: true, inventoryItem: true, reorderPoint: 40 })
  assert.deepEqual(client.itemSupplierBody(drafts.items[2], 'SUP-001', 'USD'), { supplierId: 'SUP-001', preferred: true, approved: true, active: true, leadTimeDays: null, referencePrice: null, currency: 'USD' })
})

test('Create makes the suppliers first, then each item with its supplier link; a failed row keeps its error and a retry does only what is left', async () => {
  const client = await loadClient()
  const props = setupProps()
  const drafts = client.initialSetupDrafts(props)
  // The rows with problems are unticked.
  drafts.suppliers[1].include = false
  drafts.items[1].include = false
  const posts = []
  let failNut = true
  const post = async (url, body) => {
    posts.push([url, body])
    if (url === '/api/master-data/suppliers') return { supplier: { id: 'SUP-NEW', supplierName: body.supplierName } }
    if (url === '/api/master-data/items') {
      if (body.sku === 'NUT-M8' && failNut) throw new Error('DUPLICATE_SKU')
      return { item: { itemId: `ITEM-${body.sku}`, sku: body.sku } }
    }
    return { relationship: { relationshipId: 'ISR-1' } }
  }
  const run = (results) => client.createSetupRecords({ drafts, results, props, post, errorText: (failure) => `failed: ${failure.message}`, supplierNotCreated: 'supplier not created' })
  const first = await run({})
  assert.deepEqual(posts.map(([url]) => url), ['/api/master-data/suppliers', '/api/master-data/items', '/api/master-data/items/ITEM-BOLT-M8/suppliers', '/api/master-data/items'])
  assert.deepEqual(posts[2][1], { supplierId: 'SUP-NEW', preferred: true, approved: true, active: true, leadTimeDays: 7, referencePrice: 12.5, currency: 'USD' })
  assert.deepEqual(first.s1, { status: 'created', type: 'supplier', id: 'SUP-NEW', label: 'Northwind Metals' })
  assert.deepEqual(first.i1, { status: 'created', type: 'item', id: 'ITEM-BOLT-M8', label: 'BOLT-M8', linked: true, linkError: undefined })
  assert.deepEqual(first.i3, { status: 'failed', error: 'failed: DUPLICATE_SKU' })
  assert.equal(first.s2, undefined)
  assert.deepEqual(client.setupCreatedRecords({ results: first }), [{ type: 'supplier', id: 'SUP-NEW' }, { type: 'item', id: 'ITEM-BOLT-M8' }])
  // The retry creates only the failed item and its link to the existing supplier, in its currency.
  failNut = false
  posts.length = 0
  const second = await run(first)
  assert.deepEqual(posts.map(([url]) => url), ['/api/master-data/items', '/api/master-data/items/ITEM-NUT-M8/suppliers'])
  assert.deepEqual(posts[1][1], { supplierId: 'SUP-001', preferred: true, approved: true, active: true, leadTimeDays: null, referencePrice: null, currency: 'USD' })
  assert.equal(second.i3.status, 'created')
  // An item whose supplier in the card failed is not created.
  posts.length = 0
  const broken = await client.createSetupRecords({ drafts, results: {}, props, post: async (url, body) => { posts.push(url); if (url === '/api/master-data/suppliers') throw new Error('VALIDATION_ERROR'); return post(url, body) }, errorText: (failure) => failure.message, supplierNotCreated: 'supplier not created' })
  assert.deepEqual([broken.s1.status, broken.i1], ['failed', { status: 'failed', error: 'supplier not created' }])
  assert.ok(!posts.includes('/api/master-data/items/ITEM-BOLT-M8/suppliers'))
  // The receipt shows each created row as its record chip, and a failed row its error.
  const markup = client.setupCard({ props, receipt: { results: { ...first, i3: { status: 'failed', error: 'This SKU is already in use.' } } } })
  assert.match(markup, /data-testid="ai-v2-setup-row-created"[^]*data-business-id="SUP-NEW"/)
  assert.match(markup, /data-business-id="ITEM-BOLT-M8"[^>]*>BOLT-M8</)
  assert.match(markup, /data-testid="ai-v2-setup-row-error"[^>]*>This SKU is already in use\.</)
  assert.match(markup, /data-testid="ai-v2-setup-create"[^>]*>Try again \(\d+\)</)
})

test('the answer renders the setup parts in place', async () => {
  const client = await loadClient()
  const markup = client.answer({ parts: [ui('p1', 'setup_steps', stepsProps), ui('p2', 'setup_form', setupProps(), [ref('supplier', 'SUP-001', 'Acme Components')])], language: 'en-US' })
  assert.deepEqual([...markup.matchAll(/data-part-id="(p\d)" data-component="([a-z_]+)"/g)].map((match) => `${match[1]}:${match[2]}`), ['p1:setup_steps', 'p2:setup_form'])
  assert.doesNotMatch(markup, CJK)
})

// A live run on 2026-11-05: fifteen order cards came before the answer's
// sentence, "0 days" overdue on orders not late, "1 days", the unit in a
// column of its own, signal types as codes, and "which record?" three times.
test('the answer\'s first text goes above the first table, chart or form', async () => {
  const client = await loadClient()
  const parts = [
    ui('p1', 'table', tableProps, [ref('purchase_order', 'PO-020')]),
    { id: 'p2', type: 'text', text: 'Two orders are overdue.' },
    ui('p3', 'followups', { questions: ['Which supplier is most late?'] }),
    { id: 'p4', type: 'text', text: 'PO-020 is the older one.' },
  ]
  const markup = client.answer({ parts })
  const order = ['Two orders are overdue.', 'data-testid="ai-v2-table"', 'is the older one.', 'data-testid="ai-v2-followups"'].map((marker) => markup.indexOf(marker))
  assert.ok(order.every((at, index) => at >= 0 && (!index || at > order[index - 1])), String(order))
})

test('in a narrow panel a table shows five rows until "Show all"; cells read as the cards do', async () => {
  const client = await loadClient()
  const rows = Array.from({ length: 8 }, (_, index) => ({ order: ref('purchase_order', `PO-0${20 + index}`), days_overdue: index < 2 ? index : 0, remaining_quantity: 7000, unit: 'pcs', type: { code: 'po_overdue', tone: 'neutral' }, priority: { code: 'high', tone: 'warning' } }))
  const props = { columns: [{ code: 'order', kind: 'ref' }, { code: 'days_overdue', kind: 'days' }, { code: 'remaining_quantity', kind: 'quantity' }, { code: 'type', kind: 'status' }, { code: 'priority', kind: 'status' }], rows, total: 8, more: false }
  const markup = client.answer({ parts: [ui('p1', 'table', props)] })
  assert.equal(count(markup, /data-testid="ai-v2-table-card"/g), 5)
  assert.equal(count(markup, /data-testid="ai-v2-table-row"/g), 8)
  assert.match(markup, /data-testid="ai-v2-table-expand"[^>]*>Show 3 more</)
  // A quantity carries its unit; one day is "1 day"; not late is a dash.
  assert.ok(markup.includes('7,000 pcs'))
  assert.ok(markup.includes('>1 day<'))
  assert.doesNotMatch(markup, /0 days|1 days/)
  // Types and priorities in words, never as codes.
  assert.match(markup, /data-tone="neutral"[^>]*>(?:<span[^>]*><\/span>)?Overdue purchase order</)
  assert.match(markup, /data-tone="warning"[^>]*>High</)
  assert.doesNotMatch(markup, />po_overdue<|>high</)
  const zh = client.answer({ parts: [ui('p1', 'table', props)], language: 'zh-CN' })
  for (const label of ['逾期采购订单', '>高<', '1 天', '再显示 3 条']) assert.ok(zh.includes(label), label)
  // Five rows or fewer need no button.
  assert.doesNotMatch(client.answer({ parts: [ui('p1', 'table', { ...props, rows: rows.slice(0, 5), total: 5 })] }), /ai-v2-table-expand/)
})

test('with buttons to pick from, the text does not ask the question again', async () => {
  const client = await loadClient()
  const parts = [
    { id: 'p1', type: 'text', text: 'Which order do you mean? Eight orders are overdue; PO-020 is the most overdue.\n- Which one?\nTell me the number if it is not listed.' },
    ui('p2', 'choices', { promptCode: 'pick_record', options: [ref('purchase_order', 'PO-020'), ref('purchase_order', 'PO-021')] }),
  ]
  const markup = client.answer({ parts })
  assert.doesNotMatch(markup, /Which order do you mean\?|Which one\?/)
  assert.match(markup, /Eight orders are overdue/)
  assert.match(markup, /Tell me the number if it is not listed\./)
  assert.equal(count(markup, /Which record do you mean\?/g), 1)
  // Without buttons the question stays.
  assert.match(client.answer({ parts: [parts[0]] }), /Which order do you mean\?/)
  assert.equal(client.answer({ parts: [{ id: 'p1', type: 'text', text: '你说的是哪一个？目前有 8 张逾期。' }, parts[1]], language: 'zh-CN' }).includes('哪一个？'), false)
})

test('a sentence left out for reading as an action is noted under the text, apart from the prose', async () => {
  const client = await loadClient()
  const trimmed = client.answer({ parts: [{ id: 'p1', type: 'text', text: 'PO-001 is 4 days overdue.', replaced: 'unbacked_action_claim' }] })
  assert.match(trimmed, /<p>PO-001 is 4 days overdue\.<\/p>/)
  assert.match(trimmed, /data-testid="ai-v2-claim-note"[^>]*>A sentence was left out because it read as if something had been done for you\./)
  const whole = client.answer({ parts: [{ id: 'p1', type: 'text', text: '', replaced: 'unbacked_action_claim' }], language: 'zh-CN' })
  assert.match(whole, /data-testid="ai-v2-claim-note"[^>]*>这部分回答读起来像是已替你执行了操作/)
  assert.doesNotMatch(whole, /data-testid="ai-v2-text"/)
  assert.doesNotMatch(client.answer({ parts: [{ id: 'p1', type: 'text', text: 'Fine.' }] }), /ai-v2-claim-note/)
})

// A live re-check on 2026-11-05: a Chinese answer said its first sentence
// again after the table, "Show all 10" of 18, and "pick one" with the buttons.
test('a later text part leaves out the sentences an earlier one said', async () => {
  const client = await loadClient()
  const first = '上个季度已承诺的采购支出共 $17,440.00，涉及 5 家供应商。'
  const markup = client.answer({ parts: [
    { id: 'p1', type: 'text', text: first },
    ui('p2', 'table', tableProps),
    { id: 'p3', type: 'text', text: `${first}Northstar Electronics 最高。` },
  ], language: 'zh-CN' })
  assert.equal(count(markup, /涉及 5 家供应商/g), 1)
  assert.match(markup, /Northstar Electronics 最高。/)
})

test('a table cut by its tool says how many it shows of how many', async () => {
  const client = await loadClient()
  const rows = Array.from({ length: 10 }, (_, index) => ({ order: ref('purchase_order', `PO-0${10 + index}`) }))
  const markup = client.answer({ parts: [ui('p1', 'table', { columns: [{ code: 'order', kind: 'ref' }], rows, total: 18, more: true })] })
  assert.match(markup, /data-testid="ai-v2-table-count"[^>]*>Showing 10 of 18</)
  assert.match(markup, /data-testid="ai-v2-table-expand"[^>]*>Show 5 more</)
  assert.doesNotMatch(markup, /Show all 10/)
  const zh = client.answer({ parts: [ui('p1', 'table', { columns: [{ code: 'order', kind: 'ref' }], rows, total: 18, more: true })], language: 'zh-CN' })
  assert.ok(zh.includes('显示 18 条中的 10 条') && zh.includes('再显示 5 条'))
  // "Show all 18" already says how many: no second count beside it.
  const listed = client.answer({ parts: [ui('p1', 'table', { columns: [{ code: 'order', kind: 'ref' }], rows: rows.slice(0, 3), total: 18, more: true, listRoute: { moduleId: 'procurement:orders' } })], onNavigate: () => {} })
  assert.match(listed, /data-testid="ai-v2-show-all"[^>]*>Show all 18</)
  assert.doesNotMatch(listed, /ai-v2-table-count/)
})

test('a list of records links the record each line opens with, also one the answer named before', async () => {
  const client = await loadClient()
  const refs = [ref('purchase_order', 'PO-020'), ref('purchase_order', 'PO-021')]
  const markup = client.answer({ parts: [{ id: 'p1', type: 'text', refs, text: 'Chase PO-020 first.\n\n- **PO-020 (Acme)**: 6 days late, unlike PO-021.\n- PO-021: 2 days late, after PO-020.' }], onNavigate: () => {} })
  assert.deepEqual([...markup.matchAll(/data-testid="ai-record-chip"[^>]*data-business-id="([^"]+)"/g)].map((match) => match[1]), ['PO-020', 'PO-020', 'PO-021', 'PO-021'])
})

test('with buttons to pick from, the text tells the user to pick no more', async () => {
  const client = await loadClient()
  const choices = ui('p2', 'choices', { promptCode: 'pick_record', options: [ref('purchase_order', 'PO-020'), ref('purchase_order', 'PO-021')] })
  const en = client.answer({ parts: [{ id: 'p1', type: 'text', text: 'You have 8 overdue orders. Pick one, or give me an order number.' }, choices] })
  assert.match(en, /You have 8 overdue orders\./)
  assert.doesNotMatch(en, /Pick one/)
  const zh = client.answer({ parts: [{ id: 'p1', type: 'text', text: '你没说是哪一个订单。目前有 8 个逾期的采购订单，列出逾期最久的 6 个，请选一个。\n请点选你想了解的订单，或直接告诉我订单号。' }, choices], language: 'zh-CN' })
  assert.match(zh, /目前有 8 个逾期的采购订单，列出逾期最久的 6 个。/)
  assert.doesNotMatch(zh, /请选一个|请点选/)
  assert.equal(count(zh, /你指的是哪条记录？/g), 1)
  // A live answer (2026-11-05): "…几张采购订单，请选一张，或者告诉我订单编号。"
  const live = client.answer({ parts: [{ id: 'p1', type: 'text', text: '列出的是逾期时间最长的几张采购订单，请选一张，或者告诉我订单编号。' }, choices], language: 'zh-CN' })
  assert.match(live, /列出的是逾期时间最长的几张采购订单。/)
  assert.doesNotMatch(live, /请选一张/)
})

// A drafted email in "> " lines ran into one paragraph with its marks showing
// (2026-11-05).
test('a quoted draft and a fenced block render as blocks of their own', async () => {
  const client = await loadClient()
  const markup = client.text({ text: 'Here is a draft:\n\n> Subject: Overdue order PO-020\n>\n> Hello [contact name],\n> - Confirm a date.\n> - Send the rest.\n\nSend it when ready.\n\n```\nLine one\n  indented\n```' })
  assert.match(markup, /<blockquote data-testid="ai-v2-text-quote"[^>]*><button[^>]*data-testid="ai-v2-quote-copy"[^>]*>.*?<\/button><p>Subject: Overdue order PO-020<\/p><p>Hello \[contact name\],<\/p><ul[^>]*><li>Confirm a date\.<\/li><li>Send the rest\.<\/li><\/ul><\/blockquote>/)
  assert.doesNotMatch(markup, /&gt;/)
  assert.match(markup, /<p>Send it when ready\.<\/p>/)
  assert.match(markup, /<pre data-testid="ai-v2-text-pre"[^>]*>Line one\n {0,2}indented<\/pre>/)
})

// 2026-11-06: a draft's signature ran into one line ("Best regards, [Your
// name] [Your title]"), and its record numbers were chips on some mentions only.
test('a quoted draft keeps its lines, shows record numbers as text and can be copied', async () => {
  const client = await loadClient()
  const refs = [{ type: 'purchase_order', id: 'PO-020', label: 'PO-020' }]
  const markup = client.text({ text: 'PO-020 is late. Draft:\n\n> Subject: PO-020 is overdue\n>\n> Best regards,\n> [Your name]\n> [Your title]', refs })
  const quote = markup.slice(markup.indexOf('<blockquote'))
  assert.match(quote, /<p>Best regards,\n\[Your name\]\n\[Your title\]<\/p>/)
  assert.match(quote, /\[&amp;_p\]:whitespace-pre-line/)
  // The record number in the draft is plain text, not a chip...
  assert.match(quote, /<p>Subject: PO-020 is overdue<\/p>/)
  assert.match(quote, /data-testid="ai-v2-quote-copy"[^>]*>.*Copy/)
  // ...while the answer's own mention is still a chip around the number.
  assert.doesNotMatch(markup.slice(0, markup.indexOf('<blockquote')), /<p>PO-020 is late/)
})

// ---------------------------------------------------------------- record card

const CARD = 'thr_7f2c:msg_19:p2'
const cardRecord = (over = {}) => ({
  ref: ref('purchase_request', 'PR-0231'), type: 'purchase_request', status: 'submitted', version: 3, suppliers: ['Northstar Electronics'],
  lines: [{ sku: 'LDM-002', name: 'Temperature Sensor', quantity: 300, unit: 'pcs' }], lineCount: 1, amount: { amount: 1200, currency: 'USD' }, ...over,
})
const cardProps = (over = {}) => ({
  cardId: CARD, source: 'toolu_01', record: cardRecord(), allowed: ['approve', 'reject', 'create_rfq', 'create_po'], actions: ['approve', 'reject'],
  path: { recommendation: 'direct_po', reasons: ['direct_po_ok'] }, ...over,
})
const buttons = (markup) => [...markup.matchAll(/data-testid="ai-v2-record-action" data-action="([a-z_]+)"[^>]*>([^<]+)</g)].map((match) => `${match[1]}:${match[2]}`)

test('the record card passes the protocol, and never offers a step the user is not allowed', () => {
  assert.ok(safeParsePartProps('record_actions', cardProps()).success)
  assert.ok(!safeParsePartProps('record_actions', cardProps({ actions: ['issue'] })).success)
  assert.ok(!safeParsePartProps('record_actions', cardProps({ actions: [] })).success)
  assert.ok(!safeParsePartProps('record_actions', cardProps({ record: cardRecord({ type: 'supplier_invoice' }) })).success)
  assert.ok(!safeParsePartProps('record_actions', cardProps({ path: { recommendation: 'manual_review', reasons: [] } })).success)
})

test('a card of several records takes one step on those ticked, after one confirming question with their total', async () => {
  const client = await loadClient()
  const two = [cardRecord(), cardRecord({ ref: ref('purchase_request', 'PR-0240'), version: 1, amount: { amount: 19.6, currency: 'USD' } })]
  const props = (over = {}) => ({ cardId: CARD, source: 'toolu_01', action: 'approve', records: two, ...over })
  assert.ok(safeParsePartProps('record_batch', props()).success)
  assert.ok(!safeParsePartProps('record_batch', props({ action: 'create_rfq' })).success)
  assert.ok(!safeParsePartProps('record_batch', props({ records: [two[0]] })).success)
  assert.ok(!safeParsePartProps('record_batch', props({ records: [two[0], two[0]] })).success)
  assert.ok(!safeParsePartProps('record_batch', props({ records: [two[0], cardRecord({ ref: ref('purchase_order', 'PO-1'), type: 'purchase_order' })] })).success)

  const idle = client.recordBatch({ props: props(), language: 'en-US' })
  assert.equal(count(idle, /data-testid="ai-v2-batch-row"/g), 2)
  assert.equal(count(idle, /type="checkbox"[^>]*checked=""/g), 2)
  assert.match(idle, /Requests waiting for your approval/)
  assert.match(idle, /data-testid="ai-v2-batch-button"[^>]*>Approve 2</)
  assert.doesNotMatch(idle, /ai-v2-batch-confirm"/)
  assert.match(client.recordBatch({ props: props(), language: 'en-US', initialConfirm: true }), /Approve the 2 ticked, [^<]*1,219\.60 in total\?/)
  const zh = client.recordBatch({ props: props({ action: 'create_po' }), language: 'zh-CN' })
  assert.match(zh, /把 2 张转成采购订单/)
  // What it is for by name, with its quantity in the card's language (2026-12-31: "22086 20 pcs").
  assert.match(idle, />LDM-002 Temperature Sensor<\/span>/)
  assert.match(idle, /data-testid="ai-v2-batch-details"[^>]*>300 pcs · Northstar Electronics · /)
  assert.match(zh, /data-testid="ai-v2-batch-details"[^>]*>300 件 · Northstar Electronics · /)
  assert.match(client.recordBatch({ props: props({ records: [two[0], cardRecord({ ref: ref('purchase_request', 'PR-0240'), lineCount: 3 })] }), language: 'en-US' }), />3 lines<\/span>/)
  // No total across currencies, or when this role sees no amounts.
  assert.equal(client.batchTotal([two[0], cardRecord({ amount: { amount: 5, currency: 'EUR' } })]), null)
  assert.equal(client.batchTotal([two[0], cardRecord({ amount: undefined })]), null)

  // What it did stays on its line, with the order it made; the rest can still go.
  const receipt = { batch: [{ type: 'purchase_request', id: 'PR-0231', status: 'converted', version: 4, steps: [{ actionId: `${CARD}:r0:create_po:v3`, action: 'create_po', created: [ref('purchase_order', 'PO-0301')] }] }] }
  const after = client.answer({ parts: [ui('p2', 'record_batch', props({ action: 'create_po' }), two.map((record) => record.ref))], language: 'en-US', actionReceipts: { p2: receipt } })
  assert.match(after, /data-record="PR-0231" data-done="true"[^]*data-business-id="PO-0301"/)
  assert.match(after, /data-testid="ai-v2-batch-button"[^>]*>Turn 1 into purchase orders</)
})

test('each request of an approval card can be turned down on its own line', async () => {
  const client = await loadClient()
  const two = [cardRecord({ neededBy: '2027-01-06' }), cardRecord({ ref: ref('purchase_request', 'PR-0240') })]
  const props = (over = {}) => ({ cardId: CARD, source: 'toolu_01', action: 'approve', records: two, rejectable: true, ...over })
  assert.ok(safeParsePartProps('record_batch', props()).success)
  assert.ok(!safeParsePartProps('record_batch', props({ action: 'create_po' })).success, 'only a request waiting for approval is rejected')
  const card = client.recordBatch({ props: props(), language: 'zh-CN' })
  assert.equal(count(card, /data-testid="ai-v2-batch-reject"/g), 2)
  assert.match(card, /aria-label="驳回 PR-0231"[^>]*>驳回</)
  assert.match(card, /2027年1月6日 前要到|2027.*前要到/)
  assert.equal(count(client.recordBatch({ props: props({ rejectable: undefined }), language: 'en-US' }), /data-testid="ai-v2-batch-reject"/g), 0)
  // One turned down says so on its line; the other can still be approved.
  const receipt = { batch: [{ type: 'purchase_request', id: 'PR-0231', status: 'rejected', version: 4, steps: [{ actionId: `${CARD}:r0:reject:v3`, action: 'reject', created: [] }] }] }
  const after = client.recordBatch({ props: props(), language: 'en-US', receipt })
  assert.match(after, /data-record="PR-0231" data-done="true"[^]*data-testid="ai-v2-batch-done"[^>]*>You rejected it\./)
  assert.equal(count(after, /data-testid="ai-v2-batch-reject"/g), 1)
  assert.match(after, /data-testid="ai-v2-batch-button"[^>]*>Approve 1</)
})

test('a table of the very records an action card holds is left out, unless the text points to it', async () => {
  const client = await loadClient()
  const refs = [ref('purchase_request', 'PR-0231'), ref('purchase_request', 'PR-0240')]
  const table = (rows, over = {}) => ui('p1', 'table', { columns: [{ code: 'purchase_request', kind: 'ref' }], rows: rows.map((value) => ({ purchase_request: value })), total: rows.length, more: false, ...over }, rows)
  const card = ui('p2', 'record_batch', { cardId: CARD, action: 'approve', records: refs.map((value) => cardRecord({ ref: value })) }, refs)
  const say = (text) => ({ type: 'text', id: 't1', text, flags: [] })
  const shown = (parts) => client.withoutCardRepeats(parts).map((part) => part.id)
  assert.deepEqual(shown([say('Two are waiting for you.'), table(refs), card]), ['t1', 'p2'])
  assert.deepEqual(shown([card, table(refs.slice(0, 1))]), ['p2'])
  // A record the card does not hold, more rows than shown, or text that names the table: it stays.
  assert.deepEqual(shown([table([...refs, ref('purchase_request', 'PR-0250')]), card]), ['p1', 'p2'])
  assert.deepEqual(shown([table(refs, { more: true }), card]), ['p1', 'p2'])
  assert.deepEqual(shown([say('The table lists both.'), table(refs), card]), ['t1', 'p1', 'p2'])
  assert.deepEqual(shown([say('Two are waiting.'), table(refs)]), ['t1', 'p1'])
  // Decision cards name their record in the key.
  assert.deepEqual(shown([table([ref('purchase_order', 'PO-1')]), ui('p2', 'decisions', { keys: ['purchase_order_overdue:PO-1'] })]), ['p2'])
  // A held invoice with a card to decide it on is not a decision card too.
  const invoice = ui('p3', 'invoice_actions', { ref: ref('supplier_invoice', 'INV-1'), steps: ['resolve'] })
  const decisions = (keys) => ui('p2', 'decisions', { source: 'decision_items#1', keys, more: 3 })
  assert.deepEqual(shown([decisions(['bill_exception:INV-1']), invoice]), ['p3'])
  assert.deepEqual(client.withoutCardRepeats([decisions(['bill_exception:INV-1', 'purchase_order_overdue:PO-1']), invoice])[0].props.keys, ['purchase_order_overdue:PO-1'])
  // A late order's new date and the message to its supplier are two jobs.
  const change = ui('p3', 'order_change', { cardId: CARD, ref: ref('purchase_order', 'PO-1'), rows: [] })
  assert.deepEqual(shown([decisions(['purchase_order_overdue:PO-1']), change]), ['p2', 'p3'])
  // A reopened answer keeps it: its card no longer acts.
  const parts = [table(refs), card]
  assert.doesNotMatch(client.answer({ parts, language: 'en-US' }), /data-component="table"/)
  assert.match(client.answer({ parts, language: 'en-US', inactive: true }), /data-component="table"/)
})

test('a rejection with the user\'s own reason opens on its confirming question, filled in', async () => {
  const client = await loadClient()
  const props = cardProps({ reason: 'we have enough' })
  assert.ok(safeParsePartProps('record_actions', props).success)
  const markup = client.recordCard({ props, language: 'en-US' })
  assert.match(markup, /data-testid="ai-v2-record-confirm" data-action="reject"/)
  assert.match(markup, /<textarea[^>]*>we have enough<\/textarea>/)
  assert.doesNotMatch(markup, /data-testid="ai-v2-record-confirm-button"[^>]*disabled=""/)
})

test('the record card shows each step as a button, and a step past submitting asks a second, inline Confirm that says what will happen', async () => {
  const client = await loadClient()
  const idle = client.recordCard({ props: cardProps(), language: 'en-US' })
  assert.deepEqual(buttons(idle), ['approve:Approve', 'reject:Reject'])
  assert.doesNotMatch(idle, /data-testid="ai-v2-record-confirm"/)
  assert.match(idle, /data-business-id="PR-0231"/)
  assert.match(idle, /data-testid="ai-v2-record-details"[^>]*>300 pcs of LDM-002 · Northstar Electronics · [^<]*1,200\.00</)
  assert.doesNotMatch(idle, CJK)
  const approve = client.recordCard({ props: cardProps(), language: 'en-US', initialConfirm: 'approve' })
  assert.match(approve, /data-testid="ai-v2-record-confirm" data-action="approve"[^]*Approve PR-0231 for 300 pcs of LDM-002 from Northstar Electronics\?[^]*data-testid="ai-v2-record-confirm-button"[^>]*>Confirm approval</)
  assert.deepEqual(buttons(approve), [])
  assert.match(approve, /data-testid="ai-v2-record-back"/)
  // Rejecting asks for the reason, and its Confirm waits for one.
  const reject = client.recordCard({ props: cardProps(), language: 'en-US', initialConfirm: 'reject' })
  assert.match(reject, /Reject PR-0231 for 300 pcs of LDM-002 from Northstar Electronics\? The requester sees your reason\./)
  assert.match(reject, /data-testid="ai-v2-record-reason"/)
  assert.match(reject, /data-testid="ai-v2-record-confirm-button"[^>]*disabled=""/)
  // An approved request: the order only. A card saved before A7 that still
  // lists an RFQ step does not draw it (design audit L1-01).
  const approved = cardProps({ record: cardRecord({ status: 'approved', lineCount: 2 }), actions: ['create_rfq', 'create_po'], path: { recommendation: 'rfq', reasons: ['amount_over_rfq_threshold'] } })
  const order = client.recordCard({ props: approved, language: 'en-US' })
  assert.deepEqual(buttons(order), ['create_po:Create purchase order'])
  assert.doesNotMatch(order, /Request quotes/)
  assert.match(client.recordCard({ props: approved, language: 'en-US', initialConfirm: 'create_po' }), /Turn PR-0231 into a purchase order for 2 lines from Northstar Electronics\?/)
  // An order: mark it issued says FlowChain sends nothing.
  const issue = cardProps({ record: cardRecord({ ref: ref('purchase_order', 'PO-009'), type: 'purchase_order', status: 'approved', suppliers: ['Summit Packaging'] }), allowed: ['issue'], actions: ['issue'], path: undefined })
  assert.match(client.recordCard({ props: issue, language: 'en-US', initialConfirm: 'issue' }), /Mark PO-009 \(300 pcs of LDM-002 from Summit Packaging\) as issued\? FlowChain records the issue; you send the PO to the supplier\./)
  // Submitting a draft is one click, as in the request form; its Confirm never shows.
  const draft = cardProps({ record: cardRecord({ status: 'draft' }), allowed: ['submit'], actions: ['submit'], path: undefined })
  assert.deepEqual(buttons(client.recordCard({ props: draft, language: 'en-US', initialConfirm: 'submit' })), ['submit:Submit for approval'])
  // Chinese follows the answer.
  const zh = client.recordCard({ props: cardProps(), language: 'zh-CN', initialConfirm: 'approve' })
  assert.match(zh, /批准 PR-0231（LDM-002 300 件，供应商 Northstar Electronics）？[^]*确认批准/)
})

test('a step posts its route with the record\'s version and the card\'s key; a replay or a conflict reads the record again; an error is worded by its code', async () => {
  const client = await loadClient()
  const record = cardRecord()
  const posts = []
  const gets = []
  const get = async (url) => { gets.push(url); return { id: 'PR-0231', status: 'converted', version: 5 } }
  const run = (action, state, answer, extra = {}) => client.runRecordAction({ record: extra.record || record, cardId: CARD, state, action, reason: extra.reason, get, post: async (url, body) => { posts.push([url, body]); if (answer instanceof Error) throw answer; return answer } })

  const approved = await run('approve', { status: 'submitted', version: 3 }, { id: 'PR-0231', status: 'approved', version: 4 })
  assert.deepEqual(posts.at(-1), ['/api/procurement/requests/PR-0231/approve', { expectedVersion: 3, idempotencyKey: `ai-action:${CARD}:approve:v3` }])
  assert.deepEqual(approved, { status: 'done', record: { status: 'approved', version: 4 }, step: { actionId: `${CARD}:approve:v3`, action: 'approve', created: [] } })
  await run('reject', { status: 'submitted', version: 3 }, { id: 'PR-0231', status: 'rejected', version: 4 }, { reason: '  Over budget ' })
  assert.deepEqual(posts.at(-1), ['/api/procurement/requests/PR-0231/reject', { expectedVersion: 3, idempotencyKey: `ai-action:${CARD}:reject:v3`, reason: 'Over budget' }])
  await run('submit', { status: 'draft', version: 1 }, { id: 'PR-0231', status: 'submitted', version: 2 })
  assert.deepEqual(posts.at(-1), ['/api/procurement/requests/PR-0231/submit', { expectedVersion: 1, idempotencyKey: `ai-action:${CARD}:submit:v1` }])
  // Ordering: the direct purchase order route; the orders it made come back as chips.
  const ordered = await run('create_po', { status: 'approved', version: 4 }, { purchaseRequestId: 'PR-0231', purchaseRequest: { id: 'PR-0231', status: 'converted', version: 5 }, createdPurchaseOrders: [{ id: 'PO-7A1B2C3D', orderNumber: 'PO-7A1B2C3D', status: 'approved' }] })
  assert.deepEqual(posts.at(-1), ['/api/procurement/requests/PR-0231/direct-purchase-order', { expectedVersion: 4, idempotencyKey: `ai-action:${CARD}:create_po:v4` }])
  assert.deepEqual(ordered.step.created, [ref('purchase_order', 'PO-7A1B2C3D')])
  assert.deepEqual(ordered.record, { status: 'converted', version: 5 })
  const quoted = await run('create_rfq', { status: 'approved', version: 4 }, { purchaseRequest: { id: 'PR-0231', status: 'approved', version: 5 }, rfq: { id: 'RFQ-3C4D5E6F', status: 'draft' } })
  assert.equal(posts.at(-1)[0], '/api/procurement/requests/PR-0231/rfqs')
  assert.deepEqual([quoted.step.created, quoted.record], [[ref('rfq', 'RFQ-3C4D5E6F')], { status: 'approved', version: 5 }])
  const order = cardRecord({ ref: ref('purchase_order', 'PO-009'), type: 'purchase_order', status: 'approved', version: 4 })
  const issued = await run('issue', { status: 'approved', version: 4 }, { entityId: 'PO-009', status: 'issued', entityVersion: 5, purchaseOrder: { id: 'PO-009', status: 'issued', version: 5 } }, { record: order })
  assert.deepEqual(posts.at(-1), ['/api/procurement/orders/PO-009/issue', { expectedVersion: 4, idempotencyKey: `ai-action:${CARD}:issue:v4` }])
  assert.deepEqual(issued.record, { status: 'issued', version: 5 })
  // A second click, or a retry after a lost answer, replays the step: the record is read again.
  const replay = await run('approve', { status: 'submitted', version: 3 }, { id: 'PR-0231', status: 'approved', version: 4, idempotentReplay: true })
  assert.deepEqual([replay.status, replay.record, gets.at(-1)], ['done', { status: 'converted', version: 5 }, '/api/procurement/requests/PR-0231'])
  // Changed since the card was shown: read again, nothing taken.
  const changed = await run('approve', { status: 'submitted', version: 3 }, Object.assign(new Error('changed'), { code: 'VERSION_CONFLICT', status: 409 }))
  assert.deepEqual(changed, { status: 'changed', record: { status: 'converted', version: 5 }, now: { ...record, status: 'converted', version: 5 }, code: 'VERSION_CONFLICT' })
  // Any other error is worded from its code, never the server's message.
  const denied = await run('approve', { status: 'submitted', version: 3 }, Object.assign(new Error('Keine Berechtigung'), { code: 'AUTHORIZATION_PERMISSION_DENIED', status: 403 }))
  assert.deepEqual(denied, { status: 'failed', code: 'AUTHORIZATION_PERMISSION_DENIED' })
  assert.equal(client.recordActionErrorText(denied.code, 'en-US'), 'Your role cannot take this step.')
  assert.equal(client.recordActionErrorText(denied.code, 'zh-CN'), '你的角色无权执行此操作。')
  assert.equal(client.recordActionErrorText('REJECT_REASON_REQUIRED', 'en-US'), 'Enter a reason to reject.')
  assert.equal(client.recordActionErrorText('SOMETHING_NEW', 'en-US'), 'This step did not work. Try again, or open the record.')
  assert.equal(client.recordActionErrorText('', 'en-US'), 'This step did not work. Try again, or open the record.')
})

// Review 2026-12-31: after someone changed a record, its line kept the old
// quantity and amount, ticked, and the next click approved the new ones.
test('a record someone changed is shown with what it holds now', async () => {
  const client = await loadClient()
  const record = cardRecord({ neededBy: '2027-01-06' })
  // As GET /api/procurement/requests/:id gives it.
  const request = client.recordNow(record, {
    status: 'submitted', version: 4, defaultCurrency: 'USD', totalAmount: 2000, requiredDate: '2027-01-09',
    lines: [{ sku: 'LDM-002', itemName: 'Temperature Sensor', quantity: 500, unit: 'pcs', needByDate: '2027-01-09', supplierSnapshot: { supplierName: 'Northstar Electronics' } }],
  })
  assert.deepEqual([request.version, request.lines[0].quantity, request.amount, request.neededBy, request.lineCount], [4, 500, { amount: 2000, currency: 'USD' }, '2027-01-09', 1])
  assert.match(client.recordBatch({ props: { cardId: CARD, action: 'approve', records: [request, cardRecord({ ref: ref('purchase_request', 'PR-0240') })] }, language: 'en-US' }), /data-record="PR-0231"[^]*500 pcs[^<]*2,000\.00/)
  // As GET /api/procurement/orders/:id gives it; an amount the card did not show stays out.
  const order = client.recordNow(cardRecord({ ref: ref('purchase_order', 'PO-009'), type: 'purchase_order', status: 'approved', amount: undefined }), {
    status: 'approved', version: 5, currency: 'GBP', totalAmount: '19.6000', supplierSnapshot: { supplierName: 'Summit Packaging' }, lines: [{ sku: '22951', itemName: 'Cake Cases', orderedQuantity: '70.0000', quantity: '70.0000', unit: 'pcs' }],
  })
  assert.deepEqual([order.suppliers, order.lines, order.amount], [['Summit Packaging'], [{ sku: '22951', name: 'Cake Cases', quantity: 70, unit: 'pcs' }], undefined])
})

test('rejecting several has one reason, the user\'s own, and never an approve button', async () => {
  const client = await loadClient()
  const two = [cardRecord(), cardRecord({ ref: ref('purchase_request', 'PR-0240') })]
  const props = (over = {}) => ({ cardId: CARD, source: 'toolu_01', action: 'reject', records: two, reason: 'we have enough', ...over })
  assert.ok(safeParsePartProps('record_batch', props()).success)
  assert.ok(!safeParsePartProps('record_batch', props({ action: 'approve' })).success, 'a reason goes with a rejection')
  const card = client.recordBatch({ props: props(), language: 'en-US' })
  assert.match(card, /Requests to reject/)
  assert.match(card, /data-testid="ai-v2-batch-reason-all"[^>]*value="we have enough"/)
  assert.match(card, /data-testid="ai-v2-batch-button"[^>]*>Reject 2</)
  assert.doesNotMatch(card, /Approve/)
  // No reason yet: the button waits for one.
  assert.match(client.recordBatch({ props: props({ reason: undefined }), language: 'en-US' }), /data-testid="ai-v2-batch-button"[^>]*disabled=""/)
  const asking = client.recordBatch({ props: props(), language: 'zh-CN', initialConfirm: true })
  assert.match(asking, /驳回勾选的 2 张？各申请人都会看到这个原因。[^]*确认驳回/)
})

test('after a step the card offers what the new status allows, and shows what it did when the answer is shown again', async () => {
  const client = await loadClient()
  const props = cardProps()
  // Approved: the next step is ordering it, never an RFQ (A7), whatever an older card's path says; once ordered, nothing more.
  assert.deepEqual(client.cardActions(props, { status: 'approved', version: 4 }, false), ['create_po'])
  assert.deepEqual(client.cardActions({ ...props, path: { recommendation: 'rfq', reasons: [] } }, { status: 'approved', version: 4 }, false), ['create_po'])
  assert.deepEqual(client.cardActions(props, { status: 'approved', version: 5 }, true), [])
  assert.deepEqual(client.cardActions({ ...props, allowed: ['approve', 'reject'] }, { status: 'approved', version: 4 }, false), [])
  const receipt = { type: 'purchase_request', id: 'PR-0231', status: 'converted', version: 5, steps: [
    { actionId: `${CARD}:approve:v3`, action: 'approve', created: [] },
    { actionId: `${CARD}:create_po:v4`, action: 'create_po', created: [ref('purchase_order', 'PO-7A1B2C3D')] },
  ] }
  const markup = client.recordCard({ props, language: 'en-US', receipt })
  assert.match(markup, /data-testid="ai-v2-record-actions" data-card-id="thr_7f2c:msg_19:p2" data-status="converted"/)
  assert.deepEqual([...markup.matchAll(/data-testid="ai-v2-record-done" data-action="([a-z_]+)"/g)].map((match) => match[1]), ['approve', 'create_po'])
  assert.match(markup, /You created the purchase order:[^]*data-business-id="PO-7A1B2C3D"/)
  assert.deepEqual(buttons(markup), [])
  // The answer renders the card in place.
  const answer = client.answer({ parts: [ui('p2', 'record_actions', props, [ref('purchase_request', 'PR-0231')])], language: 'en-US' })
  assert.match(answer, /data-part-id="p2" data-component="record_actions"[^]*data-testid="ai-v2-record-actions"/)
})

// ----------------------------------------------------------- reorder point card

const pointRow = (over = {}) => ({ ref: ref('item', 'ITEM-001', 'LDM-001'), name: 'Load Cell', unit: 'pcs', version: 4, recorded: 285, suggested: 310, value: 310, ...over })
const pointProps = (rows = [pointRow()]) => ({ cardId: 'thr_7f2c:msg_19:p2', rows })

test('the reorder point card shows the recorded and suggested values with one Save, in both languages', async () => {
  assert.ok(safeParsePartProps('reorder_points', pointProps()).success)
  assert.ok(!safeParsePartProps('reorder_points', pointProps([])).success)
  assert.ok(!safeParsePartProps('reorder_points', pointProps([pointRow(), pointRow()])).success)
  assert.ok(!safeParsePartProps('reorder_points', pointProps([pointRow({ value: 0 })])).success)
  const client = await loadClient()
  const one = client.pointCard({ props: pointProps(), language: 'en-US' })
  assert.match(one, /Now 285</)
  assert.match(one, /data-testid="ai-v2-reorder-point-value"[^>]*aria-label="New reorder point of LDM-001 \(pcs\)"[^>]*value="310"/)
  // The field starts at the suggestion, which is then not said beside it; with
  // another number in the field it is.
  assert.doesNotMatch(one, /ai-v2-reorder-point-suggested/)
  const typed = client.pointCard({ props: pointProps([pointRow({ value: 400 })]), language: 'en-US' })
  assert.match(typed, /data-testid="ai-v2-reorder-point-suggested"[^>]*>Suggested 310</)
  assert.match(one, /data-testid="ai-v2-reorder-points-save"[^>]*>Save reorder point</)
  assert.doesNotMatch(one, /type="checkbox"/)
  // Several items: each with its own tick, one Save for all that would change.
  const two = pointProps([pointRow(), pointRow({ ref: ref('item', 'ITEM-002', 'LDM-002'), recorded: null, suggested: null, value: null, unit: null })])
  const many = client.pointCard({ props: two, language: 'en-US' })
  assert.equal(count(many, /type="checkbox"/g), 2)
  assert.match(many, /Not set</)
  const zh = client.pointCard({ props: pointProps([pointRow({ value: 400 })]), language: 'zh-CN' })
  assert.match(zh, /当前 285</)
  assert.match(zh, /建议 310</)
  assert.match(zh, />保存再订货点</)
  // The new point reaches the item's order-up-to level: said, as on the Reorder list.
  const level = (orderUpTo, language = 'en-US') => client.pointCard({ props: pointProps([pointRow({ orderUpTo })]), language })
  assert.match(level(310), /data-testid="ai-v2-reorder-point-level"[^>]*>The order-up-to level 310 pcs is not above the new point\./)
  assert.match(level(300, 'zh-CN'), /补货目标库存 300[^<]*不高于新的再订货点/)
  for (const fine of [311, null, undefined]) assert.doesNotMatch(level(fine), /ai-v2-reorder-point-level/)
  assert.ok(safeParsePartProps('reorder_points', pointProps([pointRow({ orderUpTo: 310 })])).success)
  // Nothing to change: Save is off.
  assert.match(client.pointCard({ props: pointProps([pointRow({ suggested: 285, value: 285 })]), language: 'en-US' }), /data-testid="ai-v2-reorder-points-save" disabled=""/)
  // Already saved, shown again: what changed, and no Save.
  const saved = client.pointCard({ props: pointProps(), language: 'en-US', receipt: { saved: [{ id: 'ITEM-001', from: 285, to: 310, version: 5, actionId: 'x' }] } })
  assert.match(saved, /data-testid="ai-v2-reorder-point-saved"[^>]*>285 → 310 pcs · Saved</)
  assert.doesNotMatch(saved, /ai-v2-reorder-points-save"/)
  // In a saved conversation the card no longer acts.
  const inactive = client.answer({ parts: [ui('p2', 'reorder_points', pointProps(), [ref('item', 'ITEM-001', 'LDM-001')])], language: 'en-US', inactive: true })
  assert.match(inactive, /ai-v2-inactive-card/)
  assert.doesNotMatch(inactive, /ai-v2-reorder-points"/)
})

test('the invitation card writes the RFQ page\'s note for each supplier, to edit and copy', async () => {
  const props = {
    ref: ref('rfq', 'RFQ-1', 'RFQ-202612-0001'), title: 'Sensors', dueDate: '2026-12-30',
    lines: [{ label: 'LDM-002 · Temperature Sensor', quantity: 1300, unit: 'pcs', needBy: '2027-01-15' }],
    suppliers: [{ id: 'SUP-001', name: 'Acme Components' }, { id: 'SUP-005', name: 'Northstar Electronics' }],
  }
  assert.ok(safeParsePartProps('rfq_invitations', props).success)
  assert.ok(!safeParsePartProps('rfq_invitations', { ...props, suppliers: [] }).success)
  const client = await loadClient()
  const answer = (over = {}) => client.answer({ parts: [ui('p2', 'rfq_invitations', props, [props.ref])], language: 'en-US', ...over })
  const card = answer()
  assert.match(card, /Hello Acme Components,/)
  assert.match(card, /quote for RFQ-202612-0001 \(Sensors\):/)
  assert.match(card, /- LDM-002 · Temperature Sensor: 1,300 pcs, needed by Jan 15, 2027/)
  assert.match(card, /payment terms by Dec 30, 2026\./)
  assert.equal(count(card, /<option/g), 4)
  assert.match(card, /data-testid="ai-v2-invite-copy"[^>]*>Copy invitation</)
  assert.match(card, /FlowChain sends nothing; send it to the supplier yourself\./)
  const zh = answer({ language: 'zh-CN' })
  assert.match(zh, /Acme Components，您好：/)
  assert.match(zh, /复制邀请邮件/)
  // A supplier asked before a reply date that has passed gets the reminder.
  const late = { ...props, dueDate: '2020-01-10', suppliers: [{ ...props.suppliers[0], askedAt: '2020-01-02T09:00:00.000Z' }] }
  assert.ok(safeParsePartProps('rfq_invitations', late).success)
  const copy = { number: String, day: (value) => value, timezone: 'UTC', workspaceToday: '2020-01-12' }
  const reminder = client.requestNote(late, late.suppliers[0], 'en-US', copy)
  assert.equal(reminder.kind, 'reminder')
  assert.match(reminder.text, /We asked for your quote for RFQ-202612-0001 \(Sensors\) by 2020-01-10 and have not received it yet:/)
  assert.equal(client.requestNote(late, props.suppliers[1], 'en-US', copy).kind, 'invitation')
  // One supplier needs no picker, and a saved conversation's card no longer acts.
  const one = client.answer({ parts: [ui('p2', 'rfq_invitations', { ...props, suppliers: props.suppliers.slice(0, 1) }, [props.ref])], language: 'en-US' })
  assert.equal(count(one, /<option/g), 2)
  assert.match(answer({ inactive: true }), /ai-v2-inactive-card/)
})

test('the invoice card shows the invoice, its open differences and the steps its page allows', async () => {
  const props = { ref: ref('supplier_invoice', 'BILL-1', 'NS-1001'), steps: ['review'] }
  assert.ok(safeParsePartProps('invoice_actions', props).success)
  assert.ok(!safeParsePartProps('invoice_actions', { ...props, steps: [] }).success)
  assert.ok(!safeParsePartProps('invoice_actions', { ...props, steps: ['pay'] }).success)
  const client = await loadClient()
  // The card loads on its own; until then it names the invoice.
  const loading = client.answer({ parts: [ui('p2', 'invoice_actions', props, [props.ref])], language: 'en-US' })
  assert.match(loading, /data-testid="ai-v2-invoice-actions" data-business-id="BILL-1"/)
  assert.match(loading, /NS-1001/)
  assert.match(client.answer({ parts: [ui('p2', 'invoice_actions', props, [props.ref])], language: 'en-US', inactive: true }), /ai-v2-inactive-card/)

  const difference = (status, over = {}) => ({ id: 'EX-1', matchLineId: 'ML-1', exceptionType: 'price', status, expectedValue: '10', actualValue: '12', varianceValue: '2', currency: 'USD', version: 1, ...over })
  const invoice = (over = {}, exceptions = [difference('open')]) => ({
    id: 'BILL-1', invoiceNumber: 'NS-1001', supplierName: 'Northstar Electronics', totalAmount: '24.0000', currency: 'USD', status: 'exception', version: 3, availableActions: [],
    lines: [{ id: 'IL-1', sku: 'LDM-002', unit: 'pcs' }], match: { status: 'exception', lines: [{ id: 'ML-1', supplierInvoiceLineId: 'IL-1', invoiceQuantity: '2' }], exceptions }, ...over,
  })
  const card = (initial) => client.invoiceCard({ invoiceRef: props.ref, initial })
  const review = card(invoice())
  assert.match(review, /Northstar Electronics · \$24\.00/)
  assert.match(review, /1 line difference to review\./)
  assert.match(review, /data-testid="exception-approve-EX-1"[^>]*>Approve difference</)
  assert.match(review, /data-testid="exception-reject-EX-1"/)
  // No Approve for the invoice while a difference is open, and nothing says it is done.
  assert.doesNotMatch(review, /ai-v2-invoice-approve|No step left/)
  // Every difference approved: Approve is next, and it asks once more.
  const ready = card(invoice({ availableActions: ['approve', 'cancel'] }, [difference('approved', { resolution: 'Agreed' })]))
  assert.match(ready, /Variance approved, ready to approve/)
  assert.match(ready, /data-testid="ai-v2-invoice-approve"/)
  assert.doesNotMatch(ready, /data-testid="ai-v2-invoice-approve" data-one-step/)
  assert.doesNotMatch(ready, /Cancel supplier invoice/)
  assert.match(card(invoice({ status: 'submitted', match: null, availableActions: ['match'] })), /data-testid="ai-v2-invoice-match" data-one-step="true"[^>]*>Match</)
  assert.match(card(invoice({ status: 'approved', match: null })), /No step left for you here\./)
  // A possible duplicate that approval waits for is dismissed here too; one already dismissed is left out.
  const flag = (id, status) => ({ kind: 'possible', status, otherInvoiceId: id, daysApart: 0, otherInvoice: { id, invoiceNumber: id, invoiceDate: '2026-12-01', totalAmount: '24', currency: 'USD', status: 'approved', version: 1 } })
  const duplicateChecks = { windowDays: 7, openCount: 1, flags: [flag('NS-0990', 'open'), flag('NS-0980', 'dismissed')], reviews: [], notChecked: ['no_date'], possibleHidden: true }
  const flagged = card(invoice({ status: 'matched', match: null, duplicateChecks, availableActions: ['approve', 'dismiss_duplicate'] }))
  assert.match(flagged, /NS-0990/)
  assert.match(flagged, /data-testid="duplicate-dismiss-possible"/)
  assert.doesNotMatch(flagged, /NS-0980|duplicate-not-checked|duplicate-amount-hidden|duplicate-window/)
  // An amount the role cannot see is left out, never 0.
  assert.doesNotMatch(card(invoice({ totalAmount: null })), /\$0/)
})

test('the customer invoice card shows what it bills and the one step its page offers now', async () => {
  const props = { ref: ref('customer_invoice', 'CINV-1', 'CI-202612-0007'), steps: ['issue'] }
  assert.ok(safeParsePartProps('invoice_actions', props).success)
  const client = await loadClient()
  const loading = client.answer({ parts: [ui('p2', 'invoice_actions', props, [props.ref])], language: 'en-US' })
  assert.match(loading, /data-testid="ai-v2-invoice-actions" data-business-id="CINV-1"/)
  assert.match(loading, /Customer invoice/)
  const invoice = (over = {}) => ({ id: 'CINV-1', invoiceNumber: 'CI-202612-0007', customerName: 'Fabrikam', salesOrderNumber: 'SO-1001', dueDate: '2027-01-20', totalAmount: '125.0000', currency: 'USD', status: 'approved', version: 2, availableActions: ['issue', 'cancel'], lines: [{ id: 'L1', sku: 'SKU-1', quantity: '10.0000', unit: 'pcs', lineAmount: '125.0000' }], ...over })
  const card = (initial) => client.customerInvoiceCard({ invoiceRef: props.ref, initial })
  const issue = card(invoice())
  assert.match(issue, /Fabrikam · \$125\.00 · SO-1001 · due /)
  assert.match(issue, /SKU-1<\/span> <span[^>]*>10 pcs<\/span><\/span><span[^>]*>\$125\.00</)
  assert.match(issue, /data-testid="ai-v2-customer-invoice-issue" data-one-step="true"[^>]*>Issue/)
  assert.doesNotMatch(issue, /ai-v2-customer-invoice-(submit|approve)|Cancel/)
  assert.match(card(invoice({ status: 'issued', paymentStatus: 'to_be_paid', availableActions: [] })), /Waiting for the customer&#x27;s payment/)
  assert.doesNotMatch(card(invoice({ status: 'issued', paymentStatus: 'to_be_paid', availableActions: [] })), /ai-v2-customer-invoice-remind/)
  // Past due: the reminder for every invoice this customer has past due.
  const overdue = card(invoice({ status: 'issued', paymentStatus: 'to_be_paid', availableActions: [], pastDue: { count: 2, total: '225.0000', invoices: [{ id: 'CINV-0', invoiceNumber: 'CI-202611-0003', dueDate: '2026-12-01', originalAmount: '150.0000', outstandingAmount: '100.0000' }, { id: 'CINV-1', invoiceNumber: 'CI-202612-0007', dueDate: '2026-12-20', originalAmount: '125.0000', outstandingAmount: '125.0000' }] } }))
  assert.match(overdue, /ai-v2-customer-invoice-remind"[^>]*>Copy payment reminder</)
  assert.match(overdue, /- CI-202611-0003: \$100\.00 left of \$150\.00, due Dec 1, 2026\n- CI-202612-0007: \$125\.00, due Dec 20, 2026\n\nTotal: \$225\.00\./)
  assert.match(card(invoice({ status: 'issued', paymentStatus: 'settled', availableActions: [] })), /No step left for you here\./)
  // Amounts the role cannot see are left out, never 0.
  assert.doesNotMatch(card(invoice({ totalAmount: null, lines: [{ id: 'L1', sku: 'SKU-1', quantity: '10', unit: 'pcs', lineAmount: null }] })), /\$/)
})

test('the RFQ card sets the quotes side by side, chooses none, and goes on to the order', async () => {
  const props = { ref: ref('rfq', 'RFQ-1', 'RFQ-202612-0001'), steps: ['award'], later: ['order'], invitation: null }
  assert.ok(safeParsePartProps('rfq_actions', props).success)
  assert.ok(!safeParsePartProps('rfq_actions', { ...props, steps: [] }).success)
  assert.ok(!safeParsePartProps('rfq_actions', { ...props, steps: ['cancel'] }).success)
  const client = await loadClient()
  const loading = client.answer({ parts: [ui('p2', 'rfq_actions', props, [props.ref])], language: 'en-US' })
  assert.match(loading, /data-testid="ai-v2-rfq-actions" data-business-id="RFQ-1"/)
  assert.match(loading, /RFQ-202612-0001/)
  assert.match(client.answer({ parts: [ui('p2', 'rfq_actions', props, [props.ref])], language: 'en-US', inactive: true }), /ai-v2-inactive-card/)

  const quote = (id, supplierName, price, over = {}) => ({
    quotationId: `Q-${id}`, supplierId: id, supplierName, comparisonEligibility: 'eligible',
    latestRevision: { revisionId: `R-${id}`, revisionNumber: 1, currency: 'USD', quotedAmount: `${price * 100}.0000`, deliveryDate: null, paymentTerms: null, lines: [{ rfqLineId: 'RL-1', lineAuthorityState: 'exact_target_rfq_line', quantity: '100.0000', unit: 'pcs', unitPrice: `${price}.0000`, deliveryDate: '2027-01-12T00:00:00.000Z' }] }, ...over,
  })
  const comparison = (over = {}) => ({ rfqId: 'RFQ-1', rfqTitle: 'Sensors', rfqStatus: 'collecting_quotes', comparisonAvailability: 'side_by_side_available', lines: [{ rfqLineId: 'RL-1', unit: 'pcs' }], responses: [quote('SUP-001', 'Acme', 12), quote('SUP-002', 'Northstar', 14)], ...over })
  const participant = (supplierId, supplierName, status = 'invited_internal') => ({ supplierId, supplierName, status })
  const record = { id: 'RFQ-1', version: 2, lines: [{ id: 'RL-1', sku: 'SKU-1', itemName: 'Load cell', quantity: 100, unit: 'pcs' }], quotations: [], suppliers: { knownParticipants: [participant('SUP-001', 'Acme'), participant('SUP-002', 'Northstar')] } }
  const ALL = ['open', 'quote', 'award', 'order']
  const card = (over = {}, { award = null, orders = [], asked = null, ...rest } = {}) => client.rfqCard({ rfqRef: props.ref, steps: ALL, invitation: null, initial: { record: asked ? { ...record, suppliers: { knownParticipants: asked } } : record, comparison: comparison(over), award, orders }, ...rest })
  const choose = card()
  assert.equal((choose.match(/data-testid="ai-v2-rfq-quote"/g) || []).length, 2)
  assert.match(choose, /Acme<\/span><span class="tabular-nums">\$1,200\.00</)
  assert.match(choose, /100 pcs at \$12\.00 · delivery /)
  // The lowest total is named once; no quote is ticked for the user, and
  // nothing can be recorded before they choose.
  assert.equal((choose.match(/ai-v2-rfq-lowest/g) || []).length, 1)
  assert.doesNotMatch(choose, /checked=""|ai-v2-rfq-award|ai-v2-rfq-reason|rfq-create-po-button|No step left/)
  // One line needs no line by line view; several do.
  assert.doesNotMatch(choose, /Compare line by line/)
  assert.match(card({ lines: [{ rfqLineId: 'RL-1' }, { rfqLineId: 'RL-2' }] }), /href="\/app\/procurement\/rfq\/RFQ-1\/comparison"[^>]*>Compare line by line</)
  // The day recorded for the quote stands unless a line is later; without one
  // it is the last line's, unsaid while a line has no day.
  const deliveredOn = (deliveryDate, ...lines) => client.quoteDeliveryDay({ deliveryDate, lines: lines.map((day) => ({ deliveryDate: day })) })
  assert.deepEqual([deliveredOn(null, '2030-02-20', '2030-02-06'), deliveredOn('2030-02-10', '2030-02-06', null), deliveredOn('2030-02-20T00:00:00.000Z'), deliveredOn('2030-03-01', '2030-02-06'), deliveredOn('2030-02-01', '2030-02-06')], ['2030-02-20', '2030-02-10', '2030-02-20', '2030-03-01', '2030-02-06'])
  assert.deepEqual([deliveredOn(null, '2030-02-20', ''), deliveredOn(null), client.quoteDeliveryDay(null)], ['', '', ''])
  // Quotes that cannot be awarded are named, never offered.
  const partial = card({ responses: [quote('SUP-001', 'Acme', 12), quote('SUP-003', 'Baltic', 9, { comparisonEligibility: 'incomplete_coverage' })] })
  assert.match(partial, /Quote not complete: Baltic</)
  assert.equal((partial.match(/data-testid="ai-v2-rfq-quote"/g) || []).length, 1)
  // Who has not quoted is named, with the invitation a click away.
  const invitation = { title: null, dueDate: null, lines: [{ label: 'Sensor', quantity: 100, unit: 'pcs', needBy: null }], suppliers: [{ id: 'SUP-002', name: 'Northstar' }, { id: 'SUP-005', name: 'Baltic' }] }
  const three = [participant('SUP-001', 'Acme'), participant('SUP-002', 'Northstar'), participant('SUP-005', 'Baltic'), participant('SUP-006', 'Declined Ltd', 'declined')]
  const waiting = card({}, { invitation, asked: three })
  assert.match(waiting, /No quote yet<\/span>[^]*data-testid="ai-v2-rfq-invite" aria-expanded="false"/)
  assert.match(waiting, />Baltic<\/span><button[^>]*data-testid="ai-v2-rfq-quote-record" data-business-id="SUP-005"[^>]*>Record quote</)
  assert.equal((waiting.match(/ai-v2-rfq-quote-record/g) || []).length, 1)
  assert.doesNotMatch(waiting, /ai-v2-invite-copy|Declined Ltd/)
  // For a role that cannot record a quote it names them only.
  const named = card({}, { invitation, asked: three, steps: ['award'] })
  assert.match(named, /No quote yet: Baltic</)
  assert.doesNotMatch(named, /ai-v2-rfq-quote-record/)

  // A draft shows what it asks for and is opened first; nothing is quoted yet.
  const draft = card({ rfqStatus: 'draft', responses: [] }, { invitation })
  assert.match(draft, /data-testid="ai-v2-rfq-open-step"[^]*SKU-1 · Load cell<\/span><span class="tabular-nums"[^>]*>100 pcs</)
  assert.match(draft, /data-testid="ai-v2-rfq-open"[^>]*>Open RFQ</)
  assert.match(draft, /No quote yet: Acme, Northstar</)
  assert.doesNotMatch(draft, /ai-v2-rfq-quote|ai-v2-invite-copy|No step left/)
  // Open without a quote: the invitation is written out, each quote a click away.
  const open = card({ rfqStatus: 'open', responses: [] }, { invitation })
  assert.equal((open.match(/ai-v2-rfq-quote-record/g) || []).length, 2)
  assert.match(open, /data-testid="ai-v2-rfq-invite" aria-expanded="true"/)
  assert.match(open, /ai-v2-invite-copy/)
  assert.doesNotMatch(open, /data-testid="ai-v2-rfq-open"|No step left/)
  // A buyer sees the quotes and who chooses between them, with nothing to tick.
  const buyer = card({}, { steps: ['open', 'quote', 'order'] })
  assert.equal((buyer.match(/data-testid="ai-v2-rfq-quote"/g) || []).length, 2)
  assert.match(buyer, /A manager or administrator chooses the quote\./)
  assert.doesNotMatch(buyer, /type="radio"/)

  // Awarded: who, how much and why, then the order for a role that may create it.
  const award = { supplierId: 'SUP-002', quotedAmount: '1400.0000', currency: 'USD', decisionReason: 'Delivers a week earlier.' }
  const awarded = card({}, { award })
  assert.match(awarded, /Awarded to Northstar<\/span><span class="tabular-nums">\$1,400\.00</)
  assert.match(awarded, /Delivers a week earlier\./)
  assert.match(awarded, /data-testid="rfq-create-po-button"[^>]*>.*Create purchase order</)
  assert.doesNotMatch(awarded, /ai-v2-rfq-quotes/)
  const elsewhere = card({}, { award, steps: ['award'] })
  assert.doesNotMatch(elsewhere, /rfq-create-po-button/)
  assert.match(elsewhere, /A buyer or manager creates the purchase order\./)
  const ordered = card({ rfqStatus: 'closed' }, { award, orders: [ref('purchase_order', 'PO-9', 'PO-202612-0009')] })
  assert.match(ordered, /data-testid="ai-v2-rfq-orders"[^]*PO-202612-0009/)
  assert.doesNotMatch(ordered, /rfq-create-po-button|No step left/)
  assert.match(card({ rfqStatus: 'cancelled' }), /No step left for you here\./)
})

test('the sales order card shows what each next step takes, and only the steps the order allows', async () => {
  const props = { ref: ref('sales_order', 'SO-1', 'SO-1001'), steps: ['reserve'] }
  assert.ok(safeParsePartProps('sales_order_actions', props).success)
  assert.ok(!safeParsePartProps('sales_order_actions', { ...props, steps: [] }).success)
  assert.ok(!safeParsePartProps('sales_order_actions', { ...props, steps: ['cancel'] }).success)
  const client = await loadClient()
  const loading = client.answer({ parts: [ui('p2', 'sales_order_actions', props, [props.ref])], language: 'en-US' })
  assert.match(loading, /data-testid="ai-v2-sales-order-actions" data-business-id="SO-1"/)
  assert.match(loading, /SO-1001/)
  assert.match(client.answer({ parts: [ui('p2', 'sales_order_actions', props, [props.ref])], language: 'en-US', inactive: true }), /ai-v2-inactive-card/)
  // In a Chinese answer the card is Chinese under an English interface too
  // (2026-12-31: the answer said to click 预留 and the button read Reserve).
  assert.match(client.answer({ parts: [ui('p2', 'sales_order_actions', props, [props.ref])], language: 'zh-CN' }), /data-testid="ai-v2-sales-order-actions"[^>]*lang="zh-CN"[^]*销售订单/)

  const line = (n, over = {}) => ({ id: `L${n}`, sku: `SKU-${n}`, unit: 'pcs', orderedQuantity: '10.0000', unitPrice: '2.5000', remainingToReserve: '10.0000', ...over })
  const stock = (n, available) => ({ salesOrderLineId: `L${n}`, balances: [{ id: `B${n}`, warehouseId: 'Main', location: 'A-01', availableQuantity: available, selectable: true }] })
  const order = (over = {}, header = {}) => ({
    order: { id: 'SO-1', customerName: 'Fabrikam', promisedDate: '2026-12-30T12:00:00.000Z', currency: 'USD', workflowStatus: 'confirmed', reservationStatus: 'not_reserved', fulfillmentStatus: 'not_fulfilled', version: 3, ...header },
    lines: [line(1), line(2)], availability: [stock(1, '25.0000'), stock(2, '4.0000')], reservations: [], shipments: [], availableActions: { canReserve: true }, ...over,
  })
  const card = (initial, rest = {}) => client.salesOrderCard({ orderRef: props.ref, initial, ...rest })
  const reserve = card(order())
  assert.match(reserve, /Fabrikam · promised /)
  assert.match(reserve, /SKU-1<\/span><span[^>]*> Main \/ A-01<\/span><\/span><span[^>]*>10 pcs</)
  assert.match(reserve, /SKU-2<\/span><span[^>]*> Main \/ A-01<\/span><\/span><span[^>]*>4 pcs</)
  // What the stock cannot cover is said, never reserved.
  assert.match(reserve, /data-testid="ai-v2-sales-short"[^>]*>SKU-2: 6 pcs short</)
  assert.match(reserve, /data-testid="ai-v2-sales-reserve" data-one-step="true"/)
  assert.doesNotMatch(reserve, /ai-v2-sales-(confirm|ship|post)|No step left/)

  const draft = card(order({ availableActions: { canConfirm: true } }, { workflowStatus: 'draft' }))
  assert.match(draft, /data-testid="ai-v2-sales-confirm"[^>]*>Confirm order</)
  assert.match(draft, /\$2\.50<\/span>|\$2\.5<\/span>/)
  assert.doesNotMatch(draft, /ai-v2-sales-reserve|ai-v2-sales-short/)

  const reservations = [{ id: 'R1', salesOrderLineId: 'L1', warehouseId: 'Main', location: 'A-01', allocatableQuantity: '10.0000' }]
  const ship = card(order({ lines: [line(1, { remainingToReserve: '0.0000' })], availableActions: { canCreateShipment: true }, reservations }, { reservationStatus: 'fully_reserved' }))
  assert.match(ship, /Ready to ship/)
  assert.match(ship, /data-testid="ai-v2-sales-ship" data-one-step="true"[^>]*>Create shipment</)

  // Posting takes the goods out of stock, so it asks once more; only who may post it has the button.
  const waiting = order({ lines: [line(1, { remainingToReserve: '0.0000' })], availableActions: {}, shipments: [{ id: 'S1', shipmentNumber: 'DN-1', workflowStatus: 'ready', postingStatus: 'unposted' }, { id: 'S0', shipmentNumber: 'DN-0', workflowStatus: 'cancelled', postingStatus: 'unposted' }] }, { reservationStatus: 'fully_reserved' })
  const shipment = (canPost) => ({ shipment: { id: 'S1', shipmentNumber: 'DN-1', version: 1 }, lines: [{ sku: 'SKU-1', unit: 'pcs' }], allocations: [{ id: 'A1', sku: 'SKU-1', warehouseId: 'Main', location: 'A-01', quantity: '10.0000' }], availableActions: { canPost } })
  const post = card(waiting, { initialShipment: shipment(true) })
  assert.match(post, /Shipment DN-1, to post/)
  assert.match(post, /data-testid="ai-v2-sales-post"[^>]*>Post shipment</)
  assert.doesNotMatch(post, /data-testid="ai-v2-sales-post" data-one-step|DN-0/)
  const elsewhere = card(waiting, { initialShipment: shipment(false) })
  assert.doesNotMatch(elsewhere, /data-testid="ai-v2-sales-post"/)
  assert.match(elsewhere, /Someone who may post it/)

  assert.match(card(order({ availableActions: {} }, { workflowStatus: 'closed', fulfillmentStatus: 'fully_fulfilled' })), /Shipped in full\. Next is its customer invoice/)
  assert.match(card(order({ availableActions: {} }, { workflowStatus: 'on_hold' })), /On hold\. Resume it on its page first\./)
  assert.match(card(order({ availability: [], availableActions: {} })), /No stock is free to reserve now\./)
  // A long order shows its first lines and offers the rest.
  const lines = (count) => { const all = Array.from({ length: count }, (_, index) => index + 1); return card(order({ lines: all.map((n) => line(n)), availability: all.map((n) => stock(n, '10.0000')) })) }
  assert.equal((lines(8).match(/ai-v2-sales-row/g) || []).length, 5)
  assert.match(lines(8), /Show all 8 lines/)
  // One or two more than that are simply shown.
  assert.equal((lines(7).match(/ai-v2-sales-row/g) || []).length, 7)
  assert.doesNotMatch(lines(7), /Show all/)
})

test('saving a reorder point sends the item\'s version, and an item changed since is read again, never overwritten', async () => {
  const client = await loadClient()
  const sent = []
  const run = (answer, item = { version: 7, reorderPoint: 290 }) => client.saveReorderPoint({ id: 'ITEM 1', value: 310, version: 4, patch: async (url, body) => { sent.push([url, body]); if (answer instanceof Error) throw answer; return answer }, get: async (url) => { sent.push(url); return { item } } })
  assert.deepEqual(await run({ item: { version: 5 } }), { status: 'saved', version: 5 })
  assert.deepEqual(sent, [['/api/master-data/items/ITEM%201', { reorderPoint: 310, expectedVersion: 4 }]])
  assert.deepEqual(await run(Object.assign(new Error('changed'), { code: 'VERSION_CONFLICT' })), { status: 'changed', version: 7, recorded: 290 })
  assert.equal(sent.at(-1), '/api/master-data/items/ITEM%201')
  assert.deepEqual(await run(Object.assign(new Error('no'), { code: 'PERMISSION_DENIED' })), { status: 'failed', code: 'PERMISSION_DENIED' })
})

// ----------------------------------------------------------- order change card

const changeLine = (over = {}) => ({ lineId: 'L-1', itemId: null, sku: 'LDM-001', name: 'Load Cell', unit: 'pcs', quantity: { from: 40, to: 1250 }, unitPrice: null, ...over })
const changeProps = (over = {}) => ({ cardId: 'thr_7f2c:msg_19:p2', ref: ref('purchase_order', 'PO-ID-1', 'PO-202612-0003'), party: 'Acme', currency: 'USD', lines: [changeLine()], promisedDate: null, approval: false, reason: null, ...over })
const newChangeLine = changeLine({ lineId: null, itemId: 'I-NEW', sku: 'NEW-1', name: 'New item', unit: 'box', quantity: { from: null, to: 6 } })
const removedChangeLine = changeLine({ lineId: 'L-2', sku: 'LDM-002', name: 'Bracket', quantity: { from: 40, to: null } })

test('the order change card shows each line before and after with one button, in both languages', async () => {
  const valid = (over) => safeParsePartProps('order_change', changeProps(over)).success
  assert.ok(valid() && valid({ lines: [newChangeLine, removedChangeLine] }) && valid({ lines: [], promisedDate: { from: null, to: '2027-01-20' } }))
  for (const bad of [{ lines: [] }, { ref: ref('rfq', 'RFQ-1') }, { lines: [changeLine({ lineId: null })] }, { lines: [changeLine({ itemId: 'I-1' })] }, { lines: [{ ...newChangeLine, quantity: { from: null, to: null } }] }]) assert.ok(!valid(bad), JSON.stringify(bad))
  const client = await loadClient()
  const props = changeProps({ approval: true, lines: [changeLine({ unitPrice: { from: 5, to: 4.5 } }), { ...newChangeLine, unitPrice: { from: null, to: 12 } }, removedChangeLine] })
  const lines = (markup) => [...markup.matchAll(/data-testid="ai-v2-order-change-line"[^>]*>.*?<span class="tabular-nums"[^>]*>([^<]*)</g)].map((match) => match[1])
  const en = client.changeCard({ props, language: 'en-US' })
  assert.deepEqual(lines(en), ['40 → 1,250 pcs · $5.00 → $4.50', 'Add 6 boxes · $12.00', 'Remove (was 40 pcs)'])
  assert.match(en, /data-testid="ai-v2-order-change-open"[^>]*>Check and save</)
  assert.match(en, /data-testid="ai-v2-order-change-approval"/)
  assert.match(en, /data-business-id="PO-ID-1"/)
  assert.doesNotMatch(en, CJK)
  const zh = client.changeCard({ props, language: 'zh-CN' })
  assert.match(zh, />核对并保存</)
  assert.match(zh, /40 → 1,250 件/)
  const sales = client.changeCard({ props: changeProps({ ref: ref('sales_order', 'SO-1', 'SO-202612-0007'), lines: [], promisedDate: { from: '2027-01-10', to: '2027-01-20' } }), language: 'en-US' })
  assert.match(sales, /data-testid="ai-v2-order-change-date"[^]*Jan 10, 2027 → Jan 20, 2027/)
  assert.doesNotMatch(sales, /data-testid="ai-v2-order-change-approval"/)
  // Saved already, when the answer is shown again: what happened, and no button.
  for (const [waits, words] of [[false, 'Changed'], [true, 'Sent for approval']]) {
    const saved = client.changeCard({ props, language: 'en-US', receipt: { type: 'purchase_order', id: 'PO-ID-1', waits, steps: [] } })
    assert.match(saved, new RegExp(`data-testid="ai-v2-order-change-saved"[^>]*>[^<]*${words}`))
    assert.doesNotMatch(saved, /ai-v2-order-change-open/)
  }
  const answer = client.answer({ parts: [ui('p2', 'order_change', props, [props.ref])], language: 'en-US' })
  assert.match(answer, /data-part-id="p2" data-component="order_change"[^]*data-testid="ai-v2-order-change"/)
})

test('a purchase order\'s new promised date is saved in the card, with its reason, on its lines still to come', async () => {
  const client = await loadClient()
  const promised = (lineId, sku, from, moves = true) => ({ lineId, sku, name: `Item ${sku}`, from, moves })
  const props = changeProps({ lines: [], promisedDate: { from: '2026-12-26', to: '2027-01-08', version: 7, lines: [promised('L-1', 'LDM-001', '2026-12-26'), promised('L-3', 'LDM-003', '2026-12-26')] } })
  assert.ok(safeParsePartProps('order_change', props).success)
  const en = client.changeCard({ props, language: 'en-US' })
  assert.match(en, /Promised date · was Dec 26, 2026/)
  assert.match(en, /data-testid="ai-v2-order-date-all"[^>]*>All 2 lines still to come</)
  assert.match(en, /data-testid="ai-v2-order-date-choose"[^>]*>Choose lines</)
  // Lines on different dates are listed, those that move ticked.
  const apart = { ...props, promisedDate: { ...props.promisedDate, lines: [promised('L-1', 'LDM-001', '2026-12-26'), promised('L-2', 'LDM-002', '2027-03-15', false)] } }
  const listed = client.changeCard({ props: apart, language: 'en-US' })
  assert.deepEqual([...listed.matchAll(/data-testid="ai-v2-order-date-line"[^>]*data-item="([^"]*)"[^]*?<input type="checkbox"([^>]*)>[^]*?tabular-nums"[^>]*>([^<]*)</g)].map((match) => [match[1], /checked/.test(match[2]), match[3]]), [['LDM-001', true, 'Dec 26, 2026'], ['LDM-002', false, 'Mar 15, 2027']])
  assert.doesNotMatch(listed, /ai-v2-order-date-all|was Dec 26/)
  // Read again after a colleague's change: a line with a newer date is not ticked.
  const before = [promised('L-1', 'LDM-001', '2026-12-26'), promised('L-2', 'LDM-002', '2026-12-26'), promised('L-3', 'LDM-003', '2027-03-15', false)]
  assert.deepEqual([...client.tickedStill(new Set(['L-1', 'L-2']), before, [promised('L-1', 'LDM-001', '2027-02-20'), before[1], before[2]])], ['L-2'])
  // Saved, the card says which lines moved and to when, as the user left them.
  const one = client.changeCard({ props: apart, language: 'en-US', receipt: { type: 'purchase_order', id: 'PO-ID-1', waits: false, steps: [], dates: { date: '2027-01-09', lines: [promised('L-2', 'LDM-002', '2027-03-15')] } } })
  assert.match(one, /data-testid="ai-v2-order-change-date"[^]*LDM-002[^]*Mar 15, 2027[^]*Jan 9, 2027/)
  assert.doesNotMatch(one, /LDM-001/)
  assert.match(en, /data-testid="ai-v2-order-date"[^>]*value="2027-01-08"/)
  assert.match(en, /data-testid="ai-v2-order-date-reason"[^>]*value="The supplier gave a new date"/)
  assert.match(en, />Save revision</)
  assert.doesNotMatch(en, /ai-v2-order-change-open/)
  assert.doesNotMatch(en, CJK)
  const zh = client.changeCard({ props: { ...props, reason: '船晚到' }, language: 'zh-CN' })
  assert.match(zh, /value="船晚到"/)
  assert.match(zh, />保存修改</)
  const calls = []
  // Against the version the card shows, never one read just before the save:
  // a date a colleague changed meanwhile was replaced unseen (2026-12-31).
  const receipt = await client.savePromisedDate({ props, version: 7, lineIds: ['L-1', 'L-3'], date: '2027-01-09', reason: 'Ship late', call: async (url, body) => { calls.push([url, body]); return {} } })
  const actionId = 'thr_7f2c:msg_19:p2:change_order:v7'
  assert.deepEqual(calls, [
    ['/api/procurement/orders/PO-ID-1/promised-dates', { expectedVersion: 7, lines: [{ purchaseOrderLineId: 'L-1', promisedDate: '2027-01-09' }, { purchaseOrderLineId: 'L-3', promisedDate: '2027-01-09' }], reason: 'Ship late', idempotencyKey: `ai-action:${actionId}` }],
  ])
  assert.deepEqual(receipt, { type: 'purchase_order', id: 'PO-ID-1', waits: false, steps: [{ actionId, action: 'change_order' }] })
  const saved = client.changeCard({ props, language: 'en-US', receipt })
  assert.match(saved, /Dec 26, 2026 → Jan 8, 2027[^]*Changed/)
  assert.doesNotMatch(saved, /ai-v2-order-date-form/)
  assert.match(client.changeCard({ props: { ...apart, promisedDate: { ...apart.promisedDate, lines: apart.promisedDate.lines.map((line) => ({ ...line, moves: true })) } }, language: 'en-US', receipt }), /LDM-001[^]*Dec 26, 2026 → Jan 8, 2027[^]*LDM-002[^]*Mar 15, 2027 → Jan 8, 2027/)
  // Refused because the order moved: the card's lines as they are now.
  assert.deepEqual(client.promisedLinesNow([...props.promisedDate.lines, promised('L-4', 'LDM-004', '2026-12-26'), promised('L-5', 'LDM-005', '2026-12-26')], { version: 8, lines: [{ id: 'L-1', promisedDate: '2027-02-20', remainingQuantity: '30.0000' }, { id: 'L-3', promisedDate: '2026-12-26', remainingQuantity: '0.0000' }, { id: 'L-4', promisedDate: '2026-12-26', remainingQuantity: '5', closedAt: '2026-12-30T00:00:00Z' }] }),
    [{ ...promised('L-1', 'LDM-001', '2027-02-20') }])
})

test('the change window starts with the card\'s lines, and the save is named by the card and the version', async () => {
  const client = await loadClient()
  assert.equal(client.orderChangeActionId('thr_7f2c:msg_19:p2', 4), 'thr_7f2c:msg_19:p2:change_order:v4')
  const start = client.orderChangeStart(changeProps({ reason: 'More demand', promisedDate: { from: null, to: '2027-01-20' }, lines: [changeLine(), changeLine({ lineId: 'L-3', quantity: { from: 7, to: 7 }, unitPrice: { from: 5, to: 4.5 } }), removedChangeLine, newChangeLine] }))
  assert.deepEqual(start, {
    lines: { 'L-1': { quantity: '1250' }, 'L-3': { unitPrice: '4.5' }, 'L-2': { removed: true } },
    added: [{ item: { id: 'I-NEW', sku: 'NEW-1', name: 'New item', unit: 'box' }, quantity: '6', unitPrice: '' }],
    promisedDate: '2027-01-20', reason: 'More demand',
  })
})
