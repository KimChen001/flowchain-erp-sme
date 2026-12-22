// The page the user is looking at, for the turn's context (owner, 2026-12-22:
// "如果用户不懂，可以直接chat解释，然后chat帮忙做操作"). A page that works
// figures out has no long method text of its own: its "Explain this page"
// button asks the assistant, and "what is all this?" on such a page means the
// page. The client sends only the page's id; what it is and how it works is
// here, from the constants the page's own code runs on. It goes in the context
// message, not the fixed prompt, so a question from any other page costs
// nothing more.
import { BACKTEST_WEEKS, MIN_FORECAST_WEEKS, NAIVE_WEEKS } from './item-demand-forecast.mjs'
import { ABC_SHARES, MIN_PATTERN_WEEKS, OVERVIEW_WEEKS, RECENT_WEEKS } from './item-demand-overview.mjs'
import { DEMAND_WINDOW_DAYS, MIN_SHIPMENT_DAYS } from './reorder-list.mjs'
import { SUGGESTION_REVIEW_DAYS } from './reorder-point-suggestion.mjs'
import { SUPPLIER_SCORECARD_RULES as SCORECARD } from './supplier-scorecard.mjs'

const percent = (share) => `${Math.round(share * 100)}%`
const EXPLAIN = 'The user has this page open: "this", "these" and a question that names no subject mean it; any other question is not about it. "how" is how the page works, and you may state its numbers. To explain the page, write for someone new to it: what it tells them, one example with its figures, and what to do first; four short sentences at most, with no formula and no term the page does not show unless they ask. '

const PAGES = {
  reorder_list: {
    name: 'Reorder list',
    note: `${EXPLAIN}Read it with reorder_list. Then offer to do the next step for them, as a follow-up: draft the purchase request for the items to order now (suggest_purchase_request), or set the suggested reorder points (suggest_reorder_points).`,
    how: [
      'Items with a recorded reorder point, the soonest order-by date first. "Order now": the stock position is at or below the reorder point. An item without a reorder point is not checked.',
      'Stock position = on hand - reserved + incoming + requested - backorders. Incoming is every open purchase order line, a late one too. Requested is purchase orders not yet approved and open purchase requests. Backorders are open sales demand no reservation covers.',
      `Daily demand = quantity shipped in the last ${DEMAND_WINDOW_DAYS} days / ${DEMAND_WINDOW_DAYS}, with at least ${MIN_SHIPMENT_DAYS} shipment days. Order by = today + whole days until the position reaches the reorder point.`,
      `The request orders up to the item's order-up-to level or, when none is recorded, the reorder point plus ${SUGGESTION_REVIEW_DAYS} days of demand (assumed), rounded up to the lot size and to the supplier's minimum.`,
      `A suggested reorder point covers the lead time plus ${SUGGESTION_REVIEW_DAYS} days in 5 of 6 past stretches of the last ${DEMAND_WINDOW_DAYS} days; TimesFM is the same quantity from a forecasting model. Neither is used until someone sets it, with the row's own button or in a card here.`,
      `Class A items make up the first ${percent(ABC_SHARES.a)} of sales value over ${OVERVIEW_WEEKS} weeks, B the next ${percent(ABC_SHARES.b - ABC_SHARES.a)}, C the last ${percent(1 - ABC_SHARES.b)}.`,
      'Only lines in the item\'s stock unit count. All warehouses are taken together; transfers between them are not considered.',
    ],
  },
  demand: {
    name: 'Demand & forecast',
    note: `${EXPLAIN}"figures" is what the page shows them now; no tool reads it. Without a figure there, point to the page, and never give a forecast of your own. What an item needs ordered: reorder_list. Then offer the next step as a follow-up: what to order for the item.`,
    how: [
      `Class: items sorted by sales value over the last ${OVERVIEW_WEEKS} weeks; A the first ${percent(ABC_SHARES.a)} of the total, B the next ${percent(ABC_SHARES.b - ABC_SHARES.a)}, C the last ${percent(1 - ABC_SHARES.b)}.`,
      `Demand type, from the weeks since the item's first sale: Steady sells most weeks in similar amounts; Uneven sells most weeks but the amounts vary a lot; Occasional sells in fewer weeks, in similar amounts; Sporadic sells in fewer weeks and the amounts vary a lot; New has under ${MIN_PATTERN_WEEKS} weeks since its first sale.`,
      `"Last ${RECENT_WEEKS} weeks" is compared with the ${RECENT_WEEKS} weeks before. A week runs to yesterday and counts posted shipments in the item's stock unit.`,
      `An item's own view forecasts one week ahead and needs at least ${MIN_FORECAST_WEEKS} weeks of history. Each of its last ${BACKTEST_WEEKS} weeks was forecast from the weeks before it only, beside a ${NAIVE_WEEKS}-week average as the simple rule to beat. Forecast error = total of the differences / total shipped. The upper line would have been enough in about 5 of 6 weeks.`,
      'In Chinese the page writes the types 平稳, 量不稳, 间歇, 零星 and 新品.',
      'The page only shows: nothing on it changes a reorder point or orders anything.',
    ],
  },
  supplier_performance: {
    name: 'Supplier performance',
    note: `${EXPLAIN}Read it with supplier_performance: the page opens on the last ${SCORECARD.periodDays} days, and the user may have changed the period, so say which dates your figures cover. On a supplier's record the page is that supplier's. Then offer the next step as a follow-up: the supplier's orders that are late now (list_purchase_orders).`,
    how: [
      'It counts deliveries: the lines of one PO due on one date. That date is the one on the PO when it was sent or first received, so it may be the buyer\'s need date, not one the supplier confirmed. A delivery belongs to the period its date falls in.',
      'A delivery counts once every line has a posted receipt, or once its date has passed. A PO approved but not sent, with nothing received, is in no figure; the page lists it as "Not sent to supplier".',
      `On time: the first receipt of every line came by that date plus the grace days (${SCORECARD.graceDays} unless changed); a partial receipt counts. Early: more than ${SCORECARD.earlyDays} days before it, still on time.`,
      '"vs current date" measures against the date as it stands now. That date moves when the supplier revises it, so the gap between the two rates is what the revisions hide.',
      'In full: the accepted quantity reached the ordered quantity in the end; a delivery still open and short waits. OTIF, on time and in full: it did so by the date.',
      'Rejection rate: rejected / received quantity; for several items or units, the share of receipt lines with a rejection. Average delay: over the late deliveries only. Price variances: supplier invoices of the period with a price difference.',
      `Under ${SCORECARD.minimumSample} deliveries no percentage is shown: too few to judge a supplier by.`,
      'In Chinese the page writes 准时率, 足量率, OTIF, 过早到货, 拒收率 and 平均延迟.',
    ],
  },
}

