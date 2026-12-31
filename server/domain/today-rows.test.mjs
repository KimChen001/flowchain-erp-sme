import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { firstRowsByKind, groupsByKind, reorderRequestHref, rowsPerKind } from '../../src/modules/overview/todayRows.ts'

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')

// Today on the UCI walkthrough: a long run of overdue receivables dated
// before the items to reorder.
const rows = [
  { id: 'po:1', kind: 'purchase_order_overdue', date: '2026-11-01' },
  ...Array.from({ length: 8 }, (_, n) => ({ id: `ar:${n}`, kind: 'receivable_overdue', date: '2026-11-02' })),
  { id: 'po:2', kind: 'purchase_order_overdue', date: '2026-11-03' },
  ...Array.from({ length: 4 }, (_, n) => ({ id: `re:${n}`, kind: 'reorder_now', date: '2026-11-11' })),
]

test('the first rows hold the earliest row of every kind, then the next earliest, in list order', () => {
  const first = firstRowsByKind(rows, 5)
  assert.deepEqual(first.map((row) => row.id), ['po:1', 'ar:0', 'ar:1', 'ar:2', 're:0'])
  // More kinds than rows: every kind still gets its row.
  const many = [{ id: 'a', kind: 'a' }, { id: 'b', kind: 'b' }, { id: 'c', kind: 'c' }]
  assert.deepEqual(firstRowsByKind(many, 2).map((row) => row.id), ['a', 'b', 'c'])
  // Fewer rows than the count: all of them.
  assert.equal(firstRowsByKind(rows.slice(0, 3), 5).length, 3)
  assert.deepEqual([...rowsPerKind(rows)], [['purchase_order_overdue', 2], ['receivable_overdue', 8], ['reorder_now', 4]])
})

test('a reorder row opens the purchase request the reorder list prefills for that item', () => {
  const href = reorderRequestHref({ itemId: 'UCI-ITEM-21497', supplierId: 'SUP-7', quantity: 35 }, 'Reorder list: stock position 280 pcs against reorder point 315 pcs; order by 2026-11-11.')
  const url = new URL(href, 'http://local')
  assert.equal(url.pathname, '/app/procurement/requests')
  assert.equal(url.searchParams.get('itemId'), 'UCI-ITEM-21497')
  assert.equal(url.searchParams.get('origin'), 'reorder_list')
  assert.equal(url.searchParams.get('quantity'), '35')
  assert.equal(url.searchParams.get('suppliers'), 'SUP-7')
  assert.match(url.searchParams.get('reason'), /^Reorder list: stock position 280 pcs/)
  // No shortfall in the request's unit: the quantity is left to enter.
  const empty = new URL(reorderRequestHref({ itemId: 'I', supplierId: null, quantity: null }, 'r'), 'http://local')
  assert.equal(empty.searchParams.has('quantity'), false)
  assert.equal(empty.searchParams.has('suppliers'), false)
  // A shortfall raised to the supplier's minimum says so and hands over the shortfall.
  const raised = new URL(reorderRequestHref({ itemId: 'I', supplierId: 'S', quantity: 110, raisedToMinimum: true }, 'r', 35), 'http://local')
  assert.equal(raised.searchParams.get('quantity'), '110')
  assert.equal(raised.searchParams.get('quantityFrom'), 'supplier_minimum')
  assert.equal(raised.searchParams.get('shortfall'), '35')
  assert.equal(href.includes('quantityFrom'), false)
  // The same parameters the reorder list's own button sends.
  const list = read('src/modules/inventory/ReorderListPage.tsx')
  assert.match(list, /itemId: row\.purchaseRequest\.itemId, origin: "reorder_list", reason/)
})

test('groups hold every row of a kind, in the order of each kind\'s earliest row', () => {
  const rows = [
    { id: 'po1', kind: 'purchase_order_overdue' },
    { id: 'ar1', kind: 'receivable_overdue' },
    { id: 'po2', kind: 'purchase_order_overdue' },
    { id: 'ro1', kind: 'reorder_now' },
    { id: 'ar2', kind: 'receivable_overdue' },
  ]
  assert.deepEqual(groupsByKind(rows).map((group) => [group.kind, group.rows.map((row) => row.id)]), [
    ['purchase_order_overdue', ['po1', 'po2']],
    ['receivable_overdue', ['ar1', 'ar2']],
    ['reorder_now', ['ro1']],
  ])
  assert.deepEqual(groupsByKind([]), [])
})

