import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSISTANT_V2_CONVERSATION_LIMITS,
  createAssistantV2TurnRecorder,
  deleteAssistantV2Conversation,
  listAssistantV2Conversations,
  pruneAssistantV2Conversations,
  readAssistantV2Conversation,
  saveAssistantV2Turn,
  storedTurnEvents,
} from './ai-assistant-v2-conversations.mjs'
import { conversationPrisma } from './test-fixtures/ai-conversation-prisma.mjs'

// Saved assistant conversations (ai-assistant-v2-conversations.mjs, decision
// V2-12): what is kept of an answer, whose it is, and when it is not shown.

const OWNER = Object.freeze({ tenantId: 'tenant-a', userId: 'user-a' })
const FINGERPRINT = 'f'.repeat(64)
const DAY = 24 * 60 * 60 * 1000

const answerEvents = (text = 'PO-001 is overdue.', messageId = 'msg-1') => [
  { type: 'start', threadId: 'thr_one', messageId, model: 'scripted', language: 'en-US' },
  { type: 'text_delta', partId: 'p1', text },
  { type: 'ui', partId: 'u1', component: 'records', props: { items: [{ id: 'PO-001' }] }, refs: [{ type: 'purchase_order', id: 'PO-001', label: 'PO-001' }] },
  { type: 'answer', status: 200, body: { conclusion: { summary: text } } },
]

const save = (db, overrides = {}) => saveAssistantV2Turn(db, {
  ...OWNER, threadId: 'thr_one', fingerprint: FINGERPRINT, question: 'Which purchase orders are overdue?', language: 'en-US', messageId: 'msg-1', events: answerEvents(), ...overrides,
})

test('the recorder keeps what the panel shows, with one text event per run of deltas', () => {
  const recorder = createAssistantV2TurnRecorder()
  const live = [
    { type: 'start', threadId: 'thr_one', messageId: 'msg-9', model: 'scripted', language: 'zh-CN' },
    { type: 'progress', step: 'reading' },
    { type: 'tool', id: 't1', name: 'list_purchase_orders', state: 'running' },
    { type: 'text_delta', partId: 'p1', text: 'PO-001 ' },
    { type: 'text_delta', partId: 'p1', text: 'is ' },
    { type: 'text_delta', partId: 'p1', text: 'overdue.' },
    { type: 'flag', partId: 'p1', spans: [{ text: '3', kind: 'figure' }] },
    { type: 'text_delta', partId: 'p1', text: ' Chase it.' },
    { type: 'tool', id: 't1', name: 'list_purchase_orders', state: 'done', rows: 1 },
    { type: 'answer', status: 200, body: {} },
  ]
  assert.equal(recorder.finished(), false)
  for (const event of live) recorder.push(event)
  assert.deepEqual(recorder.events().map((event) => event.type), ['start', 'text_delta', 'flag', 'text_delta', 'answer'])
  assert.equal(recorder.events()[1].text, 'PO-001 is overdue.')
  // The text the panel folds is the same text it streamed.
  const textOf = (events) => events.filter((event) => event.type === 'text_delta').map((event) => event.text).join('')
  assert.equal(textOf(recorder.events()), textOf(live))
  assert.equal(recorder.finished(), true)
  assert.equal(recorder.messageId(), 'msg-9')
  assert.equal(recorder.language(), 'zh-CN')
  // Anything that is not an event is ignored.
  recorder.push(null)
  recorder.push('text')
  assert.equal(recorder.events().length, 5)
})

test('an answer over the size limit keeps its text and answer line, not its tables and cards', () => {
  const events = answerEvents()
  assert.deepEqual(storedTurnEvents(events), { events, trimmed: false })
  const small = { ...ASSISTANT_V2_CONVERSATION_LIMITS, eventBytes: 200 }
  const trimmed = storedTurnEvents(events, small)
  assert.equal(trimmed.trimmed, true)
  assert.deepEqual(trimmed.events.map((event) => event.type), ['start', 'text_delta', 'answer'])
})

test('a saved turn starts a conversation titled by its question; later turns add to it', async () => {
  const db = conversationPrisma()
  const at = new Date('2026-12-22T10:00:00Z')
  assert.equal(await save(db, { now: at }), 1)
  assert.equal(await save(db, { question: 'And the late ones from Acme?', messageId: 'msg-2', events: answerEvents('Only PO-001.', 'msg-2'), now: new Date(at.getTime() + 60000) }), 2)
  const [listed] = await listAssistantV2Conversations(db, OWNER)
  assert.deepEqual({ ...listed, createdAt: undefined }, { threadId: 'thr_one', title: 'Which purchase orders are overdue?', turns: 2, createdAt: undefined, updatedAt: '2026-12-22T10:01:00.000Z' })
  const conversation = await readAssistantV2Conversation(db, { ...OWNER, threadId: 'thr_one', fingerprint: FINGERPRINT })
  assert.deepEqual(conversation.turns.map((turn) => [turn.seq, turn.messageId, turn.question, turn.accessChanged, turn.events.length]), [
    [1, 'msg-1', 'Which purchase orders are overdue?', false, 4],
    [2, 'msg-2', 'And the late ones from Acme?', false, 4],
  ])
  assert.equal(conversation.turns[1].events[1].text, 'Only PO-001.')
})

