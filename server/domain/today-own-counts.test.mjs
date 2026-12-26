import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { todayKindCount } from '../../src/modules/overview/todayRows.ts'

// Product review 2026-11-20: Today said "{n} more are not shown here" where n
// was the decision cards already shown above it, and "Nothing needs action
// right now" while decisions waited; Priorities counted the decisions and
// listed none of them.
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')

test('a kind of work counts all its rows, also those past the ones sent, less its decision cards', () => {
  const overview = { workByKind: { purchase_order_overdue: 9, reorder_now: 3 } }
  assert.equal(todayKindCount(overview, 'purchase_order_overdue', 4, new Set()), 9)
  // Two of the nine are decision cards, shown above; another kind's do not count.
  assert.equal(todayKindCount(overview, 'purchase_order_overdue', 4, new Set(['purchase_order_overdue:PO-1', 'purchase_order_overdue:PO-9', 'reorder_now:SKU-1'])), 7)
  // Never fewer than the page lists, and those it lists when no count was sent.
  assert.equal(todayKindCount(overview, 'reorder_now', 3, new Set(['reorder_now:SKU-9'])), 3)
  assert.equal(todayKindCount({}, 'reorder_now', 2, new Set()), 2)
  assert.equal(todayKindCount(null, 'reorder_now', 0, new Set()), 0)
})

test('Today\'s list says so when only decisions wait, and has no line about rows that are not shown', () => {
  const page = read('src/modules/overview/Page.tsx')
  // Rows past those sent are counted in their own group, whose list has them; no line that leads nowhere.
  assert.match(page, /const total = filter === "all" \? todayKindCount\(overview, kind, rows\.length, decisionKeys\) : rows\.length;/)
  assert.match(page, /\{total > rows\.length \? <Link to=\{KIND_LISTS\[kind\]\}[^\n]*data-testid="today-work-group-list">\{t\("openList", \{ n: total \}\)\}<\/Link> : null\}/)
  assert.doesNotMatch(page, /not-shown|moreNotShown/)
  assert.doesNotMatch(page, /workTotal - items\.length/)
  assert.match(page, /waiting\.length \? t\("noOtherWork"\) : t\("noWork"\)/)
  // The Overdue view says the same when overdue decisions wait above.
  assert.match(page, /filter === "overdue" \? \(waiting\.some\(\(entry\) => entry\.row\.overdueDays > 0\) \? t\("noOtherOverdueWork"\) : t\("noOverdueWork"\)\)/)
  assert.match(page, /if \(state === "loaded" && hash === "#today-decisions"\) document\.getElementById\("today-decisions"\)\?\.scrollIntoView/)
  assert.match(page, /<div id="today-decisions"/)
  const copy = read('src/modules/overview/todayCopy.ts')
  assert.match(copy, /noOtherWork: "Nothing else needs action\. The items waiting for your decision are above\.",/)
  assert.match(copy, /noOtherWork: "没有其他待处理事项。等你决定的事项在上方。",/)
  assert.match(copy, /noOtherOverdueWork: "Nothing else is overdue\. The overdue items waiting for your decision are above\.",/)
  assert.match(copy, /noOtherOverdueWork: "没有其他逾期事项。等你决定的逾期事项在上方。",/)
})

test('Priorities says how many wait for a decision on Today, with a link, instead of "nothing needs attention"', () => {
  const page = read('src/modules/overview/AiSuggestionsPage.tsx')
  assert.match(page, /data-testid="ai-priorities-decisions"/)
  // To the decision cards themselves, which Today scrolls to.
  assert.match(page, /<Link to="\/app\/overview\/risks#today-decisions"[^>]*>\{copy\.openDecisions\} →<\/Link>/)
  assert.match(page, /!items\.length && !waitingDecisions && <div className="py-8 text-center">/)
  for (const key of ['decisionsOne', 'decisionsMany', 'openDecisions']) {
    const pairs = [...page.matchAll(new RegExp(`    ${key}: "([^"]+)",`, 'g'))].map((match) => match[1])
    assert.equal(pairs.length, 2, key)
    assert.match(pairs[1], /[一-鿿]/, `${key} has its Chinese`)
  }
})
