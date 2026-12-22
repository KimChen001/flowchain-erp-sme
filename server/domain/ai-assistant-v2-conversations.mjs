import { randomUUID } from 'node:crypto'

// Assistant conversations a user kept (docs/ai-assistant-v2-design.md §3.5,
// decision V2-12). The loop's own thread stays in memory
// (ai-assistant-v2-threads.mjs); this keeps what the panel showed, so the
// user can open a conversation again after a reload or a restart:
//   - each answer is saved after it ends, as the events the server streamed
//     (the panel folds them as it folded the live answer), never as anything
//     a client says the answer was;
//   - a conversation belongs to one user in one workspace: every read,
//     list and delete is keyed by the server's actor, so another user's
//     thread id finds nothing;
//   - each turn keeps the permission fingerprint it was answered under; when
//     the user's access has changed since, the turn's question is shown and
//     its answer is not, so a removed permission never shows old figures;
//   - a conversation unused for 90 days is deleted, and a user keeps at most
//     100, the least recently used deleted first.
// Saving is best effort: a failure never changes the answer the user got.

export const ASSISTANT_V2_CONVERSATION_LIMITS = Object.freeze({
  keepDays: 90,
  perUser: 100,
  turns: 60,
  listed: 30,
  titleChars: 120,
  questionChars: 8000,
  // The stored events of one answer; above this its tables, cards and forms
  // are left out and the turn is marked trimmed.
  eventBytes: 512 * 1024,
})

export const CONVERSATION_THREAD_ID = /^[\w:-]{1,120}$/

// The events that make up what the panel shows. Progress and tool status
// lines are only shown while an answer runs.
const KEPT_EVENTS = new Set(['start', 'text_delta', 'ui', 'flag', 'replace', 'notice', 'error', 'answer'])
// The parts the panel draws as tables, cards, charts and forms.
const DISPLAY_EVENTS = new Set(['ui'])

const text = (value) => String(value ?? '').trim()
const clip = (value, chars) => {
  const clean = text(value).replace(/\s+/g, ' ')
  return clean.length > chars ? `${clean.slice(0, chars - 1).trimEnd()}…` : clean
}

// Collects one answer's events as they are streamed. Consecutive text deltas
// of one part become one event, which folds to the same text.
export function createAssistantV2TurnRecorder() {
  const events = []
  return {
    push(event) {
      if (!event || typeof event !== 'object' || !KEPT_EVENTS.has(event.type)) return
      const last = events[events.length - 1]
      if (event.type === 'text_delta' && last?.type === 'text_delta' && last.partId === event.partId) {
        events[events.length - 1] = { ...last, text: `${last.text}${String(event.text ?? '')}` }
        return
      }
      events.push(event.type === 'text_delta' ? { ...event, text: String(event.text ?? '') } : event)
    },
    events: () => events.slice(),
    // The answer ended with its answer line (the panel's stream ends there).
    finished: () => events.some((event) => event.type === 'answer'),
    messageId: () => text(events.find((event) => event.type === 'start')?.messageId),
    language: () => text(events.find((event) => event.type === 'start')?.language),
  }
}

// The events as they are stored: within the size limit, the tables, cards
// and forms left out above it (the text, flags and answer line stay).
export function storedTurnEvents(events, limits = ASSISTANT_V2_CONVERSATION_LIMITS) {
  const all = Array.isArray(events) ? events : []
  if (Buffer.byteLength(JSON.stringify(all), 'utf8') <= limits.eventBytes) return { events: all, trimmed: false }
  return { events: all.filter((event) => !DISPLAY_EVENTS.has(event?.type)), trimmed: true }
}

const model = (prisma) => prisma?.aiConversation && prisma?.aiConversationTurn ? prisma : null

