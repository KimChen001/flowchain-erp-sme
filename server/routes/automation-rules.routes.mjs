import { databaseClient } from '../domain/today-work-read-service.mjs'
import { createAutomationService } from '../services/automation-service.mjs'

// Standing instructions (docs/ai-onboarding-and-automation-design.md §4):
//   GET  /api/automation-rules               the reader's own; every one for
//                                            an administrator
//   POST /api/automation-rules/preview       { spec }: what it would make now
//   POST /api/automation-rules               { spec, fingerprint, sourceText? }
//   PUT  /api/automation-rules/<id>          { spec, fingerprint, expectedVersion, sourceText? }
//   POST /api/automation-rules/<id>/switch   { on, fingerprint? }
//   POST /api/automation-rules/<id>/run      { requestKey }
//   GET  /api/automation-rules/<id>/runs
//
// Off unless FLOWCHAIN_STANDING_INSTRUCTIONS is "true": the routes then answer
// 404 and the server starts no timer (automation-timer.mjs). It is also the
// switch that stops every run (§4.6).

const NOT_FOUND = { code: 'AUTOMATION_RULE_NOT_FOUND', error: 'Standing instruction not found.' }

export const standingInstructionsOn = (env = process.env) => String(env.FLOWCHAIN_STANDING_INSTRUCTIONS || '').trim().toLowerCase() === 'true'

function matchRoute(method, pathname) {
  if (pathname === '/api/automation-rules') return method === 'GET' ? { action: 'list' } : method === 'POST' ? { action: 'create' } : null
  if (pathname === '/api/automation-rules/preview') return method === 'POST' ? { action: 'preview' } : null
  const match = pathname.match(/^\/api\/automation-rules\/([^/]+)(?:\/(switch|run|runs))?$/)
  if (!match) return null
  const action = match[2] === 'runs' ? (method === 'GET' ? 'runs' : null)
    : match[2] ? (method === 'POST' ? match[2] : null)
      : method === 'PUT' ? 'update' : null
  if (!action) return null
  try { return { action, id: decodeURIComponent(match[1]) } } catch { return { action: 'malformed' } }
}

async function readObject(ctx) {
  let body
  try { body = await ctx.readBody(ctx.req) } catch (error) {
    if (error instanceof SyntaxError) throw Object.assign(new Error('The request body must be a JSON object.'), { status: 400, code: 'AUTOMATION_INVALID_BODY' })
    throw error
  }
  return body && typeof body === 'object' && !Array.isArray(body) ? body : {}
}

export async function handleAutomationRulesRoute(ctx) {
  const { req, res, url, send } = ctx
  if (url.pathname !== '/api/automation-rules' && !url.pathname.startsWith('/api/automation-rules/')) return false
  const route = matchRoute(req.method, url.pathname)
  if (!route) return false
  if (!ctx.identity?.authenticated || !String(ctx.identity.tenantId || '').trim()) {
    send(res, 401, { code: 'AUTHENTICATION_REQUIRED', error: 'Sign in to a workspace to use standing instructions.' })
    return true
  }
  if (!standingInstructionsOn(ctx.env || process.env)) {
    send(res, 404, { code: 'STANDING_INSTRUCTIONS_OFF', error: 'Standing instructions are not switched on for this server.' })
    return true
  }
  if (route.action === 'malformed') { send(res, 404, NOT_FOUND); return true }
  try {
    const prisma = await databaseClient(ctx)
    if (!prisma?.automationRule) throw Object.assign(new Error('Standing instructions need the workspace database.'), { status: 503, code: 'AUTOMATION_UNAVAILABLE' })
    const service = createAutomationService({ prisma, repositories: ctx.repositories, ...(ctx.automationNow ? { now: ctx.automationNow } : {}) })
    const body = req.method === 'GET' ? null : await readObject(ctx)
    if (route.action === 'list') send(res, 200, await service.list(ctx))
    else if (route.action === 'preview') send(res, 200, await service.preview(body, ctx))
    else if (route.action === 'create') send(res, 201, await service.create(body, ctx))
    else if (route.action === 'update') send(res, 200, await service.update(route.id, body, ctx))
    else if (route.action === 'switch') send(res, 200, await service.switch(route.id, body, ctx))
    else if (route.action === 'runs') send(res, 200, await service.runs(route.id, ctx))
    else {
      const { cause, ...run } = await service.runNow(route.id, body, ctx)
      if (cause) ctx.reportError?.(cause)
      send(res, 200, run)
    }
  } catch (error) {
    if (!error?.status) throw error
    send(res, error.status, { code: error.code || 'AUTOMATION_FAILED', error: error.message, ...(error.details ? { details: error.details } : {}) })
  }
  return true
}
