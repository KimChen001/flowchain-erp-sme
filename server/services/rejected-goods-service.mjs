import { randomUUID } from 'node:crypto'
import { can } from '../auth/authorization-service.mjs'
import { DOCUMENT_LANGUAGES } from '../../shared/business-documents.mjs'
import { procurementDocumentNumber } from '../../shared/document-numbering.mjs'
import { REJECTED_TAKEN_OFF_ACTION, REPLACEMENT_ASKED_ACTION, isWaitedFor, orderHasMore, takeOffOrderChange } from '../domain/rejected-goods.mjs'
import { REPLACEMENT_EMAILS_PER_WORKSPACE_PER_DAY, replacementDrafts, replacementEmail, replacementListText } from '../domain/rejected-goods-email.mjs'
import { SUPPLIER_EMAIL_PERMISSION, parseFollowUpEmail, supplierEmailDelivery } from '../domain/supplier-follow-up-email.mjs'
import { tenantCalendarDay } from '../domain/tenant-calendar-day.mjs'
import { supplierEmailSender } from './supplier-email-delivery.mjs'
import { supplierEmailSettingOn } from './supplier-follow-up-email-service.mjs'

// What to do about goods a receipt turned away, asked on the receipt itself:
//   - ask the supplier to replace them: an email sent on a person's click, by
//     the rules of every supplier email. The order is not touched; it goes on
//     waiting for them. At most once a receipt a day, so a retry sends nothing
//     twice;
//   - take them off the order: an ordinary change to the order, with its own
//     permission, version and history, recorded on the receipt too, in the
//     same transaction.

const fail = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra })
const text = (value) => String(value ?? '').trim()
const DAY = 86_400_000
const REVISE = 'procurement.purchase_order.revise'
const WRITES_ABOUT_RECEIPTS = ['receiving.prepare', REVISE, SUPPLIER_EMAIL_PERMISSION]

// What the letter says, from the receipt and the order's own document.
function letterFacts({ goods, order, document, timezone }) {
  const grn = goods.receivingDocument
  const received = grn.arrivedAt || grn.postedAt
  const partNumbers = new Map(document.lines.filter((line) => line.supplierSku).map((line) => [line.sku, line.supplierSku]))
  return {
    orderNumber: document.number,
    receiptNumber: grn.documentNumber || grn.id,
    receivedDay: received ? tenantCalendarDay(received, timezone) : null,
    contactName: document.supplier?.contactName,
    companyName: document.buyer?.companyName,
    sender: goods.actor.user?.name,
    lines: goods.lines.filter(isWaitedFor).map((line) => ({ ...line, supplierSku: partNumbers.get(line.sku) || null })),
  }
}

// Why this person cannot email the supplier from here; null when they can.
async function emailRefusal({ prisma, tenantId, actor, env }) {
  if (!can({ actor, permission: SUPPLIER_EMAIL_PERMISSION, tenantId })) return 'not_allowed'
  if (!(await supplierEmailSettingOn(prisma, tenantId))) return 'off'
  return supplierEmailDelivery(env) === 'none' ? 'no_provider' : null
}
const REFUSALS = {
  not_allowed: [403, 'SUPPLIER_EMAIL_NOT_ALLOWED', 'Your role cannot email suppliers. Ask an administrator.'],
  off: [409, 'SUPPLIER_EMAIL_OFF', 'Supplier email is off in this workspace. An administrator can turn it on in Settings.'],
  no_provider: [503, 'SUPPLIER_EMAIL_NO_PROVIDER', 'No mail provider is set up for this server.'],
}
const NOT_WAITING = [409, 'REJECTED_GOODS_NOT_WAITED_FOR', 'The order no longer waits for these goods.']

const lastAsked = (goods) => goods.audits.filter((row) => row.action === REPLACEMENT_ASKED_ACTION).at(-1) || null

