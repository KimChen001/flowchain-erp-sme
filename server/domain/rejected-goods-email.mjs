import { formatCalendarDay, formatDecimal } from '../../shared/business-document-format.mjs'
import { letterFacts, letterPage, letterTable } from '../mail/supplier-letter.mjs'

// The letter that asks a supplier to replace goods a receipt turned away. The
// person may change the subject and the message; what was rejected, how much
// and why is listed under it from the receipt. No prices.

export const REPLACEMENT_EMAILS_PER_WORKSPACE_PER_DAY = 50

const text = (value) => String(value ?? '').trim()
const COPY = {
  'en-US': { title: 'Rejected goods', order: 'Purchase order', receipt: 'Our receipt', received: 'Received on', item: 'Item', part: 'Your part no.', name: 'Description', quantity: 'Rejected', reason: 'Reason' },
  'zh-CN': { title: '拒收明细', order: '采购订单', receipt: '我方收货单', received: '到货日期', item: '物料编码', part: '贵司料号', name: '名称', quantity: '拒收数量', reason: '原因' },
}
const nameOf = (line) => (text(line.itemName) && text(line.itemName) !== text(line.sku) ? text(line.itemName) : '')

// facts: { orderNumber, receiptNumber, receivedDay, contactName, companyName,
// sender, lines }, the lines still waited for, each with supplierSku.
export function replacementDrafts(facts, { locale = 'en-US' } = {}) {
  const signature = [text(facts.sender), text(facts.companyName)].filter(Boolean)
  const day = facts.receivedDay ? formatCalendarDay(facts.receivedDay, locale) : ''
  const [only] = facts.lines
  const about = facts.lines.length === 1 ? [[formatDecimal(only.waitingQuantity, locale), only.unit].filter(Boolean).join(' '), nameOf(only) || text(only.sku)] : null
  return {
    'en-US': {
      subject: `Purchase order ${facts.orderNumber}: please replace ${about ? about.join(' ') : 'rejected goods'}`,
      message: [
        `Dear ${text(facts.contactName) || 'Sir or Madam'},`,
        '',
        `Your delivery for our purchase order ${facts.orderNumber}${day ? ` arrived on ${day}` : ' has arrived'}. We could not accept the goods listed below.`,
        'Please send replacements. The order stays open for them.',
        'Please reply with the date they will arrive.',
        '',
        'Thank you,',
        ...signature,
      ].join('\n'),
    },
    'zh-CN': {
      subject: `采购订单 ${facts.orderNumber}：请补发${about ? ` ${about.join(' ')}` : '拒收货品'}`,
      message: [
        `${text(facts.contactName) ? `${text(facts.contactName)}，` : ''}您好：`,
        '',
        `我方采购订单 ${facts.orderNumber} 的货物${day ? `已于 ${day} ` : '已'}到货，其中下列货品未能接收。`,
        '请安排补发，订单会为这部分继续保留。',
        '请回复补发货物的到货日期。',
        '',
        '谢谢！',
        ...signature,
      ].join('\n'),
    },
  }
}

// What the letter lists, as plain text: under the message in the email, and in
// the text a person copies to send themself.
function listed(facts, { language, locale }) {
  const c = COPY[language] || COPY['en-US']
  const columns = [
    { label: c.item, of: (line) => text(line.sku) || '—' },
    facts.lines.some((line) => text(line.supplierSku)) && { label: c.part, of: (line) => text(line.supplierSku) || '—' },
    facts.lines.some(nameOf) && { label: c.name, of: (line) => nameOf(line) || '—' },
    { label: c.quantity, number: true, of: (line) => [formatDecimal(line.waitingQuantity, locale), line.unit].filter(Boolean).join(' ') },
    facts.lines.some((line) => line.reason) && { label: c.reason, of: (line) => line.reason || '—' },
  ].filter(Boolean)
  const about = [[c.order, facts.orderNumber], [c.receipt, facts.receiptNumber], facts.receivedDay && [c.received, formatCalendarDay(facts.receivedDay, locale)]].filter(Boolean)
  return { title: c.title, about, columns }
}

export function replacementListText(facts, { language = 'en-US', locale = 'en-US' } = {}) {
  const { title, about, columns } = listed(facts, { language, locale })
  const [item, ...rest] = columns
  return [
    title,
    ...about.map(([label, value]) => `${label}: ${value}`),
    '',
    ...facts.lines.flatMap((line, index) => [`${index + 1}. ${item.of(line)}`, ...rest.map((column) => `   ${column.label}: ${column.of(line)}`)]),
  ].join('\n')
}

export function replacementEmail({ facts, message, language = 'en-US', locale = 'en-US' }) {
  const { title, about, columns } = listed(facts, { language, locale })
  return {
    text: [message, '', '-'.repeat(40), replacementListText(facts, { language, locale })].join('\n'),
    html: letterPage({ language, title, message, body: `${letterFacts(about)}\n${letterTable(columns, facts.lines)}` }),
  }
}
