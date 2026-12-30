import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { worthSearching } from '../../src/lib/worthFiltering.ts'
import { partiesOnTerm } from '../../src/modules/master-data/paymentTermUse.ts'

const read = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8')

test('a list read at a glance has no search row, unless a search is in use', () => {
  assert.equal(worthSearching(0), false)
  assert.equal(worthSearching(1), false)
  assert.equal(worthSearching(7), false)
  assert.equal(worthSearching(8), true)
  // A link searched for one of three: the search stays, so it can be taken off.
  assert.equal(worthSearching(3, true), true)
})

test('the short reference lists ask it, and customers always have their search and New customer', () => {
  assert.match(read('modules/master-data/Page.tsx'), /tab === "customers" \|\| worthSearching\(all, filtered\)/)
  assert.match(read('modules/master-data/BinListPage.tsx'), /worthSearching\(bins\.length, Boolean\(query \|\| warehouse\)\)/)
})

test('who is on a payment term is read from its code or its name, however it is written', () => {
  const term = { code: 'NET30', name: 'Net 30 days' }
  const parties = [
    { code: 'S1', name: 'By code', paymentTerms: 'NET30' },
    { code: 'S2', name: 'With a space', paymentTerms: 'Net 30' },
    { code: 'S3', name: 'By name', paymentTerms: 'net 30 days' },
    { code: 'S4', name: 'Another term', paymentTerms: 'NET300' },
    { code: 'S5', name: 'None recorded', paymentTerms: '' },
    { code: 'S6', name: 'Never set' },
  ]
  assert.deepEqual(partiesOnTerm(term, parties).map((party) => party.code), ['S1', 'S2', 'S3'])
  assert.deepEqual(partiesOnTerm({ code: '', name: '' }, parties), [])
})

test('a payment term says its days once: in the rule, not in a column of their own', () => {
  const source = read('modules/master-data/MasterDataTables.tsx')
  assert.doesNotMatch(source, /"Net days"/)
  assert.match(source, /"Payment term", "Due date rule"/)
  assert.match(read('components/business/BusinessEntityDetailPage.tsx'), /<PaymentTermUsers /)
})

test('returns with no request at all have no tabs over the empty card', () => {
  assert.match(read('modules/inventory/returns/ReturnLists.tsx'), /!\(nothingYet && kind === "requests"\) && <ReturnTabs /)
})
