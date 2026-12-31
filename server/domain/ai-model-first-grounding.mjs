import { aiAnswerActionClaims, aiAnswerRecordStates } from './ai-answer-claims.mjs'

// The grounding check of the model-first assistant (docs/ai-model-first-design.md
// §3, decision M3): it replaces the slot templates. From the answer's title and
// text the server reads
//   - every record number (PO-020, LDM-001, SO-001);
//   - every name of a supplier, customer or item the workspace knows;
//   - every date (2026-10-28, Oct 28, 10月28日);
//   - every number, with its currency, percent sign or days;
// and each must appear in a tool result of this answer, after normalising
// formats (1,234.50 is 1234.5; $47.2k is 47,200 give or take 50), or come from
// the calculate tool, whose results are tool results too, or be worked out
// from the answer's own grounded figures (120 + 240 = 360; see workedOut;
// never an available figure). A number may be rounded. The question's own words count as given: a figure or a name the
// user wrote is not the model's invention. A cited record must be one a tool
// returned, and the text may not claim the assistant acted. What fails is
// listed with its kind; the loop gives the model one retry with the list, and
// the audit row keeps the kinds and counts only, never the text.
//
// The conversation so far (the earlier questions and answers) counts as given
// for record numbers and known names only: they name what was discussed, so
// "I did not mean to choose LDM-001 for you" passes. A figure or a date from an
// earlier turn must be read again.
//
// What it cannot see: rankings ("the most urgent"), "all" or "none" claims,
// numbers written as words (three, 三), a shortened name ("Acme" for Acme
// Components), and reasoning between correct numbers. The prompt asks for the
// basis of a ranking; the evaluation measures the rest (§7).

const text = (value) => String(value ?? '').trim()
const array = (value) => (Array.isArray(value) ? value : [])
const fold = (value) => text(value).normalize('NFKC').toLowerCase()
// Text whose figures are read. NFKC turns a Chinese comma into ",", which ran
// two figures into one: "$2,500，100 个是 $1,250" read as $2,500,100
// (2026-11-07). A space after it keeps them apart.
const figuresText = (value) => String(value ?? '').replace(/，/g, ', ').normalize('NFKC')
const CJK = /[㐀-鿿]/u
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const AI_GROUNDING_KINDS = Object.freeze(['record', 'name', 'date', 'number', 'citation', 'action_claim', 'limit_claim', 'format'])

