import { documentCopy } from '../../shared/business-document-copy.mjs'
import { formatAmount, formatCalendarDay, formatDecimal, formatInstantDay } from '../../shared/business-document-format.mjs'
import { changeSentences } from '../../shared/order-change-sentences.mjs'
import { escapeHtml } from '../mail/sign-in-email.mjs'

// A purchase order emailed to its supplier by the person who sends it
// (docs/drafted-decisions-design.md §4.12). The person may change the subject
// and the message; the order under the message is built here from the document
// the person can print (shared/business-documents.mjs), so what the supplier
// reads is what is recorded.

export const ORDER_EMAIL_AUDIT_ACTION = 'purchase_order_emailed'
// Orders have their own limit: a busy day of ordering is more than a day of
// follow-ups (SUPPLIER_EMAIL_LIMITS).
export const ORDER_EMAILS_PER_WORKSPACE_PER_DAY = 100

const text = (value) => String(value ?? '').trim()

// What sending the order as it is now would do: issue an approved order, or
// bring the supplier the version it was not sent. null: nothing to send.
export function orderEmailStep(order) {
  const status = text(order?.status)
  const meta = order?.metadata || {}
  if (status === 'approved') return 'issue'
  if (['issued', 'partially_received'].includes(status) && Number(meta.revisionNumber) > 0 && meta.revisionSent !== true) return 'revision'
  return null
}

// The subject and message the dialog starts with, in both languages: the
// supplier may read either. sender: who sends it, signed under the message.
export function orderEmailDrafts(document, { sender = '' } = {}) {
  const number = text(document.number)
  const contact = text(document.supplier?.contactName)
  const buyer = text(document.buyer?.companyName)
  const revision = document.revision?.number || null
  const signature = [text(sender), buyer].filter(Boolean)
  return {
    'en-US': {
      subject: `Purchase order ${number}${revision ? ` Rev ${revision}` : ''}${buyer ? ` from ${buyer}` : ''}`,
      message: [
        `Dear ${contact || 'Sir or Madam'},`,
        '',
        revision
          ? `Our purchase order ${number} has changed. Rev ${revision} is below and replaces the version you have; what changed is listed above the lines.`
          : `Please find our purchase order ${number} below.`,
        'Please reply to confirm the quantities, the prices and the delivery dates.',
        '',
        'Thank you,',
        ...signature,
      ].join('\n'),
    },
    'zh-CN': {
      subject: `采购订单 ${number}${revision ? ` 第 ${revision} 版` : ''}${buyer ? `（${buyer}）` : ''}`,
      message: [
        `${contact ? `${contact}，` : ''}您好：`,
        '',
        revision
          ? `我方采购订单 ${number} 已变更。第 ${revision} 版见下文，并取代您手中的版本；变更内容列在明细之前。`
          : `我方采购订单 ${number} 见下文。`,
        '请回复确认数量、价格和交期。',
        '',
        '谢谢！',
        ...signature,
      ].join('\n'),
    },
  }
}

// The facts of the order, once, for both the plain text and the HTML: pairs of
// label and value, with what is not recorded left out.
function orderFacts(document, { language, locale, timezone }) {
  const c = documentCopy(language)
  const english = language !== 'zh-CN'
  const amount = (value) => formatAmount(value, document.currency, locale)
  const words = {
    english,
    quantity: (value, unit) => [formatDecimal(value, locale), unit].filter(Boolean).join(' '),
    money: amount,
    day: (value) => formatCalendarDay(value, locale),
  }
  const { buyer, supplier, shipTo, columns } = document
  const facts = [
    [c('poNumber'), document.number],
    document.revision && [c('revision'), c('revisionNumber', { number: String(document.revision.number) })],
    document.earlierNumber && [c('earlierNumber'), document.earlierNumber],
    document.orderDate && [c('orderDate'), formatCalendarDay(document.orderDate, locale)],
    document.approvedAt && [c('approvedOn'), formatInstantDay(document.approvedAt, locale, timezone)],
    document.expectedDate && [c('expectedDelivery'), formatCalendarDay(document.expectedDate, locale)],
    [c('currency'), document.currency],
    document.paymentTerms && [c('paymentTerms'), document.paymentTerms],
    (shipTo?.name || shipTo?.code) && [c('shipTo'), [shipTo.name, shipTo.code].filter(Boolean).join(', ')],
    supplier?.name && [c('supplier'), [supplier.name, supplier.code].filter(Boolean).join(', ')],
  ].filter((entry) => entry && text(entry[1]))
  return {
    title: document.title || c('purchaseOrder'),
    buyer: [buyer.companyName, ...buyer.addressLines, buyer.phone && `${c('phone')}: ${buyer.phone}`, buyer.email && `${c('email')}: ${buyer.email}`, buyer.taxId && `${c('taxId')}: ${buyer.taxId}`].filter(Boolean),
    facts,
    changes: (document.revision?.changes || []).map((entry) => ({
      title: c('revisionChanges', { number: String(entry.number) }),
      lines: changeSentences(entry.changes, words).map((change) => `${change.item}${english ? ': ' : '：'}${change.text}`),
    })),
    columns: [
      { label: c('sku'), of: (line) => line.sku },
      columns.supplierSku && document.lines.some((line) => line.supplierSku) && { label: c('supplierSku'), of: (line) => line.supplierSku },
      { label: c('description'), of: (line) => line.description },
      { label: c('quantity'), number: true, of: (line) => words.quantity(line.quantity, line.unit) },
      { label: c('unitPrice'), number: true, of: (line) => amount(line.unitPrice) },
      { label: c('amount'), number: true, of: (line) => amount(line.amount) },
      columns.requestedDate && document.lines.some((line) => line.requestedDate) && { label: c('requestedDate'), of: (line) => formatCalendarDay(line.requestedDate, locale) },
      columns.promisedDate && document.lines.some((line) => line.promisedDate) && { label: c('promisedDate'), of: (line) => formatCalendarDay(line.promisedDate, locale) },
    ].filter(Boolean),
    totals: document.totals.map((total) => [c('total', { currency: total.currency || '—' }), formatAmount(total.amount, total.currency, locale)]),
    terms: document.termsText ? { title: c('terms'), text: document.termsText } : null,
    footer: document.footerText || null,
    shown: (value) => text(value) || '—',
  }
}

