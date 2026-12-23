// "Ask about this" on a report (docs/report-collaboration-design.md §5.2): the
// figure the user opened the assistant from, as the turn's context tells the
// model. The client sends the figure's id, its title as shown, the dates and
// the filters, never its value: the model reads the figure with a tool, for
// this user. What it says goes in the context message, not the fixed prompt,
// so a question from anywhere else costs nothing more.
import { reportFigureHasDates, reportFigureTopic } from '../../shared/assistant-report-figures.mjs'
import { aiInjectionDetected } from './ai-injection-guard.mjs'
import { isDay } from './change-breakdown.mjs'
import { previousPeriod } from './runtime-report-read-model.mjs'

const DASHBOARDS = new Set(['overview', 'procurement', 'sales', 'inventory', 'finance', 'suppliers'])
const text = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '')
const clip = (value, length) => text(value).slice(0, length)
const day = (value) => (isDay(value) ? value : '')
const FILTERS = ['supplier', 'customer', 'currency']

const ABOUT = 'The user opened this figure from a report. "this", "it" and a question that names no subject mean this figure, for its dates and filters; any other question is not about it. Its value is not here: read it with a tool before you give a number.'
const COMPARED = 'The report compares it with comparedWith: for a change, pass those days as compareFrom and compareTo.'
const NO_RANGE = 'The report has no full date range set: for a change, take lastFullMonth against the month before it, and say so.'
// The topics explain_change can compare between two periods.
const COMPARABLE = new Set(['purchase_spend', 'sales_orders', 'purchases_and_sales', 'deliveries'])

// Which tools read the figure, and where a tool counts something else.
const READ_WITH = {
  purchase_spend: 'What moved it: explain_change, metric purchase_spend. Who or what it went to: spend_analysis, with the same from and to.',
  sales_orders: 'It counts sales orders by order date. explain_change (metric sales) and sales_summary count customer invoices by invoice date: say so when you use them, with the same from and to, and never give their total as this figure.',
  purchases_and_sales: 'It shows committed purchase orders beside sales orders, by order date. explain_change (metric purchase_spend) covers the purchases; metric sales and sales_summary count customer invoices, not sales orders: say so when you use them.',
  open_orders: 'The orders behind it: list_purchase_orders, as they stand today.',
  deliveries: 'Rates per supplier: supplier_performance, with the same from and to. What moved the late deliveries: explain_change, metric late_deliveries. A figure that also covers orders to customers: no tool gives their share; the ones still to ship are in list_sales_orders.',
  supplier_invoices: 'The invoices behind it: list_supplier_invoices; what is still owed: supplier_payables. No tool splits a change in it by cause: say so instead of guessing.',
  stock: 'It is as of today; the report\'s dates do not apply. The items behind it: stock_position and reorder_list. No tool gives past stock levels; stock_movements gives one SKU\'s movements.',
  stock_value: 'It is as of today; the report\'s dates do not apply. What each item\'s stock is worth: inventory_value. The report\'s pace is what shipped in the last 13 weeks; what to do about one item: stock_position and reorder_list. No tool gives past stock levels.',
  sales_promises: 'It judges confirmed sales orders by the day promised to the customer: shipped in full by that day, later, or not yet. No tool gives the share or the counts: say so instead of estimating. The orders still to ship, soonest promised first, so the overdue ones lead: list_sales_orders; whether stock covers them: stock_position.',
  open_sales: 'The open sales orders behind it: list_sales_orders; whether stock covers them: stock_position.',
  suppliers: 'The suppliers: list_suppliers; what was bought from each: spend_analysis; how they deliver: supplier_performance.',
}

function lastFullMonth(today) {
  const now = day(today)
  if (!now) return null
  const end = new Date(`${now.slice(0, 7)}-01T00:00:00Z`)
  end.setUTCDate(0)
  const to = end.toISOString().slice(0, 10)
  return { from: `${to.slice(0, 7)}-01`, to }
}

/** The report figure of a request's activeContext, for the turn's context; null when it names none. */
export function aboutReport(active, { today = '' } = {}) {
  const report = active && typeof active === 'object' && active.report && typeof active.report === 'object' ? active.report : null
  const topic = reportFigureTopic(report?.figure)
  const figure = clip(report?.title, 120)
  if (!topic || !figure) return null
  const dated = reportFigureHasDates(report.figure)
  const from = dated ? day(report.from) : ''
  const to = dated ? day(report.to) : ''
  const comparable = COMPARABLE.has(topic)
  const comparedWith = comparable && from && to ? previousPeriod(from, to) : null
  const month = comparable && !comparedWith ? lastFullMonth(today) : null
  const filters = Object.fromEntries(FILTERS.map((key) => [key, clip(report[key], 120)]).filter(([, value]) => value))
  return {
    figure,
    ...(DASHBOARDS.has(report.dashboard) ? { dashboard: report.dashboard } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(comparedWith ? { comparedWith } : {}),
    ...(month ? { lastFullMonth: month } : {}),
    ...(Object.keys(filters).length ? { filters } : {}),
    note: [ABOUT, comparedWith ? COMPARED : month ? NO_RANGE : '', READ_WITH[topic]].filter(Boolean).join(' '),
  }
}

/** Whether a text the client sent with the figure tries to instruct the model. */
export const aboutReportInjected = (active) => Boolean(active?.report && typeof active.report === 'object')
  && ['title', ...FILTERS].some((key) => aiInjectionDetected(active.report[key]))