// Saves one answered turn: the conversation is created with the question as
// its title, or brought to the top of the list. Returns the turn's number,
// or null when nothing was saved.
export async function saveAssistantV2Turn(prisma, { tenantId, userId, threadId, fingerprint, question, language, messageId, events, now = new Date() }, limits = ASSISTANT_V2_CONVERSATION_LIMITS) {
  const db = model(prisma)
  const tenant = text(tenantId)
  const user = text(userId)
  const thread = text(threadId)
  const asked = text(question)
  if (!db || !tenant || !user || !CONVERSATION_THREAD_ID.test(thread) || !asked || !Array.isArray(events) || !events.length) return null
  const stored = storedTurnEvents(events, limits)
  const saved = await db.$transaction(async (tx) => {
    const conversation = await tx.aiConversation.upsert({
      where: { tenantId_userId_threadId: { tenantId: tenant, userId: user, threadId: thread } },
      create: { id: `aic_${randomUUID()}`, tenantId: tenant, userId: user, threadId: thread, title: clip(asked, limits.titleChars), turnCount: 1, updatedAt: now },
      update: { turnCount: { increment: 1 }, updatedAt: now },
    })
    const seq = conversation.turnCount
    // A long conversation keeps its latest turns.
    if (seq > limits.turns) await tx.aiConversationTurn.deleteMany({ where: { conversationId: conversation.id, seq: { lte: seq - limits.turns } } })
    await tx.aiConversationTurn.create({
      data: {
        id: `act_${randomUUID()}`,
        conversationId: conversation.id,
        seq,
        messageId: clip(messageId, 120) || `turn-${seq}`,
        question: asked.slice(0, limits.questionChars),
        language: text(language) === 'zh-CN' ? 'zh-CN' : 'en-US',
        fingerprint: text(fingerprint),
        events: stored.events,
        trimmed: stored.trimmed,
        createdAt: now,
      },
    })
    return seq
  })
  await pruneAssistantV2Conversations(db, { tenantId: tenant, userId: user, now }, limits)
  return saved
}

// Deletes this user's conversations unused for the keep period, and the
// least recently used beyond the per-user limit.
export async function pruneAssistantV2Conversations(prisma, { tenantId, userId, now = new Date() }, limits = ASSISTANT_V2_CONVERSATION_LIMITS) {
  const db = model(prisma)
  if (!db) return 0
  const cutoff = new Date(now.getTime() - limits.keepDays * 24 * 60 * 60 * 1000)
  const old = await db.aiConversation.deleteMany({ where: { tenantId, userId, updatedAt: { lt: cutoff } } })
  const extra = await db.aiConversation.findMany({ where: { tenantId, userId }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], skip: limits.perUser, select: { id: true } })
  const over = extra.length ? await db.aiConversation.deleteMany({ where: { tenantId, userId, id: { in: extra.map((row) => row.id) } } }) : { count: 0 }
  return (old?.count || 0) + (over?.count || 0)
}

// This user's conversations, the most recently used first.
export async function listAssistantV2Conversations(prisma, { tenantId, userId }, limits = ASSISTANT_V2_CONVERSATION_LIMITS) {
  const db = model(prisma)
  if (!db || !text(tenantId) || !text(userId)) return []
  const rows = await db.aiConversation.findMany({
    where: { tenantId: text(tenantId), userId: text(userId) },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take: limits.listed,
    select: { threadId: true, title: true, turnCount: true, createdAt: true, updatedAt: true },
  })
  return rows.map((row) => ({ threadId: row.threadId, title: row.title, turns: row.turnCount, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() }))
}

// One of this user's conversations with its turns in order, or null. A turn
// answered under other permissions than the user has now keeps its question
// and loses its answer (accessChanged).
export async function readAssistantV2Conversation(prisma, { tenantId, userId, threadId, fingerprint }) {
  const db = model(prisma)
  const thread = text(threadId)
  if (!db || !text(tenantId) || !text(userId) || !CONVERSATION_THREAD_ID.test(thread)) return null
  const row = await db.aiConversation.findUnique({
    where: { tenantId_userId_threadId: { tenantId: text(tenantId), userId: text(userId), threadId: thread } },
    select: { threadId: true, title: true, createdAt: true, updatedAt: true, turns: { orderBy: { seq: 'asc' }, select: { seq: true, messageId: true, question: true, language: true, fingerprint: true, events: true, trimmed: true, createdAt: true } } },
  })
  if (!row) return null
  const current = text(fingerprint)
  return {
    threadId: row.threadId,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    turns: row.turns.map((turn) => {
      const accessChanged = !current || turn.fingerprint !== current
      return {
        seq: turn.seq,
        messageId: turn.messageId,
        question: turn.question,
        language: turn.language,
        askedAt: turn.createdAt.toISOString(),
        accessChanged,
        trimmed: accessChanged ? false : turn.trimmed,
        events: accessChanged ? [] : (Array.isArray(turn.events) ? turn.events : []),
      }
    }),
  }
}

// Deletes one of this user's conversations with its turns; true when there was one.
export async function deleteAssistantV2Conversation(prisma, { tenantId, userId, threadId }) {
  const db = model(prisma)
  const thread = text(threadId)
  if (!db || !text(tenantId) || !text(userId) || !CONVERSATION_THREAD_ID.test(thread)) return false
  const result = await db.aiConversation.deleteMany({ where: { tenantId: text(tenantId), userId: text(userId), threadId: thread } })
  return (result?.count || 0) > 0
}