// The email itself. locale and timezone are the workspace's, as on the printed
// document: the language changes the labels, never a figure or a date.
export function purchaseOrderEmail({ document, message, language = 'en-US', locale = 'en-US', timezone = 'UTC' }) {
  const order = orderFacts(document, { language, locale, timezone })
  const rule = '-'.repeat(40)
  const plain = [
    message,
    '',
    rule,
    order.title,
    ...order.buyer,
    '',
    ...order.facts.map(([label, value]) => `${label}: ${value}`),
    ...order.changes.flatMap((change) => ['', change.title, ...change.lines.map((line) => `- ${line}`)]),
    '',
    ...document.lines.flatMap((line) => [
      `${line.lineNo}. ${order.columns.filter((column) => !column.number).slice(0, 1).map((column) => order.shown(column.of(line))).join('')}`,
      ...order.columns.slice(1).map((column) => `   ${column.label}: ${order.shown(column.of(line))}`),
    ]),
    '',
    ...order.totals.map(([label, value]) => `${label}: ${value}`),
    ...(order.terms ? ['', order.terms.title, order.terms.text] : []),
    ...(order.footer ? ['', order.footer] : []),
  ].join('\n')

  const lang = language === 'zh-CN' ? 'zh-CN' : 'en-US'
  const paragraphs = (value) => escapeHtml(value).replace(/\n/g, '<br>')
  const cell = 'padding:8px 10px;border-bottom:1px solid #e5e5ea;vertical-align:top;'
  const side = (column) => (column.number ? 'text-align:right;white-space:nowrap;' : 'text-align:left;')
  const html = `<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(`${order.title} ${text(document.number)}`)}</title></head>
<body style="margin:0;padding:24px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#1d1d1f;">
<div style="max-width:760px;">
<p style="margin:0 0 24px;">${paragraphs(message)}</p>
<h1 style="margin:0 0 4px;padding-top:20px;border-top:1px solid #d2d2d7;font-size:20px;line-height:1.3;">${escapeHtml(order.title)}</h1>
<p style="margin:0 0 16px;">${order.buyer.map((line, index) => (index ? escapeHtml(line) : `<strong>${escapeHtml(line)}</strong>`)).join('<br>')}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;border-collapse:collapse;font-size:14px;">
${order.facts.map(([label, value]) => `<tr><td style="padding:2px 16px 2px 0;color:#6e6e73;vertical-align:top;">${escapeHtml(label)}</td><td style="padding:2px 0;">${escapeHtml(value)}</td></tr>`).join('\n')}
</table>
${order.changes.map((change) => `<p style="margin:0 0 4px;font-weight:600;">${escapeHtml(change.title)}</p>\n<ul style="margin:0 0 16px;padding-left:20px;">${change.lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`).join('\n')}
<div style="overflow-x:auto;"><table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:13px;">
<thead><tr>${order.columns.map((column) => `<th style="${cell}${side(column)}color:#6e6e73;font-weight:600;">${escapeHtml(column.label)}</th>`).join('')}</tr></thead>
<tbody>
${document.lines.map((line) => `<tr>${order.columns.map((column) => `<td style="${cell}${side(column)}">${escapeHtml(order.shown(column.of(line)))}</td>`).join('')}</tr>`).join('\n')}
</tbody>
</table></div>
${order.totals.map(([label, value]) => `<p style="margin:12px 10px 0;text-align:right;font-weight:600;">${escapeHtml(label)}: ${escapeHtml(value)}</p>`).join('\n')}
${order.terms ? `<p style="margin:24px 0 4px;font-weight:600;">${escapeHtml(order.terms.title)}</p>\n<p style="margin:0;">${paragraphs(order.terms.text)}</p>` : ''}
${order.footer ? `<p style="margin:24px 0 0;color:#6e6e73;">${paragraphs(order.footer)}</p>` : ''}
</div>
</body>
</html>`
  return { text: plain, html }
}