export const ASSISTANT_PAGES = Object.freeze(Object.keys(PAGES))

/** What the model is told of the page a request's activeContext names; null for any other page. */
export function openPageNotes(active) {
  const page = active && typeof active === 'object' ? active.page : null
  return typeof page === 'string' && ASSISTANT_PAGES.includes(page) ? PAGES[page] : null
}

/**
 * The numbers the notes state, each with its measure, for the check of the
 * answer's figures: "90 days" grounds 90 days and 90, never an amount of
 * money. An object, not a list: the check counts the rows of a list.
 */
export function openPageFigures(page) {
  const found = [...page.how.join('\n').matchAll(/(\d+(?:\.\d+)?)(?:(%)|[ -](?:shipment )?(days?)\b)?/g)]
  return Object.fromEntries(found.map(([, value, share, days], index) => [`figure${index}`, { number: Number(value), unit: share ? 'percent' : days ? 'days' : null }]))
}

/**
 * The page as this turn sends it: its notes and its figures (null when none
 * were read), each in full once, then not again while the conversation still
 * holds it.
 */
export function openPageTurn(page, figures = null, messages = []) {
  const told = (value) => {
    const json = JSON.stringify(value)
    return messages.some((message) => message.role === 'user' && Array.isArray(message.content) && message.content.some((block) => block.type === 'text' && block.text.includes(json)))
  }
  const turn = told(page.how) ? { name: page.name, note: 'Still open; its notes are in an earlier message.' } : page
  if (!figures) return turn
  return { ...turn, figures: told(figures) ? 'As in the earlier message.' : figures }
}
