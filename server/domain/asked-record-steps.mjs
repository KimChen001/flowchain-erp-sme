// What the user's own words ask for on records (offer_record_actions) and
// which items they leave out of an order (suggest_purchase_request). Read from
// the question itself, so a card opens on the step the user named and never on
// its opposite: "approve PR-4, we need it" opens nothing on a rejection, and
// "order everything except the doormats" ticks no doormat.

const text = (value) => String(value ?? '').normalize('NFKC').trim()
const fold = (value) => text(value).toLowerCase()

const NOT_EN = String.raw`(?<!\b(?:don'?t|do not|does not|not|never|no need to|rather than|instead of|without|can'?t|cannot|won'?t)\s+(?:\w+\s+){0,2})`
const NOT_ZH = '(?<!(?:别|不要|不用|不必|不能|不想|先不|不|没|没有|未|还没)(?:再|去|给我|急着|直接|全|都|全部)?)'
// "等我批的申请" describes the requests; it is the user's, but not what they
// ask for beside another step.
const WAITING = /(?:等|待|需要|该)(?:我|你|经理|主管)?(?:来)?(?:审批|批准|批)的?|待审批|\b(?:waiting|pending)\s+(?:for|on)?\s*(?:my\s+|your\s+)?approval\b/giu
// Nor do requests already approved ask to be approved ("把已批准的申请转成订单").
const APPROVED = /(?:已经?|刚刚?)?(?:审批|批准|通过|同意|批)(?:通过|过)?了?的(?=[^，。；！？]{0,6}(?:申请|订单|单|都|全|转|这|那))|(?:已经?)(?:审批|批准|通过)(?:通过)?/giu
const STEPS = [
  ['reject', String.raw`${NOT_EN}\b(?:reject(?:ing)?|declin(?:e|ing)|turn(?:ing)?\s+(?:(?:it|this|that|them|these|those|both|all)\s+)?down)\b`, `${NOT_ZH}(?:拒绝|拒掉|拒了|驳回|退回|否掉|否决|打回)`],
  ['approve', String.raw`${NOT_EN}\b(?:approv(?:e|ing)|sign(?:ing)?\s+off)\b`, `${NOT_ZH}(?:批准|批了|批掉|批一下|批下来|让我批|我来批|都批|全批|一起批|审批|(?<!不)同意|(?<!不)通过)`],
  ['create_po', String.raw`${NOT_EN}\b(?:(?:turn|convert|make|create|raise)\b[^.;!?]{0,60}\b(?:purchase orders?|pos?)\b|order them\b)`, `${NOT_ZH}(?:转成?|生成|变成|做成|开成?|下成?)[^，。；！？]{0,8}(?:采购订单|采购单|PO)`],
  ['issue', String.raw`${NOT_EN}\b(?:issu(?:e|ing)|mark(?:ing)?\b[^.;!?]{0,40}\bissued)\b`, `${NOT_ZH}(?:下达|发出订单)`],
  ['submit', String.raw`${NOT_EN}\b(?:submit(?:ting)?|send(?:ing)?\b[^.;!?]{0,30}\bfor approval)\b`, `${NOT_ZH}(?:提交|送审|报批)`],
].map(([step, en, zh]) => [step, new RegExp(`${en}|${zh}`, 'iu')])
const stepsIn = (words) => STEPS.filter(([, pattern]) => pattern.test(words)).map(([step]) => step)

// The parts of a sentence, each with the steps it asks for; one that names
// none carries on with the one before ("approve PR-1 and PR-2, reject PR-3").
const PART = /[.;。；!！?？\n]+(?=\s|$|[^\x00-\x7f])|[,，]|\b(?:and|but|then)\b|(?:然后|但是?|而且?|再|另外)/iu
function partsOf(question) {
  let last = []
  return text(question).split(PART).map((words) => {
    const own = stepsIn(words)
    if (own.length) last = own
    return { words, steps: own.length ? own : last }
  })
}
const RECORD_NUMBER = /(?<![\p{L}\p{N}])[a-z]{2,4}-\d[\w-]*|(?<![\p{L}\p{N}.-])\d{3,}(?![\p{L}\p{N}.-])/giu
const numbersIn = (words) => (words.match(RECORD_NUMBER) || []).map(fold)
const isNamed = (words, label) => numbersIn(words).some((number) => fold(label) === number || (/^\d+$/.test(number) && fold(label).endsWith(number)))

// The steps the question asks for on these records: those of the parts that
// name one of them, when it asks for more than one step; else all it asks for.
export function askedSteps(question, labels = []) {
  const words = text(question)
  const plain = words.replace(WAITING, ' ').replace(APPROVED, ' ')
  const all = [...new Set(partsOf(plain).flatMap((part) => part.steps))]
  if (all.length < 2) return all
  const theirs = [...new Set(partsOf(plain).filter((part) => labels.some((label) => isNamed(part.words, label))).flatMap((part) => part.steps))]
  return theirs.length ? theirs : all
}

