import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { worthFiltering } from '../../src/lib/worthFiltering.ts'

test('a filter is offered when choosing could narrow the list, or when it is in use', () => {
  assert.equal(worthFiltering([]), false)
  assert.equal(worthFiltering(['GBP']), false)
  assert.equal(worthFiltering(['GBP', 'GBP', 'GBP']), false)
  assert.equal(worthFiltering(['GBP', 'USD']), true)
  // Some records have none: choosing the one category there is leaves them out.
  assert.equal(worthFiltering(['Giftware', null]), true)
  assert.equal(worthFiltering(['Giftware', undefined, '']), true)
  // None has a value: nothing to choose.
  assert.equal(worthFiltering([null, undefined, '']), false)
  // A link chose it: it stays, so it can be taken off.
  assert.equal(worthFiltering(['GBP'], 'GBP'), true)
  assert.equal(worthFiltering([], 'USD'), true)
})

test('the lists whose filters take their choices from the records ask it first', () => {
  for (const [file, times] of Object.entries({
    'finance/OperationalFinanceO2cWorkbench.tsx': 1,
    'inventory/Page.tsx': 3,
    'inventory/InventoryOperationsWorkbench.tsx': 1,
    'master-data/BinListPage.tsx': 1,
    'master-data/ItemMasterWorkbench.tsx': 2,
    'master-data/Page.tsx': 1,
    'procurement/ReceivingListPage.tsx': 2,
    'srm/Page.tsx': 1,
  })) {
    const source = readFileSync(new URL(`../../src/modules/${file}`, import.meta.url), 'utf8')
    assert.equal(source.match(/worthFiltering\(/g)?.length, times, file)
  }
})
