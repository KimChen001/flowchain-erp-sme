import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const master = read('src/modules/settings/WarehouseMaster.tsx')
const access = read('src/modules/settings/WarehouseAccess.tsx')
const settings = read('src/modules/settings/WorkspaceSettings.tsx')

test('Warehouses & access is two cards: the warehouses, then who may work in them', () => {
  assert.match(master, /return <Card data-testid="warehouse-master">/)
  assert.match(access, /return <Card data-testid="warehouse-access">/)
  assert.ok(settings.indexOf('<WarehouseMaster ') < settings.indexOf('<WarehouseAccess '))
  // Each names itself once, as Members and Roles do.
  assert.equal(master.match(/<h2 /g).length, 1)
  assert.equal(access.match(/<h2 /g).length, 1)
  // A warehouse opens in place; nothing sits in a tinted box or in a table within a table.
  assert.match(master, /<OpenRow /)
  for (const source of [master, access]) assert.doesNotMatch(source, /bg-(?:amber|blue|slate)-50\b(?! )|<table|min-w-\[/)
})

test('a new warehouse is refused under its fields, by the server\'s codes', () => {
  assert.match(master, /<form ref=\{formRef\} noValidate/)
  assert.match(master, /label=\{t\("settings\.warehouseCode"\)\} required error=\{problem\("code"\)\}/)
  assert.match(master, /label=\{t\("settings\.warehouseName"\)\} required error=\{problem\("name"\)\}/)
  assert.match(master, /useRefusalFocus\(formRef, problems\)/)
  // Save waits for the save itself, never for a field.
  assert.match(master, /data-testid="warehouse-save" disabled=\{busy === "new"\}/)
})

test('access is saved for one person, keeping what is not saved for the others', () => {
  const save = settings.slice(settings.indexOf('async function saveScopes'), settings.indexOf('if (!profile || !workspace)'))
  assert.match(save, /await refreshWarehouses\(\);/)
  assert.doesNotMatch(save, /await load\(\)/)
  // Save and Cancel come with the first change, and the page says it was saved.
  assert.match(access, /onChange && \(state === "dirty" \|\| state === "saving"\)/)
  assert.match(access, /t\("settings\.accessSaved", \{ name: person\.name \}\)/)
  // Only someone who may change access gets the control.
  assert.match(settings, /onChange=\{canManageUsers && scopeTarget \? give : undefined\}/)
})
