import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { OPERATIONAL_SETTINGS_IN_EFFECT } from './workspace-settings-contract.mjs'

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const pages = read('src/modules/settings/PolicySettings.tsx')
const row = read('src/components/ui/SwitchRow.tsx')
const i18n = read('src/i18n/I18n.tsx')

test('the numbering, review and assistant pages offer the settings the server reads, and only those', () => {
  for (const key of [...OPERATIONAL_SETTINGS_IN_EFFECT.review, ...OPERATIONAL_SETTINGS_IN_EFFECT.ai]) assert.match(pages, new RegExp(`\\b${key}\\b`), key)
  for (const key of ['amountThreshold', 'inventoryTolerancePercent', 'riskLevels', 'reviewerRoles', 'capabilities', 'evidenceRequired', 'retainDays', 'sequenceLength']) assert.doesNotMatch(pages, new RegExp(`\\b${key}\\b`), key)
  // What a section stores besides goes back as it was.
  assert.match(pages, /save\(\{ \.\.\.saved, \[key\]: next \}\)/)
  assert.match(pages, /save\(\{ \.\.\.saved!, \.\.\.Object\.fromEntries\(Object\.entries\(values\)\.filter\(\(\[key, value\]\) => value !== stored\[key\]\)\) \}\)/)
  assert.match(pages, /rules\.map\(rule => \(\{ \.\.\.rule, prefix: prefixes\[rule\.id\] \}\)\)/)
})

test('a switch takes effect as it is moved, and goes back with the reason when refused', () => {
  assert.match(row, /type="checkbox" role="switch"/)
  assert.match(row, /aria-labelledby=/)
  assert.match(row, /if \(!busy\) onChange\(event\.target\.checked\)/)
  assert.match(pages, /setMoving\(\{ key, on: next \}\);[\s\S]*?setMoving\(null\);\s*if \(text\) setProblem\(\{ key, text \}\)/)
  // No Save button beside a switch: it belongs to the cards with fields.
  const ai = pages.slice(pages.indexOf('export function AiSettings'))
  assert.doesNotMatch(ai, /FormHead|settings-save/)
})

test('Save and Cancel come with the first change, and a wrong value takes the cursor instead of a greyed button', () => {
  assert.match(pages, /\{dirty \|\| saving \? <div/)
  assert.match(pages, /data-testid="settings-save" className=\{.+?\} disabled=\{saving\}/)
  assert.match(pages, /if \(invalid\(values\)\) \{ focusFirstInvalid\(root\.current\); return; \}/)
  assert.equal(pages.match(/aria-invalid=\{Boolean\(problem\)\}/g).length, 2)
})

test('no note about how the page works, no box in a box', () => {
  assert.doesNotMatch(pages, /auditHint|notInEffect|bg-(?:amber|emerald|red|blue|slate)-50\b|<table|<h1/)
  for (const key of ['auditHint', 'notInEffect', 'policySimulation', 'supplierEmailOn', 'approvedRequestApprovesPoOn']) assert.doesNotMatch(i18n, new RegExp(`"settings\\.${key}"`), key)
  // Each setting's line is one short sentence, in both languages.
  for (const key of ['approvedRequestApprovesPoHelp', 'supplierEmailHelp', 'numberingLine', 'aiModelHelp']) {
    const lines = [...i18n.matchAll(new RegExp(`"settings\\.${key}": "([^"]+)"`, 'g'))].map((match) => match[1])
    assert.equal(lines.length, 2, key)
    for (const line of lines) assert.ok(line.length <= 80 && (line.match(/[.。]/g) || []).length === 1, `${key}: ${line}`)
  }
  // What is sent to the model stays one click away.
  assert.match(pages, /settings\.aiModelData"/)
})

test('a field changed while its card is being saved stays, not saved yet', () => {
  const policies = readFileSync(new URL('../../src/modules/settings/PolicySettings.tsx', import.meta.url), 'utf8')
  assert.match(policies, /setDraft\(now => Object\.fromEntries\(Object\.entries\(now\)\.filter\(\(\[key, value\]\) => value !== values\[key\]\)\)\);/)
  assert.match(policies, /setDraft\(now => \(\{ \.\.\.now, \[key\]: value \}\)\);/)
})
