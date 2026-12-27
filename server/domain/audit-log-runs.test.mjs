import test from 'node:test'
import assert from 'node:assert/strict'
import { RUN_MINIMUM, auditDays } from '../../src/modules/settings/auditRuns.ts'

const entry = (id, at, over = {}) => ({ id, timestamp: at, module: 'master_data', action: 'create', actor: { name: 'System' }, entity: { type: 'SupplierItem' }, ...over })
const dayOf = (row) => row.timestamp.slice(0, 10)

test('entries of one kind in a row stand behind the first, and none is lost', () => {
  const rows = [
    entry('a', '2026-12-24T02:40', { module: 'ai', action: 'answer' }),
    ...Array.from({ length: 6 }, (_, index) => entry(`p${index}`, '2026-12-23T21:40')),
    entry('b', '2026-12-23T21:39', { action: 'update' }),
    entry('c', '2026-12-23T21:38', { action: 'update' }),
  ]
  const { days, runs, shown } = auditDays(rows, dayOf)
  assert.deepEqual(days.map(({ day }) => day), ['2026-12-24', '2026-12-23'])
  assert.deepEqual(days[1].runs.map(({ first, rest }) => [first.id, rest.length]), [['p0', 5], ['b', 0], ['c', 0]])
  assert.equal(runs, 4)
  assert.equal(shown, rows.length)
  assert.deepEqual(days.flatMap((day) => day.runs.flatMap(({ first, rest }) => [first, ...rest])), rows)
})

test('a short row of alike entries, another person or another day is not folded', () => {
  const alike = Array.from({ length: RUN_MINIMUM - 1 }, (_, index) => entry(`s${index}`, '2026-12-23T10:00'))
  assert.equal(auditDays(alike, dayOf).runs, RUN_MINIMUM - 1)
  const people = Array.from({ length: 8 }, (_, index) => entry(`q${index}`, '2026-12-23T10:00', { actor: { name: index % 2 ? 'Kim' : 'Ana' } }))
  assert.equal(auditDays(people, dayOf).runs, 8)
  const midnight = Array.from({ length: 8 }, (_, index) => entry(`m${index}`, index < 4 ? '2026-12-23T00:01' : '2026-12-22T23:59'))
  assert.deepEqual(auditDays(midnight, dayOf).days.map(({ runs }) => runs[0].rest.length), [3, 3])
})

test('only the asked number of rows is drawn, with how many entries they hold', () => {
  const rows = [...Array.from({ length: 5 }, (_, index) => entry(`p${index}`, '2026-12-23T21:40')), entry('b', '2026-12-23T21:39', { action: 'update' })]
  const { days, runs, shown } = auditDays(rows, dayOf, 1)
  assert.equal(days[0].runs.length, 1)
  assert.deepEqual([runs, shown], [2, 5])
})
