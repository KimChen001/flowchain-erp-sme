import { duePeriod, runWanted } from '../domain/automation-schedule.mjs'
import { createAutomationService } from './automation-service.mjs'

// The timer of the standing instructions, in the web process
// (docs/ai-onboarding-and-automation-design.md §4.4, decision A5). Once a
// minute it looks for rules that are due and runs them one after another.
//
// What was run is in the AutomationRun table, never in memory: a period missed
// while the server was down is found at the next start, and with two servers
// the workspace's lock and the period's key let only one of them run it.

export const AUTOMATION_TICK_MS = 60_000
// Another server or person has the workspace's lock, or the rule was switched
// off since it was read: nothing went wrong, the next minute looks again.
const NOT_NOW = new Set(['AUTOMATION_RUN_IN_PROGRESS', 'AUTOMATION_RULE_NOT_ON', 'AUTOMATION_RULE_NOT_FOUND'])

export function createAutomationTimer({ connect, createRepositories, now = () => new Date(), logger = console, reportError = () => {}, tickMs = AUTOMATION_TICK_MS } = {}) {
  let timeout = null
  let current = null
  let stopped = false
  let service = null

  async function look() {
    const prisma = await connect()
    service ||= createAutomationService({ prisma, repositories: createRepositories(prisma), now })
    const rules = await prisma.automationRule.findMany({ where: { state: 'on' }, select: { id: true, tenantId: true, trigger: true, switchedOnAt: true, tenant: { select: { timezone: true } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    for (const rule of rules) {
      if (stopped) return
      try {
        const at = now()
        const periodKey = duePeriod(rule, { now: at, timeZone: rule.tenant.timezone })
        if (!periodKey) continue
        const { tenantId, id: ruleId } = rule
        const earlier = await prisma.automationRun.findUnique({ where: { tenantId_ruleId_periodKey: { tenantId, ruleId, periodKey } }, select: { state: true, attempts: true, finishedAt: true } })
        if (!runWanted(earlier, at)) continue
        const { cause, ...run } = await service.runForPeriod({ tenantId, ruleId, periodKey })
        if (cause) reportError(cause)
        if (!run.alreadyRun) logger.info?.(`[automation] ${run.state}${run.errorCode ? ` (${run.errorCode})` : ''}: rule ${ruleId}, period ${periodKey}, ${run.counts.requests ?? 0} drafts`)
      } catch (error) {
        // One rule's trouble never keeps the others from running.
        if (!NOT_NOW.has(error?.code)) reportError(error)
      }
    }
  }

  // One look at a time; the next is set only when this one is over.
  function tick() {
    current ||= look().catch(reportError).finally(() => { current = null })
    return current
  }
  function schedule(delay) {
    if (stopped) return
    timeout = setTimeout(() => { tick().finally(() => schedule(tickMs)) }, delay)
    // The timer alone never keeps the process alive.
    timeout.unref?.()
  }

  return {
    tick,
    // The first look is at once: what was missed while the server was down.
    start() { schedule(0) },
    // Waits for the run under way, so the database is not closed under it. A
    // run cut off anyway is finished at the next start.
    async stop() {
      stopped = true
      clearTimeout(timeout)
      await current
    },
  }
}
