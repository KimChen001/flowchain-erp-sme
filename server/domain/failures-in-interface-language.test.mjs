import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apiErrorText } from '../../src/lib/apiErrorText.ts'
import { INVITATION_LINK_PROBLEMS, MEMBER_PROBLEMS, ROLE_PROBLEMS } from '../../src/modules/settings/accessProblems.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = (path) => readFileSync(join(root, path), 'utf8')
const files = (folder) => readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
  ? files(join(folder, entry.name))
  : /\.tsx?$/.test(entry.name) ? [relative(root, join(root, folder, entry.name)).replaceAll('\\', '/')] : [])

const thrown = (path) => [...read(path).matchAll(/fail\((['"])([A-Z_]+)\1, (['"`])(.*?)\3, ?(\d+)?/g)].map((match) => ({ code: match[2], message: match[4], status: Number(match[5] || 400) }))
const said = (failure, language, own) => apiErrorText(Object.assign(new Error(failure.message), failure), language, ['fallback', '其他'], own)

test('every refusal of an invitation, a member or a role has words in both languages', () => {
  const members = thrown('server/routes/pilot-workspace.routes.mjs').filter(({ code }) => /^(INVITATION_|CANNOT_|USER_NOT|USER_CHANGE|AUTHORIZATION_)/.test(code))
  const roles = thrown('server/auth/authorization-admin-service.mjs')
  assert.ok(members.length >= 10 && roles.length >= 8, 'the server sources still read as expected')
  // Accepting an invitation is refused on the page of the link itself.
  const own = { ...MEMBER_PROBLEMS, INVITATION_INVALID: INVITATION_LINK_PROBLEMS.INVITATION_INVALID, INVITATION_EXPIRED: INVITATION_LINK_PROBLEMS.INVITATION_EXPIRED }
  // Sent by no control on the page: the role form offers only the two states.
  const never = new Set(['AUTHORIZATION_ROLE_STATUS_INVALID'])
  for (const [failures, words] of [[members, own], [roles, ROLE_PROBLEMS]]) for (const failure of failures) {
    if (never.has(failure.code)) continue
    assert.notEqual(said(failure, 'en-US', words), 'fallback', failure.code)
    assert.match(said(failure, 'zh-CN', words), /[\u4e00-\u9fff]/, failure.code)
    assert.notEqual(said(failure, 'zh-CN', words), '其他', failure.code)
  }
})

test('the words name codes the server still sends', () => {
  const server = read('server/routes/pilot-workspace.routes.mjs') + read('server/auth/authorization-admin-service.mjs')
  for (const code of Object.keys({ ...MEMBER_PROBLEMS, ...ROLE_PROBLEMS, ...INVITATION_LINK_PROBLEMS })) assert.ok(server.includes(code), code)
})

test('no page shows a failed request in the server\'s own English', () => {
  // Pages that have no Chinese at all yet.
  const waiting = new Set(['src/modules/intake/Page.tsx', 'src/modules/settings/CustomFieldsSettings.tsx'])
  const raw = files('src').filter((path) => /instanceof (?:Error|ApiError)[^?\n]{0,60}\? ?[A-Za-z]+\.message/.test(read(path)))
  assert.deepEqual(raw.filter((path) => !waiting.has(path)), [])
})

test('a warehouse or template that could not be saved says why only in known words', () => {
  const warehouses = read('src/modules/settings/WarehouseMaster.tsx')
  assert.doesNotMatch(warehouses, /(?:error|detail)\.message/)
  assert.match(warehouses, /apiErrorText\(error, language, \["", ""\]\)/)
  assert.doesNotMatch(read('src/modules/settings/DocumentTemplateSettings.tsx'), /error\.message/)
  // A supplier list or activity that failed is a flag; the sentence is the page's.
  assert.doesNotMatch(read('src/modules/srm/Page.tsx'), /\be\.message/)
  assert.doesNotMatch(read('src/modules/srm/supplierActivity.tsx'), /reason\.message/)
})
