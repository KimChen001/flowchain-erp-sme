// What the user's own words ask for on records (offer_record_actions), which
// items they leave out of an order (suggest_purchase_request) and which lines
// a new date is for (suggest_order_change). Read from the question itself, so
// a card opens on the step the user named and never on its opposite. Words
// can be read wrongly, so each reader falls to the side where the card asks
// for one more click: nothing prefilled, an item not ticked, a line listed.

// NFKC makes ，；！？ their ASCII forms; 。 and 、 stay.
const text = (value) => String(value ?? '').normalize('NFKC').replace(/[’‘ʼ]/g, "'").trim()
const fold = (value) => text(value).toLowerCase()

// ------------------------------------------------------------ steps on records

const OBJECT = String.raw`\s+(?:it|this|that|them|these|those|both|all|the|my|our|every\w*|p[ro]-|purchase|orders?|requests?)`
const STEPS = [
  ['reject', new RegExp(String.raw`\breject(?:ing)?\b|\b(?:declin|den|refus)(?:e|y|ing)\b(?=${OBJECT})|\bturn(?:ing)?\b[^,.;!?]{0,60}\bdown\b|(?<!被)(?:拒绝|拒掉|拒了|驳回|退回|否掉|否决|打回)`, 'giu')],
  ['approve', /\bapprov(?:e|ing)\b|\bsign(?:ing)?\s+off\b|批准|批了|批掉|批一下|批下来|让我批|我来批|都批|全批|一起批|(?<!提交|送|报|待)审批|(?<!不)同意|(?<![不没])通过/giu],
  ['create_po', new RegExp(String.raw`\b(?:turn|convert|make|create|raise)\b[^.;!?]{0,60}\b(?:purchase orders?|pos?)\b|\border them\b|(?:转成?|生成|变成|做成|开成?|下成?)[^,。;!?]{0,8}(?:采购订单|采购单|PO)`, 'giu')],
  ['issue', new RegExp(String.raw`\bissu(?:e|ing)\b(?=${OBJECT})|\bmark(?:ing)?\b[^.;!?]{0,40}\bissued\b|下达|发出订单`, 'giu')],
  ['submit', /\bsubmit(?:ting)?\b|\bsend(?:ing)?\b[^.;!?]{0,30}\bfor approval\b|提交|送审|报批/giu],
]
// Said before a step in the same part of the sentence, it is not to be taken
// ("I don't think we should reject", 不要把这两张驳回). Asking for it, or
// against forgetting it, is no such word.
const NOT = /n't\b|\b(?:not|never|cannot|rather than|instead of|without|no (?:need|reason|point))\b|别|不要|不用|不必|不能|不该|不应|不想|不需要|不打算|不同意|没必要|无需|无须|先不|不(?=$)|没(?=$)|未(?=$)/iu
const NOT_A_NOT = /\b(?:don't|do not|never)\s+forget\b|\bwhy not\b|\b(?:can't|couldn't|can not|cannot)\s+(?:we|you|i)\b|\bnot only\b|别忘|不要忘|能不能|可不可以|要不要|是不是|该不该|能否|不仅|不对|不行|不够|不合格/giu
// "等我批的申请" says which requests; 已批准的 says where they stand.
const WAITING = /(?:等|待|需要|该)(?:我|你|经理|主管)?(?:来)?(?:审批|批准|批)的?|待审批|\b(?:waiting|pending)\s+(?:for|on)?\s*(?:my\s+|your\s+)?approval\b/giu
const APPROVED = /(?:已经?|刚刚?)?(?:审批|批准|通过|同意|批)(?:通过|过)?了?的(?=[^,。;!?]{0,6}(?:申请|订单|单|都|全|转|这|那))|(?:已经?)(?:审批|批准|通过)(?:通过)?/giu
// Asking why something happened asks for nothing.
const ASKS_WHY = /\bwhy\b(?!\s+not)|为什么|为何|怎么会/iu
const PART = /[.;。；!！?？\n]+(?=\s|$|[^\x00-\x7f])|[,，]|\b(?:and|but|then)\b|(?:然后|但是?|而且?|再|另外)/iu

function stepsIn(words) {
  const plain = words.replace(NOT_A_NOT, ' ')
  const asked = []
  const refused = []
  for (const [step, pattern] of STEPS) for (const match of plain.matchAll(pattern)) (NOT.test(plain.slice(0, match.index)) ? refused : asked).push(step)
  return { asked: [...new Set(asked)], refused: [...new Set(refused)] }
}
// The parts of a sentence, each with the steps it asks for; one that names
// none carries on with the one before ("approve PR-1 and PR-2, reject PR-3").
function partsOf(question) {
  let last = []
  return text(question).split(PART).map((words) => {
    const { asked, refused } = stepsIn(words)
    if (asked.length || refused.length) last = asked
    return { words, steps: last }
  })
}
const RECORD_NUMBER = /(?<![\p{L}\p{N}])[a-z]{2,4}-\d[\w-]*|(?<![\p{L}\p{N}.-])\d{3,}(?![\p{L}\p{N}.-])/giu
const numbersIn = (words) => (words.match(RECORD_NUMBER) || []).map(fold)
const isNamed = (words, label) => numbersIn(words).some((number) => fold(label) === number || (/^\d+$/.test(number) && fold(label).endsWith(number)))

// The steps the question asks for on these records: those of the parts that
// name one of them, when it asks for more than one step; else all it asks for.
export function askedSteps(question, labels = []) {
  const words = text(question)
  if (ASKS_WHY.test(words)) return []
  const parts = partsOf(words.replace(WAITING, ' ').replace(APPROVED, ' '))
  const all = [...new Set(parts.flatMap((part) => part.steps))]
  if (all.length < 2) return all
  const theirs = [...new Set(parts.filter((part) => labels.some((label) => isNamed(part.words, label))).flatMap((part) => part.steps))]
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
export const saysNotToReject = (question) => text(question).split(PART).some((words) => stepsIn(words).refused.includes('reject')) && !askedSteps(question).includes('reject')

// ------------------------------------------------------ items named in a text

const COMMON_ITEM_WORDS = new Set(['the', 'and', 'for', 'with', 'set', 'pack', 'size', 'item', 'items', 'order', 'orders', 'everything', 'anything', 'else', 'from', 'that', 'this', 'due', 'all', 'supplier', 'please', 'record', 'note', 'date', 'new', 'late', 'line', 'lines', 'only', 'day', 'will', 'our'])
const singular = (word) => (word.length > 3 ? word.replace(/ies$/, 'y').replace(/(?<=ss|x|ch|sh|z)es$|(?<!s)s$/, '') : word)
const plainWords = (value) => fold(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const wordsOf = (value) => plainWords(value).filter((word) => word.length >= 3 && !COMMON_ITEM_WORDS.has(word)).map(singular)
// Two words side by side also as one: "cake stands" for CAKESTAND.
const pairsOf = (value) => { const words = plainWords(value).filter((word) => /^[a-z]{2,}$/.test(word)); return words.slice(1).map((word, index) => singular(`${words[index]}${word}`)) }
const codeIn = (words, code) => { const at = words.indexOf(code); return at >= 0 && !/[a-z0-9]/.test(words[at - 1] || '') && !/[a-z0-9]/.test(words[at + code.length] || '') }
const THINGS = /[,，、。；;]|\b(?:and|or)\b|[和或跟]|以及/iu

// The items ({ sku, name }) a text names, by SKU or by words of the name: one
// thing at a time ("the doormats and the red bag"), each the items that answer
// to it best, two of its words before one. ignored: words that name something
// else here (the supplier's own name). Folded SKUs.
export function itemsNamedIn(words, items, ignored = []) {
  const skip = new Set(ignored.flatMap(wordsOf))
  const skus = new Set()
  for (const thing of fold(words).split(THINGS)) {
    const said = new Set([...wordsOf(thing), ...pairsOf(thing)].filter((word) => !skip.has(word)))
    const scored = items.map(({ sku, name }) => {
      if (fold(sku) && codeIn(thing, fold(sku))) return { code: fold(sku), score: 100 }
      const own = wordsOf(name)
      const one = own.filter((word) => (/[^\x00-\x7f]/.test(word) ? thing.includes(word) : said.has(word)))
      const joined = pairsOf(name).filter((pair) => said.has(pair) && wordsOf(thing).includes(pair))
      return { code: fold(sku), score: new Set([...one, ...joined]).size }
    }).filter((row) => row.score > 0)
    const least = Math.min(2, Math.max(0, ...scored.map((row) => row.score)))
    for (const row of scored) if (row.score >= least) skus.add(row.code)
  }
  return skus
}

// ------------------------------------- items left out of "order everything"

// In an order for everything of a supplier an item is named to change it or to
// leave it out: it is left out when its sentence holds one of these words.
const LEAVES_OUT = /\b(?:except|excluding|exclude|excepting|but|other than|apart from|aside from|besides|without|minus|skip|leave|leaving|not|no|never)\b|n't\b|除|以外|之外|别|不要|不用|不需要|不订|不买|不补|不下|不含|不包括|排除|跳过|去掉|剔除|先不/iu
// Said of an item because it is short, or to keep it in: not left out.
const KEEPS_IN = /\b(?:left|run(?:ning)?\s+(?:out|low)|out\s+of\s+stock|especially|including|include|above all)\b|断货|缺货|没货|没有货|用完|卖完|不够|尤其|特别是|包括(?!在外)|一定要|务必/iu
// Words after which a thing is always one to leave out, so one no item answers
// to matters: the form cannot tell which it is.
const EXCEPT = /\b(?:except(?:\s+for)?|excluding|exclude|other\s+than|apart\s+from|aside\s+from|but\s+not|skip|leave\s+out)\s+(?!me\b|when\b|if\b)([^.;!?\n]+)/giu
const EXCEPT_ZH = /除了?([^,。;!?\n]+?)(?:以外|之外|外|[,。;!?\n]|$)|(?:跳过|去掉|排除|剔除)([^,。;!?\n]+)/gu

// { any, skus, things }: whether the question leaves something out, the folded
// SKUs of the items it is, and the things (each its words) none of them is.
export function leftOutItems(question, items) {
  const words = text(question)
  const skus = new Set()
  for (const sentence of words.split(/[.。!！?？\n]+(?=\s|$|[^\x00-\x7f])/u)) {
    if (!LEAVES_OUT.test(sentence)) continue
    for (const part of sentence.split(/[,，;；]/)) {
      if (KEEPS_IN.test(part) && !/\bleave\b/i.test(part)) continue
      for (const sku of itemsNamedIn(part, items)) skus.add(sku)
    }
  }
  const things = [...[...words.matchAll(EXCEPT)].map((match) => match[1]), ...[...words.matchAll(EXCEPT_ZH)].map((match) => match[1] || match[2])]
    .flatMap((said) => said.split(THINGS)).filter((thing) => !itemsNamedIn(thing, items).size).map(wordsOf).filter((said) => said.length)
  return { any: skus.size > 0 || things.length > 0, skus, things }
}

// ------------------------------------------------ the lines a new date is for

const WHOLE_ORDER = /\b(?:whole|entire|everything|all)\b|整[张单]|全部|所有|都/iu
const OTHERS = /\b(?:others?|rest|remaining|remainder)\b|其他|其它|其余|剩下|别的/iu
const STAYS = /\b(?:except|excluding|other than|apart from|besides|but not|on time|on schedule|as planned|unchanged|already|stays?|keeps?)\b|(?:\bnot|n't)\s+(?:late|delayed|affected|chang\w*|mov\w*)\b|除|不变|按时|准时|照旧|正常|不受影响/iu
// A season or an occasion in an item's name is as often the reason for a delay.
const OCCASIONS = ['christmas xmas easter holiday holidays party birthday valentine advent halloween winter summer spring autumn']

// Which of the lines ({ sku, name }) the question moves: a set of folded SKUs
// with only (these move) or stay (these do not), or null for all of them.
export function linesTheDateIsFor(question, items, supplier = '') {
  const words = text(question)
  const parts = words.split(/[,，;；。！？!?\n]|\.(?=\s|$)|\b(?:while|and)\b|但是?/u)
  const named = parts.map((part) => ({ part, skus: itemsNamedIn(part, items, [supplier, ...OCCASIONS]) })).filter((row) => row.skus.size)
  if (!named.length) return null
  const stay = new Set(named.filter((row) => STAYS.test(row.part)).flatMap((row) => [...row.skus]))
  const only = new Set(named.flatMap((row) => [...row.skus]).filter((sku) => !stay.has(sku)))
  if (only.size && WHOLE_ORDER.test(words) && !OTHERS.test(words)) return stay.size ? { stay } : null
  return only.size ? { only } : { stay }
}
