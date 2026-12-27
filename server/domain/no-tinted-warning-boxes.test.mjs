import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const files = (folder) => readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
  ? files(join(folder, entry.name))
  : entry.name.endsWith('.tsx') ? [relative(root, join(root, folder, entry.name)).replaceAll('\\', '/')] : [])

test('a page says what needs attention in words, not in a yellow box', () => {
  const keeps = new Set([
    // Chips, one word long.
    'src/components/ui/listLayout.tsx', 'src/modules/procurement/CanonicalRfqComparisonPage.tsx',
    // The local development sign-in, never shown in a deployed workspace.
    'src/app/SignInScreens.tsx',
    // Shown and printed in place of a document that may not be used yet.
    'src/modules/business-documents/DocumentShell.tsx',
    // Frozen modules, and two pages switched off until they have Chinese.
    'src/modules/finance/InternalSettlementWorkbench.tsx', 'src/modules/finance/BankReconciliationWorkbench.tsx',
    'src/modules/settings/CustomFieldsSettings.tsx', 'src/modules/intake/Page.tsx',
  ])
  const boxed = files('src').filter((path) => /bg-(?:amber|yellow)-50/.test(readFileSync(join(root, path), 'utf8')))
  assert.deepEqual(boxed.filter((path) => !keeps.has(path)), [])
})
