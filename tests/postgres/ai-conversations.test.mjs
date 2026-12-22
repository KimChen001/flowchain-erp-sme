import assert from 'node:assert/strict'
import test from 'node:test'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import {
  ASSISTANT_V2_CONVERSATION_LIMITS,
  deleteAssistantV2Conversation,
  listAssistantV2Conversations,
  readAssistantV2Conversation,
  saveAssistantV2Turn,
} from '../../server/domain/ai-assistant-v2-conversations.mjs'

// Saved assistant conversations on PostgreSQL (decision V2-12; migration
// 20261222120000_ai_conversations): the upsert by user and thread id, turn
// numbers, the JSON events read back unchanged, the access check, the
// per-conversation and per-user limits, and deletes that take the turns along.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/ai-conversations.test.mjs

const tenantId = 'tenant-ai-conversations'
const otherTenantId = 'tenant-ai-conversations-b'
const owner = { tenantId, userId: 'conv-user-a' }
const FINGERPRINT = 'a'.repeat(64)
const DAY = 24 * 60 * 60 * 1000

let prisma

const events = (text) => [
  { type: 'start', threadId: 'thr_pg', messageId: 'msg', model: 'scripted', language: 'zh-CN' },
  { type: 'text_delta', partId: 'p1', text },
  { type: 'ui', partId: 'u1', component: 'table', props: { columns: [{ key: 'po', label: '采购订单' }], rows: [{ po: 'PO-001' }] }, refs: [] },
  { type: 'answer', status: 200, body: { conclusion: { summary: text } } },
]
const save = (overrides = {}) => saveAssistantV2Turn(prisma, {
  ...owner, threadId: 'thr_pg', fingerprint: FINGERPRINT, question: '哪些采购订单逾期了？', language: 'zh-CN', messageId: 'msg-1', events: events('PO-001 逾期了。'), ...overrides,
})

test.before(async () => {
  prisma = await createPrismaClient(process.env)
  for (const id of [tenantId, otherTenantId]) {
    await prisma.tenant.create({ data: { id, name: id, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
  }
})

test.after(async () => { await prisma?.$disconnect() })

test('turns are numbered in one conversation per user and thread, and read back as they were saved', async () => {
  assert.equal(await save({ now: new Date('2026-12-22T09:00:00Z') }), 1)
  assert.equal(await save({ question: '供应商是谁？', messageId: 'msg-2', events: events('Acme。'), now: new Date('2026-12-22T09:05:00Z') }), 2)
  const [row] = await listAssistantV2Conversations(prisma, owner)
  assert.deepEqual([row.threadId, row.title, row.turns, row.updatedAt], ['thr_pg', '哪些采购订单逾期了？', 2, '2026-12-22T09:05:00.000Z'])
  const conversation = await readAssistantV2Conversation(prisma, { ...owner, threadId: 'thr_pg', fingerprint: FINGERPRINT })
  assert.deepEqual(conversation.turns.map((turn) => [turn.seq, turn.messageId, turn.language, turn.trimmed]), [[1, 'msg-1', 'zh-CN', false], [2, 'msg-2', 'zh-CN', false]])
  assert.deepEqual(conversation.turns[0].events, events('PO-001 逾期了。'), 'the JSON comes back unchanged, Chinese included')
})

test('another user or workspace finds nothing; changed access hides the answers', async () => {
  for (const other of [{ tenantId, userId: 'conv-user-b' }, { tenantId: otherTenantId, userId: owner.userId }]) {
    assert.deepEqual(await listAssistantV2Conversations(prisma, other), [])
    assert.equal(await readAssistantV2Conversation(prisma, { ...other, threadId: 'thr_pg', fingerprint: FINGERPRINT }), null)
    assert.equal(await deleteAssistantV2Conversation(prisma, { ...other, threadId: 'thr_pg' }), false)
  }
  const changed = await readAssistantV2Conversation(prisma, { ...owner, threadId: 'thr_pg', fingerprint: 'b'.repeat(64) })
  assert.deepEqual(changed.turns.map((turn) => [turn.question, turn.accessChanged, turn.events.length]), [['哪些采购订单逾期了？', true, 0], ['供应商是谁？', true, 0]])
})

test('the same thread id from another user is a separate conversation', async () => {
  const other = { tenantId, userId: 'conv-user-c' }
  assert.equal(await saveAssistantV2Turn(prisma, { ...other, threadId: 'thr_pg', fingerprint: FINGERPRINT, question: 'Mine', language: 'en-US', messageId: 'm', events: events('Yes.') }), 1)
  assert.deepEqual((await listAssistantV2Conversations(prisma, other)).map((row) => [row.title, row.turns]), [['Mine', 1]])
  assert.equal((await listAssistantV2Conversations(prisma, owner))[0].turns, 2)
})

test('a long conversation keeps its latest turns; an oversized answer keeps its text', async () => {
  const limits = { ...ASSISTANT_V2_CONVERSATION_LIMITS, turns: 2, eventBytes: 200 }
  const key = { ...owner, threadId: 'thr_long', fingerprint: FINGERPRINT, language: 'en-US', messageId: 'm' }
  for (let n = 1; n <= 3; n += 1) await saveAssistantV2Turn(prisma, { ...key, question: `Q${n}`, events: events(`Answer ${n}`) }, limits)
  const conversation = await readAssistantV2Conversation(prisma, { ...owner, threadId: 'thr_long', fingerprint: FINGERPRINT })
  assert.deepEqual(conversation.turns.map((turn) => [turn.question, turn.trimmed, turn.events.map((event) => event.type).join(',')]), [
    ['Q2', true, 'start,text_delta,answer'],
    ['Q3', true, 'start,text_delta,answer'],
  ])
})

test('old conversations and those past the per-user limit are deleted with their turns', async () => {
  const user = { tenantId, userId: 'conv-user-d' }
  const now = new Date('2026-12-22T12:00:00Z')
  const keep = { ...ASSISTANT_V2_CONVERSATION_LIMITS, perUser: 2 }
  const turn = (threadId, at) => saveAssistantV2Turn(prisma, { ...user, threadId, fingerprint: FINGERPRINT, question: threadId, language: 'en-US', messageId: 'm', events: events('ok'), now: at }, keep)
  await turn('thr_old', new Date(now.getTime() - 91 * DAY))
  await turn('thr_1', new Date(now.getTime() - 3 * DAY))
  await turn('thr_2', new Date(now.getTime() - 2 * DAY))
  await turn('thr_3', new Date(now.getTime() - DAY))
  assert.deepEqual((await listAssistantV2Conversations(prisma, user)).map((row) => row.threadId), ['thr_3', 'thr_2'])
  const ids = (await prisma.aiConversation.findMany({ where: user, select: { id: true } })).map((row) => row.id)
  assert.equal(await prisma.aiConversationTurn.count({ where: { conversation: { tenantId, userId: user.userId } } }), 2)
  assert.equal(ids.length, 2)
  assert.equal(await deleteAssistantV2Conversation(prisma, { ...user, threadId: 'thr_3' }), true)
  assert.equal(await prisma.aiConversationTurn.count({ where: { conversation: { tenantId, userId: user.userId } } }), 1)
})
