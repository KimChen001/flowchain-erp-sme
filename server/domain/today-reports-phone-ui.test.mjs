import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Found in the 12/21 Today and Reports pass (phone, zh): the Sales report wrote
// the stock unit as recorded ("84077 (pcs)", "288 pcs") in Chinese, and the
// chart tools (26 px), "View business details" and Today's "Details" (20 px)
// were smaller on a phone than the 36 px the rest of the app uses.

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const units = read('src/modules/reports/reportUnitLabels.ts')
const dashboard = read('src/modules/reports/BiDashboard.tsx')
const insights = read('src/modules/reports/reportInsights.ts')
const card = read('src/modules/reports/VisualCard.tsx')
const today = read('src/modules/overview/DecisionCards.tsx')

test('a unit at the end of a chart category is shown in the interface language', () => {
  assert.ok(units.includes('const suffix = ` (${unit})`;'))
  assert.ok(units.includes('if (unit && name.endsWith(suffix)) return `${name.slice(0, -suffix.length)} (${unitLabel(unit, language)})`;'))
  assert.ok(dashboard.includes('category: (chart, name) => isStatusChart(chart) ? reportStatusCopy(name, language) : isMonth(name) && isMonthly(chart) ? monthName(name, locale) : withUnitLabel(copy(name), chart.units, language),'))
  // The insight names the item as the chart does and words the unit.
  assert.ok(insights.includes('${category(demandChart, String(demand.name))} 的未履约需求最多：${format(num(demand.value), "number")} ${unitLabel(demandUnit, language, num(demand.value))}。'))
  assert.ok(!insights.includes('${demand.name} 的未履约需求最多'))
})

test('report tools and Today details are 36 px on a phone', () => {
  assert.ok(card.includes('const tool = "rounded-md p-1.5 transition hover:bg-slate-100 disabled:opacity-30 max-sm:inline-flex max-sm:h-9 max-sm:w-9 max-sm:items-center max-sm:justify-center";'))
// The title opens the records, and the rest is in one menu (12/26 Reports pass).
  assert.ok(card.includes('aria-label={`${title}: ${copy("View business details")}`} className="group text-left transition-colors hover:text-blue-600 max-sm:min-h-9"'))
  assert.ok(card.includes('summaryClassName={`${tool} inline-flex`}'))
  assert.ok(card.includes('hover:bg-slate-50 max-sm:min-h-9"><Icon'))
  assert.ok(today.includes('className="fc-task-more" aria-expanded={open}'))
  assert.match(read('src/styles/theme.css'), /@media \(max-width: 639\.98px\) \{[^@]*\.fc-task-more \{ width: 36px; height: 36px; \}/)
})

test("the receipt's matched balances open from the whole line", () => {
  const receipt = read('src/modules/receiving/ReceivingPostingWorkbench.tsx')
  assert.match(receipt, /<FoldCard [^\n]*toggleTestId="receiving-reconciliation-toggle"/)
  // The line is a 48 px button across the card.
  assert.ok(read('src/components/ui/index.tsx').includes('className={`flex w-full items-center gap-3 px-5 py-3.5 text-left transition-colors hover:bg-slate-50 '))
})

// The assistant panel pass (12/21): the thumbs (24 px), the feedback form, the
// "View in Reports" / "Show all" / "Back" text buttons, the purchase request
// form's search results and remove button, and the knowledge library buttons
// were 16–28 px on a phone. Desktop sizes stay as they were.
test('assistant answer and knowledge buttons are 36 px on a phone', () => {
  const dir = 'src/modules/ai-assistant'
  const footer = read(`${dir}/v2/AnswerFooter.tsx`)
  assert.ok(footer.includes('className="flex h-6 w-6 items-center justify-center rounded hover:bg-slate-100 max-sm:h-9 max-sm:w-9"'))
  assert.ok(footer.includes('className="rounded-full border px-2.5 py-1 max-sm:min-h-9"'))
  assert.ok(footer.includes('className="rounded-md px-3 py-1 font-medium text-white disabled:opacity-50 max-sm:min-h-9"'))
  assert.ok(read(`${dir}/v2/parts/ChartPart.tsx`).includes('className="text-[13px] font-medium hover:underline max-sm:min-h-9"'))
  assert.ok(read(`${dir}/v2/parts/DataTablePart.tsx`).includes('const linkClass = "text-[13px] font-medium hover:underline max-sm:min-h-9";'))
  const form = read(`${dir}/v2/parts/PurchaseRequestFormPart.tsx`)
  assert.ok(form.includes('const linkClass = "text-[13px] font-medium hover:underline disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-h-9";'))
  assert.ok(form.includes('className="w-full rounded-md px-2 py-1 text-left hover:bg-blue-50 max-sm:min-h-9"'))
  assert.ok(form.includes('className="p-0.5 max-sm:flex max-sm:h-9 max-sm:w-9 max-sm:items-center max-sm:justify-center"'))
  const back = read(`${dir}/v2/parts/RecordActionsPart.tsx`).split('\n').find((line) => line.includes('data-testid="ai-v2-record-back"'))
  assert.ok(back.includes('max-sm:min-h-9'))
  const library = read(`${dir}/KnowledgeLibrary.tsx`)
  const buttons = library.split('\n').filter((line) => line.includes('<button'))
  assert.equal(buttons.length, 9)
  // The shared button classes are 36 px on a phone; a document's title covers its whole row.
  for (const button of buttons) assert.ok(/max-sm:min-h-9|listButtonClass\.|rowActionClass\.|after:inset-0/.test(button), button)
})