// The receipt's question, with what each answer starts from.
export async function readRejectedGoods({ prisma, tenantId, goods, order = null, document = null, env = process.env, now = new Date(), locale = 'en-US', timezone = 'UTC' }) {
  const { actor } = goods
  const waiting = goods.lines.some(isWaitedFor)
  const asked = lastAsked(goods)
  const askedToday = Boolean(asked) && tenantCalendarDay(asked.createdAt, timezone) === tenantCalendarDay(now, timezone)
  const answer = {
    orderId: goods.purchaseOrder.id,
    orderNumber: procurementDocumentNumber(goods.purchaseOrder),
    orderVersion: goods.purchaseOrder.version,
    orderHasMore: orderHasMore(goods.purchaseOrder, goods.lines),
    lines: goods.lines,
    asked: asked ? { at: new Date(asked.createdAt).toISOString(), to: asked.metadata?.to || null, by: asked.actor?.name || null, outbox: asked.metadata?.provider === 'outbox' } : null,
    canTakeOff: waiting && Boolean(order) && can({ actor, permission: REVISE, tenantId }),
    letter: null,
  }
  if (!waiting || !document || askedToday || !WRITES_ABOUT_RECEIPTS.some((permission) => can({ actor, permission, tenantId }))) return answer
  const facts = letterFacts({ goods, order, document, timezone })
  const refusal = await emailRefusal({ prisma, tenantId, actor, env })
  return {
    ...answer,
    // Someone who cannot send it from here copies it into their own mail.
    letter: {
      sends: !refusal,
      outbox: !refusal && supplierEmailDelivery(env) === 'outbox',
      to: document.supplier?.email || null,
      supplierName: document.supplier?.name || null,
      language: document.documentLanguage,
      drafts: replacementDrafts(facts, { locale }),
      listed: Object.fromEntries(['en-US', 'zh-CN'].map((language) => [language, replacementListText(facts, { language, locale })])),
    },
  }
}

// One send per receipt at a time: a second click sends nothing.
const sending = new Set()

export async function askForReplacement({ prisma, tenantId, goods, order, document, input = {}, env = process.env, mailer = null, now = new Date(), locale = 'en-US', timezone = 'UTC' }) {
  const { actor, receivingDocument: grn } = goods
  const lock = `${tenantId}:${grn.id}`
  if (sending.has(lock)) throw fail(409, 'SUPPLIER_EMAIL_IN_PROGRESS', 'This email is being sent. Wait a moment and reload.')
  sending.add(lock)
  try {
    const email = parseFollowUpEmail({ ...input, body: input.message })
    const today = tenantCalendarDay(now, timezone)
    const sent = (await prisma.auditLog.findMany({ where: { tenantId, action: REPLACEMENT_ASKED_ACTION, createdAt: { gte: new Date(now.getTime() - 2 * DAY) } }, select: { entityId: true, metadata: true, createdAt: true } }))
      .filter((row) => tenantCalendarDay(row.createdAt, timezone) === today)
    const before = sent.find((row) => row.entityId === grn.id)
    if (before) return { repeated: true, to: before.metadata.to, outbox: before.metadata.provider === 'outbox' }
    const facts = letterFacts({ goods, order, document, timezone })
    if (!facts.lines.length) throw fail(...NOT_WAITING)
    const refusal = await emailRefusal({ prisma, tenantId, actor, env })
    if (refusal) throw fail(...REFUSALS[refusal])
    const supplier = order.supplierId ? await prisma.supplier.findFirst({ where: { id: order.supplierId, tenantId }, select: { status: true } }) : null
    if (supplier && text(supplier.status || 'active').toLowerCase() !== 'active') throw fail(409, 'SUPPLIER_NOT_ACTIVE', 'The supplier is not active. Activate the supplier before emailing it.')
    const onRecord = text(document.supplier?.email).toLowerCase()
    const recipientOnRecord = Boolean(onRecord) && onRecord === email.to
    if (!recipientOnRecord && input.recipientNotOnRecord !== true) throw fail(422, 'SUPPLIER_EMAIL_RECIPIENT_NOT_ON_RECORD', `${email.to} is not the supplier's email on record. Confirm it to send.`, { details: [{ field: 'to' }] })
    if (sent.length >= REPLACEMENT_EMAILS_PER_WORKSPACE_PER_DAY) throw fail(429, 'REPLACEMENT_EMAIL_LIMIT', `This workspace has sent ${REPLACEMENT_EMAILS_PER_WORKSPACE_PER_DAY} of these emails today. Try again tomorrow.`)
    const language = DOCUMENT_LANGUAGES.includes(input.language) ? input.language : document.documentLanguage
    const content = replacementEmail({ facts, message: email.body, language, locale })
    const replyTo = text(actor.user?.email) || undefined
    const { provider, messageId } = await supplierEmailSender({ env, mailer })({ to: email.to, subject: email.subject, text: content.text, html: content.html, replyTo, tag: 'rejected-goods' })
    await prisma.auditLog.create({ data: {
      id: randomUUID(), tenantId, source: 'receiving', module: 'procurement', action: REPLACEMENT_ASKED_ACTION, entityType: 'ReceivingDocument', entityId: grn.id, actorId: actor.user.id,
      summary: `Receiving ${facts.receiptNumber} ${provider === 'outbox' ? 'replacement request saved to the local outbox' : 'replacement asked from the supplier'}.`,
      metadata: {
        to: email.to, recipientOnRecord, replyTo: replyTo || null, subject: email.subject, body: content.text, language, provider, messageId, purchaseOrderId: order.id,
        lines: facts.lines.map((line) => ({ receivingLineId: line.receivingLineId, sku: line.sku, quantity: line.waitingQuantity })),
      },
    } })
    return { repeated: false, to: email.to, outbox: provider === 'outbox' }
  } finally {
    sending.delete(lock)
  }
}

