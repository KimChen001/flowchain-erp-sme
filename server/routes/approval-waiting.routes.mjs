import { databaseClient } from '../domain/today-work-read-service.mjs'
import { resolveProvisionedActor } from '../domain/pilot-identity.mjs'
import { readWaitingApproval } from '../services/approval-waiting-service.mjs'

//   GET /api/approvals/waiting?type=supplier_invoice&id=<record id>
//     who can approve the document, for its page (approval-waiting-service.mjs)
export async function handleApprovalWaitingRoute(ctx) {
  const { req, res, url, send } = ctx
  if (req.method !== 'GET' || url.pathname !== '/api/approvals/waiting') return false
  try {
    const prisma = await databaseClient(ctx)
    if (!prisma?.user) throw Object.assign(new Error('Approvals need the workspace database.'), { status: 503, code: 'APPROVALS_UNAVAILABLE' })
    const actor = await resolveProvisionedActor(prisma, ctx.identity)
    send(res, 200, await readWaitingApproval(prisma, actor, { type: url.searchParams.get('type'), id: url.searchParams.get('id') }))
  } catch (error) {
    if (!error?.status) throw error
    send(res, error.status, { code: error.code || 'APPROVALS_FAILED', message: error.message })
  }
  return true
}
