// Plain notes a buyer copies and sends to a supplier about an RFQ: an
// invitation to quote, and a note to a supplier whose quote was not chosen.
// FlowChain sends nothing. The decline note names no other supplier and no
// price. Quantities and dates arrive already formatted for the reader.

const text = (value) => String(value ?? '').trim()
const isChinese = (language) => text(language).toLowerCase().startsWith('zh')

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
  const number = text(rfqNumber)
  const name = text(title)
  const due = text(dueDate)
  const items = lines.map((line) => invitationLine(line, chinese))
  if (chinese) {
    return [
      `${supplier || '您好'}${supplier ? '，您好：' : '：'}`,
      '',
      `我们想就询价单 ${number}${name && name !== number ? `（${name}）` : ''}请您报价：`,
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
    `We would like your quote for RFQ ${number}${name && name !== number ? ` (${name})` : ''}:`,
    ...items,
    '',
    `Please reply with your unit price, delivery date and payment terms${due ? ` by ${due}` : ''}.`,
    '',
    'Thank you.',
  ].join('\n')
}

export function rfqDeclineText({ language, supplierName, rfqNumber, title } = {}) {
  const chinese = isChinese(language)
  const supplier = text(supplierName)
  const number = text(rfqNumber)
  const name = text(title)
  if (chinese) {
    return [
      `${supplier || '您好'}${supplier ? '，您好：' : '：'}`,
      '',
      `感谢您为询价单 ${number}${name && name !== number ? `（${name}）` : ''}报价。本次我们选择了其他报价，今后有需要时会再联系您。`,
      '',
      '谢谢。',
    ].join('\n')
  }
  return [
    `Hello${supplier ? ` ${supplier}` : ''},`,
    '',
    `Thank you for your quote for RFQ ${number}${name && name !== number ? ` (${name})` : ''}. This time we chose another quote. We will keep your offer in mind for future orders.`,
    '',
    'Thank you.',
  ].join('\n')
}
