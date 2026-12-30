import { databaseClient } from '../domain/today-work-read-service.mjs'
import { resolveProvisionedActor } from '../domain/pilot-identity.mjs'
import { createRecordNoteService } from '../domain/record-note-service.mjs'

// Notes on a record (server/domain/record-note-service.mjs):
//   GET    /api/record-notes?type=purchase_order&id=<record id>
//   POST   /api/record-notes          { type, recordId, id, body }
//   DELETE /api/record-notes/<note id>

export async function handleRecordNotesRoute(ctx) {
  const { req, res, url, send } = ctx
  const list = url.pathname === '/api/record-notes'
  const one = url.pathname.match(/^\/api\/record-notes\/([^/]+)$/)
  if (!(list && ['GET', 'POST'].includes(req.method)) && !(one && req.method === 'DELETE')) return false
  try {
    const prisma = await databaseClient(ctx)
    if (!prisma?.recordNote) throw Object.assign(new Error('Notes need the workspace database.'), { status: 503, code: 'RECORD_NOTES_UNAVAILABLE' })
    const actor = await resolveProvisionedActor(prisma, ctx.identity)
    const service = createRecordNoteService({ prisma })
    if (req.method === 'GET') send(res, 200, await service.list({ type: url.searchParams.get('type'), id: url.searchParams.get('id') }, actor))
    else if (req.method === 'DELETE') send(res, 200, await service.remove(decodeURIComponent(one[1]), actor))
    else {
      const body = await ctx.readBody(req).catch(() => null)
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('The request body must be a JSON object.'), { status: 400, code: 'RECORD_NOTE_INVALID_BODY' })
      send(res, 201, await service.add({ type: body.type, id: body.recordId }, body, actor))
    }
  } catch (error) {
    if (!error?.status) throw error
    send(res, error.status, { code: error.code || 'RECORD_NOTES_FAILED', message: error.message })
  }
  return true
}
