import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { analyticsSentence } from '../../src/modules/reports/analyticsCopy.ts'

const read = (path) => readFileSync(new URL(`../../src/modules/${path}`, import.meta.url), 'utf8')

test('a report list drawn whole gives its number once', () => {
  assert.equal(analyticsSentence('detailCount', 'en-US', { shown: '15', total: '61' }, 61), 'Showing 15 of 61 records')
  assert.equal(analyticsSentence('detailCount', 'en-US', { shown: '12', total: '12' }, 12), '12 records')
  assert.equal(analyticsSentence('detailCount', 'en-US', { shown: '1', total: '1' }, 1), '1 record')
  assert.equal(analyticsSentence('detailCount', 'en-US', { shown: '0', total: '0' }, 0), '0 records')
  assert.equal(analyticsSentence('detailCount', 'zh-CN', { shown: '12', total: '12' }, 12), '共 12 条记录')
  assert.equal(analyticsSentence('detailCount', 'zh-CN', { shown: '15', total: '61' }, 61), '显示 15 条，共 61 条记录')
})

// "3 contracts, 3 shown" said the same number twice above every list that fits
// on one page.
test('contracts, suppliers and issues say how many are shown only when some are not', () => {
  for (const [path, noun] of [['contracts/ContractsListPage.tsx', 'contract'], ['contracts/SupplierContractsPanel.tsx', 'contract'], ['srm/SupplierEvaluationPage.tsx', 'supplier'], ['srm/SupplierRisksPage.tsx', 'issue']]) {
    const page = read(path)
    assert.match(page, new RegExp(`\\.length === [\\w.]+ \\? \\([\\w.]+ === 1 \\? "1 ${noun}" : "\\{total\\} ${noun}s"\\) : `), path)
  }
})

test('the count has its words in both languages', () => {
  const contracts = read('contracts/contractCopy.ts'), suppliers = read('srm/supplierCopy.ts')
  for (const key of ["'{total} contracts':", "'1 contract':"]) assert.ok(contracts.includes(key), key)
  for (const key of ["'{total} suppliers':", "'1 supplier':", "'{total} issues':", "'1 issue':"]) assert.ok(suppliers.includes(key), key)
})
