import { randomUUID } from 'node:crypto'
import { can } from '../auth/authorization-service.mjs'
import {
  AUTOMATION_LEFT_OUT_LISTED,
  AUTOMATION_LIMITS,
  AUTOMATION_PAUSE_REASONS,
  AUTOMATION_RULES_PER_WORKSPACE,
  AUTOMATION_RULE_STATES,
  AUTOMATION_RUN_STATES,
  AUTOMATION_SENTENCE_MAX,
  AUTOMATION_WHOLE_READS,
  AutomationError,
  REORDER_DRAFTS_PERMISSIONS,
  allDraftsCancelled,
  automationFingerprint,
  parseAutomationSpec,
  planAutomationRequests,
  stillSetAside,
} from '../domain/automation-rules.mjs'
import { AUTOMATION_RUN_TRIES, nextPeriod } from '../domain/automation-schedule.mjs'
import { resolveProvisionedActor } from '../domain/pilot-identity.mjs'
import { canonicalPurchaseRequestLines, tenantScopedProcurementMasterData } from '../domain/procurement-workflow.mjs'
import { allocationTruncatedSubjects, createReorderListReadService } from '../domain/reorder-list-read-service.mjs'
import { reportReadAccessFor } from '../domain/report-read-access.mjs'
import { buildRuntimeInventoryAllocation } from '../domain/runtime-inventory-allocation-read-model.mjs'
import { tenantCalendarDay } from '../domain/tenant-calendar-day.mjs'
import { readClientTimezone } from '../domain/tenant-timezone.mjs'
import { addCalendarDays, planPurchaseRequestPrefill } from '../../shared/purchase-request-prefill.mjs'
import { createBusinessReadContextService } from './business-read-context-service.mjs'

// Standing instructions: saving them, trying them and running them
// (docs/ai-onboarding-and-automation-design.md §4; the rules are in
// server/domain/automation-rules.mjs).
//
//   preview    what the instruction would make from today's records. Saves
//              nothing. Its fingerprint is what create, edit and switching on
//              ask for, so no rule starts without a dry run of exactly it.
//   run        one run of a rule that is on, for one period. Runs of a
//              workspace go one at a time, under a PostgreSQL advisory lock
//              (A5), so two rules never draft the same item twice and a run
//              whose process died is free to be tried again.
//
// A run reads and writes as the rule's owner, with the permissions the owner
// has at that moment; it writes only through the purchase request command, and
// only drafts. What starts the due ones is automation-timer.mjs.

const RUN_TIMEOUT_MS = 120_000
const READ_AT_ONCE = 5
// Drafts of every rule read for the list, and how many of one rule it names.
const WAITING_READ = 500
const WAITING_NAMED = 10
const ADMIN_PERMISSION = 'settings.workspace.manage'

const array = (value) => (Array.isArray(value) ? value : [])
const text = (value) => String(value ?? '').trim()
const fail = (status, code, message, details) => { throw new AutomationError(status, code, message, details) }

async function inChunks(list, work) {
  const results = []
  for (let index = 0; index < list.length; index += READ_AT_ONCE) results.push(...await Promise.all(list.slice(index, index + READ_AT_ONCE).map(work)))
  return results
}

// One read per id, shared by the prefill and the line check of a plan.
function oncePerId(read) {
  const cache = new Map()
  return (id) => {
    if (!cache.has(id)) cache.set(id, Promise.resolve(read(id)))
    return cache.get(id)
  }
}