// Owner 11/13 ("首页感觉铺的太满了"): Today's work is one line per kind that
// opens to its rows; two tiles, the decisions counted in their own section and
// the documents changed today beside Recent documents.
test('Today groups its work by kind, links a reorder row to its request and asks for the overview once', () => {
  const page = read('src/modules/overview/Page.tsx')
  assert.ok(page.includes('const groups = groupsByKind(shown);'))
  assert.ok(page.includes('data-testid="today-work-group" data-kind={kind} data-count={total}'))
  assert.ok(page.includes('aria-expanded={open}'))
  assert.ok(page.includes('const listed = fullKinds[kind] ? rows : rows.slice(0, GROUP_ROWS);'))
  assert.match(page, /data-testid="today-reorder-request"/)
  assert.match(page, /reorderListText\(t\.language, "reason"/)
  // One request at a time, shared by a page drawn twice (the /app/overview redirect).
  assert.match(page, /if \(!overviewRequest\) overviewRequest = apiJson<HomeOverview>\("\/api\/home\/overview"\)\.finally/)
  assert.doesNotMatch(page, /setOverview\(await apiJson/)
  // Two tiles that filter the list; no decisions tile, no changes tile.
  assert.ok(page.includes('className="inline-flex max-w-full rounded-xl border bg-white p-1 max-sm:order-last" style={{ borderColor: A.border }} data-testid="today-tiles"'))
  assert.doesNotMatch(page, /today-tile-decisions|today-tile-changes/)
  assert.ok(page.includes('data-testid="today-changes"'))
  const copy = read('src/modules/overview/todayCopy.ts')
  assert.match(copy, /position: "库存位置（含在途）\{position\}，再订货点 \{reorderPoint\}"/)
  assert.doesNotMatch(copy, /库存头寸/)
  assert.match(copy, /createRequest: "Create purchase request"/)
})

// Round 7b (2026-11-11): AI priorities listed only overdue purchase orders
// ("the first 5 of 16, overdue and earliest first") while Today mixes kinds
// of work in its first rows; on a phone Today's reorder links were 16 px tall.
test('AI priorities shows Today\'s first rows with their dates', () => {
  const page = read('src/modules/overview/AiSuggestionsPage.tsx')
  assert.match(page, /import \{ firstRowsByKind, todayRows, todayTileCounts \} from "\.\/todayRows"/)
  assert.match(page, /const shown = firstRowsByKind\(items, SHOWN\)/)
  assert.doesNotMatch(page, /items\.filter\(\(item\) => item\.overdueDays > 0\)/)
  assert.doesNotMatch(page, /overdue and earliest first/)
  // The same rows as Today: every one but those set aside.
  assert.ok(page.includes('const items = todayRows<WorkItem>(overview);'))
  assert.match(page, /todayDateText\(t\.language, locale, item, today\)/)
  // Today, AI priorities and the decision cards word a row's date the same
  // way: Today through the shared hook, which uses todayDateText.
  const today = read('src/modules/overview/Page.tsx')
  assert.ok(today.includes('const { day, dateText, tone } = useTodayRowFormat(overview?.today || "");'))
  const format = read('src/modules/overview/todayRowFormat.ts')
  assert.ok(format.includes('const dateText = (row: Row) => todayDateText(t.language, locale, row as TodayDated, today);'))
  assert.ok(format.includes('const tone = (row: Row) => todayDateTone(row as TodayDated, today);'))
  const copy = read('src/modules/overview/todayCopy.ts')
  assert.match(copy, /export function todayDateText\(/)
  // The one status table since design audit L6-14.
  assert.match(read('src/i18n/statusLabels.ts'), /to_pay: \["To pay", "待付款"\]/)
})

test('Today\'s lines are tall enough for a finger on a phone', () => {
  const page = read('src/modules/overview/Page.tsx')
  assert.match(page, /const PHONE_TAP = "max-sm:inline-flex max-sm:min-h-9 max-sm:items-center"/)
  // The whole line opens its record; its one step is a button over that.
  assert.match(page, /className=\{`text-\[13px\] \$\{LINK\} after:absolute after:inset-0`\}/)
  assert.match(page, /<div className="fc-task-act relative z-10"><Link to=\{request\} className=\{decisionButtonClass\.primary\} data-testid="today-reorder-request">/)
  // A kind's line is 44 px tall, its "Show all" 36 px on a phone.
  assert.ok(page.includes('className={`relative flex min-h-11 w-full min-w-0 items-center gap-3'))
  assert.match(page, /\$\{PHONE_TAP\}`\} aria-expanded=\{Boolean\(fullKinds\[kind\]\)\} onClick=\{\(\) => setFullKinds/)
  // A supplier invoice still to pay, or a customer invoice still to be paid
  // (round 8b), reads in progress (blue).
  // To pay and to be paid are blue in the one tone table (design audit L6-08).
  assert.match(page, /const documentTone = \(status: string\) => statusToneOf\(status\);/)
  assert.match(read('src/components/ui/statusTones.ts'), /"to_pay", "to_be_paid"/)
})

test('Today is named as the sidebar names it, and /app/today opens it', () => {
  const registry = read('src/app/routeRegistry.tsx')
  assert.match(registry, /id: "overview:risks",\s+path: "\/app\/overview\/risks",\s+moduleId: "overview",\s+moduleLabel: "首页",\s+label: "今日",/)
  const app = read('src/app/FlowChainApp.tsx')
  assert.match(app, /\/\^\\\/app\\\/today\\\/\?\$\/\.test\(location\.pathname\)/)
  assert.match(app, /routerNavigate\(`\/app\/overview\/risks\$\{location\.search\}\$\{location\.hash\}`, \{ replace: true \}\)/)
})

test('the assistant button is a 48 px round icon on a phone, still named', () => {
  const panel = read('src/modules/ai-assistant/Panel.tsx')
  const button = panel.slice(panel.indexOf('data-testid="ai-assistant-toggle"') - 200, panel.indexOf('data-testid="ai-assistant-toggle"') + 900)
  assert.match(button, /h-12 w-12 items-center justify-center rounded-full/)
  assert.match(button, /sm:w-auto/)
  assert.match(button, /aria-label=\{language === "zh-CN" \? "展开 AI 助手" : "Open AI assistant"\}/)
  assert.match(button, /<span className="sr-only sm:not-sr-only">/)
})

// Review 2026-12-31: a request approved while Today was still reading joined
// that read, which had started before the approval, and Today stayed behind.
test('after a change Today reads again when a read was already on its way', async () => {
  const page = read('src/modules/overview/Page.tsx')
  const source = page.match(/let overviewRequest:[^]*?\nfunction requestOverview\([^]*?\n\}\n/)[0]
  const started = []
  const apiJson = () => new Promise((resolve) => started.push(resolve))
  const request = new Function('apiJson', `${stripTypeScriptTypes(source)}\nreturn requestOverview`)(apiJson)
  const answers = []
  const note = (name) => (value) => answers.push([name, value])
  const first = request().then(note('first'))
  const again = [request(true).then(note('change 1')), request(true).then(note('change 2'))]
  assert.equal(started.length, 1)
  started[0]('before')
  await first
  await new Promise((resolve) => setTimeout(resolve))
  // Both changes share one second read.
  assert.equal(started.length, 2)
  started[1]('after')
  await Promise.all(again)
  assert.deepEqual(answers, [['first', 'before'], ['change 1', 'after'], ['change 2', 'after']])
  // Nothing on its way: a change reads at once.
  void request(true)
  assert.equal(started.length, 3)
})

// The same review: an order page left on "Loading purchase order…", or
// replaced by the error card, by a read the user did not ask for.
test('an open order rereads quietly after a change in the assistant, once for several', () => {
  const page = read('src/modules/purchasing/Page.tsx')
  assert.match(page, /window\.setTimeout\(\(\) => \{ readWorkbench\(true\); \}, 400\)/)
  assert.ok(page.includes('if (quiet || !current()) return;'), 'a quiet read that fails changes nothing')
  assert.ok(page.includes('reads.current.address === canonicalDetailId && ticket > reads.current.drawn'), 'an answer for another order, or an older one, is dropped')
  assert.ok(page.includes('const loadWorkbench = React.useCallback(() => readWorkbench(false), [readWorkbench]);'))
})
