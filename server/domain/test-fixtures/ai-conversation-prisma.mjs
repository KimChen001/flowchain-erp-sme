// An in-memory stand-in for the two conversation tables, answering only the
// queries ai-assistant-v2-conversations.mjs makes. tests/postgres runs the
// same module against PostgreSQL.

const pick = (row, select) => {
  if (!select) return { ...row }
  const out = {}
  for (const [key, value] of Object.entries(select)) if (value === true) out[key] = row[key]
  return out
}

const matches = (row, where = {}) => Object.entries(where).every(([key, condition]) => {
  if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
    if ('lt' in condition) return row[key] < condition.lt
    if ('lte' in condition) return row[key] <= condition.lte
    if ('in' in condition) return condition.in.includes(row[key])
  }
  return row[key] === condition
})

const compare = (orderBy) => (a, b) => {
  for (const order of [orderBy].flat().filter(Boolean)) {
    const [key, direction] = Object.entries(order)[0]
    if (a[key] < b[key]) return direction === 'desc' ? 1 : -1
    if (a[key] > b[key]) return direction === 'desc' ? -1 : 1
  }
  return 0
}

export function conversationPrisma({ failSave = false } = {}) {
  const conversations = []
  const turns = []
  const db = {
    conversations,
    turns,
    aiConversation: {
      async upsert({ where, create, update }) {
        if (failSave) throw new Error('database unavailable')
        const key = where.tenantId_userId_threadId
        let row = conversations.find((entry) => matches(entry, key))
        if (!row) {
          row = { createdAt: create.updatedAt || new Date(), ...create }
          conversations.push(row)
          return { ...row }
        }
        for (const [field, change] of Object.entries(update)) row[field] = change && typeof change === 'object' && 'increment' in change ? row[field] + change.increment : change
        return { ...row }
      },
      async findMany({ where, orderBy, take, skip = 0, select } = {}) {
        const rows = conversations.filter((row) => matches(row, where)).sort(compare(orderBy))
        return rows.slice(skip, take === undefined ? undefined : skip + take).map((row) => pick(row, select))
      },
      async findUnique({ where, select }) {
        const row = conversations.find((entry) => matches(entry, where.tenantId_userId_threadId))
        if (!row) return null
        const { turns: turnSelect, ...rest } = select || {}
        const out = pick(row, rest)
        if (turnSelect) out.turns = turns.filter((turn) => turn.conversationId === row.id).sort(compare(turnSelect.orderBy)).map((turn) => pick(turn, turnSelect.select))
        return out
      },
      async deleteMany({ where }) {
        const gone = conversations.filter((row) => matches(row, where))
        for (const row of gone) {
          conversations.splice(conversations.indexOf(row), 1)
          for (const turn of turns.filter((entry) => entry.conversationId === row.id)) turns.splice(turns.indexOf(turn), 1)
        }
        return { count: gone.length }
      },
    },
    aiConversationTurn: {
      async create({ data }) {
        if (turns.some((turn) => turn.conversationId === data.conversationId && turn.seq === data.seq)) throw new Error('Unique constraint failed on (conversationId, seq)')
        const row = { createdAt: new Date(), trimmed: false, ...data, events: structuredClone(data.events) }
        turns.push(row)
        return { ...row }
      },
      async deleteMany({ where }) {
        const gone = turns.filter((row) => matches(row, where))
        for (const row of gone) turns.splice(turns.indexOf(row), 1)
        return { count: gone.length }
      },
    },
    async $transaction(work) {
      return work(db)
    },
  }
  return db
}
