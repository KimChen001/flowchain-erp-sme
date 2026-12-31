import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ASSISTANT_APP_BUTTONS, CARD_BUTTONS, COUNTED_CARD_BUTTONS, SALES_STEP_BUTTONS, assistantAppButtonsLine, batchButton, buttonsOf, salesStepButtons, unknownAppButtons } from './ai-assistant-v2-app-buttons.mjs'
import { RECORD_ACTION_RULES } from '../../shared/assistant-record-actions.mjs'

// 2026-11-12: answers sent users to a "cancel action" an issued order does not
// have, and to 催货 and 改期 buttons that do not exist.
test('a button an answer names is checked against the buttons the app has', () => {
  assert.deepEqual(unknownAppButtons('Review the lines, then click **Create draft request**.'), [])
  assert.deepEqual(unknownAppButtons('Click **Create draft request (2 lines)** when ready.'), [])
  assert.deepEqual(unknownAppButtons('请勾选后点击“创建草稿申请（1 行）”。'), [])
  assert.deepEqual(unknownAppButtons('open PO-202610-0023 and click **Close PO**; the **Change promised date** button needs a reason.'), [])
  assert.deepEqual(unknownAppButtons('在订单页面点击“修改承诺交期（Change promised date）”。'), [])
  assert.deepEqual(unknownAppButtons('On Today, use **Copy follow-up** or click "Review and send".'), [])
  assert.deepEqual(unknownAppButtons('核对后点击“保存再订货点”，两行时点击“保存 2 个再订货点”。 Or click **Save 2 reorder points**.'), [])
  assert.deepEqual(unknownAppButtons('Open PO-202610-0023 and click **Cancel order**.'), ['Cancel order'])
  assert.deepEqual(unknownAppButtons('需要使用系统里的“催货”或“改期”操作。'), ['改期'])
  assert.deepEqual(unknownAppButtons('点击“催货”按钮，再点“催货”。'), ['催货'])
  assert.deepEqual(unknownAppButtons('在订单页面用“更改承诺交期”按钮修改。'), ['更改承诺交期'])
  // Pages, record numbers and words in quotes that name no button are left alone.
  assert.deepEqual(unknownAppButtons('Use the **reorder list** and open "PO-202610-0023".'), [])
  assert.deepEqual(unknownAppButtons('This is **not** urgent: 132 pcs are “available”.'), [])
  // 按 alone is "by"; 点 counts after 然后, 再 and the like.
  assert.deepEqual(unknownAppButtons('按“逾期天数”排序，这是重点“关注”的一张。'), [])
  assert.deepEqual(unknownAppButtons('然后点“提交审批”，再点“催货”。'), ['催货'])
})

// 2026-12-31: Reserve, on the sales order card the answer showed, was flagged.
test('the buttons cards draw that the prompt leaves out are known, with any count', () => {
  for (const text of ['Click **Reserve** on each order.', '点击“预留”，再点“创建发货单”。', 'Then click **Post shipment**.', 'Click **Approve 2**, then "Confirm approval".', '点击“批准 2 张”，再点“把 3 张转成采购订单”。', 'Click **Create 3 records**.']) assert.deepEqual(unknownAppButtons(text), [], text)
  assert.deepEqual(unknownAppButtons('点击“锁库存”，或点击“批准 2 个月”。'), ['锁库存', '批准 2 个月'])
  assert.deepEqual([salesStepButtons(['reserve', 'ship'], 'zh-CN'), salesStepButtons(['reserve'], 'en-US')], [['预留', '创建发货单'], ['Reserve']])
  assert.deepEqual([batchButton('approve', 2, 'zh-CN'), batchButton('create_po', 3, 'en-US'), batchButton('reject', 2, 'en-US'), batchButton('create_rfq', 2, 'en-US')], ['批准 2 张', 'Turn 3 into purchase orders', 'Reject 2', ''])
})

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
// Every double-quoted string of a source file.
const quoted = (file) => [...read(file).matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((match) => match[1])
// The app's I18n copy: [English, Chinese] of a key.
function i18nCopy() {
  const text = read('src/i18n/I18n.tsx')
  const at = text.indexOf('\nconst en')
  const entries = (part) => new Map([...part.matchAll(/^\s*"([\w.-]+)": "((?:[^"\\]|\\.)*)",?\s*$/gm)].map((match) => [match[1], JSON.parse(`"${match[2]}"`)]))
  const zh = entries(text.slice(0, at))
  const en = entries(text.slice(at))
  return { pair: (key) => [en.get(key), zh.get(key)], keys: (prefix) => [...en.keys()].filter((key) => key.startsWith(prefix)) }
}

// The labels each place shows now, read from the screens that draw them. The
// chat record card draws only the steps RECORD_ACTION_RULES offers, so a
// label whose step left the card (Request quotes (RFQ), design audit A7)
// is not among them even while its I18n key remains.
function labelsOnScreen() {
  const copy = i18nCopy()
  // "Create draft request ({count} lines)" is named without its count.
  const withoutCount = (label) => String(label).replace(/\s*[(（]\{count\}[^)）]*[)）]$/u, '')
  const card = Object.entries(RECORD_ACTION_RULES).flatMap(([type, steps]) => Object.keys(steps).flatMap((step) => copy.pair(`ai.v2.actions.button.${type}.${step}`)))
  return new Map([
    ['the request form in chat', copy.keys('ai.v2.form.').flatMap((key) => copy.pair(key)).map(withoutCount)],
    ['a request or order card in chat', [...card, ...copy.pair('ai.v2.change.open')]],
    ['a reorder point card in chat', copy.pair('ai.v2.point.save')],
    ['an RFQ card in chat', copy.pair('ai.v2.invite.copy')],
    ['a purchase order\'s page', [...quoted('src/modules/purchasing/components/PurchaseOrderWorkflowActions.tsx'), ...quoted('src/modules/purchasing/components/PurchaseOrderPromiseDates.tsx'), ...quoted('src/modules/purchasing/components/PurchaseOrderChange.tsx')]],
    ['the receiving form', quoted('src/modules/procurement/ReceivingForm.tsx')],
    ['a decision card on Today', quoted('src/modules/overview/decisionCopy.ts')],
    ['a supplier invoice\'s page or its card in chat', [...quoted('src/modules/finance/SupplierInvoiceScreens.tsx'), ...copy.keys('finance.action.').flatMap((key) => copy.pair(key))]],
  ].map(([where, labels]) => [where, new Set(labels.filter(Boolean))]))
}

