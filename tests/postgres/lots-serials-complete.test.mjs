import test from 'node:test'
import assert from 'node:assert/strict'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDbInventoryReadRepository } from '../../server/repositories/db-inventory-read-repository.mjs'

// The lot, serial and exception pages got the 500 records changed last, and a
// search looked only through as many of them as it was to return.
const tenantId = 'tenant-lots-serials'
const old = new Date('2026-02-03T12:00:00Z')
const range = (count) => Array.from({ length: count }, (_, index) => String(index + 1).padStart(4, '0'))

test('a lot, serial number or exception is listed and found however long ago it changed', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run with scripts/run-postgres-test-files.mjs')
  const prisma = await createPrismaClient(process.env)
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId } })
    const rows = (kind, extra = {}) => [
      ...range(501).map((n) => ({ id: `LS-${kind}-${n}`, tenantId, sku: 'SKU-1', warehouseId: 'WH-1', ...extra })),
      { id: `LS-${kind}-OLDEST`, tenantId, sku: 'SKU-OLD', warehouseId: 'WH-1', updatedAt: old, ...extra },
      { id: `LS-${kind}-AWAY`, tenantId, sku: 'SKU-OLD', warehouseId: 'WH-2', updatedAt: old, ...extra },
    ]
    await prisma.inventoryLot.createMany({ data: rows('LOT') })
    await prisma.inventorySerial.createMany({ data: rows('SN') })
    await prisma.inventoryException.createMany({ data: rows('IEX', { type: 'count_variance' }) })

    const repository = createDbInventoryReadRepository({ prisma, env: process.env })
    for (const [method, id, oldest] of [['listLots', 'lotId', 'LS-LOT-OLDEST'], ['listSerials', 'serialId', 'LS-SN-OLDEST'], ['listExceptions', 'id', 'LS-IEX-OLDEST']]) {
      // The reader's warehouse only, and all of it.
      const listed = await repository[method]({ tenantId, warehouseIds: ['WH-1'] })
      assert.equal(listed.length, 502, method)
      assert.equal(listed.at(-1)[id], oldest)
      // The limit is on what is returned, not on what is searched.
      const found = await repository[method]({ tenantId, warehouseIds: ['WH-1'], q: 'sku-old', limit: 5 })
      assert.deepEqual(found.map((row) => row[id]), [oldest], method)
      assert.equal((await repository[method]({ tenantId, limit: 5 })).length, 5, method)
      assert.deepEqual(await repository[method]({ tenantId, warehouseIds: [] }), [], method)
    }
  } finally {
    await prisma.$disconnect()
  }
})