// orders: the purchase order commands. The reason is the order's: it stands in
// its history, in the language of the person who took the goods off.
export async function takeRejectedGoodsOffOrder({ goods, orders, context, input = {} }) {
  const key = text(input.idempotencyKey)
  if (!key) throw fail(422, 'IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey is required.')
  const { receivingDocument: grn, purchaseOrder } = goods
  const done = goods.audits.find((row) => row.action === REJECTED_TAKEN_OFF_ACTION && row.metadata?.idempotencyKey === key)
  if (done) return { repeated: true, revisionNumber: done.metadata.revisionNumber, orderStatus: purchaseOrder.status }
  const wanted = new Set(Array.isArray(input.receivingLineIds) ? input.receivingLineIds.map(text) : [])
  const lines = goods.lines.filter((line) => wanted.has(line.receivingLineId) && isWaitedFor(line))
  if (!wanted.size || lines.length !== wanted.size) throw fail(...NOT_WAITING)
  const reason = text(input.reason).slice(0, 500)
  const result = await orders.revisePurchaseOrder(
    purchaseOrder.id,
    { expectedVersion: input.expectedOrderVersion, idempotencyKey: `rejected:${grn.id}:${key}`, reason, lines: takeOffOrderChange(purchaseOrder, lines) },
    context,
    {
      within: (tx, { actor, revisionId, revisionNumber }) => tx.auditLog.create({ data: {
        id: randomUUID(), tenantId: actor.tenantId, source: 'receiving', module: 'procurement', action: REJECTED_TAKEN_OFF_ACTION, entityType: 'ReceivingDocument', entityId: grn.id, actorId: actor.user.id,
        summary: `Receiving ${grn.documentNumber || grn.id} rejected goods taken off the order.`,
        metadata: {
          idempotencyKey: key, purchaseOrderId: purchaseOrder.id, revisionId, revisionNumber,
          lines: lines.map((line) => ({ receivingLineId: line.receivingLineId, purchaseOrderLineId: line.purchaseOrderLineId, sku: line.sku, quantity: line.waitingQuantity })),
        },
      } }),
    },
  )
  return { repeated: false, revisionNumber: result.revisionNumber, orderStatus: result.status }
}
