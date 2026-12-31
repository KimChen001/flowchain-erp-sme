// The buttons an answer may name, as the app labels them (English source and
// its Chinese translation), by where they are. The prompt lists them, and a
// button an answer names that is not among them is flagged like a figure no
// result holds (2026-11-12: answers sent users to the "cancel action" of an
// issued order, which has only Close PO, and to 催货 and 改期 buttons that do
// not exist; a survey of published agent guidance found no such check). Keep
// these in step with the labels in the app's copy:
//   the request form and record cards in chat   src/i18n/I18n.tsx (ai.v2.form.*, ai.v2.actions.button.*;
//                                               the card shows only the steps of RECORD_ACTION_RULES)
//   the reorder point card in chat              src/i18n/I18n.tsx (ai.v2.point.save, .saveMany)
//   the order change card in chat               src/i18n/I18n.tsx (ai.v2.change.open)
//   a purchase order's page                     src/modules/purchasing/components/PurchaseOrderWorkflowActions.tsx, PurchaseOrderPromiseDates.tsx, PurchaseOrderChange.tsx
//   the receiving form                          src/modules/procurement/ReceivingForm.tsx
//   decision cards on Today                     src/modules/overview/decisionCopy.ts
//   a supplier invoice's page or card           src/modules/finance/SupplierInvoiceScreens.tsx, I18n.tsx (finance.action.*)
// ai-assistant-v2-app-buttons.test.mjs reads these screens and fails on a
// label none of them draws.
export const ASSISTANT_APP_BUTTONS = Object.freeze([
  { where: 'the request form in chat', buttons: [['Create draft request', '创建草稿申请'], ['Submit for approval', '提交审批'], ['Cancel draft', '取消草稿'], ['Cancel request', '取消申请'], ['Withdraw', '撤回']] },
  { where: 'a request or order card in chat', buttons: [['Check and save', '核对并保存'], ['Approve', '批准'], ['Reject', '驳回'], ['Create purchase order', '生成采购订单'], ['Mark as issued', '标记为已下达']] },
  { where: 'a reorder point card in chat', buttons: [['Save reorder point', '保存再订货点']] },
  { where: 'an RFQ card in chat', buttons: [['Copy invitation', '复制邀请邮件']] },
  { where: 'a purchase order\'s page', buttons: [['Submit for approval', '提交审批'], ['Approve', '批准'], ['Reject', '驳回'], ['Mark as issued', '标记为已下达'], ['Change promised date', '修改承诺交期'], ['Save revision', '保存修改'], ['Receive', '收货']],
    // Drawn only once the three dots beside the main button are opened, so an
    // answer has to say so.
    inMenu: [['Change order', '修改订单'], ['Cancel PO', '取消采购订单'], ['Close PO', '关闭采购订单']] },
  { where: 'the receiving form', buttons: [['Save draft', '保存草稿'], ['Save and submit', '保存并提交']] },
  { where: 'a decision card on Today', buttons: [['Review and create the request', '核对并创建申请'], ['Copy follow-up', '复制催货信息'], ['Review and send', '核对并发送'], ['Create the purchase orders', '生成采购订单'], ['Open the request', '打开申请'], ['Copy message', '复制给供应商的信息'], ['Open the invoice', '打开发票'], ['Check the receipt', '核对收货'], ['Not now', '以后再说'], ['Not needed', '不需要'], ['Reopen', '重新打开']] },
  // The three-way match on a supplier invoice's page: Match (Match again once
  // it held the invoice), and each held difference approved, rejected or, for
  // a quantity, accepted at the received quantity (design audit B2).
  { where: "a supplier invoice's page or its card in chat", buttons: [['Match', '匹配'], ['Match again', '重新匹配'], ['Approve difference', '批准差异'], ['Reject difference', '驳回差异'], ['Accept at received quantity', '按实收数量接受']] },
])

// Every button of a place, the ones in its ⋯ menu included.
export const buttonsOf = (group) => [...group.buttons, ...(group.inMenu || [])]

// The prompt's line: every button with both labels, by where it is.
const named = (buttons) => buttons.map(([en, zh]) => `${en} / ${zh}`).join(', ')
export const assistantAppButtonsLine = () => `- The app's buttons, by place (English / 中文): ${ASSISTANT_APP_BUTTONS.map((group) => `${group.where}: ${named(group.buttons)}${group.inMenu ? `, in its ⋯ menu ${named(group.inMenu)}` : ''}`).join('; ')}. Name only these, in answerLanguage as written, and say when one is in the ⋯ menu; describe other steps without a button name.`

