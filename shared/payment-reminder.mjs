// The note asking a customer to pay what is past due, for a person to copy and
// send: FlowChain sends nothing. It lists every past-due invoice the caller
// gives, with what is left on each. Amounts and dates arrive already formatted
// for the reader; `original` only when part of the invoice is already paid or
// credited, `more` for invoices past the ones listed.

const text = (value) => String(value ?? '').trim()

function invoiceLine({ number, amount, original, due }, chinese) {
  if (chinese) return `- ${text(number)}：${text(original) ? `还剩 ${text(amount)}（发票金额 ${text(original)}）` : text(amount)}，到期日 ${text(due)}`
  return `- ${text(number)}: ${text(amount)}${text(original) ? ` left of ${text(original)}` : ''}, due ${text(due)}`
}

export function paymentReminderText({ language, customerName, invoices = [], more = 0, total } = {}) {
  const chinese = text(language).toLowerCase().startsWith('zh')
  const customer = text(customerName)
  const several = invoices.length + more > 1
  const lines = invoices.map((invoice) => invoiceLine(invoice, chinese))
  if (chinese) {
    return [
      `${customer || '您好'}${customer ? '，您好：' : '：'}`,
      '',
      several ? '以下发票已过到期日，我们还没有收到付款：' : '这张发票已过到期日，我们还没有收到付款：',
      ...lines,
      ...(more ? [`- 另有 ${more} 张`] : []),
      ...(several ? ['', `合计：${text(total)}。`] : []),
      '',
      '请问预计什么时候可以付款？如果已经付款，请告诉我们付款日期和付款参考号。',
      '',
      '谢谢。',
    ].join('\n')
  }
  return [
    `Hello${customer ? ` ${customer}` : ''},`,
    '',
    several ? 'These invoices are past their due date and we have not received payment yet:' : 'This invoice is past its due date and we have not received payment yet:',
    ...lines,
    ...(more ? [`- and ${more} more`] : []),
    ...(several ? ['', `Total: ${text(total)}.`] : []),
    '',
    'When can we expect the payment? If you have already paid, please send us the payment date and reference.',
    '',
    'Thank you.',
  ].join('\n')
}
