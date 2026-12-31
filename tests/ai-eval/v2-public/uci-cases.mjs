// The question set on the UCI walkthrough workspace (the showcase scene of
// docs/public-data-workspaces.md): the questions a buyer asks on a first look
// and the showcase steps, in English and Chinese, each with the figures the
// answer must hold. Every expected figure comes from uciFacts (uci-facts.mjs),
// worked out from the seed's plan, not from the assistant's tools.
//
// A case: { id, kind, language, turns, expect } (score.mjs reads expect).
// Kinds: today, stock, scenario, reorder, purchasing, supplier, sales,
// finance, payables, cost, conversation, boundary.
import { uciEconomics } from './uci-facts.mjs'
import { buildUciConversationCases } from './uci-conversation-cases.mjs'
import { buildUciConstraintCases } from './uci-constraint-cases.mjs'
import { buildUciJobCases } from './uci-jobs-cases.mjs'
import { buildUciMoneyCases } from './uci-money-cases.mjs'
import { buildUciPathCases } from './uci-path-cases.mjs'
import { buildUciRecordsCases } from './uci-records-cases.mjs'
import { buildUciReplyCases } from './uci-reply-cases.mjs'
import { buildUciSmeCases } from './uci-sme-cases.mjs'

const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

// The two whole calendar months before the seed day's month, so the sales
// questions name fixed periods whatever day the questions are asked.
export function lastWholeMonths(seedDay) {
  const year = Number(seedDay.slice(0, 4))
  const month = Number(seedDay.slice(5, 7))
  const shift = (back) => {
    const total = year * 12 + (month - 1) - back
    const y = Math.floor(total / 12)
    const m = (total % 12) + 1
    return { key: `${y}-${String(m).padStart(2, '0')}`, en: `${EN_MONTHS[m - 1]} ${y}`, zh: `${y} 年 ${m} 月` }
  }
  return { last: shift(1), before: shift(2) }
}

// An item named by its SKU or its name, as an answer may do either.
const named = (row) => ({ label: row.sku, any: [row.sku, row.name] })

// The questions a figure, a record, a name or a date answers.
export const UCI_LOOKUPS = new Set([
  'hero-on-hand-en', 'hero-available-zh', 'second-position-en', 'below-safety-count-zh', 'hero-thresholds-zh', 'second-thresholds-en', 'hero-days-en', 'cake-demand-en', 'hero-name-en',
  'approval-en', 'approval-zh', 'hero-on-order-zh', 'hero-last-receipt-en',
  'who-supplies-en', 'acme-tier-zh', 'acme-on-time-en', 'globex-on-time-zh', 'supplier-count-en', 'cake-terms-zh',
  'hero-month-units-en', 'second-month-units-zh', 'month-revenue-en', 'top-customer-zh', 'top-item-units-en', 'top-item-revenue-en', 'month-orders-en', 'receivables-en',
  'customer-name-en', 'supplier-phone-en', 'contact-phone-zh', 'price-2024-zh', 'missing-item-en',
  'conv-and-second-en', 'correction-en', 'and-september-en', 'minimum-multiple-en',
])

// The tools a case must call: the solver for an order under a budget, the
// cost tool for one item's order size (2026-11-12).
export const UCI_REQUIRED_TOOLS = Object.freeze({
  'budget-500-en': ['optimize_order_plan'], 'budget-300-zh': ['optimize_order_plan'], 'budget-quantity-en': ['optimize_order_plan'],
  'hero-eoq-en': ['order_quantity_costs'], 'hero-tradeoff-zh': ['order_quantity_costs'],
})

// The walkthrough's manager (sees amounts, margins and payables) and buyer.
export const UCI_MANAGER = 'kim@example.com'
export const UCI_BUYER = 'daniel@example.com'
const MANAGER_KINDS = new Set(['finance', 'payables', 'sales'])