// A label as compared: NFKC, lower case, no quotes, stars or spaces, and no
// count of lines after it ("Create draft request (2 lines)", 创建草稿申请（1 行）)
// or of items in it ("Save 2 reorder points", 保存 2 个再订货点).
const normal = (label) => String(label ?? '').normalize('NFKC').toLowerCase()
  .replace(/\(\s*\d+\s*(?:lines?|行)\s*\)\s*$/u, '')
  .replace(/\bsave\s+\d+\s+reorder\s+points\b/u, 'save reorder point').replace(/保存\s*\d+\s*个再订货点/u, '保存再订货点')
  .replace(/[\s"'“”‘’「」『』*_.,:;!?。，：；！？⋯·]+/gu, '')
// The ⋯ button itself is named by its dots (nothing is left of them) or by
// the name a screen reader says, More / 更多.
const KNOWN = new Set(['', 'More', '更多', ...ASSISTANT_APP_BUTTONS.flatMap((group) => buttonsOf(group).flat())].map(normal))
// Labels that hold a count, compared without it.
const COUNTED = new Set()
const known = (label) => {
  if (KNOWN.has(normal(label)) || (/\d/.test(label) && COUNTED.has(normal(label).replace(/\d+/g, '')))) return true
  // Both labels given together: 修改承诺交期（Change promised date）, Close PO / 关闭采购订单,
  // or the menu and the button in it: ⋯ › Close PO.
  const parts = String(label).normalize('NFKC').split(/[()（）/›>→]/u).map((part) => part.trim()).filter(Boolean)
  return parts.length > 1 && parts.every((part) => KNOWN.has(normal(part)))
}

// Buttons a card draws that the prompt leaves out, to keep it short: an answer
// may still name them.
// (2026-12-31: Reserve on the sales order card was flagged as a button the app
// does not have, and answers in Chinese called it by its English name).
export const SALES_STEP_BUTTONS = Object.freeze({ confirm: ['Confirm order', '确认订单'], reserve: ['Reserve', '预留'], ship: ['Create shipment', '创建发货单'], post: ['Post shipment', '过账发货'] })
export const CARD_BUTTONS = Object.freeze([
  ['Copy reminder', '复制催报价邮件'], ['Copy payment reminder', '复制催款邮件'],
  ...Object.values(SALES_STEP_BUTTONS),
  ['Open RFQ', '开启询价单'], ['Record quote', '录入报价'], ['Record award', '记录授标'],
  ['Confirm approval', '确认批准'], ['Confirm rejection', '确认驳回'], ['Confirm: mark as issued', '确认标记为已下达'],
  ['Open full form', '打开完整表单'], ['Add all suggested', '全部加入'], ['Order anyway', '仍要采购'],
])
const BATCH_BUTTONS = Object.freeze({ submit: ['Submit {count} for approval', '提交 {count} 张审批'], approve: ['Approve {count}', '批准 {count} 张'], create_po: ['Turn {count} into purchase orders', '把 {count} 张转成采购订单'], issue: ['Mark {count} as issued', '把 {count} 张标记为已下达'], reject: ['Reject {count}', '驳回 {count} 张'] })
export const COUNTED_CARD_BUTTONS = Object.freeze([['Create {count} records', '创建 {count} 条记录'], ...Object.values(BATCH_BUTTONS)])
for (const label of CARD_BUTTONS.flat()) KNOWN.add(normal(label))
for (const label of COUNTED_CARD_BUTTONS.flat()) COUNTED.add(normal(label.replace('{count}', '')))
// What the buttons of a sales order's card, or of a card of several records,
// read in a language.
const inLanguage = (pair, language) => pair[/^zh/i.test(String(language)) ? 1 : 0]
export const salesStepButtons = (steps, language) => steps.flatMap((step) => (SALES_STEP_BUTTONS[step] ? [inLanguage(SALES_STEP_BUTTONS[step], language)] : []))
export const batchButton = (action, count, language) => (BATCH_BUTTONS[action] ? inLanguage(BATCH_BUTTONS[action], language).replace('{count}', String(count)) : '')

// Where a text names a button: after click, press, tap or hit (点击, 按下,
// 点 after 再, 然后, 请 and the like; 按 alone is "by", as in 按“到期日”排序)
// in quotes or bold; or in quotes or bold before "button" (按钮, 操作).
const QUOTED = String.raw`(?:\*\*|__|["“'‘「『])([^*_"”'’」』\n]{1,60}?)(?:\*\*|__|["”'’」』])`
const NAMED = [
  new RegExp(String.raw`\b(?:click|clicking|press|tap|hit)\s+(?:on\s+)?(?:the\s+)?${QUOTED}`, 'giu'),
  new RegExp(String.raw`(?:点击|点一下|按下|(?<=^|[再并请就先后以接你和或、，,\s])点)\s*${QUOTED}`, 'gu'),
  new RegExp(String.raw`${QUOTED}\s*(?:button|按钮|操作)`, 'giu'),
]

// The button names in a text that the app does not have, each once, as
// written.
export function unknownAppButtons(text) {
  const value = String(text ?? '').normalize('NFKC')
  const found = []
  for (const pattern of NAMED) {
    for (const match of value.matchAll(pattern)) {
      const label = match[1].trim()
      if (!label || /\d{3,}|PO-|PR-|SO-/i.test(label) || known(label) || found.includes(label)) continue
      found.push(label)
    }
  }
  return found
}