// Whether the question asks to reject these records and nothing else: not one
// that approves them, says not to reject, or names only other records.
export function asksToReject(question, labels = []) {
  const steps = askedSteps(question, labels)
  if (steps.length !== 1 || steps[0] !== 'reject') return false
  // Other records of the same kind: a SKU ("the request for LDM-002") is none.
  const kinds = new Set(labels.map((label) => fold(label).match(/^[a-z]+-/)?.[0]).filter(Boolean))
  const others = numbersIn(text(question)).filter((number) => kinds.has(number.match(/^[a-z]+-/)?.[0]))
  return !others.length || labels.some((label) => isNamed(text(question), label))
}

// "Don't reject it": the word is there, and not as a step to take.
export const saysNotToReject = (question) => /\breject|\bdeclin|\bturn(?:ing)?\b[^.;!?]{0,20}\bdown\b|拒绝|拒掉|拒了|驳回|退回|否掉|否决|打回/iu.test(text(question)) && !stepsIn(text(question)).includes('reject')

// ------------------------------------------------ items left out of an order

// What follows an exclusion in English, to the end of its sentence; in Chinese
// the whole part of the sentence, since the word may come after the item
// ("蛋糕架不要").
const LEFT_OUT_EN = /\b(?:except(?:\s+for)?|excluding|exclude|but\s+(?:not|no)|other\s+than|apart\s+from|aside\s+from|besides|without|minus|skip|leave\s+out|leaving\s+out|not\s+the|no(?!\s+(?:need|hurry|rush|problem|later|longer|more|less|fewer|matter|one)\b)|(?:don'?t|do\s+not)\s+(?:order|buy|include|need|want(?![^.;!?\n]*\bto\b)))\s+([^.;!?\n]+)/giu
const LEFT_OUT_ZH = /除了?|除外|以外|之外|(?<![分特级类个])别(?!忘|断|缺|晚)|不要(?!忘|断|缺|晚|超|等)|不用(?!等|问|管|急|再|了)|不需要|不订|不买|不补|不下|不含|不包括|排除|跳过|去掉|剔除/u
const COMMON_ITEM_WORDS = new Set(['the', 'and', 'for', 'with', 'set', 'pack', 'size', 'item', 'items', 'order', 'orders', 'everything', 'anything', 'else', 'from', 'that', 'this', 'due', 'all', 'supplier', 'please', 'record', 'note', 'date', 'new', 'late', 'line', 'lines', 'only', 'day', 'will', 'our'])
const singular = (word) => (word.length > 4 ? word.replace(/ies$/, 'y').replace(/(?<=s|x|ch|sh)es$|(?<!s)s$/, '') : word)
const wordsOf = (value) => fold(value).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3 && !COMMON_ITEM_WORDS.has(word)).map(singular)

// The items ({ sku, name }) a text names, by SKU or by words of the name: one
// thing at a time ("the doormats and the red bag"), each the items that answer
// to it best, two of its words before one. Folded SKUs.
const THINGS = /[,，、。；;]|\b(?:and|or)\b|[和或跟]|以及/iu
export function itemsNamedIn(words, items) {
  const skus = new Set()
  for (const thing of fold(words).split(THINGS)) {
    const said = new Set(wordsOf(thing))
    const scored = items.map(({ sku, name }) => ({ code: fold(sku), score: fold(sku) && codeIn(thing, fold(sku)) ? 100 : new Set(wordsOf(name).filter((word) => (/[^\x00-\x7f]/.test(word) ? thing.includes(word) : said.has(word)))).size })).filter((row) => row.score > 0)
    const least = Math.min(2, Math.max(0, ...scored.map((row) => row.score)))
    for (const row of scored) if (row.score >= least) skus.add(row.code)
  }
  return skus
}
const codeIn = (words, code) => { const at = words.indexOf(code); return at >= 0 && !/[a-z0-9]/.test(words[at - 1] || '') && !/[a-z0-9]/.test(words[at + code.length] || '') }

export function leftOutWords(question) {
  const words = text(question)
  return [...[...words.matchAll(LEFT_OUT_EN)].map((match) => match[1]), ...words.split(/[，。；！？,;!?\n]/).filter((part) => LEFT_OUT_ZH.test(part))]
}

// The items ({ sku, name }) the question leaves out: by SKU, or by a word of
// the name. any says it leaves something out, matched or not: an exclusion no
// item answers to is one the form cannot apply by itself, unless it is an item
// that is not in this list (things: its words, one list for each thing said).
export function leftOutItems(question, items) {
  const parts = leftOutWords(question)
  if (!parts.length) return { any: false, skus: new Set(), things: [] }
  return { any: true, things: parts.flatMap((part) => part.split(THINGS)).map(wordsOf).filter((words) => words.length), skus: new Set(parts.flatMap((part) => [...itemsNamedIn(part, items)])) }
}