// Wording that blames a permission or a system limit for what the assistant
// does not do itself. Where it can propose (it opens a filled-in form for the
// user to submit), that is not why: the user confirms every change by design.
const LIMIT_CLAIMS = [
  /没有[^。，！？,.!?]{0,8}权限|无权|权限不足|权限(?:只能|仅能|有限|不够)|系统(?:设定|设置)?的?限制|系统不允许|不被允许|(?:无法|不能)(?:直接|帮你|帮您|为你|为您)?(?:创建|新建|建立)/,
  /\b(?:cannot|can't|am unable to|unable to)\s+(?:directly\s+)?(?:create|make)\b/i,
  /\b(?:do not|don't|cannot|can't)\s+have\s+(?:the\s+)?permission\b|\bno permission\b|\bmy permissions? (?:only|are limited)\b|\bnot (?:allowed|permitted) to\b|\bsystem (?:limit|limits|restriction|restrictions)\b/i,
]

// Record numbers: letters, then hyphenated parts ending in digits.
const RECORD = /(?<![\w-])[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*-\d+[A-Za-z0-9]*(?![\w-])/g
// Words written with a number that are no record: tier-1, and top-10,
// last-30 and the like (2026-11-10 on Flash: "that top-10 share" was marked
// as an unknown record).
const NOT_RECORD = /^(?:tier|top|bottom|first|last|next|past|best|worst)-\d+$/i

// A number of three digits or more on its own: no currency, percent or decimals.
const BARE_NUMBER = /(?<![\w.,£$€¥-])\d{3,}(?![\w%]|[.,]\d)/g
// Where such a number stands for the name it is part of: "customer 13756",
// "13756's orders", 13756 的订单. Beside a currency, a unit or a word for how
// much ("owes GBP 13756", "13756 pcs", 共 13756 的货款) it is a figure.
const NAMED_BEFORE = /(?:\b(?:customer|client|supplier|vendor)|客户|供应商)\s*#?$/i
const FIGURE_BEFORE = /(?:[£$€¥]|\b[A-Z]{3}|[共欠为是达有付收约计额超])\s*$/
const NAMED_AFTER = /^(?:['’]s\s|\s*的)/
const UNIT_WORD = /^\s*(?:(?:pcs|pieces?|units?|days?|weeks?|months?|hours?|boxe?s?|packs?|sets?|cases?|kg|pounds?|dollars?|euros?)\b|[件个箱套张条包盒支瓶台天周月元镑]|只(?![差有剩要能够缺是需])|英镑|美元|欧元)/i
const CURRENCY_CODE = /^\s*[A-Z]{3}\b/
const unitAfter = (after) => UNIT_WORD.test(after) || CURRENCY_CODE.test(after)
const standsForName = (before, after) => !unitAfter(after) && (NAMED_BEFORE.test(before) || (NAMED_AFTER.test(after) && !FIGURE_BEFORE.test(before)))
// A year inside a quarter's name ("Q1 2027", "the first quarter of 2027",
// 2027 年第一季度), not a quantity after one ("last quarter 2027 units").
const QUARTER_BEFORE_YEAR = /\b(?:Q[1-4](?:\s+of)?|quarter\s+of)\s*$/i
const QUARTER_AFTER_YEAR = /^\s*年?\s*(?:Q[1-4](?!\d)|第?[一二三四1-4]\s*季)/i
// "in 5 of 6 past 21-day stretches" (ai-read-service-tools.mjs) and how
// answers put it: 5 of the last 6 stretches, 6 段中的 5 段, 6 个 21 天周期中有 5 个.
const SUGGESTION_RULE = 'in 5 of 6 past '
// Only of stretches of days: 5 of 6 suppliers is a count of its own.
const SUGGESTION_RULE_SAID = [
  /\b5 (?:out )?of (?:the |every )?(?:last |past )?6(?=\s+(?:(?:last|past|recent)\s+)?(?:\d{1,2}[\s-]days?\s+)?(?:stretch(?:es)?|periods?|windows?|cycles?)\b)/gi,
  /(?<!\d)6\s*(?:段|个\s*(?:\d{1,2}\s*天|周期|时段|窗口))[^。；\n]{0,12}?[中里][^。；\n\d]{0,4}5(?=\s*[个段])/g,
]

// The record numbers in a text as this check reads them, NFKC-normalised.
export function aiGroundingRecordNumbers(value) {
  return [...String(value ?? '').normalize('NFKC').matchAll(RECORD)].map((match) => match[0]).filter((token) => !NOT_RECORD.test(token))
}
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
const MONTH = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)'
const DATE_PATTERNS = [
  { pattern: /(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g, read: (m) => ({ year: +m[1], month: +m[2], day: +m[3] }) },
  { pattern: /(?<!\d)(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g, read: (m) => ({ year: m[1] ? +m[1] : null, month: +m[2], day: +m[3] }) },
  { pattern: /(?<!\d)(\d{4})\s*年\s*(\d{1,2})\s*月/g, read: (m) => ({ year: +m[1], month: +m[2], day: null }) },
  // A range of months written once (2026 年 10—11 月, 1-3 月): both months
  // (2026-11-20: the 10 of "10—11 月" was read as a figure).
  { pattern: /(?<![\d.])(?:(\d{4})\s*年\s*)?(\d{1,2})\s*[—–\-~～至到]\s*(\d{1,2})\s*月(?!\s*\d)/g, read: (m) => ({ year: m[1] ? +m[1] : null, month: +m[2], day: null, endMonth: +m[3] }) },
  // A month alone (上季度 7月至9月), not a count of months (3 个月).
  { pattern: /(?<![\d.])(\d{1,2})\s*月(?!\s*\d)/g, read: (m) => ({ year: null, month: +m[1], day: null }) },
  // A range of days in one month, both checked (2026-11-08 on DeepSeek: "本周内
  // （Nov 9–15, 2026）", a week the projection gave, read as Nov 9 and the number 15).
  { pattern: new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})\\s*[–—-]\\s*(\\d{1,2})(?:,?\\s+(\\d{4}))?(?!\\d)`, 'gi'), read: (m) => ({ year: m[4] ? +m[4] : null, month: MONTHS[m[1].slice(0, 3).toLowerCase()], day: +m[2], endDay: +m[3] }) },
  { pattern: new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?!\\d)`, 'gi'), read: (m) => ({ year: m[3] ? +m[3] : null, month: MONTHS[m[1].slice(0, 3).toLowerCase()], day: +m[2] }) },
  { pattern: new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}\\b\\.?(?:,?\\s+(\\d{4}))?`, 'gi'), read: (m) => ({ year: m[3] ? +m[3] : null, month: MONTHS[m[2].slice(0, 3).toLowerCase()], day: +m[1] }) },
  { pattern: new RegExp(`\\b${MONTH}\\s+(\\d{4})(?!\\d)`, 'gi'), read: (m) => ({ year: +m[2], month: MONTHS[m[1].slice(0, 3).toLowerCase()], day: null }) },
  // Written with slashes, in the workspace's order (aiSlashDateParts).
  { pattern: /(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d/])/g, read: (m, dayFirst) => ({ year: +m[3], ...(aiSlashDateParts(+m[1], +m[2], dayFirst) || { month: 0, day: 0 }) }) },
]

// Whether the workspace writes the day before the month (en-GB 18/11/2026)
// or after it (en-US 11/18/2026; zh-CN 2026/11/18), from its locale's own
// date format. An unknown locale reads month first, as before.
export function aiSlashDayFirst(locale) {
  try {
    const parts = new Intl.DateTimeFormat(String(locale || 'en-US'), { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(Date.UTC(2026, 10, 18))
    return parts.find((part) => part.type === 'day' || part.type === 'month')?.type === 'day'
  } catch {
    return false
  }
}

// The month and day of a slash date (design audit, en-GB follow-up to
// L11-27): read in the workspace's order. One that order cannot read but the
// other can (18/11 in an en-US workspace) is read the other way, since no one
// can mistake it; one both orders can read (05/06) is read the workspace's
// way only, as its readers read it. null when neither order is a date.
export function aiSlashDateParts(first, second, dayFirst = false) {
  const valid = (month, day) => month >= 1 && month <= 12 && day >= 1 && day <= 31
  const [month, day] = dayFirst ? [second, first] : [first, second]
  if (valid(month, day)) return { month, day }
  if (valid(day, month)) return { month: day, day: month }
  return null
}
// A month and day written 10/28 or 11-07 is a date only when the tool results
// hold one; otherwise its parts are checked as numbers ("4/5 deliveries",
// "3-5 days"). On 2026-11-03 the reorder answer wrote order-by days as 11-07
// and 12-27, and each was read as the numbers 07 and 27, so a correct answer
// fell back to the rules.
const SLASH_DAY = /(?<![\d/.])(\d{1,2})\/(\d{1,2})(?![\d/])/g
const DASH_DAY = /(?<![\w./-])(\d{1,2})-(\d{1,2})(?![\w/-]|\.\d)/g
const CURRENCY_WORDS = [
  [/^(?:US\$|\$|USD|美元)$/i, ['USD', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD']], [/^(?:€|EUR|欧元)$/i, ['EUR']], [/^(?:£|GBP|英镑)$/i, ['GBP']],
  [/^(?:¥|￥|CNY|RMB|元|人民币)$/i, ['CNY', 'JPY']], [/^(?:JPY|日元)$/i, ['JPY']], [/^(?:CAD)$/i, ['CAD']], [/^(?:AUD)$/i, ['AUD']],
]
const NUMBER = /(?<cur>US\$|\$|€|£|¥|￥|\b(?:USD|EUR|GBP|CNY|RMB|JPY|CAD|AUD)\b)?\s?(?<![\w.])(?<num>[-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?![\d.,]\d)(?!(?:st|nd|rd|th)\b)(?<scale>[kK](?![a-zA-Z])|[mM](?![a-zA-Z])|bn\b|万|亿|千)?\s?(?<suffix>%|％|percent\b|per cent\b|个百分点|USD\b|EUR\b|GBP\b|CNY\b|美元|欧元|英镑|人民币|元|days?\b|天|日)?/g
const SCALES = { k: 1e3, K: 1e3, m: 1e6, M: 1e6, bn: 1e9, 千: 1e3, 万: 1e4, 亿: 1e8 }
// Periods a question names in words, and their days.
const PERIOD_WORDS = Object.freeze([
  [/\b(?:a|one|another|next)\s+week\b|一周|一个星期|一星期|一礼拜/i, 7],
  [/\btwo\s+weeks\b|两周|两个星期|二周/i, 14],
  [/\b(?:a|one|next)\s+month\b|一个月/i, 30],
])
// Receivables aging buckets are amounts too: current, 1_30 … 90_plus
// (2026-11-11 on Flash: "未到期 £74,505.50，逾期 1–30 天 £4,478.51" was right
// and flagged).
// The money tools' figures are amounts too: sales, gross profit, cash in and
// out and their net, what is owed and overdue (2026-11-14 on DeepSeek: "Gross
// profit was £37,489.70" was right and flagged). Named whole, so overdueDays
// stays a count of days.
const MONEY_KEY = /amount|value|total|spend|committed|difference|variance|price|cost|balance|outstanding|budget|result|revenue|profit|^current$|^\d+_(?:\d+|plus)$|^(?:receivedFromCustomers|paidToSuppliers|net|owed|overdue|dueIn7Days)$/i
const PERCENT_KEY = /percent|share|rate|result/i
const DAYS_KEY = /day|delay|overdue|result|between|lead/i
// A figure written as available or available to promise comes from such a
// field (2026-11-08 on DeepSeek: "stays at 168 pcs available to promise",
// 48 on hand plus one late order of 120, where the tools gave 408).
// late_order_impact's figures without some late lines are available to
// promise too ("PO-202610-0022 不来，可承诺量 288 件").
const AVAILABLE_KEY = /avail|atp|^without(?:These|Every)/i
const AVAILABLE_AFTER = /^\s*(?:[A-Za-z]{1,6}\.?\s+|[件个箱卷套只台]\s*)?(?:are\s+|is\s+|of\s+)?(?:available|atp\b|可用|可承诺)/i
const AVAILABLE_BEFORE = /(?:available(?:\s+to\s+promise)?|\bATP|可承诺量?|可用(?:量|库存)?)\s*(?:is|was|of|stays at|would be|:|：|(?:就|仍|还|也|只)?(?:为|是|有)|只剩|剩下?)?\s*(?:about|约)?\s*$/i
// A stock figure written for "if neither arrives" or "without both" is
// today's available stock (2026-11-08 on DeepSeek: "即便这两批货都不来…不计入
// 这两批货的 168 件", the figure without one of two late orders; without both
// it was 48). Only that scenario is checked: which order a figure "without
// PO-…" leaves out is not read.
// late_order_impact's withoutEveryLateLine counts too (2026-11-09 on Flash:
// "408 pcs with these late lines counted (288 without)", 288 being the figure
// without one of the two).
const NONE_ARRIVE_KEY = /^(?:available|availableToday|availableIfNoLateLinesArrive|withoutEveryLateLine)$/
const NONE_ARRIVE_EN = String.raw`\b(?:without|excluding|not\s+counting)\s+(?:both|either|any|all|the\s+two|these\s+two|those\s+two)\b|\b(?:without|excluding|not\s+counting)\s+(?:them|these(?:\s+late)?\s+(?:lines|orders)|the\s+late\s+(?:lines|orders|ones))\b|\b(?:if|when|even\s+if)\s+(?:neither|none|nothing)\b|\bwith\s+(?:neither|none)\b|\b(?:before|until)\s+(?:either|any|both)\s+(?:of\s+them\s+)?(?:\w+\s+)?(?:arrives?|lands?|comes?)\b`
const NONE_ARRIVE_ZH = String.raw`(?:两|二|2|几|所有|全部|这些|那些)\s*(?:批|张|笔|单|份)[^，。；！？\d]{0,8}?都?不(?:来|到|计|算|含)|(?:都|全都|全部|全)不(?:来|到)|(?:不计入?|不算|不含|扣除|去掉|排除|除去)\s*(?:这|那)?\s*(?:两|二|2|几|所有|全部|这些)\s*(?:批|张|笔|单)|(?:两|二|2|所有|全部|这些)\s*(?:批|张|笔|单)[^，。；！？\d]{0,8}?(?:到货|到达|入库)之?前`
const NONE_ARRIVE = new RegExp(`${NONE_ARRIVE_EN}|${NONE_ARRIVE_ZH}`, 'gi')
// After the figure, the phrase is its condition ("48 pcs if neither arrives",
// "48 件（两批都不来时）", "(48 without)" after "with the late lines counted"),
// not its subject ("PO-…的 240 件都不来").
const NONE_ARRIVE_START = new RegExp(`^(?:[（(,，]\\s*)?(?:${NONE_ARRIVE_EN})|^without(?=[)）,，;；.。]|$)|^[（(]\\s*(?:如果|若|假如|要是|在)?\\s*(?:这|那)?\\s*(?:${NONE_ARRIVE_ZH})|^[,，]\\s*(?:如果|若|假如|要是)\\s*(?:这|那)?\\s*(?:${NONE_ARRIVE_ZH})`, 'i')
// Words that make the figure another measure: a shortfall, demand, a rate,
// safety stock, a week.
const NOT_STOCK = /short|gap|need|demand|outstanding|on\s+order|to\s+receive|still\s+due|\btotal\b|in\s+all|differ|未收|在途|合计|总计|差额|相差|差距|共计|cost|price|spend|value|safety|reorder|\brate\b|\bper\b|\ba\s+(?:day|week|month)\b|weekly|daily|\bweeks?\b|\bdays?\b|\bmonths?\b|sold|sell|ship|缺|不足|需求|需要|成本|价格|金额|安全库存|再订货|补货|每天|每周|每月|日均|周均|销量|发货|出货|订货量|采购量|(?:[一二两三四五六七八九十几]|下)(?:周|天|个月)/i
const NOT_STOCK_AFTER = /^\s*(?:[A-Za-z]{1,6}\.?|[件个箱卷套只台])?\s*(?:short|below|less|fewer|more|a\s+(?:day|week|month)\b|per\b|each\b|\/|缺|短缺|不足|每|多|少)/i
const NONE_UNIT = /^\s*(?:[A-Za-z]{1,6}\b|[件个箱卷套只台])?\s*(?:available|可用)?\s*/i
// And a word that says the figure is a stock quantity, so a count ("if none
// of the 5 orders is late") is left alone.
const BOTH_ARRIVE = /都到|全到|到齐|都来|到货后|计入后|算上|\b(?:once|if|when|with)\s+(?:both|they|them|all)\b|\bvs\b|versus/i
const STOCK_CUE = /avail|stock|on\s*hand|\bleft\b|remain|\bunits?\b|\bpcs\b|pieces|\bATP\b|可用|库存|现货|件|个|箱|卷|套|只|台|剩/i
// The scenario where only some of an item's open orders arrive: "If only the
// remaining 120 pcs on PO-… arrive, 85123A would have 168 pcs available",
// 如果只有 PO-…到货，可用量会是 288 件 (2026-11-09 on Flash, the UCI walkthrough
// question set: right, and flagged, since stock_projection was not called and
// no field held 168). A figure written in that scenario may be today's
// available stock of one SKU plus what is still to receive on some of its open
// orders (see onlyArriveFigures); outside it, an available figure still comes
// from its own field, so "stays at 168 pcs available to promise" is refused.
const ONLY_ARRIVE = /\b(?:if|when)\s+only\b|\bonly\s+(?:the\s+)?(?:\S+\s+){0,10}?(?:arrives?|arrived|lands?|comes?\s+in|is\s+received)\b|\bwith\s+(?:just|only)\b|只有.{0,60}?(?:到货|到达|到了|来了|来的话|入库|收到)|只(?:来|收到)|只到(?!期|\s*\d)|仅.{0,60}?(?:到货|到达|入库)/i

// Whether a plain figure is written for the scenario where none of the late
// orders arrives: the phrase ends shortly before it with only joining words
// between ("从不计入这两批货的 168 件", "without both orders it would be 48
// pcs"), or follows it ("48 pcs if neither arrives").
function noneArriveFigure(before, after) {
  const unit = after.match(NONE_UNIT)[0]
  // A measure named right after the figure ("358 件的再订货点") makes it that
  // measure; one in the next clause ("288 件，仍高于安全库存") does not.
  if (NOT_STOCK.test(after.split(/[，,。；;：:（(]/)[0].slice(0, 14)) ||NOT_STOCK_AFTER.test(after) || !STOCK_CUE.test(`${before} ${unit}`)) return false
  const found = [...before.matchAll(NONE_ARRIVE)].pop()
  if (found) {
    // "从 408 件降到 168 件", "drops from 408 pcs to 168": the change's
    // starting figure is a joining span, and the figure after it is the
    // scenario's.
    const between = before.slice(found.index + found[0].length).replace(/(?:\bfrom|从|由)\s*[\d,.]+\s*(?:[A-Za-z]{1,6}\b|[件个箱卷套只台])?\s*(?:to|down\s+to|降到|降至|减少到|减到|变为|变成|到)\s*$/i, ' ')
    // "两批未到的 360 件" and "去掉这两单的 360 件" are the orders' own
    // quantity; "不计入这两批货的 168 件" is stock without them.
    const ordersOwn = /^\s*的/.test(between) && !/^(?:不计|不算|不含)/.test(found[0])
    // A colon starts another point, and "都到的话" or "once both arrive" turns
    // to the other case ("两单都到 vs 都不来：** 都到的话可用量是 408 件").
    // "从 408 件降到 48 件", "drops from 408 to 48": the figure after "from" is
    // the one before the change.
    const fromFigure = /(?:\bfrom|从|由)\s*$/i.test(between)
    if (!ordersOwn && !fromFigure && between.length <= 30 && !/[\d.!?。！？；;:：\n]/.test(between) && !NOT_STOCK.test(between) && !BOTH_ARRIVE.test(between)) return true
  }
  return NONE_ARRIVE_START.test(after.slice(unit.length)) && !NOT_STOCK.test(before.slice(-24))
}

function currencyCodes(word) {
  const found = CURRENCY_WORDS.find(([pattern]) => pattern.test(text(word)))
  return found ? found[1] : null
}

// Fields that hold a document's own words (search_documents passages): a
// number or a date written in them counts as given, whatever it measures.
// A supplier tier's reason is a person's words too (2026-11-10 on Flash: its
// "No. 2 of 200 products… 7% of purchase spend", quoted, was flagged).
const PROSE_KEYS = new Set(['excerpt', 'section', 'document', 'tierReason'])
const PROSE_NUMBER = /(?<![\w.])\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?<![\w.])\d+(?:\.\d+)?/g
// A count a passage writes as a word ("within three business days",
// 三个工作日), which an answer writes as 3. From two to twenty only: "one" and
// 一 mean much else in prose, and a compound ("three-way match") is no count.
const PROSE_WORDS = Object.freeze({ two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 })
const PROSE_WORD = new RegExp(`\\b(${Object.keys(PROSE_WORDS).join('|')})\\b(?!-)`, 'gi')
// What a count beside a list counts: up to two words, then the noun (6 FOODS_3
// items, 3 late purchase orders), or a Chinese measure word (6 个, 3 张).
// An item of a numbered list, quoted or not, with its number.
const LIST_ITEM = /^\s*(?:>\s*)*(\d{1,2})[.)]\s+/gm
// Payment terms, read as a term: Net 30, 2/10 net 30, 月结 30 天.
const PAYMENT_TERMS = /(?:\b\d{1,2}\/\d{1,2}\s+)?\bnet\s?\d{1,3}\b|月结\s*\d{1,3}\s*天/giu
// What marks a figure as rounded, before or after it.
const APPROX_BEFORE = /(?:\babout|\baround|\broughly|\bapproximately|\bapprox\.?|~|≈|约|大约|大概|近)\s*$/i
const APPROX_AFTER = /^\s*(?:左右|上下)/
// What points at a step of a numbered list: "step 2", "steps 1 and 2", 第 2 步, 步骤 3.
// What makes a number the size of a ranked list: "top 10", "top-10", 前 10.
const TOP_BEFORE = /(?:\b(?:top|first|largest|biggest|leading)[\s-]*|前\s*)$/i
// How many rows each list of the results holds, also one cut at its limit.
function listSizesOf(results) {
  const sizes = new Set()
  const walk = (value) => {
    if (Array.isArray(value)) {
      const objects = value.filter((row) => row && typeof row === 'object' && !Array.isArray(row))
      if (objects.length >= 2) sizes.add(objects.length)
      value.forEach(walk)
    } else if (value && typeof value === 'object') Object.values(value).forEach(walk)
  }
  walk(results)
  return sizes
}
const STEP_BEFORE = /(?:\bsteps?|步骤|第)[^.\n。！？!?]{0,16}$/i
const COUNT_NOUN =/^\s*(?:(?:[\p{L}\p{N}_-]+\s+){0,2}(?:items?|skus?|products?|orders?|requests?|suppliers?|customers?|lines?|records?)(?![\p{L}])|(?:个|项|张|家|种|笔|条|款))/iu
// An answer about overdue or aged amounts, and the bucket labels it may write:
// 1–30, 31–60, 61–90, 91–120, 121–180, over 90 days, over-90-day, 90+ days,
// 超过 90 天, 90 天以上.
const AGING_CUE = /\bage?ing\b|overdue|past[\s-]due|\bbuckets?\b|账龄|逾期/i
const BUCKET_DASH = String.raw`\s*[-–—~～至到]\s*`
const AGING_BUCKET = new RegExp([
  `(?<!\\d|\\d[.,])(?:[01]${BUCKET_DASH}30|31${BUCKET_DASH}60|61${BUCKET_DASH}90|91${BUCKET_DASH}120|121${BUCKET_DASH}180)(?!\\d|[.,]\\d)`,
  String.raw`(?:\bover|\bmore\s+than|\bolder\s+than|\bbeyond|>|超过)\s*-?\s*(?:30|60|90|120|180|365)\s*-?\s*(?:days?\b|天)`,
  String.raw`(?<!\d|\d[.,])(?:30|60|90|120|180|365)\s*\+(?:\s*(?:days?\b|天))?`,
  // 2026-11-11 on Flash: "逾期 31 天以上没有".
  String.raw`(?<!\d|\d[.,])(?:30|31|60|61|90|91|120|121|180|181|365)\s*天以上`,
].join('|'), 'gi')
const ZH_DIGITS = Object.freeze({ 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 })
const ZH_COUNT = /([二两三四五六七八九]?十[一二三四五六七八九]?|[二两三四五六七八九])\s*(?=个|天|日|周|次|件|家|笔|名|项|条|份|小时|工作日|月|年)/g
const zhCount = (value) => {
  if (!value.includes('十')) return ZH_DIGITS[value]
  const [tens, ones] = value.split('十')
  return (tens ? ZH_DIGITS[tens] : 1) * 10 + (ones ? ZH_DIGITS[ones] : 0)
}

// Everything the tool results of this answer hold: their strings (one text to
// search), their numbers with the key and currency they came with, and their
// dates and months. A date written in a passage without its year is kept as
// ????-MM-DD, which matches the same day in any year.
// dayFirst: the workspace writes slash dates day first (aiSlashDayFirst).
export function aiGroundingSources(results = [], { dayFirst = false } = {}) {
  const strings = []
  const numbers = []
  const days = new Set()
  const months = new Set()
  const names = new Set()
  const nameOrigins = new Map()
  // The last days of the reorder list's 7- and 30-day windows: not recorded
  // dates, so they ground only a date the answer says items fall due or must
  // be ordered by (#404 review: as recorded dates they grounded "PO-…
  // arrives 27 Nov" too).
  const windowEnds = new Set()
  const addDates = (value) => {
    for (const match of value.matchAll(/(?<!\d)(\d{4})-(\d{2})(?:-(\d{2}))?(?!\d)/g)) {
      months.add(`${match[1]}-${match[2]}`)
      if (match[3]) days.add(`${match[1]}-${match[2]}-${match[3]}`)
    }
  }
  const addProse = (value) => {
    let rest = figuresText(value)
    for (const { pattern, read } of DATE_PATTERNS) {
      rest = rest.replace(pattern, (...match) => {
        const date = read(match, dayFirst)
        if (!date.month || date.month > 12 || (date.endDay !== undefined && (date.endDay <= date.day || date.endDay > 31))) return match[0]
        const year = date.year ? String(date.year) : '????'
        const month = String(date.month).padStart(2, '0')
        months.add(`${year}-${month}`)
        if (date.endMonth >= 1 && date.endMonth <= 12) months.add(`${year}-${String(date.endMonth).padStart(2, '0')}`)
        if (date.day) days.add(`${year}-${month}-${String(date.day).padStart(2, '0')}`)
        if (date.endDay) days.add(`${year}-${month}-${String(date.endDay).padStart(2, '0')}`)
        return ' '.repeat(match[0].length)
      })
    }
    for (const match of rest.matchAll(PROSE_NUMBER)) numbers.push({ value: Number(match[0].replace(/,/g, '')), key: 'text', currency: null, unit: null })
    for (const match of rest.matchAll(PROSE_WORD)) numbers.push({ value: PROSE_WORDS[match[1].toLowerCase()], key: 'text', currency: null, unit: null })
    for (const match of rest.matchAll(ZH_COUNT)) numbers.push({ value: zhCount(match[1]), key: 'text', currency: null, unit: null })
  }
  const walk = (value, key = '', parent = null) => {
    if (value === null || value === undefined) return
    if (typeof value === 'number') { if (Number.isFinite(value)) numbers.push({ value, key, currency: text(parent?.currency).toUpperCase() || null, unit: text(parent?.unit).toLowerCase() || null }); return }
    if (typeof value === 'string') {
      strings.push(fold(value))
      addDates(value)
      // A name with a number in it (Customer 14096 (United Kingdom)): its
      // number is part of the name, not a figure (2026-11-07: a top-customers
      // answer had every customer's number flagged).
      // So is the part before a bracket, which a Chinese answer may follow
      // with its own words (Customer 16684（英国）).
      if (NAME_KEYS.has(key) && /\p{L}/u.test(value) && /\d/.test(value) && value.trim().length >= 3) {
        const head = value.split(/\s*[(（]/)[0].trim()
        for (const name of new Set([value.trim(), head])) {
          if (!/\p{L}/u.test(name) || !/\d/.test(name) || name.length < 3) continue
          names.add(name)
          // Also with its long numbers grouped, as an answer may write them
          // (2026-11-08 on DeepSeek: "Customer 16,684" for Customer 16684).
          const grouped = name.replace(/\d{4,}/g, (digits) => Number(digits).toLocaleString('en-US'))
          if (grouped !== name) { names.add(grouped); nameOrigins.set(grouped, name) }
        }
      }
      if (/^-?[\d,]+(?:\.\d+)?$/.test(value.trim())) numbers.push({ value: Number(value.replace(/,/g, '')), key, currency: text(parent?.currency).toUpperCase() || null, unit: null })
      else if (PROSE_KEYS.has(key)) addProse(value)
      // A plan's lines as the solver writes them ("FOODS_3_090 390, ..."):
      // each figure is a quantity (2026-11-06: an answer quoting the plan
      // without a budget, 81 units, was flagged though the tool gave it).
      // Digits inside a SKU are not read.
      else if (key === 'lines') for (const match of value.matchAll(PROSE_NUMBER)) numbers.push({ value: Number(match[0].replace(/,/g, '')), key: 'quantity', currency: null, unit: null })
      return
    }
    if (typeof value === 'boolean') return
    if (Array.isArray(value)) { addCounts(value, parent); for (const item of value) walk(item, key, parent); return }
    if (typeof value === 'object') {
      for (const [name, entry] of Object.entries(value)) {
        if (name === 'dueWindowEnds' && entry && typeof entry === 'object') { for (const day of Object.values(entry)) if (/^\d{4}-\d{2}-\d{2}$/.test(text(day))) windowEnds.add(text(day)); continue }
        walk(entry, name, value)
      }
    }
  }
  // The counts a list of rows holds without writing them: how many rows share
  // a value (3 of the late orders are Northstar's) or have a flag set (10 of
  // the 12 raised to the minimum order). 2026-11-07: "FOODS_3 items (6)" was
  // flagged though the reorder list had 6 rows from that supplier. Only from a
  // whole list: rows cut at the limit (more > 0) would count short. The list's
  // own size is its total field.
  const addCounts = (rows, parent) => {
    const objects = rows.filter((row) => row && typeof row === 'object' && !Array.isArray(row))
    if (objects.length < 2 || Number(parent?.more) > 0) return
    const groups = new Map()
    for (const row of objects) {
      for (const [name, entry] of Object.entries(row)) {
        const value = typeof entry === 'boolean' ? String(entry) : typeof entry === 'string' ? fold(entry) : typeof entry?.name === 'string' ? fold(entry.name) : ''
        if (!value) continue
        const group = `${name}\u0000${value}`
        groups.set(group, [...(groups.get(group) || []), row])
      }
    }
    for (const count of new Set([...groups.values()].map((members) => members.length))) numbers.push({ value: count, key: 'count', currency: null, unit: null })
    addTotals(objects, groups)
  }
  // The totals a whole list holds without writing them: a quantity or amount
  // added up over every row, and over the rows that share a value (two late
  // orders from one supplier). 2026-11-09 on Flash, the UCI walkthrough
  // question set: "360 pcs are still to receive across the two orders" and
  // "这 3 张订单合计待收货 810 件" from list_purchase_orders' remaining 120,
  // 240 and 450 were flagged. Each total keeps its field's name, so it
  // measures what the field does; amounts only in one currency. Never
  // available stock: several items' available stock together is no item's.
  const addTotals = (rows, groups) => {
    if (rows.length > TOTAL_ROWS) return
    const sets = [rows, ...[...groups.values()].filter((members) => members.length >= 2 && members.length < rows.length)]
    for (const members of sets) {
      const totals = new Map()
      for (const row of members) {
        for (const [name, entry] of Object.entries(row)) {
          if (!TOTAL_KEY.test(name) || NOT_TOTAL_KEY.test(name) || AVAILABLE_KEY.test(name)) continue
          const amount = typeof entry === 'number' ? entry : typeof entry?.amount === 'number' ? entry.amount : null
          if (amount === null || !Number.isFinite(amount)) continue
          const currency = text(typeof entry === 'number' ? row.currency : entry.currency).toUpperCase() || null
          const total = totals.get(name) || { value: 0, rows: 0, currencies: new Set() }
          total.value += amount
          total.rows += 1
          total.currencies.add(currency)
          totals.set(name, total)
        }
      }
      for (const [name, total] of totals) {
        if (total.rows < 2 || total.currencies.size > 1) continue
        numbers.push({ value: Math.round(total.value * 100) / 100, key: name, currency: [...total.currencies][0], unit: null })
      }
    }
  }
  for (const result of array(results)) walk(result)
  return { haystack: `\n${strings.join('\n')}\n`, numbers, days, months, windowEnds, names: [...names], nameOrigins, onlyArrive: onlyArriveFigures(results) }
}

// The fields a list's totals are taken from: quantities and amounts, not
// prices, rates, averages, days or thresholds.
const TOTAL_ROWS = 200
const TOTAL_KEY = /quantity|remaining|ordered|received|outstanding|toReceive|amount|balance|value|spend|revenue|sales|units|shortage|incoming|onHand/i
const NOT_TOTAL_KEY = /price|rate|percent|share|average|avg|perDay|daily|days|lead|minimum|moq|reorder|safety|rank/i

// The figures for some of an item's open orders arriving (see ONLY_ARRIVE):
// its available stock today plus what is still to receive on each subset of
// its open orders, from the results that tie both to its SKU: a stock row
// (available, availableToday), purchase order rows of that SKU alone
// (remaining), stock_projection's late lines and late_order_impact's rows on
// one order (stillToReceive). An order read twice counts once.
const ONLY_ARRIVE_LINES = 6
function onlyArriveFigures(results) {
  const available = new Map()
  const lines = new Map()
  const addLine = (sku, order, quantity) => {
    if (!sku || !(quantity > 0)) return
    const byOrder = lines.get(sku) || new Map()
    byOrder.set(order ? fold(order) : `#${byOrder.size}:${quantity}`, quantity)
    lines.set(sku, byOrder)
  }
  const skuOf = (row) => {
    if (typeof row.sku === 'string' && row.sku.trim()) return fold(row.sku)
    const skus = Array.isArray(row.skus) ? row.skus : typeof row.skus === 'string' ? row.skus.split(/[,;\s]+/) : []
    const one = skus.map((value) => text(typeof value === 'object' ? value?.sku : value)).filter(Boolean)
    return one.length === 1 ? fold(one[0]) : null
  }
  const walk = (value) => {
    if (Array.isArray(value)) { value.forEach(walk); return }
    if (!value || typeof value !== 'object') return
    const sku = skuOf(value)
    if (sku) {
      for (const key of ['available', 'availableToday', 'availableIfNoLateLinesArrive']) {
        if (typeof value[key] === 'number' && Number.isFinite(value[key])) available.set(sku, new Set([...(available.get(sku) || []), value[key]]))
      }
      const order = text(value.orderNumber || value.order || value.ref?.label || (Array.isArray(value.judgedOrders) && value.judgedOrders.length === 1 ? value.judgedOrders[0] : ''))
      if (typeof value.remaining === 'number' && order) addLine(sku, order, value.remaining)
      if (typeof value.stillToReceive === 'number' && Array.isArray(value.judgedOrders) && value.judgedOrders.length === 1) addLine(sku, order, value.stillToReceive)
      for (const entry of array(value.notPlacedInAWeek?.incomingPastPromisedDate)) addLine(sku, text(entry?.orderNumber), Number(entry?.quantity))
    }
    for (const entry of Object.values(value)) walk(entry)
  }
  walk(results)
  const figures = new Set()
  for (const [sku, byOrder] of lines) {
    const quantities = [...byOrder.values()].slice(0, ONLY_ARRIVE_LINES)
    for (const today of available.get(sku) || []) {
      for (let mask = 1; mask < 1 << quantities.length; mask += 1) {
        figures.add(today + quantities.reduce((sum, quantity, index) => sum + (mask & (1 << index) ? quantity : 0), 0))
      }
    }
  }
  return figures
}

const NAME_KEYS = new Set(['customer', 'customerName', 'itemName', 'name', 'supplier', 'supplierName'])

const inText = (haystack, needle) => {
  const value = fold(needle)
  if (!value) return false
  if (CJK.test(value)) return haystack.includes(value)
  return new RegExp(`(^|[^a-z0-9])${escape(value)}($|[^a-z0-9])`, 'u').test(haystack)
}

// Names the workspace knows, as the asking user's facts hold them: suppliers,
// customers, items and SKUs. Longest first, so "Acme Components Ltd" is read
// before "Acme Components".
export function aiGroundingNames(facts) {
  const names = new Set()
  const add = (value) => { const name = text(value); if (name.length >= 3 && /[\p{L}]/u.test(name)) names.add(name) }
  for (const row of array(facts?.suppliers)) { add(row.name); add(row.code) }
  for (const row of [...array(facts?.inventory?.rows), ...array(facts?.inventory?.masterOnly)]) {
    add(row.itemName)
    add(row.sku)
    // A SKU of digits only is the item's code too, not a figure (2026-11-11
    // on Flash, the UCI workspace: "450 件 84879 未到" was flagged). Four
    // digits or more, so a small quantity is never read as one.
    if (/^\d{4,}$/.test(text(row.sku))) names.add(text(row.sku))
  }
  for (const row of array(facts?.salesOrders)) add(row.customer)
  for (const row of array(facts?.purchaseOrders?.index)) add(row.supplier)
  return [...names].sort((a, b) => b.length - a.length)
}

// A name of one Latin word is matched as written ("Bolt", not "bolt"); a
// longer or Chinese name in any case.
function nameMatch(name) {
  if (CJK.test(name)) return new RegExp(escape(name), 'gu')
  const oneWord = !/\s/.test(name)
  return new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, oneWord ? 'gu' : 'giu')
}

function numberKindFits(source, kind, currencies) {
  // A number in a document's own words measures what the passage says.
  if (source.key === 'text') return true
  // An amount comes from a money field (amount, total, difference…), in the
  // currency written when the result names one.
  if (kind === 'money') return MONEY_KEY.test(source.key) && (!currencies || !source.currency || currencies.includes(source.currency))
  if (kind === 'percent') return PERCENT_KEY.test(source.key) || source.unit === 'percent'
  if (kind === 'days') return DAYS_KEY.test(source.key) || source.unit === 'days'
  if (kind === 'available') return AVAILABLE_KEY.test(source.key)
  if (kind === 'available_now') return NONE_ARRIVE_KEY.test(source.key)
  return true
}

// A figure no result holds that the answer works out from its own figures,
// those read from the results or the question: the sum, difference, product
// or ratio of two, a share of one in another (for a percent), the sum of
// three, or the sum of a run of figures of one kind written one after another
// (a table's top five). 2026-11-09 on Flash, the UCI walkthrough: "That leaves 360
// pcs" after 120 and 240 pcs, "roughly 18 days" from 132 pcs at 7.2 a day,
// "about 43%" for £17,142.45 of £39,929.35 — each right, each flagged. The
// arithmetic itself is checked, so 350 for 120 + 240 is still flagged.
// Never for an available figure: it must come from its own field (2026-11-08:
// 168 and 288 "if neither order arrives" are sums of real figures, and
// wrong). A whole number under 10 is not worked out: too many pairs make one.
const WORKED_KINDS = new Set(['plain', 'money', 'days', 'percent'])
const WORKED_MAX = 60
function workedOut(figure, operands) {
  if (!WORKED_KINDS.has(figure.kind)) return false
  if (!figure.decimals && figure.value < 10) return false
  const near = (candidate) => Number.isFinite(candidate) && Math.abs(Math.abs(candidate) - figure.value) <= figure.tolerance
  // A zero or a one adds nothing: any figure is itself plus 0, or times 1.
  const usable = operands.filter((row) => Math.abs(row.value) > 1e-9 && row.value !== 1).slice(0, WORKED_MAX)
  const values = usable.map((row) => row.value)
  const percent = figure.kind === 'percent'
  for (let i = 0; i < values.length; i += 1) {
    for (let j = i + 1; j < values.length; j += 1) {
      const [a, b] = [values[i], values[j]]
      if (near(a + b) || near(a - b) || near(a * b) || near(a / b) || near(b / a)) return true
      if (percent && (near((a / b) * 100) || near((b / a) * 100))) return true
      if (values.length > 40) continue
      for (let k = j + 1; k < values.length; k += 1) if (near(a + b + values[k])) return true
    }
  }
  // Runs of one kind, in the order written.
  const groups = new Map()
  for (const row of usable) groups.set(row.group, [...(groups.get(row.group) || []), row.value])
  for (const run of groups.values()) {
    for (let start = 0; start < run.length; start += 1) {
      let sum = run[start]
      for (let end = start + 1; end < Math.min(run.length, start + 12); end += 1) {
        sum += run[end]
        if (near(sum)) return true
      }
    }
  }
  return false
}

// The item names the records give each SKU: the facts' stock rows and every
// result row holding a SKU and a name.
function itemNamesBySku(facts, results) {
  const names = new Map()
  const add = (sku, name) => {
    const key = text(sku).toLowerCase()
    const value = text(name)
    if (!key || !value || !/\p{L}/u.test(value)) return
    if (!names.has(key)) names.set(key, new Set())
    names.get(key).add(value)
  }
  for (const row of [...array(facts?.inventory?.rows), ...array(facts?.inventory?.masterOnly)]) add(row.sku, row.itemName)
  const walk = (value) => {
    if (Array.isArray(value)) { value.forEach(walk); return }
    if (!value || typeof value !== 'object') return
    if (typeof value.sku === 'string') add(value.sku, value.itemName ?? value.name ?? value.item?.name)
    if (value.item && typeof value.item.sku === 'string') add(value.item.sku, value.item.name)
    for (const entry of Object.values(value)) if (entry && typeof entry === 'object') walk(entry)
  }
  walk(array(results))
  return names
}
const nameKey = (value) => text(value).normalize('NFKC').toLowerCase().replace(/[\u2018\u2019\u201c\u201d"'`…]|\.{3}/g, '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').trim()
const compactKey = (value) => nameKey(value).replace(/[\s-]+/g, '')
// A bracket holding figures or states, not a name.
const NOT_A_NAME = /\d+\s*(?:pcs|pc|units?|days?|%|件|个|天)|[£$€¥]|\b(?:overdue|late|due|available|on hand|incoming|short|order now|below|above|safety|reorder|pcs|units?)\b/i
export function aiGroundingItemNamePairs(body, facts, results) {
  const out = []
  const value = String(body || '')
  const bySku = itemNamesBySku(facts, results)
  for (const [sku, names] of bySku) {
    if (sku.length < 3) continue
    // escape(), not a replace written here: on 2026-11-08 a slip turned that
    // replacement into a comment's words, so a SKU such as A.B12, X+Y1 or
    // P(1) threw here and every answer failed (audit 2026-11-15, L5-01).
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}-])${escape(sku)}(?![\\p{L}\\p{N}-])`, 'giu')
    for (const match of value.matchAll(pattern)) {
      const after = value.slice(match.index + match[0].length, match.index + match[0].length + 110)
      const before = value.slice(Math.max(0, match.index - 110), match.index)
      const candidates = []
      const quotedAfter = after.match(/^\s*(?:[-–—:,，]\s*)?[(（]?\s*['‘"“「]([^'’"”」\n]{3,90})['’"”」]/)
      if (quotedAfter) candidates.push(quotedAfter[1])
      const bracketAfter = after.match(/^\s*[(（]([^()（）\n]{3,90})[)）]/)
      if (bracketAfter && !NOT_A_NAME.test(bracketAfter[1]) && /\p{L}{2,}\s+\p{L}{2,}/u.test(bracketAfter[1])) candidates.push(bracketAfter[1])
      const quotedBefore = before.match(/['‘"“「]([^'’"”」\n]{3,90})['’"”」]\s*[(（]?\s*(?:SKU\s*)?$/i)
      if (quotedBefore) candidates.push(quotedBefore[1])
      for (const candidate of candidates) {
        const written = candidate.trim()
        if (!/[A-Za-z]{2,}/.test(written) || /[\u3400-\u9fff]/.test(written)) continue
        if (written.toLowerCase().replace(/^sku\s*/, '') === sku) continue
        const fits = [...names].some((name) => nameKey(name).includes(nameKey(written)) || nameKey(written).includes(nameKey(name)) || compactKey(name).includes(compactKey(written)) || compactKey(written).includes(compactKey(name)))
        if (!fits && !out.some((row) => row.value === written)) out.push({ sku, value: written, expected: [...names][0] })
      }
    }
  }
  return out
}

// Checks one answer. `answer` is { title, answer, records }; `results` the
// tool results of this answer (the calls that succeeded); `refs` the records
// they returned; `question` the user's question; `facts` the asking user's
// facts (for the names); `today` the day the model was given. Returns
// { ok, problems: [{ kind, value }], counts: { kind: n }, checked: { kind: n } }.
// `limitClaims`: the assistant could propose this answer's action, so a
// permission or system-limit excuse fails the check.
// Whether a calculate call's inputs come from this conversation: each value
// a figure of the results read so far, or of the user's words (design audit
// 2026-11-15, L5-03: a unit price of 2.95 passed as 2.59 gave 259, and the
// answer's "about £259" was taken as checked, since the calculation's result
// was a source). A calculation with an input from nowhere is no source.
const INPUT_NUMBER = /-?\d[\d,]*(?:\.\d+)?/g

// What the user's own words give a calculation, never the model's (only the
// question the user typed, not the conversation, which holds earlier
// answers), and only where the words mean it (2026-11-20 question set and
// its review):
//   a shift by weeks, as an add_days delta with its direction: "push it back
//   a week", "if Acme delays another week" (+7), "delay it 3 weeks" (+21),
//   推迟一周 (+7), 提前一周 (−7). A delay or advance word must come before
//   the span, so "sell a week", 统一周期, 下周一, 第47周, 十二周 and "1.5
//   weeks" give nothing, and "this week" names no shift;
//   a multiple, as a product's factor: "three times the minimum order" (3),
//   twice, double, triple, 两倍, 三倍, 翻倍. Not "double-check", not a bare
//   number word ("three suppliers", "top ten").
// Neither joins the user's figures, and neither gets the ×100 tolerance.
// What makes a date a reorder window's end: due, order by, reorder.
const WINDOW_CLAIM = /\bdue\b|\border(?:ed|ing)?(?:-by\b|\b[^.。\n]{0,20}\bby\b)|\breorder|下单|到期|补货|订货|截止/i
// The sentence around a position in a text.
function sentenceAt(value, at) {
  const source = String(value ?? '')
  const position = Number.isInteger(at) ? at : 0
  const start = Math.max(...['.', '。', '!', '?', '！', '？', '\n'].map((mark) => source.lastIndexOf(mark, position - 1))) + 1
  const ends = ['. ', '。', '!', '?', '！', '？', '\n'].map((mark) => source.indexOf(mark, position)).filter((index) => index >= 0)
  return source.slice(start, ends.length ? Math.min(...ends) : source.length)
}
const WEEK_COUNT = Object.freeze({ a: 1, one: 1, another: 1, two: 2, three: 3, four: 4 })
const WEEK_ZH_COUNT = Object.freeze({ 一: 1, 两: 2, 二: 2, 三: 3, 四: 4 })
const EARLIER = /^(?:bring|earlier|sooner|ahead|forward|advance)/i
function weekShiftsIn(question) {
  const value = text(question)
  const shifts = []
  const english = /\b(delay(?:s|ed)?|push(?:es|ed)?|postpone[sd]?|move[sd]?|slip(?:s|ped)?|later|extend(?:s|ed)?|bring|earlier|sooner|ahead|forward|advance[sd]?)\b[^.?!\n]{0,30}?(?<![\d.])\b(a|one|another|two|three|four|\d{1,2})\s+weeks?\b|\b(delay(?:s|ed)?|push(?:es|ed)?|postpone[sd]?|move[sd]?|slip(?:s|ped)?|bring|earlier|sooner|ahead|forward)\b[^.?!\n]{0,30}?\ba\s+fortnight\b/gi
  for (const match of value.matchAll(english)) {
    const verb = match[1] || match[3]
    const weeks = match[2] ? (WEEK_COUNT[match[2].toLowerCase()] ?? Number(match[2])) : 2
    if (!Number.isFinite(weeks) || weeks <= 0) continue
    // "bring it forward a week", "a week earlier", "move it up a week"
    const after = value.slice(match.index + match[0].length, match.index + match[0].length + 12)
    const between = match[0].slice(verb.length, match[0].length - (match[2] ? match[0].match(/\S+\s+weeks?$/i)?.[0].length || 0 : 0))
    const sign = EARLIER.test(verb) || /^\s*(?:earlier|sooner)\b/i.test(after) || (/^(?:move|push)/i.test(verb) && /\b(?:up|forward|earlier|sooner|ahead)\b/i.test(between)) ? -1 : 1
    shifts.push(sign * weeks * 7)
  }
  for (const match of value.matchAll(/(推迟|延后|延迟|延期|推后|往后推|晚到|晚|提前|早)\s*了?\s*(一|两|二|三|四|\d{1,2})\s*个?\s*(?:周|星期|礼拜)(?![一二三四五六日天末])/g)) {
    const weeks = WEEK_ZH_COUNT[match[2]] ?? Number(match[2])
    if (!Number.isFinite(weeks) || weeks <= 0) continue
    shifts.push((/^(?:提前|早)$/.test(match[1]) ? -1 : 1) * weeks * 7)
  }
  // "another week late", "two weeks late" (not "later", which names no delay).
  for (const match of value.matchAll(/(?<![\d.])\b(a|one|another|two|three|four|\d{1,2})\s+weeks?\s+late\b/gi)) {
    const weeks = WEEK_COUNT[match[1].toLowerCase()] ?? Number(match[1])
    if (Number.isFinite(weeks) && weeks > 0) shifts.push(weeks * 7)
  }
  return shifts
}
const MULTIPLE_WORDS = Object.freeze({ twice: 2, double: 2, triple: 3, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 })
// What a multiple is of: "twice the minimum", "three times as much", "double
// it" (#404 review: "double check" and "I asked twice" gave ×2).
const MULTIPLE_OF = String.raw`\s+(?:the|a|an|as|that|this|these|those|it|them|our|my|its|their|what|how|last|each|every)\b`
const MULTIPLE_EN = new RegExp(String.raw`\b(two|three|four|five|six|seven|eight|nine|ten)\s+times${MULTIPLE_OF}|\b(twice|triple)${MULTIPLE_OF}|\b(double)(?!-)${MULTIPLE_OF}`, 'gi')
// A Chinese whole number below 1000 (十 10, 十五 15, 二十 20, 二十五 25, 一百 100,
// 两百五十 250), or null.
function zhWhole(value) {
  let total = 0
  let digit = null
  for (const char of value) {
    if (ZH_DIGITS[char] !== undefined) { if (digit !== null) return null; digit = ZH_DIGITS[char] }
    else if (char === '十') { total += (digit ?? 1) * 10; digit = null }
    else if (char === '百') { if (digit === null) return null; total += digit * 100; digit = null }
    else return null
  }
  total += digit ?? 0
  return total > 0 ? total : null
}
function multiplesIn(question) {
  const value = text(question)
  const factors = []
  for (const match of value.matchAll(MULTIPLE_EN)) factors.push(MULTIPLE_WORDS[(match[1] || match[2] || match[3]).toLowerCase()])
  for (const match of value.matchAll(/(?<![第\d一二两三四五六七八九十百])([一二两三四五六七八九十百]+)\s*倍/g)) {
    const factor = zhWhole(match[1])
    if (factor !== null && factor >= 2) factors.push(factor)
  }
  if (/翻倍|翻一番/.test(value)) factors.push(2)
  return factors
}

// A calculation is a source when every input is grounded:
//   numbers: a figure of the results read so far or one the user typed (as
//   before), a week shift the user asked for as an add_days delta, or a
//   multiple the user asked for as a product's factor;
//   the date add_days starts from: a day the results hold, today, or one
//   the user typed.
// output: the calculation's own result, when it ran. In a call of several
// calculations a later one may use an earlier one's result ("three times
// the minimum order at £6.38": 50 × 3 = 150, then 150 × 6.38; 2026-11-20,
// minimum-multiple-en), never a later one's.
export function aiCalculationGrounded(input = {}, given = {}) {
  return groundedCalculations(input, given).every((row) => row.grounded)
}

// What of a calculate call's output may ground the answer's figures: of a
// call of several calculations, those whose own inputs are grounded
// (2026-12-31: four quarters' sums were flagged for a fifth calculation in
// the call that multiplied by a number from nowhere), with a multiple the
// user asked for as the model worked it out (three times the minimum order of
// 50 passed as 150). Null when nothing does.
export function aiGroundedCalculationOutput(input = {}, given = {}) {
  const { output } = given
  const rows = groundedCalculations(input, given)
  const kept = rows.filter((row) => row.grounded)
  if (!kept.length || !output || typeof output !== 'object') return kept.length ? output : null
  const worked = [...new Set(kept.flatMap((row) => row.worked))]
  const results = Array.isArray(output.results) && kept.length < rows.length ? { results: output.results.filter((_row, index) => rows[rows.length - output.results.length + index]?.grounded) } : {}
  return worked.length || results.results ? { ...output, ...results, ...(worked.length ? { multiples: worked } : {}) } : output
}

function groundedCalculations(input = {}, { results = [], question = '', conversation = '', output = null, today = null } = {}) {
  const top = input?.operation || array(input?.values).length || array(input?.dates).length ? [input] : []
  const entries = [...top, ...array(input?.calculations)]
  const sources = aiGroundingSources(results)
  const known = [
    ...sources.numbers.map((row) => row.value),
    ...[text(question), text(conversation)].flatMap((value) => [...value.matchAll(INPUT_NUMBER)].map((match) => Number(match[0].replace(/,/g, '')))),
  ].filter(Number.isFinite)
  // A result worked out from a shift or a multiple the user asked for is
  // known exactly, without the ×100 tolerance figures get (#404 review: 150
  // let 15000 through).
  const exact = []
  const close = (candidate, value) => Math.abs(candidate - value) <= Math.max(0.005, Math.abs(candidate) * 0.0005)
  const near = (value) => known.some((candidate) => close(candidate, value) || Math.abs(candidate * 100 - value) <= 0.005 || Math.abs(candidate / 100 - value) <= 0.00005)
  const shifts = weekShiftsIn(question)
  const multiples = multiplesIn(question)
  const typedDays = aiGroundingSources([text(question)]).days
  const dayKnown = (day) => sources.days.has(day) || typedDays.has(day) || (Boolean(today) && day === today)
  const outputs = array(output?.results)
  // A multiple the user asked for of a figure the results hold.
  const multipleOf = (value) => multiples.some((factor) => known.some((candidate) => candidate && Math.abs(candidate * factor - value) <= 0.005))
  return entries.map((entry, index) => {
    const operation = text(entry?.operation)
    let fromWords = false
    const worked = []
    const valueGrounded = (value) => {
      if (value === 0 || value === 1 || near(value)) return true
      const word = (operation === 'add_days' && shifts.includes(value)) || (operation === 'product' && multiples.includes(value)) || exact.some((candidate) => close(candidate, value))
      if (word) fromWords = true
      if (word || operation !== 'product' || !multipleOf(value)) return word
      worked.push(value)
      return true
    }
    if (!array(entry?.values).map(Number).filter(Number.isFinite).every(valueGrounded)) return { grounded: false, worked: [] }
    if (operation === 'add_days' && !array(entry?.dates).every((day) => dayKnown(text(day)))) return { grounded: false, worked: [] }
    // Once grounded, a calculation's result is known to the ones after it:
    // exactly, when it rests on the user's words.
    const result = entry === input ? Number(output?.result) : Number(outputs[index - top.length]?.result)
    if (Number.isFinite(result)) (fromWords || worked.length ? exact : known).push(result)
    return { grounded: true, worked }
  })
}

// locale: the workspace's, for the order of a slash date (the facts' when
// not given).
// strict (on by default) adds the stricter checks at the end, which can only
// add problems; off, the check is as it was before them.
export function checkAiModelFirstGrounding({ answer, results = [], refs = [], question = '', conversation = '', facts = null, today = null, limitClaims = false, locale = null, strict = true }) {
  const problems = []
  const checked = { record: 0, name: 0, date: 0, number: 0, derived: 0, citation: 0 }
  const fail = (kind, value) => { if (!problems.some((row) => row.kind === kind && row.value === value)) problems.push({ kind, value }) }
  const title = text(answer?.title)
  const body = text(answer?.answer)
  if (!body) fail('format', 'answer')
  const dayFirst = aiSlashDayFirst(locale || facts?.locale)
  const sources = aiGroundingSources(results, { dayFirst })
  // The days the results hold, before today is added (the strict pass).
  const resultDays = new Set(sources.days)
  const asked = fold(question)
  // Record numbers and names may also come from the conversation so far.
  const named = fold(`${question}\n${conversation}`)
  const given = aiGroundingSources([question], { dayFirst })
  if (today) { sources.days.add(today); sources.months.add(today.slice(0, 7)) }
  // The highest item number of the answer's own numbered lists, quoted ones
  // (a drafted message) included: "steps 1 and 2" points into them.
  const listItems = Math.max(0, ...[...figuresText(body).matchAll(LIST_ITEM)].map((match) => Number(match[1])))
  // List marks go, also inside a quoted draft ("> 3. The reason for the delay").
  // The answer's text before anything is blanked out, and what the strict
  // pass notes on the way; neither changes the check above it.
  const unmaskedText = figuresText(`${title}\n${body}`).replace(/^\s*(?:>\s*)*(?:\d{1,2}[.)]|[-*•])\s+/gm, ' ')
  const strictNotes = { dates: [] }
  let rest = figuresText(`${title}\n${body}`).replace(/^\s*(?:>\s*)*(?:\d{1,2}[.)]|[-*•])\s+/gm, ' ')
    // Payment terms are a term, not a figure: "Net 30", "2/10 net 30", 月结 30 天.
    .replace(PAYMENT_TERMS, (match) => ' '.repeat(match.length))
  const blank = (match) => ' '.repeat(match.length)
  // Where each grounded record and name sits, for a count written beside the
  // list it counts ("FOODS_3 items (6): FOODS_3_064, …"). An item's name and
  // its SKU are one item.
  const listed = []
  const offsetOf = (args) => args.find((value) => typeof value === 'number')
  const entities = new Map()
  for (const row of [...array(facts?.inventory?.rows), ...array(facts?.inventory?.masterOnly)]) {
    if (!text(row?.sku)) continue
    entities.set(fold(row.sku), `item:${fold(row.sku)}`)
    if (text(row.itemName)) entities.set(fold(row.itemName), `item:${fold(row.sku)}`)
  }

  // Record numbers: as a tool wrote them, or as the end of one ("PO-020" for
  // LOCAL-DEMO-PO-020).
  rest = rest.replace(RECORD, (token, ...args) => {
    if (NOT_RECORD.test(token)) return token
    checked.record += 1
    const value = fold(token)
    // The question may write it without the hyphen ("LDM001").
    const squeezed = (value) => value.replace(/[-\s]/g, '')
    // "SKU-85123A" is the SKU 85123A with a label (2026-11-09 on Flash, an
    // email to a supplier).
    const sku = /^sku-./.test(value) ? value.slice(4) : null
    const found = inText(sources.haystack, value) || new RegExp(`-${escape(value)}($|[^a-z0-9])`, 'u').test(sources.haystack) || inText(named, value) || inText(squeezed(named), squeezed(value))
      || Boolean(sku && (inText(sources.haystack, sku) || inText(named, sku)))
    if (!found) fail('record', token)
    else listed.push({ at: offsetOf(args), key: entities.get(value) || `record:${value}` })
    return blank(token)
  })
  // Names the workspace knows.
  const nameNumbers = new Set()
  for (const name of [...new Set([...aiGroundingNames(facts), ...sources.names])].sort((a, b) => b.length - a.length)) {
    rest = rest.replace(nameMatch(name), (found, ...args) => {
      checked.name += 1
      const origin = sources.nameOrigins?.get(name) || name
      if (!inText(sources.haystack, origin) && !inText(named, origin)) fail('name', found)
      else {
        listed.push({ at: offsetOf(args), key: entities.get(fold(name)) || `name:${fold(name)}` })
        for (const digits of found.match(/\d{4,}/g) || []) nameNumbers.add(digits)
      }
      return blank(found)
    })
  }
  // A name's or a record's number said again on its own is no figure
  // (2026-12-31 on Flash: "两张 13756 的订单" after Customer 13756, and "0558"
  // for SO-202612-0558). A quantity is never written with a leading zero, so
  // such a number is a record's end when a result holds that record.
  rest = rest.replace(BARE_NUMBER, (digits, at) => ((nameNumbers.has(digits) && standsForName(rest.slice(Math.max(0, at - 16), at), rest.slice(at + digits.length, at + digits.length + 12))) || (/^0/.test(digits) && !unitAfter(rest.slice(at + digits.length, at + digits.length + 12)) && new RegExp(`-${digits}(?![a-z0-9])`).test(sources.haystack)) ? blank(digits) : digits))
  // The suggested reorder point's own rule, as reorder_list words it.
  if (sources.haystack.includes(SUGGESTION_RULE)) for (const pattern of SUGGESTION_RULE_SAID) rest = rest.replace(pattern, (said) => ` ${said.slice(1, -1)} `)
  // A name written beside a SKU, in quotes or in brackets, is that SKU's item
  // name as the records give it (2026-11-08 on DeepSeek: "85123A 'Famous
  // Paint Your Own…' style item"). A name in Chinese cannot be checked and
  // is left alone.
  for (const pair of aiGroundingItemNamePairs(body, facts, results)) problems.push({ kind: 'item_name', value: pair.value, expected: pair.expected, sku: pair.sku })
  // A whole number in brackets, or before what it counts (6 items, 6 个),
  // that equals the records and names its own line lists.
  const listCount = (at, length) => {
    const after = rest.slice(at + length, at + length + 40)
    if (!(rest[at - 1] === '(' && /^\s*\)/.test(after)) && !COUNT_NOUN.test(after)) return null
    const start = rest.lastIndexOf('\n', at) + 1
    const end = rest.indexOf('\n', at) === -1 ? rest.length : rest.indexOf('\n', at)
    return new Set(listed.filter((row) => row.at >= start && row.at < end).map((row) => row.key)).size
  }
  // A reorder window's last day, in a sentence about what falls due or must
  // be ordered by then.
  const windowEndClaim = ({ year, month, day }, sentence) => {
    if (!day || !sources.windowEnds.size || !WINDOW_CLAIM.test(sentence)) return false
    const tail = `-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    return [...sources.windowEnds].some((end) => (year ? end === `${year}${tail}` : end.endsWith(tail)))
  }
  // Dates: the same day (and year, when written) as a date in the results.
  const dayKnown = ({ year, month, day }) => {
    const pad = (value) => String(value).padStart(2, '0')
    const pool = day ? [...sources.days, ...given.days] : [...sources.months, ...given.months]
    const tail = day ? `-${pad(month)}-${pad(day)}` : `-${pad(month)}`
    return pool.some((value) => (year && !value.startsWith('????') ? value === `${year}${tail}` : value.endsWith(tail)))
  }
  for (const { pattern, read } of DATE_PATTERNS) {
    rest = rest.replace(pattern, (...match) => {
      strictNotes.dates.push({ at: offsetOf(match), text: match[0], date: read(match, dayFirst) })
      const date = read(match, dayFirst)
      if (!date.month || date.month > 12 || (date.day !== null && (date.day < 1 || date.day > 31))) return match[0]
      if (date.endDay !== undefined && (date.endDay <= date.day || date.endDay > 31)) return match[0]
      if (date.endMonth !== undefined && (date.endMonth <= date.month || date.endMonth > 12)) return match[0]
      checked.date += 1
      const sentence = sentenceAt(match.at(-1), match.at(-2))
      const known = (day) => dayKnown(day) || windowEndClaim(day, sentence)
      if (!known(date) || (date.endDay && !known({ ...date, day: date.endDay })) || (date.endMonth && !known({ ...date, month: date.endMonth }))) fail('date', match[0])
      return blank(match[0])
    })
  }
  // A short slash date in the workspace's order; 11-07 is always month-day.
  rest = rest.replace(SLASH_DAY, (whole, first, second) => {
    const date = aiSlashDateParts(+first, +second, dayFirst)
    if (!date || !dayKnown({ year: null, ...date })) return whole
    checked.date += 1
    return blank(whole)
  })
  rest = rest.replace(DASH_DAY, (whole, month, day) => {
    if (+month > 12 || +day > 31 || !dayKnown({ year: null, month: +month, day: +day })) return whole
    checked.date += 1
    return blank(whole)
  })
  // Aging buckets are labels, not figures, in an answer about overdue or aged
  // amounts: "nothing in the 1–30, 31–60, 61–90 or over-90-day buckets"
  // (2026-11-09 on Flash: five flagged in a receivables answer).
  if (AGING_CUE.test(body)) rest = rest.replace(AGING_BUCKET, blank)
  // Numbers, with what they measure.
  const givenNumbers = [...figuresText(question).matchAll(/\d+(?:,\d{3})*(?:\.\d+)?/g)].map((match) => Number(match[0].replace(/,/g, '')))
  // A period the question names in words is given in days as well: "再晚一周"
  // makes 7 天 the user's (2026-11-11 on Flash: "7 天约需 143.5 件" was flagged).
  for (const [pattern, days] of PERIOD_WORDS) if (pattern.test(question)) givenNumbers.push(days)
  // The answer's figures read from the results or the question, in order, and
  // those no result holds.
  const operands = []
  const unread = []
  for (const match of rest.matchAll(NUMBER)) {
    const { cur, num, scale, suffix } = match.groups
    // A number run into letters is part of a word (3PL, 2FA), not a figure.
    const after = rest[match.index + match[0].indexOf(num) + num.length] || ''
    if (!scale && /[A-Za-z]/.test(after)) continue
    const digits = num.replace(/[,−]/g, (c) => (c === '−' ? '-' : ''))
    const written = Math.abs(Number(digits))
    if (!Number.isFinite(written)) continue
    const decimals = (digits.split('.')[1] || '').length
    const factor = SCALES[scale] || 1
    const value = written * factor
    // A figure the answer marks as rounded ("about $7,300", 约 7,300 美元,
    // 7,300 美元左右) may be off by half the place of its last non-zero
    // digit; any other by half its last digit.
    const at = match.index + match[0].indexOf(num)
    const approximate = APPROX_BEFORE.test(rest.slice(Math.max(0, match.index - 16), match.index)) || APPROX_AFTER.test(rest.slice(match.index + match[0].length, match.index + match[0].length + 6))
    const zeros = !decimals && approximate ? (digits.replace(/^-/, '').match(/0+$/) || [''])[0].length : 0
    const tolerance = (zeros ? 0.5 * 10 ** zeros : 0.5 * 10 ** -decimals) * factor + 1e-9
    const unit = text(suffix).toLowerCase()
    const currencies = currencyCodes(cur) || currencyCodes(unit)
    const measured = currencies ? 'money' : /%|％|percent|per cent|百分点/.test(unit) ? 'percent' : /day|天|日/.test(unit) ? 'days' : 'plain'
    const afterText = rest.slice(match.index + match[0].length, match.index + match[0].length + 40)
    const kind = measured !== 'plain' ? measured
      : noneArriveFigure(rest.slice(Math.max(0, match.index - 60), match.index), afterText) ? 'available_now'
        : AVAILABLE_AFTER.test(afterText) || AVAILABLE_BEFORE.test(rest.slice(Math.max(0, match.index - 40), match.index)) ? 'available' : measured
    checked.number += 1
    const near = (candidate) => Math.abs(Math.abs(candidate) - value) <= tolerance
    // A figure written for only some of an item's open orders arriving, in its
    // sentence or the clause after it (see ONLY_ARRIVE).
    const onlyArrive = (kind === 'available' || kind === 'plain') && !decimals && factor === 1 && [...sources.onlyArrive].some(near)
      && (ONLY_ARRIVE.test(rest.slice(Math.max(0, match.index - 160), match.index).split(/[。！？!?\n]|\.(?!\d)/).pop()) || ONLY_ARRIVE.test(afterText.split(/[。；;\n]|\.(?!\d)/)[0]))
    const read = sources.numbers.some((source) => numberKindFits(source, kind, currencies) && (near(source.value) || (kind === 'percent' && near(source.value * 100))))
      || givenNumbers.some(near)
      || onlyArrive
    const grounded = read
      || (kind === 'plain' && !decimals && factor === 1 && value >= 1900 && value <= 2100 && [...sources.months].some((month) => month.startsWith(String(value))))
      // The quarter after or before the results' months is a period, not a
      // figure (2026-12-31: "Q1 2027" was flagged in "next quarter" answers).
      || (kind === 'plain' && !decimals && factor === 1 && /^\d{4}$/.test(num) && [value - 1, value + 1].some((year) => [...sources.months].some((month) => month.startsWith(`${year}-`)))
        && !unitAfter(rest.slice(at + num.length, at + num.length + 12))
        && (QUARTER_BEFORE_YEAR.test(rest.slice(Math.max(0, at - 14), at)) || QUARTER_AFTER_YEAR.test(rest.slice(at + num.length, at + num.length + 12))))
      || (kind === 'plain' && !decimals && factor === 1 && value >= 2 && listCount(at, num.length) === value)
      // The top N of a list a result holds N rows of ("the top 10 items",
      // 前 10 位; 2026-11-11 on Flash: the 10 was flagged).
      || (kind === 'plain' && !decimals && factor === 1 && value >= 2 && TOP_BEFORE.test(rest.slice(Math.max(0, at - 16), at)) && listSizesOf(results).has(value))
      // A step of the answer's own numbered list ("steps 1 and 2", 第 2 步).
      || (kind === 'plain' && !decimals && factor === 1 && value >= 1 && value <= listItems && (STEP_BEFORE.test(rest.slice(Math.max(0, at - 24), at)) || /^\s*步/.test(rest.slice(at + num.length, at + num.length + 3))))
    const figure = { label: match[0].trim(), value, tolerance, kind, decimals, group: kind === 'money' ? `money:${(currencies || []).join('/')}` : kind }
    if (read) operands.push(figure)
    else if (!grounded) unread.push(figure)
  }
  for (const value of givenNumbers) operands.push({ value, kind: 'plain', group: 'given' })
  // Figures worked out from the answer's own figures (see workedOut).
  for (let round = 0; round < 2; round += 1) {
    const worked = unread.filter((figure) => workedOut(figure, operands))
    if (!worked.length) break
    for (const figure of worked) { unread.splice(unread.indexOf(figure), 1); operands.push(figure) }
    // Worked out from the answer's own figures, not read from a record: not
    // counted as checked, but apart (design audit 2026-11-15, L5-03: "N
    // figures checked against the records" counted them).
    checked.number -= worked.length
    checked.derived += worked.length
  }
  for (const figure of unread) fail('number', figure.label)
  // Cited records: each one a tool returned.
  for (const record of array(answer?.records)) {
    checked.citation += 1
    // A record a tool named without its own ref (a SKU in a list of SKUs at
    // risk) is grounded too; only records with a ref get a link.
    if (!citedRef(record, refs) && !inText(sources.haystack, text(record?.id))) fail('citation', `${text(record?.type)}:${text(record?.id)}`)
  }
  if (limitClaims) {
    for (const value of [title, body]) {
      for (const pattern of LIMIT_CLAIMS) {
        const found = value.match(pattern)
        if (found) fail('limit_claim', found[0])
      }
    }
  }
  // Wording that reads as if the assistant acted, with the list the server's
  // validator and the evaluation use, so the model can be told the phrase. A
  // state word about a record a tool returned in that state is its status.
  const states = recordStates(results)
  for (const value of [title, body]) {
    for (const found of aiAnswerActionClaims(value, states)) fail('action_claim', found)
  }
  // Stricter checks (2026-11-22 probe reviews). Everything above is the
  // check as it was; these only add problems, never remove one.
  if (strict) {
    const pad = (value) => String(value).padStart(2, '0')
    const recordDay = ({ year, month, day }) => [...resultDays, ...given.days].some((value) => (year && !value.startsWith('????') ? value === `${year}-${pad(month)}-${pad(day)}` : value.endsWith(`-${pad(month)}-${pad(day)}`)))
    const figureHeld = (value) => sources.numbers.some((source) => Math.abs(source.value - value) < 1e-9) || givenNumbers.includes(value)
    // (b) A date written across a blanked record or name ("October PO-… 30")
    // is a date only when the results hold that date, or hold its day as a
    // figure; today alone does not make it one. A date the check above
    // flagged stays flagged as it was.
    for (const { at, text: written, date } of strictNotes.dates) {
      if (!date?.month || date.month > 12 || !date.day || date.day < 1 || date.day > 31) continue
      if (![...written].some((char, index) => char === ' ' && unmaskedText[at + index] !== undefined && !/\s/.test(unmaskedText[at + index]))) continue
      if (problems.some((row) => row.kind === 'date' && row.value === written)) continue
      const days = [date.day, ...(date.endDay ? [date.endDay] : [])]
      if (days.every((day) => recordDay({ ...date, day }) || figureHeld(day))) continue
      fail('date', unmaskedText.slice(at, at + written.length).replace(/\s+/g, ' ').trim())
    }
  }
  const counts = {}
  for (const row of problems) counts[row.kind] = (counts[row.kind] || 0) + 1
  return { ok: problems.length === 0, problems, counts, checked }
}

