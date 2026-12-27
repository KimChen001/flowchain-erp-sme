import { getPrismaClient } from '../persistence/prisma-client.mjs'
import { resolveProvisionedActor } from '../domain/pilot-identity.mjs'
import { assertAuthorized, can } from '../auth/authorization-service.mjs'
import { sendReadAccessError } from '../domain/report-read-access.mjs'

function auditLogRepository(ctx) {
  if (!ctx.repositories?.auditLog) throw new Error('PostgreSQL audit repository is not configured.')
  return ctx.repositories.auditLog
}

export async function handleAuditLogRoute(ctx) {
  const { req, res, url, send } = ctx

  if (req.method === 'GET' && url.pathname === '/api/audit-log') {
    const repository = auditLogRepository(ctx)
    // A role without audit.read (a buyer opening an order) is refused, not a
    // server error.
    let actor
    try {
      actor = ctx.identity?.authenticated && ctx.identity?.complete
        ? ctx.identity
        : await resolveProvisionedActor(await getPrismaClient(ctx.env || process.env), ctx.identity)
      assertAuthorized({ actor, permission: 'audit.read', tenantId: actor.tenantId })
    } catch (error) {
      sendReadAccessError(ctx, error)
      return true
    }
    const sensitive = can({ actor, permission: 'audit.read_sensitive', tenantId: actor.tenantId })
    const entityType = url.searchParams.get('entityType') || ''
    const entityId = url.searchParams.get('entityId') || ''
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 100)))
    // The next page: entries older than the last one shown.
    const before = url.searchParams.get('before') || ''
    const beforeId = url.searchParams.get('beforeId') || ''
    if (before && Number.isNaN(Date.parse(before))) return send(res, 400, { code: 'AUDIT_CURSOR_INVALID', message: 'The audit log position is not a date.' }) || true
    const entries = await repository.listAuditEntries({ ...(ctx.identity?.tenantId ? { tenantId: ctx.identity.tenantId } : {}), entityType, entityId, limit, ...(before ? { before, beforeId } : {}) })
    const visible = entries.map(entry => sensitive ? entry : { ...entry, metadata: null, before: entry.before === undefined ? undefined : null, after: entry.after === undefined ? undefined : null, redacted: true, fieldVisibility: { metadata: { visible: false, reasonCode: 'FIELD_PERMISSION_DENIED', permission: 'audit.read_sensitive' } } })
    send(res, 200, visible)
    return true
  }

  return false
}
