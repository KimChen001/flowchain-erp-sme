// Plain notes a buyer copies and sends to a supplier about an RFQ: an
// invitation to quote, a request for a better price, and a note to a supplier
// whose quote was not chosen. FlowChain sends nothing. No note names another
// supplier or what another supplier quoted or was paid. Quantities and dates arrive already formatted for the reader.

const text = (value) => String(value ?? '').trim()
const isChinese = (language) => text(language).toLowerCase().startsWith('zh')

// The RFQ as a supplier reads it: its number once ("RFQ-202612-0001", never
// "RFQ RFQ-…"), and its title unless that only repeats the number or names our
// own purchase request, as the title of an RFQ made from one does.
function rfqName(rfqNumber, title, chinese) {
  const number = text(rfqNumber)
  const name = text(title)
  const shown = !name || name === number || /\bPR-/i.test(name) ? '' : chinese ? `（${name}）` : ` (${name})`
  if (chinese) return `询价单 ${number}${shown || ' '}`
  return `${/^RFQ\b/i.test(number) ? '' : 'RFQ '}${number}${shown}`
}

function invitationLine(line, chinese) {
  const label = text(line.label) || '—'
  const quantity = [text(line.quantity), text(line.unit)].filter(Boolean).join(' ')
  const needBy = text(line.needBy)
  if (chinese) return `- ${label}${quantity ? `：${quantity}` : ''}${needBy ? `，需要日期 ${needBy}` : ''}`
  return `- ${label}${quantity ? `: ${quantity}` : ''}${needBy ? `, needed by ${needBy}` : ''}`
}

export function rfqInvitationText({ language, supplierName, rfqNumber, title, dueDate, lines = [] } = {}) {
  const chinese = isChinese(language)
  const supplier = text(supplierName)
  const rfq = rfqName(rfqNumber, title, chinese)
  const due = text(dueDate)
  const items = lines.map((line) => invitationLine(line, chinese))
  if (chinese) {
    return [
      `${supplier || '您好'}${supplier ? '，您好：' : '：'}`,
      '',
      `我们想就${rfq}请您报价：`,
      ...items,
      '',
      `请${due ? `在 ${due} 前` : ''}回复单价、交货日期和付款条件。`,
      '',
      '谢谢。',
    ].join('\n')
  }
  return [
    `Hello${supplier ? ` ${supplier}` : ''},`,
    '',
    `We would like your quote for ${rfq}:`,
    ...items,
    '',
    `Please reply with your unit price, delivery date and payment terms${due ? ` by ${due}` : ''}.`,
    '',
    'Thank you.',
  ].join('\n')
}

// lastPrice is what this same supplier was last ordered from at, or empty.
function quotedLine(line, chinese) {
  const label = text(line.label) || '—'
  const quantity = [text(line.quantity), text(line.unit)].filter(Boolean).join(' ')
  const lastPrice = text(line.lastPrice)
  if (chinese) return `- ${label}：${quantity ? `${quantity}，` : ''}报价 ${text(line.price)}${lastPrice ? `；上次向您采购的价格是 ${lastPrice}` : ''}`
  return `- ${label}: ${quantity ? `${quantity}, ` : ''}quoted at ${text(line.price)}${lastPrice ? `; our last order with you was at ${lastPrice}` : ''}`
}

export function rfqBetterPriceText({ language, supplierName, rfqNumber, title, lines = [] } = {}) {
  const chinese = isChinese(language)
  const supplier = text(supplierName)
  const rfq = rfqName(rfqNumber, title, chinese)
  const items = lines.map((line) => quotedLine(line, chinese))
  if (chinese) {
    return [
      `${supplier || '您好'}${supplier ? '，您好：' : '：'}`,
      '',
      `感谢您为${rfq}报价。在我们决定之前，请问价格能否再优惠一些？`,
      ...items,
      '',
      '请回复您能给出的最低单价。',
      '',
      '谢谢。',
    ].join('\n')
  }
  return [
    `Hello${supplier ? ` ${supplier}` : ''},`,
    '',
    `Thank you for your quote for ${rfq}. Before we decide, could you do better on the price?`,
    ...items,
    '',
    'Please reply with your best unit price.',
    '',
    'Thank you.',
  ].join('\n')
}

// To a supplier whose quote is past its own valid-until day: do its prices
// still stand? The lines are those of the better-price note, without what was
// last paid.
export function rfqStillValidText({ language, supplierName, rfqNumber, title, validUntil, lines = [] } = {}) {
  const chinese = isChinese(language)
  const supplier = text(supplierName)
  const rfq = rfqName(rfqNumber, title, chinese)
  const until = text(validUntil)
  const items = lines.map((line) => quotedLine({ ...line, lastPrice: '' }, chinese))
  if (chinese) {
    return [
      `${supplier || '您好'}${supplier ? '，您好：' : '：'}`,
      '',
      `您为${rfq}的报价有效期到 ${until}，已经过期。请问下面的价格现在还有效吗？`,
      ...items,
      '',
      '如果有效，请回复新的有效期；如果有变化，请回复新的单价和交货日期。',
      '',
      '谢谢。',
    ].join('\n')
  }
  return [
    `Hello${supplier ? ` ${supplier}` : ''},`,
    '',
    `Your quote for ${rfq} was valid until ${until}. Do these prices still stand?`,
    ...items,
    '',
    'If they do, please reply with a new valid-until date. If not, please send your new unit price and delivery date.',
    '',
    'Thank you.',
  ].join('\n')
}

export function rfqDeclineText({ language, supplierName, rfqNumber, title } = {}) {
  const chinese = isChinese(language)
  const supplier = text(supplierName)
  const rfq = rfqName(rfqNumber, title, chinese)
  if (chinese) {
    return [
      `${supplier || '您好'}${supplier ? '，您好：' : '：'}`,
      '',
      `感谢您为${rfq}报价。本次我们选择了其他报价，今后有需要时会再联系您。`,
      '',
      '谢谢。',
    ].join('\n')
  }
  return [
    `Hello${supplier ? ` ${supplier}` : ''},`,
    '',
    `Thank you for your quote for ${rfq}. This time we chose another quote. We will keep your offer in mind for future orders.`,
    '',
    'Thank you.',
  ].join('\n')
}
