import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { paymentReminderText } from '../../shared/payment-reminder.mjs'

// The reminder a user copies for a customer whose invoice is past due.

const one = { number: 'CI-202611-0001', amount: '£1,200.00', due: 'Nov 30, 2026' }
const part = { number: 'CI-202612-0004', amount: '£300.00', original: '£500.00', due: 'Dec 4, 2026' }

test('one past-due invoice: what is owed and since when, and no total', () => {
  assert.equal(paymentReminderText({ language: 'en-US', customerName: 'Acme Ltd', invoices: [one], total: '£1,200.00' }), [
    'Hello Acme Ltd,',
    '',
    'This invoice is past its due date and we have not received payment yet:',
    '- CI-202611-0001: £1,200.00, due Nov 30, 2026',
    '',
    'When can we expect the payment? If you have already paid, please send us the payment date and reference.',
    '',
    'Thank you.',
  ].join('\n'))
})

test('several: what is left on a partly paid one, those not listed, and the total', () => {
  const en = paymentReminderText({ language: 'en-US', invoices: [one, part], more: 3, total: '£2,100.00' })
  assert.match(en, /^Hello,\n/)
  assert.match(en, /\n- CI-202612-0004: £300\.00 left of £500\.00, due Dec 4, 2026\n- and 3 more\n\nTotal: £2,100\.00\.\n/)
  const zh = paymentReminderText({ language: 'zh-CN', customerName: '甲公司', invoices: [one, part], total: '£1,500.00' })
  assert.match(zh, /^甲公司，您好：\n\n以下发票已过到期日，我们还没有收到付款：\n- CI-202611-0001：£1,200\.00，到期日 Nov 30, 2026\n- CI-202612-0004：还剩 £300\.00（发票金额 £500\.00），到期日 Dec 4, 2026\n\n合计：£1,500\.00。\n/)
})

test('the invoice page and its card in the chat copy the same note and send nothing', () => {
  const read = (path) => readFileSync(path, 'utf8')
  const button = read('src/modules/finance/PaymentReminder.tsx')
  assert.match(button, /navigator\.clipboard\.writeText\(note\)/)
  assert.doesNotMatch(button, /fetch\(|apiJson/)
  for (const path of ['src/modules/finance/OperationalFinanceO2cWorkbench.tsx', 'src/modules/ai-assistant/v2/parts/CustomerInvoiceActionsCard.tsx']) assert.match(read(path), /\.pastDue (?:&&|\?) <CopyPaymentReminder pastDue=/)
})