export function createAutomationService({ prisma, repositories, now = () => new Date(), idFactory = randomUUID } = {}) {
  const actorOf = (context) => resolveProvisionedActor(prisma, context?.identity || context)
  const holds = (actor, permission) => can({ actor, permission, tenantId: actor.tenantId })
  const missingPermissions = (actor) => REORDER_DRAFTS_PERMISSIONS.filter((permission) => !holds(actor, permission))
  const assertMayInstruct = (actor) => {
    const missing = missingPermissions(actor)
    if (missing.length) fail(403, 'AUTOMATION_NOT_ALLOWED', 'This instruction drafts purchase requests from stock and prices, and your role cannot do all three. Ask an administrator.', { permissions: missing })
  }
  const audit = (client, { tenantId, actorId, action, entityType, entityId, summary, metadata }) => client.auditLog.create({
    data: { id: idFactory(), tenantId, actorId, source: 'automation_service', module: 'automation', action, entityType, entityId, summary, metadata },
  })
  const specOf = (rule) => ({ template: rule.template, parameters: rule.parameters, trigger: rule.trigger, limits: rule.limits })

  // The reorder list as this actor sees it, on the workspace day.
  async function reorderListFor(actor) {
    const tenantId = actor.tenantId
    const access = reportReadAccessFor(actor)
    const timeZone = await readClientTimezone(prisma, tenantId)
    const today = tenantCalendarDay(now(), timeZone)
    const context = await createBusinessReadContextService({ repositories }).read({ tenantId, warehouseIds: access.warehouseIds })
    return createReorderListReadService({ prisma }).read({
      tenantId,
      warehouseIds: access.warehouseIds,
      today,
      timeZone,
      allocationRows: buildRuntimeInventoryAllocation(context).availability,
      truncatedSubjects: allocationTruncatedSubjects(context),
    })
  }

  // What one run would make now: { today, currency, requests, leftOut,
  // counts, limitsHit, limitations }. Every item the reorder list says to
  // order now is either on a request or in leftOut with its reason:
  //   set_aside            its owner or a colleague set it aside on Today
  //   no_supplier          no approved, active supplier is preferred for it
  //   purchase_unit        it is bought in another unit than it is stocked in
  //   no_price             the supplier's price is not recorded
  //   other_currency       that price is not in the workspace currency
  //   no_lead_time         no lead time, so no need-by date
  //   refused              the purchase request command does not take the line
  //   limit_drafts, limit_amount   beyond the run's limits
  // Nothing is guessed to fill a gap.
  async function planReorderDrafts(actor, limits, made = []) {
    const tenantId = actor.tenantId
    const list = await reorderListFor(actor)
    if (list.scope.kind !== 'all_warehouses') return { warehouseScope: true }
    const cut = list.truncatedSubjects.map((entry) => entry.subject)
    const unread = cut.filter((subject) => AUTOMATION_WHOLE_READS.includes(subject))
    if (unread.length) fail(409, 'AUTOMATION_RECORDS_NOT_READ', 'The workspace has more records than one read holds, so the quantities could be wrong. Nothing was drafted.', { subjects: unread })
    const { today } = list
    const [tenant, decided] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: tenantId }, select: { currency: true } }),
      prisma.decisionItem.findMany({ where: { tenantId, kind: 'reorder_now', state: 'decided', activeKey: { not: null } } }),
    ])
    const currency = text(tenant?.currency).toUpperCase()
    const decisions = new Map(decided.map((item) => [text(item.recordId), item]))
    const master = tenantScopedProcurementMasterData(repositories.masterData, tenantId)
    const reads = { getSupplier: oncePerId(master.getSupplier), getItem: oncePerId(master.getItem), approvedSuppliersForItem: oncePerId(master.approvedSuppliersForItem) }

    const due = list.rows.filter((row) => row.orderNow)
    const judged = await inChunks(due, async (row) => {
      const base = { itemId: row.itemId, sku: row.sku, itemName: row.itemName, supplierId: row.supplier?.id || null, supplierName: row.supplier?.name || null }
      const out = (reason, code) => ({ leftOut: { ...base, reason, ...(code ? { code } : {}) } })
      if (stillSetAside(decisions.get(row.itemId), row, today)) return out('set_aside')
      if (!row.supplier) return out('no_supplier')
      if (row.purchaseRequest.quantity === null) return out('purchase_unit')
      const [item, sources] = await Promise.all([reads.getItem(row.itemId), reads.approvedSuppliersForItem(row.itemId)])
      const plan = planPurchaseRequestPrefill({
        query: { origin: 'reorder_list', quantity: row.purchaseRequest.quantity, suppliers: row.supplier.id, due: row.leadTimeDays === null ? '' : addCalendarDays(today, row.leadTimeDays) },
        item: { itemId: row.itemId, defaultWarehouseId: item?.defaultWarehouseId },
        suppliers: sources,
        today,
      }).values
      if (plan.supplierId !== row.supplier.id) return out('no_supplier')
      if (!(Number(plan.estimatedUnitPrice) > 0)) return out('no_price')
      if (plan.currency && plan.currency.toUpperCase() !== currency) return out('other_currency')
      if (!plan.needByDate) return out('no_lead_time')
      const line = { ...base, unit: row.unit, quantity: Number(plan.quantity), unitPrice: Number(plan.estimatedUnitPrice), warehouseId: plan.targetWarehouseId || null, needByDate: plan.needByDate }
      try {
        await canonicalPurchaseRequestLines([requestLine(line, currency)], reads)
      } catch (error) {
        if (!(error?.status >= 400 && error.status < 500)) throw error
        return out('refused', error.code)
      }
      return { line }
    })
    const planned = planAutomationRequests(judged.filter((entry) => entry.line).map((entry) => entry.line), { limits, made })
    const leftOut = [...judged.filter((entry) => entry.leftOut).map((entry) => entry.leftOut), ...planned.leftOut]
    return {
      today,
      currency,
      requests: planned.requests,
      leftOut,
      limitsHit: planned.limitsHit,
      limitations: cut.map((subject) => `truncated:${subject}`),
      // notChecked: items the reorder list could not judge (no stock unit, or
      // stock that could not be added up).
      counts: { due: due.length, drafted: planned.requests.reduce((sum, request) => sum + request.lines.length, 0), requests: planned.requests.length, leftOut: leftOut.length, notChecked: list.summary.notJudged },
    }
  }

  const requestLine = (line, currency) => ({
    lineType: 'catalog_item', itemId: line.itemId, sku: line.sku, quantity: line.quantity, unitSnapshot: line.unit,
    estimatedUnitPrice: line.unitPrice, currency, supplierId: line.supplierId, targetWarehouseId: line.warehouseId, needByDate: line.needByDate,
  })

  async function dryRun(actor, spec) {
    assertMayInstruct(actor)
    const plan = await planReorderDrafts(actor, spec.limits)
    if (plan.warehouseScope) fail(409, 'AUTOMATION_NEEDS_EVERY_WAREHOUSE', 'A reorder point covers every warehouse, and you see only some of them. Ask someone who sees them all to set this up.')
    return { ...plan, leftOut: plan.leftOut.slice(0, AUTOMATION_LEFT_OUT_LISTED) }
  }

  // The dry run the sender saw must be of this instruction, by this person.
  function assertPreviewed(spec, actor, fingerprint) {
    if (text(fingerprint) !== automationFingerprint(spec, { tenantId: actor.tenantId, ownerId: actor.user.id })) {
      fail(409, 'AUTOMATION_PREVIEW_REQUIRED', 'Look at what this instruction would do first, then switch it on.')
    }
  }

  // Rules are counted and switched on one at a time per workspace, so two
  // people cannot both take the last place.
  async function takePlace(tx, tenantId, exceptId = null) {
    await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext(${`automation-rules:${tenantId}`}))) AS lock`
    const active = await tx.automationRule.count({ where: { tenantId, state: { not: AUTOMATION_RULE_STATES.off }, ...(exceptId ? { id: { not: exceptId } } : {}) } })
    if (active >= AUTOMATION_RULES_PER_WORKSPACE) fail(409, 'AUTOMATION_RULE_LIMIT', `A workspace keeps at most ${AUTOMATION_RULES_PER_WORKSPACE} standing instructions. Switch one off first.`)
  }

  const runView = (run, { prices = true } = {}) => run && ({
    id: run.id,
    ruleId: run.ruleId,
    ruleVersion: run.ruleVersion,
    periodKey: run.periodKey,
    state: run.state,
    counts: run.counts,
    documents: array(run.documents).map((entry) => ({ ...entry, amount: prices ? entry.amount : null })),
    leftOut: run.leftOut,
    limitsHit: run.limitsHit,
    limitations: run.limitations,
    errorCode: run.errorCode,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() || null,
  })
  const ruleView = (rule, { actor, lastRun = null, ownerName = null, waiting = [], nextRunOn = null } = {}) => ({
    id: rule.id,
    ...specOf(rule),
    state: rule.state,
    pauseReason: rule.pauseReason,
    version: rule.version,
    sourceText: rule.sourceText,
    owner: { id: rule.ownerId, name: ownerName },
    mine: rule.ownerId === actor.user.id,
    switchedOnAt: rule.switchedOnAt.toISOString(),
    createdAt: rule.createdAt.toISOString(),
    lastRun: runView(lastRun, { prices: holds(actor, 'procurement.prices.read') }),
    // Its drafts nobody has submitted or cancelled yet, from any run.
    waitingDrafts: { count: waiting.length, documents: waiting.slice(0, WAITING_NAMED) },
    nextRunOn,
  })

  // A rule its reader may see: their own, or any for an administrator. Others
  // are "not found", so nobody learns what a colleague set up.
  async function readRule(actor, id) {
    const rule = await prisma.automationRule.findFirst({ where: { id: text(id), tenantId: actor.tenantId, ...(holds(actor, ADMIN_PERMISSION) ? {} : { ownerId: actor.user.id }) }, include: { owner: { select: { name: true } } } })
    if (!rule) fail(404, 'AUTOMATION_RULE_NOT_FOUND', 'Standing instruction not found.')
    return rule
  }
  // It runs with its owner's permissions, so only the owner says what it does.
  const assertOwner = (rule, actor) => { if (rule.ownerId !== actor.user.id) fail(403, 'AUTOMATION_OWNER_ONLY', 'Only the person who set this up can do this. You can switch it off.') }
  // One rule as the list shows it.
  async function viewOf(rule, actor) {
    const [lastRun, standing] = await Promise.all([
      prisma.automationRun.findFirst({ where: { ruleId: rule.id }, orderBy: [{ startedAt: 'desc' }] }),
      standingOf(actor.tenantId, [rule]),
    ])
    return ruleView(rule, { actor, lastRun, ownerName: rule.owner?.name || null, ...standing(rule) })
  }

  // One run at a time per workspace. The lock belongs to a transaction, so
  // PostgreSQL lets it go when the process that holds it dies. The work goes
  // over other connections: this transaction reads and writes nothing.
  async function withRunLock(tenantId, work) {
    return prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(hashtext(${`automation-runs:${tenantId}`})) AS "locked"`
      if (!row?.locked) fail(409, 'AUTOMATION_RUN_IN_PROGRESS', 'Another standing instruction is running in this workspace. Try again in a minute.')
      return work()
    }, { maxWait: 10_000, timeout: RUN_TIMEOUT_MS })
  }

  // The drafts a run made, read from the drafts themselves: each carries its
  // run, saved in the same transaction, so a run that stopped halfway still
  // knows what it left behind.
  async function draftsOf(run) {
    const rows = await prisma.purchaseRequest.findMany({
      where: { tenantId: run.tenantId, source: 'automation', metadata: { path: ['automation', 'runId'], equals: run.id } },
      select: { id: true, number: true, supplierId: true, supplierName: true, amount: true, currency: true, _count: { select: { lines: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    return rows.map((row) => ({ id: row.id, number: row.number || row.id, supplierId: row.supplierId, supplierName: row.supplierName, amount: row.amount === null ? null : Number(row.amount), currency: row.currency, lines: row._count.lines }))
  }

  // The drafts each rule left that still wait for a person, newest first, and
  // the day each rule that is on runs next. For the list only.
  async function standingOf(tenantId, rules) {
    if (!rules.length) return () => ({})
    const [rows, timeZone] = await Promise.all([
      prisma.purchaseRequest.findMany({
        where: { tenantId, source: 'automation', status: 'draft' },
        select: { id: true, number: true, supplierName: true, metadata: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: WAITING_READ,
      }),
      readClientTimezone(prisma, tenantId),
    ])
    const waiting = new Map(rules.map((rule) => [rule.id, []]))
    for (const row of rows) waiting.get(text(row.metadata?.automation?.ruleId))?.push({ id: row.id, number: row.number || row.id, supplierName: row.supplierName })
    return (rule) => ({
      waiting: waiting.get(rule.id),
      nextRunOn: rule.state === AUTOMATION_RULE_STATES.on ? nextPeriod(rule.trigger, { now: now(), timeZone }) : null,
    })
  }

  async function lastDraftsCancelled(rule) {
    const runs = await prisma.automationRun.findMany({ where: { ruleId: rule.id, state: AUTOMATION_RUN_STATES.done, startedAt: { gte: rule.switchedOnAt } }, orderBy: [{ startedAt: 'desc' }], take: 50, select: { documents: true } })
    const made = runs.map((run) => ({ documentIds: array(run.documents).map((entry) => entry.id) })).filter((run) => run.documentIds.length)
    const ids = made.slice(0, 3).flatMap((run) => run.documentIds)
    if (!ids.length) return false
    const rows = await prisma.purchaseRequest.findMany({ where: { tenantId: rule.tenantId, id: { in: ids } }, select: { id: true, status: true } })
    return allDraftsCancelled(made, new Map(rows.map((row) => [row.id, row.status])))
  }

  // Why the rule cannot run now and must wait for its owner, or its owner as
  // an actor: { pause } or { identity, actor }.
  async function ownerNow(rule) {
    const owner = await prisma.user.findFirst({ where: { id: rule.ownerId, tenantId: rule.tenantId }, select: { id: true, role: true, status: true } })
    if (!owner || owner.status !== 'active') return { pause: AUTOMATION_PAUSE_REASONS.ownerInactive }
    const identity = { authenticated: true, source: 'automation', tenantId: rule.tenantId, userId: owner.id, role: owner.role }
    const actor = await resolveProvisionedActor(prisma, identity)
    return missingPermissions(actor).length ? { pause: AUTOMATION_PAUSE_REASONS.permissionLost } : { identity, actor }
  }

  async function makeDrafts(rule, run) {
    const owner = await ownerNow(rule)
    if (owner.pause) return owner
    if (await lastDraftsCancelled(rule)) return { pause: AUTOMATION_PAUSE_REASONS.draftsCancelled }
    const plan = await planReorderDrafts(owner.actor, rule.limits, await draftsOf(run))
    if (plan.warehouseScope) return { pause: AUTOMATION_PAUSE_REASONS.warehouseScope }
    const refused = []
    for (const request of plan.requests) {
      try {
        await repositories.procurementRequests.createPurchaseRequest({
          idempotencyKey: `automation:${rule.id}:v${rule.version}:${run.periodKey}:${run.attempts}:${request.supplierId}`,
          currency: plan.currency,
          defaultNeedByDate: request.lines.map((line) => line.needByDate).sort()[0],
          // The owner's own sentence; the drafts say nothing FlowChain wrote.
          reason: rule.sourceText,
          lines: request.lines.map((line) => requestLine(line, plan.currency)),
        }, { identity: owner.identity }, { automation: { ruleId: rule.id, ruleVersion: rule.version, runId: run.id } })
      } catch (error) {
        // A record changed since the plan: that request is left out and the
        // others still go. A lost permission or a server error stops the run.
        if (error?.name === 'AuthorizationError' || error?.name === 'PilotIdentityError' || !(error?.status >= 400 && error.status < 500)) throw error
        refused.push(...request.lines.map(({ itemId, sku, itemName, supplierId, supplierName }) => ({ itemId, sku, itemName, supplierId, supplierName, reason: 'refused', code: error.code })))
      }
    }
    return { plan, refused }
  }

  const service = {
    async preview(input, context) {
      const actor = await actorOf(context)
      const spec = parseAutomationSpec(input?.spec)
      const plan = await dryRun(actor, spec)
      return { spec, plan, fingerprint: automationFingerprint(spec, { tenantId: actor.tenantId, ownerId: actor.user.id }) }
    },

    async list(context) {
      const actor = await actorOf(context)
      const rules = await prisma.automationRule.findMany({ where: { tenantId: actor.tenantId, ...(holds(actor, ADMIN_PERMISSION) ? {} : { ownerId: actor.user.id }) }, include: { owner: { select: { name: true } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
      const runs = rules.length ? await prisma.automationRun.findMany({ where: { ruleId: { in: rules.map((rule) => rule.id) } }, orderBy: [{ ruleId: 'asc' }, { startedAt: 'desc' }], distinct: ['ruleId'] }) : []
      const last = new Map(runs.map((run) => [run.ruleId, run]))
      const standing = await standingOf(actor.tenantId, rules)
      return { rules: rules.map((rule) => ruleView(rule, { actor, lastRun: last.get(rule.id), ownerName: rule.owner?.name || null, ...standing(rule) })), limits: AUTOMATION_LIMITS, maxRules: AUTOMATION_RULES_PER_WORKSPACE, canInstruct: !missingPermissions(actor).length }
    },

    async create(input, context) {
      const actor = await actorOf(context)
      assertMayInstruct(actor)
      const spec = parseAutomationSpec(input?.spec)
      assertPreviewed(spec, actor, input?.fingerprint)
      const rule = await prisma.$transaction(async (tx) => {
        await takePlace(tx, actor.tenantId)
        const created = await tx.automationRule.create({ data: { id: idFactory(), tenantId: actor.tenantId, ownerId: actor.user.id, ...spec, sourceText: text(input?.sourceText).slice(0, AUTOMATION_SENTENCE_MAX) || null, switchedOnAt: now() }, include: { owner: { select: { name: true } } } })
        await audit(tx, { tenantId: actor.tenantId, actorId: actor.user.id, action: 'automation_rule_created', entityType: 'AutomationRule', entityId: created.id, summary: 'Set up a standing instruction and switched it on.', metadata: { version: 1, ...spec } })
        return created
      })
      return viewOf(rule, actor)
    },

    // A change makes the next version; the runs keep the one they used. It
    // counts from now, so moving a rule from Friday to Monday on a Tuesday
    // does not make up the Monday before.
    async update(id, input, context) {
      const actor = await actorOf(context)
      const rule = await readRule(actor, id)
      assertOwner(rule, actor)
      assertMayInstruct(actor)
      const spec = parseAutomationSpec(input?.spec)
      assertPreviewed(spec, actor, input?.fingerprint)
      const sourceText = input?.sourceText === undefined ? rule.sourceText : text(input.sourceText).slice(0, AUTOMATION_SENTENCE_MAX) || null
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.automationRule.updateMany({ where: { id: rule.id, version: Number(input?.expectedVersion) || 0 }, data: { ...spec, sourceText, switchedOnAt: now(), version: { increment: 1 } } })
        if (!count) fail(409, 'AUTOMATION_RULE_CHANGED', 'This instruction was changed somewhere else. Reload it and try again.', { currentVersion: rule.version })
        await audit(tx, { tenantId: actor.tenantId, actorId: actor.user.id, action: 'automation_rule_changed', entityType: 'AutomationRule', entityId: rule.id, summary: 'Changed a standing instruction.', metadata: { version: rule.version + 1, before: specOf(rule), after: spec } })
      })
      return viewOf(await readRule(actor, id), actor)
    },

    // On needs a dry run again, also after a pause; off never needs anything.
    async switch(id, input, context) {
      const actor = await actorOf(context)
      const rule = await readRule(actor, id)
      if (typeof input?.on !== 'boolean') fail(400, 'AUTOMATION_RULE_INVALID', 'Say whether to switch it on or off.', { field: 'on' })
      const { on, off } = AUTOMATION_RULE_STATES
      const next = input.on ? on : off
      if (rule.state === next) return viewOf(rule, actor)
      if (input.on) {
        assertOwner(rule, actor)
        assertMayInstruct(actor)
        assertPreviewed(specOf(rule), actor, input.fingerprint)
      }
      await prisma.$transaction(async (tx) => {
        if (input.on) await takePlace(tx, actor.tenantId, rule.id)
        await tx.automationRule.update({ where: { id: rule.id }, data: { state: next, pauseReason: null, ...(input.on ? { switchedOnAt: now() } : {}) } })
        await audit(tx, { tenantId: actor.tenantId, actorId: actor.user.id, action: input.on ? 'automation_rule_switched_on' : 'automation_rule_switched_off', entityType: 'AutomationRule', entityId: rule.id, summary: input.on ? 'Switched a standing instruction on.' : 'Switched a standing instruction off.', metadata: { version: rule.version, before: rule.state, pauseReason: rule.pauseReason } })
      })
      return viewOf(await readRule(actor, id), actor)
    },

    async runs(id, context) {
      const actor = await actorOf(context)
      const rule = await readRule(actor, id)
      const rows = await prisma.automationRun.findMany({ where: { ruleId: rule.id }, orderBy: [{ startedAt: 'desc' }], take: 30 })
      const prices = holds(actor, 'procurement.prices.read')
      return { runs: rows.map((run) => runView(run, { prices })) }
    },

    // A run its owner asks for now. The key is the click's: the same click
    // sent twice is one run, a new click is a new one, and what a run already
    // drafted counts as ordered, so nothing is drafted twice.
    async runNow(id, input, context) {
      const actor = await actorOf(context)
      const rule = await readRule(actor, id)
      assertOwner(rule, actor)
      const key = text(input?.requestKey)
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) fail(400, 'AUTOMATION_RUN_KEY_REQUIRED', 'A run needs a request key of 8 to 64 letters, digits, - or _.', { field: 'requestKey' })
      return service.runForPeriod({ tenantId: actor.tenantId, ruleId: rule.id, periodKey: `manual:${key}` })
    },

    // One run of a rule for one period. A period that is done stays as it is;
    // a failed one, or one whose process died, is tried again and keeps the
    // drafts it already made, up to AUTOMATION_RUN_TRIES times.
    async runForPeriod({ tenantId, ruleId, periodKey }) {
      return withRunLock(tenantId, async () => {
        const rule = await prisma.automationRule.findFirst({ where: { id: ruleId, tenantId } })
        if (!rule) fail(404, 'AUTOMATION_RULE_NOT_FOUND', 'Standing instruction not found.')
        const where = { tenantId_ruleId_periodKey: { tenantId, ruleId, periodKey } }
        const earlier = await prisma.automationRun.findUnique({ where })
        if (earlier && [AUTOMATION_RUN_STATES.done, AUTOMATION_RUN_STATES.skipped].includes(earlier.state)) return { ...runView(earlier), alreadyRun: true }
        if (rule.state !== AUTOMATION_RULE_STATES.on) fail(409, 'AUTOMATION_RULE_NOT_ON', 'This instruction is not switched on.')
        if (earlier && earlier.attempts >= AUTOMATION_RUN_TRIES) {
          // Holding the lock, a run still marked running is one whose process
          // died, each time it was tried.
          if (earlier.state === AUTOMATION_RUN_STATES.failed) return { ...runView(earlier), alreadyRun: true }
          return service.finish(rule, earlier, { error: new AutomationError(500, 'AUTOMATION_RUN_INTERRUPTED', 'The run stopped before it finished, every time it was tried.') })
        }
        const run = earlier
          ? await prisma.automationRun.update({ where, data: { state: AUTOMATION_RUN_STATES.running, attempts: { increment: 1 }, ruleVersion: rule.version, errorCode: null, finishedAt: null } })
          : await prisma.automationRun.create({ data: { id: idFactory(), tenantId, ruleId, ruleVersion: rule.version, periodKey, startedAt: now() } })
        let outcome
        try {
          outcome = await makeDrafts(rule, run)
        } catch (error) {
          outcome = { error }
        }
        return service.finish(rule, run, outcome)
      })
    },

    async finish(rule, run, { plan = null, refused = [], pause = null, error = null }) {
      const documents = await draftsOf(run)
      const leftOut = plan ? [...plan.leftOut, ...refused] : []
      const state = error ? AUTOMATION_RUN_STATES.failed : pause ? AUTOMATION_RUN_STATES.skipped : AUTOMATION_RUN_STATES.done
      const errorCode = error ? text(error.code) || 'AUTOMATION_RUN_FAILED' : pause
      const counts = { due: plan?.counts.due ?? 0, notChecked: plan?.counts.notChecked ?? 0, leftOut: leftOut.length, requests: documents.length, drafted: documents.reduce((sum, entry) => sum + entry.lines, 0) }
      const saved = await prisma.$transaction(async (tx) => {
        if (pause) await tx.automationRule.updateMany({ where: { id: rule.id, state: AUTOMATION_RULE_STATES.on }, data: { state: AUTOMATION_RULE_STATES.paused, pauseReason: pause } })
        await audit(tx, {
          tenantId: rule.tenantId, actorId: rule.ownerId, action: `automation_run_${state}`, entityType: 'AutomationRun', entityId: run.id,
          summary: state === 'done' ? `A standing instruction drafted ${documents.length} purchase requests.` : state === 'skipped' ? 'A standing instruction was paused before it ran.' : 'A standing instruction stopped with an error.',
          metadata: { ruleId: rule.id, ruleVersion: rule.version, periodKey: run.periodKey, attempt: run.attempts, counts, documentIds: documents.map((entry) => entry.id), limits: rule.limits, limitsHit: plan?.limitsHit || [], errorCode },
        })
        return tx.automationRun.update({ where: { id: run.id }, data: { state, errorCode, finishedAt: now(), counts, documents, leftOut: leftOut.slice(0, AUTOMATION_LEFT_OUT_LISTED), limitsHit: plan?.limitsHit || [], limitations: plan?.limitations || [] } })
      })
      // The run is recorded as failed; the caller still learns of an error the
      // server did not expect, for its error report.
      return { ...runView(saved), alreadyRun: false, ...(error && !(error.status < 500) ? { cause: error } : {}) }
    },
  }
  return service
}