test('the prompt lists every button with both labels, and each label is on the screen it names', () => {
  const line = assistantAppButtonsLine()
  for (const group of ASSISTANT_APP_BUTTONS) for (const [en, zh] of buttonsOf(group)) assert.ok(line.includes(`${en} / ${zh}`), en)
  // Each label is drawn where the group says, so a renamed or removed
  // button fails here first.
  const screens = labelsOnScreen()
  for (const group of ASSISTANT_APP_BUTTONS) {
    const shown = screens.get(group.where)
    assert.ok(shown, `no screen is read for "${group.where}"`)
    for (const label of buttonsOf(group).flat()) assert.ok(shown.has(label), `${label} is not on ${group.where}`)
  }
})

// Answers said "click Close PO" for a button that is not on the page until its
// three dots are opened.
test('the buttons in the ⋯ menu of an order are told apart, and naming the menu is no unknown button', () => {
  const order = ASSISTANT_APP_BUTTONS.find((group) => group.where === 'a purchase order\'s page')
  const actions = read('src/modules/purchasing/components/PurchaseOrderWorkflowActions.tsx')
  const change = read('src/modules/purchasing/components/PurchaseOrderChange.tsx')
  // What the page puts in the menu: cancel and close, and Change order's line.
  const inMenu = [...actions.match(/const MENU_ACTIONS = new Set<WorkflowAction>\(\[([^\]]*)\]\)/)[1].matchAll(/"([\w-]+)"/g)].map((match) => match[1])
  const labelOf = (text, key) => text.match(new RegExp(`^\\s*"?${key}"?: \\["([^"]+)", "([^"]+)"\\]`, 'm')).slice(1, 3)
  assert.match(change, /data-testid="po-change"[^\n]*className=\{rowMenuItemClass\}/)
  assert.deepEqual([labelOf(change, 'change'), ...inMenu.map((key) => labelOf(actions, key))].sort(), [...order.inMenu].sort())
  const line = assistantAppButtonsLine()
  assert.match(line, /Receive \/ 收货, in its ⋯ menu Change order \/ 修改订单, Cancel PO \/ 取消采购订单, Close PO \/ 关闭采购订单;/)
  assert.match(line, /say when one is in the ⋯ menu/)
  assert.deepEqual(unknownAppButtons('Open PO-202610-0023, click **⋯**, then click **Close PO**.'), [])
  assert.deepEqual(unknownAppButtons('Click "..." and then "Change order", or click **⋯ › Cancel PO**.'), [])
  assert.deepEqual(unknownAppButtons('打开订单，点击“⋯”，再点“关闭采购订单”；也可以点击“更多”。'), [])
  assert.deepEqual(unknownAppButtons('Click **⋯ › Expedite**.'), ['⋯ › Expedite'])
})

test('the record card offers no RFQ, and the three-way match buttons of a supplier invoice are known (design audit A7, B2)', () => {
  const labels = ASSISTANT_APP_BUTTONS.flatMap((group) => buttonsOf(group).flat())
  assert.ok(!labels.includes('Request quotes (RFQ)') && !labels.includes('发起询价'))
  assert.deepEqual(unknownAppButtons('On the request card, click **Request quotes (RFQ)**.'), ['Request quotes (RFQ)'])
  const invoice = ASSISTANT_APP_BUTTONS.find((group) => group.where === 'a supplier invoice\'s page or its card in chat').buttons
  assert.deepEqual(invoice, [['Match', '匹配'], ['Match again', '重新匹配'], ['Approve difference', '批准差异'], ['Reject difference', '驳回差异'], ['Accept at received quantity', '按实收数量接受']])
  assert.deepEqual(unknownAppButtons('Wait for the goods and click **Match again**, or click **Accept at received quantity**.'), [])
  assert.deepEqual(unknownAppButtons('请点击“按实收数量接受”，或收货后点“重新匹配”。'), [])
})

test('the card buttons the prompt leaves out are labels of the app\'s copy', () => {
  const { pair, keys } = i18nCopy()
  const labels = new Set(keys('ai.v2.').map((key) => pair(key).join(' / ')))
  // The payment reminder's is on its own card (PaymentReminder.tsx).
  labels.add(quoted('src/modules/finance/PaymentReminder.tsx').filter((label) => /reminder$|邮件$/.test(label)).slice(0, 2).join(' / '))
  for (const button of [...CARD_BUTTONS, ...COUNTED_CARD_BUTTONS]) assert.ok(labels.has(button.join(' / ')), button.join(' / '))
  for (const [step, button] of Object.entries(SALES_STEP_BUTTONS)) assert.deepEqual(button, pair(`ai.v2.sales.${step}`))
})
