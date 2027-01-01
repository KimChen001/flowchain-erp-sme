import { randomUUID } from 'node:crypto'
import { can } from '../auth/authorization-service.mjs'
import { DOCUMENT_LANGUAGES } from '../../shared/business-documents.mjs'
import { ORDER_EMAIL_AUDIT_ACTION, ORDER_EMAILS_PER_WORKSPACE_PER_DAY, orderEmailDrafts, orderEmailStep, purchaseOrderEmail } from '../domain/purchase-order-email.mjs'
import { SUPPLIER_EMAIL_PERMISSION, parseFollowUpEmail, supplierEmailDelivery } from '../domain/supplier-follow-up-email.mjs'
import { tenantCalendarDay } from '../domain/tenant-calendar-day.mjs'
import { supplierEmailSender } from './supplier-email-delivery.mjs'
import { supplierEmailSettingOn } from './supplier-follow-up-email-service.mjs'

// Sends a purchase order to its supplier, on the click of the person who has
// the message, the address and the order in view, and marks it issued (or its
// newest version sent) with the order's own command:
//   - only when the workspace turned supplier email on, by someone who may
//     email suppliers, change orders and see prices;
//   - only an approved order, or a version the supplier was not sent;
//   - everything the command would refuse is checked before the email goes, so
//     an order is not emailed and then refused;
//   - the same version is sent once; a retry finishes what the first try began;
//   - replies go to the sender; the email is recorded on the order.
// A public-data workspace writes to the local outbox only.

const fail = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra })
const text = (value) => String(value ?? '').trim()
const DAY = 86_400_000
const REVISE = 'procurement.purchase_order.revise'

// Why this person cannot send this order from here now; null when they can.
async function refusal({ prisma, tenantId, actor, order, document, env }) {
  if (!can({ actor, permission: SUPPLIER_EMAIL_PERMISSION, tenantId }) || !can({ actor, permission: REVISE, tenantId })) return 'not_allowed'
  if (!(await supplierEmailSettingOn(prisma, tenantId))) return 'off'
  if (supplierEmailDelivery(env) === 'none') return 'no_provider'
  if (!orderEmailStep(order)) return 'nothing_to_send'
  if (!document.printable.ok) return document.printable.reason || 'status'
  return null
}

const REFUSALS = {
  not_allowed: [403, 'SUPPLIER_EMAIL_NOT_ALLOWED', 'Your role cannot send purchase orders to suppliers. Ask an administrator.'],
  off: [409, 'SUPPLIER_EMAIL_OFF', 'Supplier email is off in this workspace. An administrator can turn it on in Settings.'],
  no_provider: [503, 'SUPPLIER_EMAIL_NO_PROVIDER', 'No mail provider is set up for this server.'],
  nothing_to_send: [409, 'PURCHASE_ORDER_ALREADY_SENT', 'The supplier already has this version of the order.'],
  prices_hidden: [403, 'SUPPLIER_EMAIL_NOT_ALLOWED', 'Your role cannot see prices, so it cannot send the order.'],
  status: [409, 'PURCHASE_ORDER_WORKFLOW_CONFLICT', 'This order cannot be sent in its current status.'],
}

// What the order's page needs to offer sending, and what the dialog starts with.
export async function readPurchaseOrderEmail({ prisma, tenantId, actor, order, document, env = process.env }) {
  const reason = await refusal({ prisma, tenantId, actor, order, document, env })
  if (reason) return { canSend: false, reason }
  return {
    canSend: true,
    outbox: supplierEmailDelivery(env) === 'outbox',
    version: order.version,
    revisionNumber: orderEmailStep(order) === 'revision' ? Number(order.metadata.revisionNumber) : null,
    to: document.supplier.email,
    supplierName: document.supplier.name,
    lineCount: document.lines.length,
    total: document.totals[0] || null,
    language: document.documentLanguage,
    drafts: orderEmailDrafts(document, { sender: actor.user?.name }),
  }
}

// One send per order at a time: a second click while the first is on its way
// waits for nothing and sends nothing.
const sending = new Set()