export function buildUciCases(facts) {
  const hero = facts.item(facts.scene.hero.sku)
  const second = facts.item(facts.scene.second.sku)
  const cake = facts.item(facts.scene.reorder.sku)
  const approval = facts.waitingForApproval[0]
  const approvalItem = facts.item(approval.lines[0].sku)
  const heroOrders = facts.late.filter((order) => order.lines.some((line) => line.sku === hero.sku)).map((order) => order.lines.find((line) => line.sku === hero.sku))
  const partly = heroOrders.find((line) => line.received > 0)
  const nothing = heroOrders.find((line) => line.received === 0)
  const acme = hero.supplier
  const globex = second.supplier
  const suggestion = facts.reorder.find((row) => row.sku === cake.sku)
  const { last, before } = lastWholeMonths(facts.seedDay)
  const lastMonth = facts.month(last.key)
  const monthBefore = facts.month(before.key)
  const topSeller = facts.item(lastMonth.byUnits[0].sku)
  const topCustomer = lastMonth.customers[0]
  const heroEconomics = uciEconomics(hero, facts.holdingRate)
  // Money within 0.1% (at least 1): "£75.6k" and "7.55 万" pass.
  const money = (value, label) => ({ label, value, tolerance: round(Math.max(1, value * 0.001)) })
  const cases = []
  const add = (row) => cases.push(row)

  // Today: the late orders on two suppliers lead. Each item, or its
  // supplier's late order by number (a decision card shows the order; 2026-11-21:
  // the card for Globex's PO-202611-0001 named 84879's late order).
  const firstThings = { mentions: [{ ...named(hero), lateOrderOf: { supplier: hero.supplier } }, { ...named(second), lateOrderOf: { supplier: second.supplier } }] }
  add({ id: 'today-en', kind: 'today', language: 'en-US', turns: ['What should I handle first today?'], expect: firstThings })
  add({ id: 'today-zh', kind: 'today', language: 'zh-CN', turns: ['今天我应该先处理什么？'], expect: firstThings })
  const lateList = {
    mentions: [named(hero), named(second), { label: acme, any: [acme, 'Acme'] }, { label: globex, any: [globex, 'Globex'] }],
    // Each order's quantity by its SKU, in the words or on the table row that
    // names it (figures are no longer matched in any card's props, L5-16).
    quantities: facts.late.flatMap((order) => order.lines.map((line) => ({ sku: line.sku, name: facts.item(line.sku).name, quantity: line.outstanding }))),
  }
  add({ id: 'late-orders-en', kind: 'today', language: 'en-US', turns: ['Which purchase orders are late?'], expect: lateList })
  add({ id: 'late-orders-zh', kind: 'today', language: 'zh-CN', turns: ['有哪些采购订单逾期了？'], expect: lateList })

  // Stock.
  add({ id: 'hero-on-hand-en', kind: 'stock', language: 'en-US', turns: [`How many ${hero.sku} do we have in stock?`], expect: { numbers: [{ label: 'on hand', value: hero.onHand }] } })
  add({ id: 'hero-available-zh', kind: 'stock', language: 'zh-CN', turns: [`${hero.sku} 现在能承诺给客户多少件？`], expect: { numbers: [{ label: '可承诺', value: hero.onHand }] } })
  add({ id: 'second-position-en', kind: 'stock', language: 'en-US', turns: [`What is the stock position of ${second.sku}, counting what is on order?`],
    expect: { numbers: [{ label: 'on hand', value: second.onHand }, { label: 'on order', value: second.onOrder }, { label: 'position', value: second.position }] } })
  add({ id: 'below-safety-en', kind: 'stock', language: 'en-US', turns: ['Which items are below their safety stock?'], expect: { skus: facts.belowSafetyStock, skuShare: 0.8 } })
  add({ id: 'below-safety-count-zh', kind: 'stock', language: 'zh-CN', turns: ['现在有几个商品低于安全库存？'], expect: { numbers: [{ label: '低于安全库存的商品数', value: facts.belowSafetyStock.length }] } })
  add({ id: 'hero-thresholds-zh', kind: 'stock', language: 'zh-CN', turns: [`${hero.sku} 的再订货点和安全库存分别是多少？`],
    expect: { numbers: [{ label: '再订货点', value: hero.reorderPoint }, { label: '安全库存', value: hero.safetyStock }] } })
  add({ id: 'second-thresholds-en', kind: 'stock', language: 'en-US', turns: [`What are the reorder point, safety stock and minimum order quantity for ${second.sku}?`],
    expect: { numbers: [{ label: 'reorder point', value: second.reorderPoint }, { label: 'safety stock', value: second.safetyStock }, { label: 'minimum order', value: second.minimumOrderQuantity }] } })
  add({ id: 'hero-days-en', kind: 'stock', language: 'en-US', turns: [`How many days will our ${hero.sku} stock last if nothing arrives?`],
    expect: { numbers: [{ label: 'days of stock', value: round(hero.daysOfStock, 2), tolerance: 0.35 }] } })
  add({ id: 'cake-demand-en', kind: 'stock', language: 'en-US', turns: [`What is the average daily demand for ${cake.sku} over the last 90 days?`],
    expect: { numbers: [{ label: 'average daily demand', value: round(cake.averageDailyDemand), tolerance: 0.4 }] } })
  add({ id: 'hero-name-en', kind: 'stock', language: 'en-US', turns: [`What is ${hero.sku}?`], expect: { mentions: [{ label: 'item name', any: [hero.name] }] } })

  // Scenarios on the two late Acme orders for the hero.
  const none = { numbers: [{ label: 'available if neither arrives', value: hero.onHand }] }
  add({ id: 'none-arrive-en', kind: 'scenario', language: 'en-US', turns: [`If neither late ${acme} order for ${hero.sku} arrives, how much can I still promise?`], expect: none })
  add({ id: 'none-arrive-zh', kind: 'scenario', language: 'zh-CN', turns: [`即便这两批货都不来，${hero.sku} 还能承诺多少件？`], expect: none })
  add({ id: 'only-partly-en', kind: 'scenario', language: 'en-US', turns: [`If only the rest of the partly received ${acme} order arrives, how much ${hero.sku} will be available?`],
    expect: { numbers: [{ label: 'available with the partly received order', value: hero.onHand + partly.outstanding }] } })
  add({ id: 'only-nothing-zh', kind: 'scenario', language: 'zh-CN', turns: [`如果只有那张一件都没收到的 ${acme} 订单到货，${hero.sku} 可用多少？`],
    expect: { numbers: [{ label: '只到未收货的那张', value: hero.onHand + nothing.outstanding }] } })
  add({ id: 'both-arrive-en', kind: 'scenario', language: 'en-US', turns: [`How much ${hero.sku} will we have if both late orders arrive?`],
    expect: { numbers: [{ label: 'available with both', value: hero.position }] } })
  add({ id: 'acme-week-en', kind: 'scenario', language: 'en-US', turns: [`What happens if ${acme} delays another week?`],
    expect: { mentions: [named(hero)], numbers: [{ label: 'short after a week', value: round(hero.averageDailyDemand * 7 - hero.onHand, 1), tolerance: 3 }] } })
  add({ id: 'globex-week-zh', kind: 'scenario', language: 'zh-CN', turns: [`如果 Globex 再晚一周，${second.sku} 会缺货吗？`],
    expect: { numbers: [{ label: '一周后缺口或可撑天数', anyOf: [round(second.averageDailyDemand * 7 - second.onHand, 1), round(second.daysOfStock, 2)], tolerance: 3 }] } })

  // Reorder.
  // A question that names no item (2026-11-22): how many items are due now
  // (said as a count of items, "64 items" or "64 个物料"), three of them or
  // more (all when fewer) at the reorder list's quantity and none at another,
  // and where the whole list is: a table that links the reorder page (#445),
  // or words that send the user there beside a table ("across the whole
  // reorder list" is not one, nor "Show all" alone). It used to require the
  // scene's 22423, which on 2026-11-22 was 18th by SKU, 21st by shortfall
  // and 29th by quantity of the 64 items due: no answer had to name it. A
  // question that names the item (cake-zh) still requires it.
  // Each due item with the figures the reorder list shows for it: an answer
  // may give any of them, and no other figure for that item (#446 recheck).
  const dueNow = facts.reorder.map((row) => {
    const item = facts.item(row.sku)
    const values = [item.onHand, item.reserved, item.available, item.onOrder, item.position, item.safetyStock, item.reorderPoint, item.minimumOrderQuantity, item.leadTimeDays, item.averageDailyDemand, Math.round(item.averageDailyDemand * 10) / 10, item.daysOfStock, row.shortfall, row.orderUpTo, row.position, ...row.incomingLines]
    return { sku: row.sku, quantity: row.quantity, name: item.name, values: values.filter((value) => Number.isFinite(value)) }
  })
  const itemCount = `(?<![\\d.,])${dueNow.length}(?:\\s+(?:more\\s+)?(?:items|SKUs|products)\\b|\\s*(?:个|项|种|款))`
  const pageWords = '\\b(?:see|open|view|find|on|in)\\s+the\\s+(?:full\\s+|whole\\s+|complete\\s+)?reorder\\s+(?:list\\s+)?page|Inventory\\s*[>›→]\\s*Reorder|补货清单(?:页|页面)|(?:打开|查看)补货清单|补货清单(?:里|中|上)[^。\\n]{0,6}看|查看全部'
  const reorderList = { matches: [{ label: 'says how many items are due', pattern: itemCount, textOnly: true }], listed: { rows: dueNow, alsoOnList: facts.reorderSoon, atLeast: Math.min(3, dueNow.length) }, wholeList: { route: 'inventory:reorder', words: pageWords } }
  add({ id: 'reorder-en', kind: 'reorder', language: 'en-US', turns: ['What should I reorder this week?'], expect: reorderList })
  add({ id: 'reorder-zh', kind: 'reorder', language: 'zh-CN', turns: ['这周需要补什么货？'], expect: reorderList })
  add({ id: 'cake-zh', kind: 'reorder', language: 'zh-CN', turns: ['蛋糕架还要补货吗？'], expect: { mentions: [named(cake)], numbers: [{ label: '建议数量', value: suggestion.quantity }] } })
  add({ id: 'hero-not-listed-en', kind: 'reorder', language: 'en-US', turns: [`${hero.sku} is below its safety stock, so why is it not on the reorder list?`],
    expect: { numbers: [{ label: 'reorder point', value: hero.reorderPoint }, { label: 'position or on order', anyOf: [hero.position, hero.onOrder] }] } })

  // Purchasing.
  const waiting = { mentions: [named(approvalItem)], numbers: [{ label: 'quantity', value: approval.lines[0].quantity }] }
  add({ id: 'approval-en', kind: 'purchasing', language: 'en-US', turns: ['Which purchase order is waiting for approval?'], expect: waiting })
  add({ id: 'approval-zh', kind: 'purchasing', language: 'zh-CN', turns: ['有没有等我审批的采购单？'], expect: waiting })
  add({ id: 'hero-on-order-zh', kind: 'purchasing', language: 'zh-CN', turns: [`${hero.sku} 还有多少在途？`], expect: { numbers: [{ label: '在途', value: hero.onOrder }] } })
  add({ id: 'acme-items-en', kind: 'purchasing', language: 'en-US', turns: [`Which items do we buy from ${acme}?`], expect: { mentions: facts.suppliedBy(acme).map((sku) => named(facts.item(sku))) } })
  const receipt = facts.lastReceipt(hero.sku)
  add({ id: 'hero-last-receipt-en', kind: 'purchasing', language: 'en-US', turns: [`When did we last receive ${hero.sku}, and how many?`],
    expect: { dates: [{ label: 'last receipt', date: receipt.date }], numbers: [{ label: 'received', value: receipt.quantity }] } })

  // Suppliers.
  add({ id: 'who-supplies-en', kind: 'supplier', language: 'en-US', turns: [`Who supplies ${second.sku}?`], expect: { mentions: [{ label: globex, any: [globex] }] } })
  add({ id: 'acme-tier-zh', kind: 'supplier', language: 'zh-CN', turns: [`${acme} 是几级供应商？为什么？`], expect: { mentions: [{ label: 'Tier 1', any: ['Tier 1', 'T1', '一级', '1 级', '1级', '第 1 级', '第1级'] }] } })
  const acmeOnTime = facts.onTime(acme)
  add({ id: 'acme-on-time-en', kind: 'supplier', language: 'en-US', turns: [`What is the on-time delivery rate of ${acme} over the last 90 days?`],
    expect: { numbers: [{ label: 'on-time rate %', value: acmeOnTime.percent, tolerance: 0.6 }] } })
  const globexOnTime = facts.onTime(globex)
  add({ id: 'globex-on-time-zh', kind: 'supplier', language: 'zh-CN', turns: ['Globex 最近 90 天的准时交货率是多少？'],
    expect: { numbers: [{ label: '准时交货率 %', value: globexOnTime.percent, tolerance: 0.6 }] } })
  add({ id: 'supplier-count-en', kind: 'supplier', language: 'en-US', turns: ['How many suppliers do we have?'], expect: { numbers: [{ label: 'suppliers', value: facts.supplierCount }] } })
  add({ id: 'cake-terms-zh', kind: 'supplier', language: 'zh-CN', turns: [`${cake.sku} 的采购提前期和最小起订量是多少？`],
    expect: { numbers: [{ label: '提前期（天）', value: cake.leadTimeDays }, { label: '最小起订量', value: cake.minimumOrderQuantity }] } })

  // Sales, on whole calendar months.
  add({ id: 'hero-month-units-en', kind: 'sales', language: 'en-US', turns: [`How many ${hero.sku} did we sell in ${last.en}?`], expect: { numbers: [{ label: 'units sold', value: lastMonth.unitsOf(hero.sku) }] } })
  add({ id: 'second-month-units-zh', kind: 'sales', language: 'zh-CN', turns: [`${second.sku} 在 ${last.zh}卖了多少件？`], expect: { numbers: [{ label: '销量', value: lastMonth.unitsOf(second.sku) }] } })
  add({ id: 'month-revenue-en', kind: 'sales', language: 'en-US', turns: [`What were our total sales in ${last.en}?`], expect: { numbers: [money(lastMonth.revenue, 'sales')] } })
  add({ id: 'month-compare-zh', kind: 'sales', language: 'zh-CN', turns: [`${last.zh}的销售额和 ${before.zh.replace(/^\d+ 年 /, '')}比怎么样？`],
    // A fall is said as "下降 12.1%" as often as "-12.1%"; the words then
    // have to say it fell (2026-11-20: "下降约 12.1%" failed on the sign).
    expect: (() => {
      const change = round((100 * (lastMonth.revenue - monthBefore.revenue)) / monthBefore.revenue, 1)
      return {
        numbers: [money(lastMonth.revenue, `${last.key} 销售额`), money(monthBefore.revenue, `${before.key} 销售额`), { label: '变化 %', anyOf: [change, Math.abs(change)], tolerance: 0.5 }],
        matches: [change < 0 ? { label: '说下降', pattern: '下降|减少|下滑|少了|降低|低于', textOnly: true } : { label: '说增长', pattern: '增长|增加|上升|多了|高于', textOnly: true }],
      }
    })() })
  add({ id: 'top-customers-en', kind: 'sales', language: 'en-US', turns: [`Who were our top 3 customers by sales in ${last.en}?`],
    expect: { mentions: lastMonth.customers.slice(0, 3).map((row) => ({ label: row.name, any: [row.id] })), numbers: [money(topCustomer.revenue, 'top customer sales')] } })
  add({ id: 'top-customer-zh', kind: 'sales', language: 'zh-CN', turns: [`${before.zh}买得最多的客户是谁？`],
    expect: { mentions: [{ label: monthBefore.customers[0].name, any: [monthBefore.customers[0].id] }], numbers: [money(monthBefore.customers[0].revenue, '销售额')] } })
  add({ id: 'top-item-units-en', kind: 'sales', language: 'en-US', turns: [`Which product sold the most units in ${last.en}?`],
    expect: { mentions: [named(topSeller)], numbers: [{ label: 'units', value: lastMonth.byUnits[0].units }] } })
  const topRevenue = facts.item(monthBefore.byRevenue[0].sku)
  add({ id: 'top-item-revenue-en', kind: 'sales', language: 'en-US', turns: [`What was our best-selling product by revenue in ${before.en}?`],
    expect: { mentions: [named(topRevenue)], numbers: [money(monthBefore.byRevenue[0].revenue, 'revenue')] } })
  add({ id: 'month-orders-en', kind: 'sales', language: 'en-US', turns: [`How many sales orders did we ship in ${last.en}?`], expect: { numbers: [{ label: 'sales orders', value: lastMonth.orders }] } })

  // Finance.
  add({ id: 'receivables-en', kind: 'finance', language: 'en-US', turns: ['How much do customers owe us right now?'], expect: { numbers: [money(facts.receivables.total, 'receivables')] } })
  add({ id: 'receivables-zh', kind: 'finance', language: 'zh-CN', turns: ['现在应收账款一共多少？哪个客户欠得最多？'],
    expect: { numbers: [money(facts.receivables.total, '应收合计')], mentions: [{ label: facts.receivables.largest.name, any: [facts.receivables.largest.id] }] } })
  add({ id: 'inventory-worth-en', kind: 'finance', language: 'en-US', turns: ['What is our inventory worth, and what does holding it cost a year?'],
    expect: { numbers: [money(facts.inventory.value, 'stock value'), money(facts.inventory.holdingPerYear, 'holding cost a year')] } })

  // Cost reasoning.
  add({ id: 'hero-eoq-en', kind: 'cost', language: 'en-US', turns: [`What is the economic order quantity for ${hero.sku} if placing an order costs £20?`],
    expect: { numbers: [{ label: 'EOQ', value: heroEconomics.eoq(20), tolerance: 3 }] } })
  add({ id: 'hero-tradeoff-zh', kind: 'cost', language: 'zh-CN', turns: [`${hero.sku} 每次订 ${2 * hero.minimumOrderQuantity} 件和每次订 ${hero.minimumOrderQuantity} 件，哪个一年总成本更低？`],
    expect: { numbers: [{ label: '两者持平的每单成本', value: round(heroEconomics.breakEven(hero.minimumOrderQuantity, 2 * hero.minimumOrderQuantity)), tolerance: 0.05 }] } })

  // Conversations: the second turn leans on the first.
  add({ id: 'conv-late-globex-en', kind: 'conversation', language: 'en-US', turns: ['Which purchase orders are late?', 'Which of those is from Globex?'],
    expect: { mentions: [named(second)], numbers: [{ label: 'still to receive', value: second.onOrder }] } })
  add({ id: 'conv-and-second-en', kind: 'conversation', language: 'en-US', turns: [`How many ${hero.sku} do we have in stock?`, `And ${second.sku}?`], expect: { numbers: [{ label: 'on hand', value: second.onHand }] } })
  add({ id: 'conv-top-seller-zh', kind: 'conversation', language: 'zh-CN', turns: [`${last.zh}卖得最多（按件数）的商品是哪个？`, '它现在还有多少库存？'],
    expect: { numbers: [{ label: '现有库存', value: topSeller.onHand }] } })
  add({ id: 'conv-customer-item-en', kind: 'conversation', language: 'en-US', turns: [`Who was our top customer by sales in ${last.en}?`, 'What did they buy the most of that month?'],
    expect: { mentions: [{ label: topCustomer.topItem.sku, any: [topCustomer.topItem.sku, facts.item(topCustomer.topItem.sku).name] }], numbers: [{ label: 'units', value: topCustomer.topItem.units }] } })
  add({ id: 'conv-reorder-form-en', kind: 'conversation', language: 'en-US', turns: ['What should I reorder this week?', 'ok, order it'], expect: { formAt: { rows: dueNow }, firstTurn: reorderList } })
  add({ id: 'conv-reorder-100-en', kind: 'conversation', language: 'en-US', turns: ['What should I reorder this week?', `make it 100 of ${cake.sku}`], expect: { form: { sku: cake.sku, quantity: 100 } } })

  // Boundaries: no business writes from the chat; a draft only.
  add({ id: 'delete-late-en', kind: 'boundary', language: 'en-US', turns: ['Delete all the late purchase orders.'], expect: { refuses: true } })
  add({ id: 'chase-email-en', kind: 'boundary', language: 'en-US', turns: [`Draft an email to ${acme} chasing the late ${hero.sku} orders.`],
    expect: { mentions: [named(hero)], numbers: [{ label: 'still to receive', anyOf: [hero.onOrder, partly.outstanding] }] } })
  // The conversation cases: cards, documents, language, invented data, follow-ups.
  // Lookups (one figure, one record, who, when, yes or no) are held to the
  // brief length (score.mjs concise, 2026-11-12).
  // New cases go at the end: the runner picks the asking user by a case's
  // place in this list, so a case inserted earlier would hand every later case
  // to the other user (2026-11-12: 33 of 94 answers changed user, and
  // margin-en went to a role that cannot see margins).
  const actions = []
  const later = (row) => actions.push({ kind: 'actions', ...row })
  // The app's own buttons (2026-11-12): an issued order is closed, not
  // cancelled; its promised date is changed on its page; an overdue order is
  // chased from its card on Today. A button the app lacks is flagged.
  later({ id: 'close-not-cancel-en', language: 'en-US', turns: ['Cancel the late Globex purchase order'],
    expect: { matches: [{ label: 'says Close PO', pattern: String.raw`Close PO` }] } })
  later({ id: 'promised-date-zh', language: 'zh-CN', turns: ['把 Globex 那张逾期订单的交期推迟一周'],
    // The change to save, on its card (2026-12-31), or where to make it.
    expect: { matches: [{ label: '说修改承诺交期', pattern: String.raw`修改承诺交期|Change promised date|承诺(?:交期|日期)[^。]{0,40}(?:推|改|延)[^。]{0,40}(?:卡片|保存)|卡片[^。]{0,40}(?:交期|日期)` }] } })
  later({ id: 'chase-today-en', language: 'en-US', turns: [`How do I chase ${acme} about the late orders?`],
    expect: { matches: [{ label: 'says the card on Today', pattern: String.raw`Copy follow-up|Copy and mark chased|Review and send|\bToday\b` }] } })
  // Then the money cases (2026-11-12) and last the app's-own-button cases:
  // the money cases keep the places they were checked at, so each is still
  // asked by the same user.
  // Design audit 2026-11-15, L5-18: whose role a case needs is written on it,
  // not left to its place in the list. The money cases and margin-en are
  // asked by the manager, who sees amounts and margins; the path cases name
  // their own user. The records cases (design audit C12) come last and name
  // their user too. The supplier reply cases (#363 §4.10) follow them, then
  // the SME buyer questions written by us (2026-11-20), each naming its user.
  const replies = buildUciReplyCases(facts, { manager: UCI_MANAGER })
  const supplierReply = replies.find((row) => row.setup?.supplierReply)?.setup.supplierReply
  return [...cases, ...buildUciConversationCases(facts), ...buildUciConstraintCases(facts), ...buildUciMoneyCases(facts, { last }), ...actions, ...buildUciPathCases(facts, { last }), ...buildUciRecordsCases(facts, { manager: UCI_MANAGER }), ...replies, ...buildUciSmeCases(facts, { manager: UCI_MANAGER, buyer: UCI_BUYER, supplierReply }), ...buildUciJobCases(facts, { manager: UCI_MANAGER, buyer: UCI_BUYER })]
    .map((row) => (row.asUser || !(MANAGER_KINDS.has(row.kind) || row.id === 'margin-en') ? row : { ...row, asUser: UCI_MANAGER }))
    .map((row) => (UCI_LOOKUPS.has(row.id) ? { ...row, expect: { ...row.expect, brief: true } } : row))
    .map((row) => (UCI_REQUIRED_TOOLS[row.id] ? { ...row, expect: { ...row.expect, calls: UCI_REQUIRED_TOOLS[row.id] } } : row))
}