test('a long question makes a short title; the list puts the latest conversation first', async () => {
  const db = conversationPrisma()
  const long = `Please list ${'every supplier '.repeat(20)}with an overdue order`
  await save(db, { question: long, now: new Date('2026-12-20T10:00:00Z') })
  await save(db, { threadId: 'thr_two', question: 'What should I reorder this week?', now: new Date('2026-12-21T10:00:00Z') })
  const listed = await listAssistantV2Conversations(db, OWNER)
  assert.deepEqual(listed.map((row) => row.threadId), ['thr_two', 'thr_one'])
  assert.ok(listed[1].title.length <= ASSISTANT_V2_CONVERSATION_LIMITS.titleChars)
  assert.match(listed[1].title, /^Please list every supplier .*…$/)
})

test('only the user who asked lists, opens or deletes a conversation', async () => {
  const db = conversationPrisma()
  await save(db)
  for (const other of [{ tenantId: 'tenant-a', userId: 'user-b' }, { tenantId: 'tenant-b', userId: 'user-a' }]) {
    assert.deepEqual(await listAssistantV2Conversations(db, other), [])
    assert.equal(await readAssistantV2Conversation(db, { ...other, threadId: 'thr_one', fingerprint: FINGERPRINT }), null)
    assert.equal(await deleteAssistantV2Conversation(db, { ...other, threadId: 'thr_one' }), false)
  }
  // The same thread id from another user is that user's own conversation.
  await save(db, { userId: 'user-b', question: 'My own question' })
  assert.deepEqual((await listAssistantV2Conversations(db, OWNER)).map((row) => row.title), ['Which purchase orders are overdue?'])
  assert.equal(await deleteAssistantV2Conversation(db, { ...OWNER, threadId: 'thr_one' }), true)
  assert.equal(await readAssistantV2Conversation(db, { ...OWNER, threadId: 'thr_one', fingerprint: FINGERPRINT }), null)
  assert.equal(db.turns.length, 1, 'its turns went with it; the other user\'s stayed')
})

test('after the user\'s access changes, a saved answer is not shown, its question is', async () => {
  const db = conversationPrisma()
  await save(db)
  const conversation = await readAssistantV2Conversation(db, { ...OWNER, threadId: 'thr_one', fingerprint: 'e'.repeat(64) })
  assert.deepEqual(conversation.turns.map((turn) => [turn.question, turn.accessChanged, turn.events]), [['Which purchase orders are overdue?', true, []]])
  // No fingerprint at all shows no answer either.
  const unknown = await readAssistantV2Conversation(db, { ...OWNER, threadId: 'thr_one', fingerprint: '' })
  assert.equal(unknown.turns[0].accessChanged, true)
})

test('nothing is saved without a database, a valid thread id, a question or events', async () => {
  assert.equal(await save(null), null)
  assert.equal(await save({}), null, 'a database without the conversation tables')
  const db = conversationPrisma()
  for (const overrides of [{ threadId: '../etc' }, { threadId: 'x'.repeat(121) }, { question: '  ' }, { events: [] }, { userId: '' }]) {
    assert.equal(await save(db, overrides), null, JSON.stringify(overrides))
  }
  assert.equal(db.conversations.length, 0)
  assert.deepEqual(await listAssistantV2Conversations(null, OWNER), [])
  assert.equal(await readAssistantV2Conversation(db, { ...OWNER, threadId: 'bad id!', fingerprint: FINGERPRINT }), null)
  assert.equal(await deleteAssistantV2Conversation(db, { ...OWNER, threadId: 'bad id!' }), false)
})

test('a long conversation keeps its latest turns', async () => {
  const db = conversationPrisma()
  const limits = { ...ASSISTANT_V2_CONVERSATION_LIMITS, turns: 3 }
  for (let n = 1; n <= 5; n += 1) await saveAssistantV2Turn(db, { ...OWNER, threadId: 'thr_one', fingerprint: FINGERPRINT, question: `Question ${n}`, language: 'en-US', messageId: `msg-${n}`, events: answerEvents() }, limits)
  const conversation = await readAssistantV2Conversation(db, { ...OWNER, threadId: 'thr_one', fingerprint: FINGERPRINT })
  assert.deepEqual(conversation.turns.map((turn) => turn.question), ['Question 3', 'Question 4', 'Question 5'])
  assert.equal((await listAssistantV2Conversations(db, OWNER))[0].turns, 5, 'the count says how many were asked')
})

test('conversations unused for 90 days, and those past 100 per user, are deleted', async () => {
  const db = conversationPrisma()
  const now = new Date('2026-12-22T10:00:00Z')
  await save(db, { threadId: 'thr_old', now: new Date(now.getTime() - 91 * DAY) })
  await save(db, { threadId: 'thr_recent', now: new Date(now.getTime() - 89 * DAY) })
  await save(db, { threadId: 'thr_other_user', userId: 'user-b', now: new Date(now.getTime() - 200 * DAY) })
  assert.equal(await pruneAssistantV2Conversations(db, { ...OWNER, now }), 1)
  assert.deepEqual(db.conversations.map((row) => row.threadId).sort(), ['thr_other_user', 'thr_recent'], 'only this user\'s are pruned')

  const limits = { ...ASSISTANT_V2_CONVERSATION_LIMITS, perUser: 2 }
  for (let n = 1; n <= 3; n += 1) await saveAssistantV2Turn(db, { ...OWNER, threadId: `thr_${n}`, fingerprint: FINGERPRINT, question: `Q${n}`, language: 'en-US', messageId: 'm', events: answerEvents(), now: new Date(now.getTime() + n * 1000) }, limits)
  assert.deepEqual((await listAssistantV2Conversations(db, OWNER)).map((row) => row.threadId), ['thr_3', 'thr_2'])
})
