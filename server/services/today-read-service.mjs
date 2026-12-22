import { buildHomeOverview, createBusinessReadContextService, todayWorkOf } from './business-read-context-service.mjs'
import { syncTodayDecisions } from './decision-item-service.mjs'
import { readTodayAttention } from './today-attention-service.mjs'
import { supplierEmailSettingOn } from './supplier-follow-up-email-service.mjs'
import { can } from '../auth/authorization-service.mjs'
import { DRAFTED_DECISION_KINDS, decisionPermissionOf } from '../domain/decision-items.mjs'
import { resolveProvisionedActor } from '../domain/pilot-identity.mjs'
import { reportReadAccess, scopeBusinessContext } from '../domain/report-read-access.mjs'
import { SUPPLIER_EMAIL_PERMISSION, supplierEmailDelivery } from '../domain/supplier-follow-up-email.mjs'
import { tenantCalendarDay } from '../domain/tenant-calendar-day.mjs'
import { readTenantTimezone } from '../domain/tenant-timezone.mjs'
import { databaseClient, readTodayWorkSources, todayHiddenWork } from '../domain/today-work-read-service.mjs'
import { APPROVAL_ROW_PERMISSIONS } from '../domain/today-work.mjs'
import { otherApproverCount } from '../domain/self-approval.mjs'

// Today for the signed-in reader, shared by GET /api/home/overview, the
// decision routes and the assistant's decision tools, so all three read the
// same rows and the same decision items.

// The reader's scoped business context, Today's sources and every row of
// Today's work, by the pages' own rules, on the workspace day
// (server/domain/today-work.mjs). The decision routes read the same rows, so
// a decision is only taken on a row its reader sees.
export async function readTodayForReader(ctx) {
  const service = createBusinessReadContextService({ repositories: ctx.repositories, dataMode: ctx.dataMode })
  // Scope every read to the signed-in tenant, as readBusinessContext already
  // does. Without it each repository applies its own fallback, and those
  // fallbacks disagree, so one response could mix two tenants.
  // Each collection and amount as the signed-in reader may see it.
  const access = await reportReadAccess(ctx)
  // The assistant's answer already read it, with the same access (L5-15).
  const raw = ctx.aiSkillBusinessContext || await service.read({ tenantId: ctx.identity?.tenantId, warehouseIds: access.warehouseIds })
  const context = scopeBusinessContext(raw, access)
  const timeZone = await readTenantTimezone(ctx)
  const now = ctx.homeOverviewNow instanceof Date ? ctx.homeOverviewNow : new Date()
  const today = tenantCalendarDay(now, timeZone)
  const read = await readTodayWorkSources(ctx, { access, rawContext: raw, now, today, timeZone })
  const hidden = todayHiddenWork(access, ctx.env || process.env)
  const work = todayWorkOf(context, read.sources, { now, timeZone, approver: await todayApprover(ctx) })
  return { access, raw, context, timeZone, now, today, read, hidden, work }
}

// Which approvals the reader may give, for Today's approval rows (design
// audit L11-12): the approve permissions they hold, and those no one else
// in the workspace holds, where approving their own request is allowed.
// null without a database or a provisioned reader, and then no row is
// filtered, as before.
export async function todayApprover(ctx) {
  try {
    const prisma = await databaseClient(ctx)
    if (!prisma?.user) return null
    const actor = await resolveProvisionedActor(prisma, ctx.identity)
    const permissionCodes = new Set([...new Set(Object.values(APPROVAL_ROW_PERMISSIONS))].filter((permission) => can({ actor, permission, tenantId: actor.tenantId })))
    const soleApprover = new Set()
    for (const permission of permissionCodes) {
      if (await otherApproverCount(prisma, { tenantId: actor.tenantId, actorId: actor.user.id, permissionCode: permission }) === 0) soleApprover.add(permission)
    }
    return { userId: actor.user.id, permissionCodes, soleApprover }
  } catch {
    return null
  }
}

