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
  assert.ok(dashboard.includes('category: (chart, name) => isStatusChart(chart) ? reportStatusCopy(name, language) : withUnitLabel(copy(name), chart.units, language),'))
  // The insight names the item as the chart does and words the unit.
  assert.ok(insights.includes('${category(demandChart, String(demand.name))} 的未履约需求最多：${format(num(demand.value), "number")} ${unitLabel(demandUnit, language, num(demand.value))}。'))
  assert.ok(!insights.includes('${demand.name} 的未履约需求最多'))
})

test('report tools and Today details are 36 px on a phone', () => {
  assert.ok(card.includes('const tool = "rounded-md p-1.5 transition hover:bg-slate-100 disabled:opacity-30 max-sm:inline-flex max-sm:h-9 max-sm:w-9 max-sm:items-center max-sm:justify-center";'))
  assert.ok(card.includes('className="text-[11px] font-medium max-sm:inline-flex max-sm:min-h-9 max-sm:items-center" style={{ color: A.blue }}>{copy("View business details")}</button>'))
  assert.ok(today.includes('className="flex shrink-0 items-center gap-0.5 text-xs font-medium text-blue-600 max-sm:min-h-9" aria-expanded={open}'))
})

test("the receipt's show details toggle is 36 px on a phone", () => {
  const receipt = read('src/modules/receiving/ReceivingPostingWorkbench.tsx')
  const toggle = receipt.split('\n').find((line) => line.includes('data-testid="receiving-reconciliation-toggle"'))
  assert.ok(toggle.includes('className="text-sm font-medium text-blue-600 hover:underline max-sm:inline-flex max-sm:min-h-9 max-sm:items-center"'))
})
