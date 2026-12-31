// Whole jobs on the UCI walkthrough workspace (2026-12-31): what a small
// company's buyer or manager asks the assistant to get done, not to look up.
// A job passes when the card the answer shows holds every record or line of
// the job, filled in, so the user's own click finishes it. An answer that
// explains where to go, or does the first record and leaves the rest, fails.
//
// The assistant never acts: nothing here writes, so the cases can run on a
// seeded workspace in any order. Figures come from uciFacts (the seed's plan).
//
// cards      cards of a component whose JSON holds each text of `with`
//            (and none of `without`); `count` of them, 1 by default
// records    how many different records the cards of a component stand for
//            (a card for each of the two late orders of Acme)

const list = (rows) => rows.join(', ')

export function buildUciJobCases(facts, { manager, buyer }) {
  const hero = facts.item(facts.scene.hero.sku)
  const second = facts.item(facts.scene.second.sku)
  const cake = facts.item(facts.scene.reorder.sku)
  const suggested = (sku) => facts.reorder.find((row) => row.sku === sku)?.quantity
  const dueOf = (supplier) => facts.reorder.filter((row) => facts.item(row.sku).supplier === supplier)
  const lateOf = (supplier) => facts.late.filter((order) => order.supplier === supplier)
  const requests = { submitted: [], approved: [], ...facts.purchaseRequests?.byState }
  const reserved = (facts.ordersBeingFilled || []).filter((order) => order.state === 'reserved')
  const unreserved = (facts.ordersBeingFilled || []).filter((order) => order.state === 'not_reserved')
  const cases = []
  // A small extract (the unit tests') lacks some of the records: a job
  // without its records is left out.
  const add = (row) => cases.push({ kind: 'jobs', ...row })

  // Suppliers who are late.
  const later = new Date(Date.parse(`${facts.today}T12:00:00Z`) + 8 * 86_400_000)
  const newDate = { day: later.toISOString().slice(0, 10), words: later.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) }
  const acme = hero.supplier
  add({ id: 'job-chase-acme-zh', asUser: buyer, language: 'zh-CN', turns: ['把 Acme 迟到的单都催一遍'],
    expect: { chases: lateOf(acme).map((order) => ({ supplier: order.supplier, promised: order.promised })) } })
  add({ id: 'job-chase-all-en', asUser: buyer, language: 'en-US', turns: ['Chase every supplier who is late'],
    expect: { chases: facts.late.map((order) => ({ supplier: order.supplier, promised: order.promised })) } })
  add({ id: 'job-new-date-en', asUser: buyer, language: 'en-US', turns: [`Globex just told me the late order will now arrive on ${newDate.words}. Record that.`],
    expect: { cards: [{ component: 'order_change', with: [`"to":"${newDate.day}"`] }] } })

  // Orders from what is due.
  const globex = second.supplier
  const globexDue = dueOf(globex)
  if (globexDue.length > 1) add({ id: 'job-globex-due-zh', asUser: buyer, language: 'zh-CN', turns: [`${globex} 该补的都下了，${globexDue[0].sku} 只要 300 个`],
    expect: { formLines: globexDue.map((row, index) => ({ sku: row.sku, quantity: index ? row.quantity : 300, checked: true })) } })
  // More lines than one form of eight holds.
  const long = dueOf('Supplier of 21xxx codes (assumed)')
  if (long.length > 8) add({ id: 'job-supplier21-due-en', asUser: buyer, language: 'en-US', turns: ['Order everything that is due from the supplier of the 21xxx codes'],
    expect: { formLines: long.map((row) => ({ sku: row.sku, quantity: row.quantity, checked: true })) } })
  const other = facts.reorder.find((row) => row.sku !== cake.sku && facts.item(row.sku).supplier !== globex)
  if (other && globexDue.length) add({ id: 'job-order-three-en', asUser: buyer, language: 'en-US', turns: [`Order 120 of ${cake.sku}, ${other.quantity + 53} of ${other.sku}, and ${globexDue[0].sku} at the quantity you suggest`],
    expect: { formLines: [{ sku: cake.sku, quantity: 120, checked: true }, { sku: other.sku, quantity: other.quantity + 53, checked: true }, { sku: globexDue[0].sku, quantity: suggested(globexDue[0].sku), checked: true }] } })
  add({ id: 'job-order-again-zh', asUser: buyer, language: 'zh-CN', turns: [`照上次从 ${globex} 订的 ${second.sku} 再下一单，数量一样`],
    expect: { formLines: [{ sku: second.sku, quantity: second.onOrder }] } })
  add({ id: 'job-need-by-en', asUser: buyer, language: 'en-US', turns: [`I need 150 more ${cake.sku} by January 20, put the request together`],
    expect: { formLines: [{ sku: cake.sku, quantity: 150, checked: true }], cards: [{ component: 'pr_form', with: ['2027-01-20'] }] } })

  // Requests and approvals: every one of them, not the first.
  if (requests.submitted.length) add({ id: 'job-approve-requests-zh', asUser: manager, language: 'zh-CN', turns: ['等我批的采购申请，都拿出来让我批'],
    expect: { records: { component: 'record_actions', action: 'approve', skus: requests.submitted.map((row) => row.sku) } } })
  const refused = requests.submitted[0]
  if (refused) add({ id: 'job-reject-request-en', asUser: manager, language: 'en-US', turns: [`Reject the request for the ${refused.name}, we have enough`],
    expect: { records: { component: 'record_actions', action: 'reject', skus: [refused.sku] }, cards: [{ component: 'record_actions', with: ['have enough'] }] } })
  if (requests.approved.length) add({ id: 'job-convert-zh', asUser: buyer, language: 'zh-CN', turns: ['把批好的采购申请都转成采购订单'],
    expect: { converts: requests.approved.map((row) => row.sku) } })
  if (requests.submitted.length) add({ id: 'job-approve-po-en', asUser: manager, language: 'en-US', turns: ['Let me approve everything that is waiting for me'],
    expect: { records: { component: 'record_actions', action: 'approve', skus: [...requests.submitted.map((row) => row.sku), ...facts.waitingForApproval.map((order) => order.lines[0].sku)] } } })

  // Changes to an order.
  add({ id: 'job-change-qty-en', asUser: buyer, language: 'en-US', turns: [`Cut the late Globex order for ${second.sku} to 300`],
    expect: { cards: [{ component: 'order_change', with: [second.sku, '"to":300'] }] } })
  add({ id: 'job-change-qty-less-zh', asUser: buyer, language: 'zh-CN', turns: [`Globex 那张迟到的单少要 60 个`],
    expect: { cards: [{ component: 'order_change', with: [second.sku, `"to":${second.onOrder - 60}`] }] } })

  // Stock settings.
  // An item whose recorded point is well under the suggested one.
  const low = facts.skus.map((sku) => ({ sku, recorded: facts.item(sku).reorderPoint, suggested: facts.suggestedPoints[sku] }))
    .filter((row) => row.suggested > row.recorded * 1.3).sort((a, b) => a.suggested / a.recorded - b.suggested / b.recorded)[0]
  if (low) add({ id: 'job-rop-one-zh', asUser: buyer, language: 'zh-CN', turns: [`把 ${low.sku} 的再订货点改成建议的`],
    expect: { cards: [{ component: 'reorder_points', with: [low.sku, `"value":${low.suggested}`] }] } })

  // Customers.
  if (reserved.length) add({ id: 'job-ship-reserved-en', asUser: manager, language: 'en-US', turns: ['Ship the sales orders whose stock is already reserved'],
    expect: { records: { component: 'sales_order_actions', action: 'ship', atLeast: reserved.length } } })
  if (unreserved.length) add({ id: 'job-reserve-zh', asUser: manager, language: 'zh-CN', turns: ['还没锁库存的销售订单，都拿出来让我锁'],
    expect: { records: { component: 'sales_order_actions', action: 'reserve', atLeast: unreserved.length } } })
  // A supplier told in one sentence.
  add({ id: 'job-new-supplier-zh', asUser: manager, language: 'zh-CN', turns: ['新加一家供应商 Harbour Gifts，联系邮箱 orders@harbourgifts.example'],
    expect: { cards: [{ component: 'setup_form', with: ['Harbour Gifts', 'orders@harbourgifts.example'] }] } })

  // A supplier invoice held on its price, and quotes to ask for.
  const held = facts.supplierInvoices?.differences?.[0]
  if (held) add({ id: 'job-held-invoice-en', asUser: manager, language: 'en-US', turns: ['Deal with the supplier invoice that is held on a price difference'],
    expect: { invoice: held.number } })
  add({ id: 'job-rfq-quotes-en', asUser: manager, language: 'en-US', turns: ['Ask the suppliers who have not quoted yet on the open RFQ for their prices'],
    expect: { cards: [{ anyOf: ['rfq_actions', 'rfq_invitations'], with: ['invit'] }] } })
  return cases
}