// The procurement snapshot reads at most this many requests, orders and
// supplier invoices, newest first, and reports no truncation
// (db-procurement-read-repository.mjs, safeLimit): a list that fills it may
// be cut.
export const PROCUREMENT_SNAPSHOT_ROWS = 500
const SNAPSHOT_SUBJECTS = Object.freeze({ purchaseRequests: 'purchase_requests', purchaseOrders: 'purchase_orders', supplierInvoices: 'supplier_invoices' })

// The limitations that say some of Today's rows could not be read, so an
// item whose row is missing is not closed (closableAreas). Design audit
// 2026-11-15 (L11-04): the truncations the business context and the
// reorder list reported, and the snapshot lists that filled their limit,
// were not passed on, so an item whose row was only unread was closed and
// its decision lost. Sales orders cut where every order with open demand
// was read are history and do not count.
export function todayReadLimitations(reader) {
  const raw = reader.raw || {}
  return [...new Set([
    ...(reader.context.dataLimitations || []),
    ...(reader.read.limitations || []),
    ...(Array.isArray(raw.truncatedSubjects) ? raw.truncatedSubjects : []).filter((entry) => entry?.subject && !entry.openDemandComplete).map((entry) => `truncated:${entry.subject}`),
    ...(reader.read.sources?.reorder?.dataLimitations || []).filter((code) => String(code).startsWith('truncated:')),
    ...Object.entries(SNAPSHOT_SUBJECTS).filter(([key]) => Array.isArray(raw[key]) && raw[key].length >= PROCUREMENT_SNAPSHOT_ROWS).map(([, subject]) => `truncated:${subject}`),
    ...(reader.read.sources?.reorder?.scope?.kind === 'reader_warehouses' ? ['reorder_not_checked_for_warehouse_scope'] : []),
  ])]
}

// The reader's decision items, raised and closed from this read. A failure
// leaves Today as it was before decision items ({ available: false }).
export async function todayDecisions(ctx, reader) {
  try {
    const prisma = await databaseClient(ctx)
    const tenantId = String(ctx.identity?.tenantId || '').trim()
    if (!prisma?.decisionItem || !tenantId) return { available: false }
    let decideKinds = []
    let canSend = false
    try {
      const actor = await resolveProvisionedActor(prisma, ctx.identity)
      // The kinds this reader may decide, each by its own permission (L11-09).
      decideKinds = DRAFTED_DECISION_KINDS.filter((kind) => can({ actor, permission: decisionPermissionOf(kind), tenantId: actor.tenantId }))
      canSend = can({ actor, permission: SUPPLIER_EMAIL_PERMISSION, tenantId: actor.tenantId })
    } catch { decideKinds = [] }
    const canDecide = decideKinds.length > 0
    const decisions = await syncTodayDecisions({
      prisma, tenantId, rows: reader.work.all, today: reader.today, now: reader.now, timeZone: reader.timeZone,
      hidden: reader.hidden, limitations: todayReadLimitations(reader), context: reader.context, sources: reader.read.sources, canDecide,
    })
    decisions.canDecideKinds = decideKinds
    // Whether the follow-up cards may email the supplier
    // (server/services/supplier-follow-up-email-service.mjs), and whether an
    // email would only reach the local outbox.
    const delivery = supplierEmailDelivery(ctx.env || process.env)
    const enabled = await supplierEmailSettingOn(prisma, tenantId).catch(() => false)
    return { ...decisions, supplierEmail: { enabled, canSend: enabled && canSend && delivery !== 'none', outbox: delivery === 'outbox' } }
  } catch (error) {
    ctx.reportError?.(error)
    return { available: false }
  }
}

// GET /api/home/overview for the reader.
export async function readHomeOverview(ctx) {
  const reader = await readTodayForReader(ctx)
  const [decisions, attention] = await Promise.all([todayDecisions(ctx, reader), readTodayAttention(ctx, reader, todayReadLimitations(reader))])
  return { ...buildHomeOverview(reader.context, { now: reader.now, timeZone: reader.timeZone, ...reader.read, hidden: reader.hidden, work: reader.work, decisions }), attention }
}
