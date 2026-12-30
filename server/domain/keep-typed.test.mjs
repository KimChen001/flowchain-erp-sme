import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { keepTyped } from '../../src/lib/keepTyped.ts'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

test('what is typed after Save was pressed stays, the rest is what was saved', () => {
  const sent = { letterhead: { companyName: ' Acme ', taxId: '1' }, order: { terms: '30 days' } }
  const saved = { letterhead: { companyName: 'Acme', taxId: '1' }, order: { terms: '30 days' } }
  assert.deepEqual(keepTyped(saved, sent, sent), saved, 'nothing typed since: the saved form, tidied by the server')
  const now = { letterhead: { companyName: ' Acme ', taxId: '12' }, order: { terms: '30 days' } }
  assert.deepEqual(keepTyped(saved, now, sent), { letterhead: { companyName: 'Acme', taxId: '12' }, order: { terms: '30 days' } })
})

test('a list changed since is kept whole, and a cleared field stays cleared', () => {
  assert.deepEqual(keepTyped({ codes: ['a'], name: 'Buyer' }, { codes: ['a', 'b'], name: '' }, { codes: ['a'], name: 'Buyer' }), { codes: ['a', 'b'], name: '' })
  // The same list in a new array is not a change.
  assert.deepEqual(keepTyped({ codes: ['a', 'z'] }, { codes: ['a'] }, { codes: ['a'] }), { codes: ['a', 'z'] })
  assert.equal(keepTyped('saved', 'typed', 'sent'), 'typed')
})

test('the forms that stay open after a save use it', () => {
  const templates = read('src/modules/settings/DocumentTemplateSettings.tsx')
  assert.match(templates, /setDraft\(\(now\) => now && keepTyped\(result\.settings, now, draft\)\);/)
  assert.match(templates, /setAddressText\(\(now\) => keepTyped\(/)
  const workspace = read('src/modules/settings/WorkspaceSettings.tsx')
  assert.match(workspace, /setWorkspace\(now => now && keepTyped\(next, now, workspace\)\); setSavedWorkspace\(next\);/)
  assert.match(workspace, /setProfile\(now => now && keepTyped\(next, now, profile\)\); setSavedProfile\(next\);/)
  // The approval email switch sends the profile as last saved, whole: the server
  // clears a default warehouse that is left out.
  assert.match(workspace, /JSON\.stringify\(\{ \.\.\.savedProfile, approvalEmailsEnabled: on \}\)/)
  assert.match(workspace, /setProfile\(now => now && keepTyped\(next, now, savedProfile\)\); setSavedProfile\(next\);/)
  const roles = read('src/modules/settings/AuthorizationWorkbench.tsx')
  assert.match(roles, /const before = sent\.current;\s+sent\.current = null;\s+setDraft\(\(now\) => now\.id === role\.id && before \? \{ \.\.\.keepTyped\(role, now, before\), version: role\.version \} : role\);/)
})