// The records the tools returned with a status (status, postingStatus,
// matchStatus), by their id and label.
function recordStates(results) {
  const records = []
  const walk = (value) => {
    if (Array.isArray(value)) { value.forEach(walk); return }
    if (!value || typeof value !== 'object') return
    if (value.ref?.type && value.ref?.id) {
      const states = Object.entries(value).filter(([key, entry]) => /status$/i.test(key) && typeof entry === 'string').map(([, entry]) => entry)
      if (states.length) records.push({ type: value.ref.type, numbers: [value.ref.id, value.ref.label], states })
    }
    for (const entry of Object.values(value)) walk(entry)
  }
  walk(results)
  return aiAnswerRecordStates(records)
}

// The record a citation names, among those the tools returned: by type and
// id or label, or by id or label alone when only one record has it (the model
// wrote "sku" for an item). null when no tool returned it.
function citedRef(record, refs) {
  const id = fold(record?.id)
  if (!id) return null
  const same = (row) => fold(row.id) === id || fold(row.label) === id
  const typed = array(refs).find((row) => row.type === text(record?.type) && same(row))
  if (typed) return typed
  const any = array(refs).filter(same)
  return any.length === 1 ? any[0] : null
}

// The records an answer cited, as the tools returned them (type, id, label),
// once each; citations of records no tool returned are left out.
export function aiModelFirstCitedRefs(records, refs) {
  const out = []
  for (const record of array(records)) {
    const ref = citedRef(record, refs)
    if (ref && !out.some((row) => row.type === ref.type && row.id === ref.id)) out.push(ref)
  }
  return out
}
