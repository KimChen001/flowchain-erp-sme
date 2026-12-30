import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { todayKindCount, todayLinkTarget, todayRows } from '../../src/modules/overview/todayRows.ts'

// Product review 2026-11-20: Today said "{n} more are not shown here" where n
// was the decision cards already shown above it, and "Nothing needs action
// right now" while decisions waited; Priorities counted the decisions and
// listed none of them. Since 12/30 (owner: "keep only Today's work") Today is
// one list: a row with a prepared next step stands among its kind.
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')

test('a kind of work counts all its rows, also those past the ones sent, less those set aside', () => {
  const overview = { workByKind: { purchase_order_overdue: 9, reorder_now: 3 } }
  assert.equal(todayKindCount(overview, 'purchase_order_overdue', 4, new Set()), 9)
  // Two of the nine are set aside; another kind's do not count.
  assert.equal(todayKindCount(overview, 'purchase_order_overdue', 4, new Set(['purchase_order_overdue:PO-1', 'purchase_order_overdue:PO-9', 'reorder_now:SKU-1'])), 7)
  // Never fewer than the page lists, and those it lists when no count was sent.
  assert.equal(todayKindCount(overview, 'reorder_now', 3, new Set(['reorder_now:SKU-9'])), 3)
  assert.equal(todayKindCount({}, 'reorder_now', 2, new Set()), 2)
  assert.equal(todayKindCount(null, 'reorder_now', 0, new Set()), 0)
})

test('Today lists every row once, earliest first, those with a prepared next step among them, less those set aside', () => {
  const row = (kind, recordId, date) => ({ kind, recordId, date })
  const overview = {
    workItems: [row('payable_overdue', 'INV-1', '2026-11-02'), row('purchase_order_overdue', 'PO-1', '2026-11-05'), row('reorder_now', 'SKU-1', '2026-12-01'), row('draft_purchase_order', 'PO-9', null)],
    decisions: {
      available: true,
      // PO-1 was sent as work too; PO-2 is past the rows the server sends of a kind.
      waiting: [{ key: 'purchase_order_overdue:PO-1', row: row('purchase_order_overdue', 'PO-1', '2026-11-05') }, { key: 'purchase_order_overdue:PO-2', row: row('purchase_order_overdue', 'PO-2', '2026-11-20') }],
      setAside: [{ key: 'reorder_now:SKU-1', row: row('reorder_now', 'SKU-1', '2026-12-01') }],
    },
  }
  assert.deepEqual(todayRows(overview).map((item) => item.recordId), ['INV-1', 'PO-1', 'PO-2', 'PO-9'])
  // Without a database there are no prepared steps and nothing is set aside.
  assert.deepEqual(todayRows({ ...overview, decisions: { available: false } }), overview.workItems)
  assert.deepEqual(todayRows(null), [])
})

test('a link to Today may name a kind of work or one of its rows', () => {
  assert.deepEqual(todayLinkTarget('#purchase_order_overdue:PO-202611-0001'), { kind: 'purchase_order_overdue', key: 'purchase_order_overdue:PO-202611-0001' })
  assert.deepEqual(todayLinkTarget('#purchase_order_overdue:PO%201%2F2'), { kind: 'purchase_order_overdue', key: 'purchase_order_overdue:PO 1/2' })
  assert.deepEqual(todayLinkTarget('#reorder_now'), { kind: 'reorder_now', key: null })
  for (const other of ['', '#', '#today-work', '#today-decisions', '#reorder_now-1', '#%E0%A4%A', '#reorder_now"]']) assert.equal(todayLinkTarget(other), null, other)
})

test('Today is one white list, whose kinds add up to the tile, with no line about rows that are not shown', () => {
  const page = read('src/modules/overview/Page.tsx')
  // Owner 12/30: no second block for the decisions, no dark card.
  assert.doesNotMatch(page, /DecisionSection|today-decisions|today-lead|ON_DARK|A\.sidebar/)
  assert.equal((page.match(/<h2 [^>]*>\{t\("workTitle"\)\}<\/h2>/g) || []).length, 1)
  assert.doesNotMatch(read('src/modules/overview/decisionCopy.ts'), /\n  title: /)
  // Rows past those sent are counted in their own group, whose list has them.
  assert.ok(page.includes('? todayKindCount(overview, kind, rows.length, asideKeys(setAside))'))
  // Overdue counts every overdue one too, not only those the page was sent.
  assert.ok(page.includes(': todayKindCount({ workByKind: overview?.workOverdueByKind }, kind, rows.length,'))
  assert.match(page, /const toList = total > rows\.length \|\| kind === "reorder_now";/)
  assert.match(page, /\{toList \? <Link to=\{KIND_LISTS\[kind\]\}[^\n]*data-testid="today-work-group-list">\{t\("openList"\)\}<\/Link>/)
  assert.doesNotMatch(page, /not-shown|moreNotShown/)
  assert.doesNotMatch(page, /workTotal - items\.length/)
  assert.match(page, /filter === "overdue" \? t\("noOverdueWork"\) : t\("noWork"\)/)
  // Colour only where something is late.
  assert.match(page, /const dateColor = \(item: WorkItem\) => \(item\.overdueDays > 0 \? tone\(item\)\.color : A\.sub\);/)
})

test('what was typed in a row stays when its kind closes, another is chosen or the page changes width', () => {
  const page = read('src/modules/overview/Page.tsx')
  // One element holds a kind's rows in both layouts, and they stay once opened.
  assert.equal((page.match(/kindRows\(kind, rows, total\)/g) || []).length, 1)
  assert.match(page, /\{open \|\| seenKinds\.current\.has\(kind\) \? kindRows\(kind, rows, total\) : null\}/)
  const styles = read('src/styles/theme.css')
  assert.match(styles, /\.fc-fold \{ display: grid; grid-template-rows: 0fr; visibility: hidden;/)
  assert.match(styles, /\.fc-fold\[data-side\] \{ display: none; \}/)
})

test('Priorities lists the rows Today lists, with no line about another block', () => {
  const page = read('src/modules/overview/AiSuggestionsPage.tsx')
  assert.ok(page.includes('const items = todayRows<WorkItem>(overview);'))
  assert.match(page, /!items\.length && <div className="py-8 text-center">/)
  assert.doesNotMatch(page, /waitingDecisions|decisionsOne|decisionsMany|openDecisions|today-decisions/)
})

test('no page has a dark card', () => {
  for (const path of ['src/modules/overview/Page.tsx', 'src/modules/reports/OverviewAttention.tsx']) assert.doesNotMatch(read(path), /A\.sidebar|text-white\/|bg-white\/1/, path)
})