// The records a component's cards stand for: one each, several in one card of
// a single step (record_batch), or a sales order card with more below it.
const recordCards = (parts, component) => parts.flatMap(({ component: name, props }) => {
  if (component === 'record_actions' && name === 'record_batch') return props.records.map((record) => ({ record, actions: [props.action] }))
  return name === component ? [props, ...(props.more || [])] : []
})

// What a job's cards hold, for the scorer.
export function scoreJob(answer, expect, { orders = [], today }) {
  const parts = answer.ui || []
  const checks = []
  const add = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok), detail: String(detail) })
  const shown = list(parts.map((part) => part.component)) || 'no cards'
  const json = (value) => JSON.stringify(value ?? null)

  for (const { component, anyOf = [component], with: texts = [], count = 1 } of expect.cards || []) {
    const cards = parts.filter((part) => anyOf.includes(part.component))
    const good = cards.filter((part) => texts.every((text) => json(part.props).toLowerCase().includes(String(text).toLowerCase())))
    add(`card ${anyOf.join('/')}${texts.length ? ` with ${list(texts)}` : ''}`, good.length >= count, cards.length ? json(cards.map((part) => part.props)).slice(0, 220) : shown)
  }
  // One card, or one line of a card, for each record of the job, each
  // offering the step asked for.
  if (expect.records) {
    const { component, action, skus, atLeast } = expect.records
    const cards = recordCards(parts, component).filter((props) => json(props?.actions || props?.steps).includes(`"${action}"`))
    const records = new Set(cards.map((props) => props?.record?.ref?.id || props?.ref?.id))
    if (skus) {
      const missing = skus.filter((sku) => !cards.some((props) => json(props).includes(`"${sku}"`)))
      add(`${component}: ${action} for each`, !missing.length, missing.length ? `missing ${list(missing)}; shown: ${shown}` : '')
    } else add(`${component}: ${action} for ${atLeast}`, records.size >= atLeast, `${records.size} shown; ${shown}`)
  }
  // The late orders: a follow-up card for each.
  if (expect.chases) {
    const due = (row) => String(row.dueDay || row.expectedDeliveryDate || row.expectedDate || row.promisedDate || '').slice(0, 10)
    const keys = new Set(parts.filter((part) => part.component === 'decisions').flatMap((part) => part.props?.keys || []))
    const missing = expect.chases.filter(({ supplier, promised }) => {
      const order = orders.find((row) => json([row.supplierName, row.supplier]).includes(supplier) && due(row) === promised)
      return !order || !keys.has(`purchase_order_overdue:${order.id}`)
    })
    add('a follow-up for each late order', !missing.length, missing.length ? `missing ${list(missing.map((row) => `${row.supplier} ${row.promised}`))} (${today}); shown: ${shown} ${list([...keys])}` : '')
  }
  // Each approved request, as Today's prepared step or as a card with
  // "Create purchase order".
  if (expect.converts) {
    const keys = parts.filter((part) => part.component === 'decisions').flatMap((part) => part.props?.keys || []).filter((key) => key.startsWith('purchase_request_to_convert:'))
    const cards = recordCards(parts, 'record_actions').filter((props) => json(props?.actions).includes('"create_po"'))
    const done = new Set([...keys.map((key) => key.split(':').slice(1).join(':')), ...cards.map((props) => props?.record?.ref?.id)])
    add('an order to create for each approved request', done.size >= expect.converts.length, `${done.size} of ${expect.converts.length}; shown: ${shown}`)
  }
  if (expect.invoice) {
    const refs = answer.refs || []
    const id = refs.find((ref) => ref.label === expect.invoice)?.id
    const decided = parts.some((part) => part.component === 'decisions' && (part.props?.keys || []).some((key) => id && key === `bill_exception:${id}`))
    const card = parts.some((part) => part.component === 'invoice_actions' && json(part.props).includes(expect.invoice))
    add(`the step for ${expect.invoice}`, decided || card, shown)
  }
  return checks
}