// orders: the purchase order commands (procurement-db-command-service.mjs).
export async function sendPurchaseOrderEmail({ prisma, tenantId, actor, order, document, orders, context, input = {}, env = process.env, mailer = null, now = new Date(), locale = 'en-US', timezone = 'UTC' }) {
  const expectedVersion = Number(input.expectedVersion)
  const lock = `${tenantId}:${order.id}`
  if (sending.has(lock)) throw fail(409, 'SUPPLIER_EMAIL_IN_PROGRESS', 'This order is being sent. Wait a moment and reload.')
  sending.add(lock)
  try {
    const email = parseFollowUpEmail({ ...input, body: input.message })
    const since = await prisma.auditLog.findMany({ where: { tenantId, action: ORDER_EMAIL_AUDIT_ACTION, createdAt: { gte: new Date(now.getTime() - 2 * DAY) } }, select: { entityId: true, metadata: true, createdAt: true } })
    const before = since.find((row) => row.entityId === order.id && row.metadata?.version === expectedVersion)
    // The email went out and the order has moved on since: nothing is left to do.
    if (before && order.version !== expectedVersion) return { repeated: true, marked: true, to: before.metadata.to, outbox: before.metadata.provider === 'outbox', revisionNumber: before.metadata.revisionNumber || null }
    const reason = await refusal({ prisma, tenantId, actor, order, document, env })
    if (reason) throw fail(...REFUSALS[reason])
    if (!Number.isInteger(expectedVersion) || order.version !== expectedVersion) throw fail(409, 'SYNC_VERSION_CONFLICT', 'The purchase order changed since this page was opened.', { entityId: order.id, currentVersion: order.version })
    const step = orderEmailStep(order)
    const revisionNumber = step === 'revision' ? Number(order.metadata.revisionNumber) : null
    let record = before?.metadata || null
    if (!record) {
      const supplier = order.supplierId ? await prisma.supplier.findFirst({ where: { id: order.supplierId, tenantId }, select: { status: true } }) : null
      if (supplier && text(supplier.status || 'active').toLowerCase() !== 'active') throw fail(409, 'SUPPLIER_NOT_ACTIVE', "This purchase order's supplier is not active. Activate the supplier before sending the order.")
      const onRecord = text(document.supplier.email).toLowerCase()
      const recipientOnRecord = Boolean(onRecord) && onRecord === email.to
      if (!recipientOnRecord && input.recipientNotOnRecord !== true) throw fail(422, 'SUPPLIER_EMAIL_RECIPIENT_NOT_ON_RECORD', `${email.to} is not the supplier's email on record. Confirm it to send.`, { details: [{ field: 'to' }] })
      const today = tenantCalendarDay(now, timezone)
      if (since.filter((row) => tenantCalendarDay(row.createdAt, timezone) === today).length >= ORDER_EMAILS_PER_WORKSPACE_PER_DAY) throw fail(429, 'PURCHASE_ORDER_EMAIL_LIMIT', `This workspace has emailed ${ORDER_EMAILS_PER_WORKSPACE_PER_DAY} purchase orders today. Try again tomorrow.`)
      const language = DOCUMENT_LANGUAGES.includes(input.language) ? input.language : document.documentLanguage
      const content = purchaseOrderEmail({ document, message: email.body, language, locale, timezone })
      const replyTo = text(actor.user?.email) || undefined
      const result = await supplierEmailSender({ env, mailer })({ to: email.to, subject: email.subject, text: content.text, html: content.html, replyTo, tag: 'purchase-order' })
      record = { version: expectedVersion, to: email.to, recipientOnRecord, replyTo: replyTo || null, subject: email.subject, message: email.body, body: content.text, language, provider: result.provider, messageId: result.messageId, revisionNumber }
      await prisma.auditLog.create({ data: {
        id: randomUUID(), tenantId, source: 'purchase_order', module: 'procurement', action: ORDER_EMAIL_AUDIT_ACTION, entityType: 'PurchaseOrder', entityId: order.id, actorId: actor.user.id,
        summary: `${result.provider === 'outbox' ? 'save' : 'send'}_email purchase order ${order.id}.`,
        metadata: record,
      } })
    }
    const outbox = record.provider === 'outbox'
    const marked = await markSent({ orders, order, step, expectedVersion, context, outbox })
    return { repeated: Boolean(before), marked, to: record.to, outbox, revisionNumber }
  } finally {
    sending.delete(lock)
  }
}

// The order's own command records it. The email is out by now, so a command
// that still fails is reported, not thrown: the page says to mark it by hand.
async function markSent({ orders, order, step, expectedVersion, context, outbox }) {
  const command = step === 'issue' ? orders.issuePurchaseOrder : orders.markPurchaseOrderRevisionSent
  for (let attempt = 1; ; attempt += 1) {
    try {
      await command(order.id, { expectedVersion, idempotencyKey: `email.${step}:${order.id}:v${expectedVersion}` }, context, { transmissionStatus: outbox ? undefined : 'sent' })
      return true
    } catch (error) {
      // Lost a race with another transaction: safe to try again.
      if (error?.code === 'P2034' && attempt < 4) { await new Promise((resolve) => setTimeout(resolve, 50 * attempt)); continue }
      return false
    }
  }
}
