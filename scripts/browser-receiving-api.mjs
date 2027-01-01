import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import EmbeddedPostgres from 'embedded-postgres'
import { CUSTOMER_NAMESPACE } from '../server/domain/master-data-commands.mjs'
import { createPrismaClient } from '../server/persistence/prisma-client.mjs'
import { answerLegacySignInThroughEmailLink, productionHarnessMailEnv, productionHarnessMailer } from './test-support/production-harness.mjs'
import { createTempClusterDirectory } from './test-support/temp-cluster.mjs'

const execFileAsync = promisify(execFile)
const root = resolve(import.meta.dirname, '..')
const node = process.execPath
const prismaCli = join(root, 'node_modules', 'prisma', 'build', 'index.js')
const tenantId = 'tenant-receiving-browser'
const email = 'kim@example.com'
const actorId = `USR-${createHash('sha256').update(email).digest('hex').slice(0, 16)}`
const apiPort = Number(process.env.PLAYWRIGHT_API_PORT || 18787)

const freePort = () => new Promise((resolvePort, reject) => {
  const server = createNetServer().on('error', reject)
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolvePort(port)) })
})

const pgPort = await freePort()
const password = `local-${randomUUID()}`
const directory = await createTempClusterDirectory('flowchain-receiving-browser-')
const database = 'flowchain_receiving_browser_test'
const url = `postgresql://flowchain_browser:${encodeURIComponent(password)}@127.0.0.1:${pgPort}/${database}?schema=public`
const pg = new EmbeddedPostgres({ databaseDir: directory, user: 'flowchain_browser', password, port: pgPort, persistent: false, onLog: () => {}, onError: () => {} })
let prisma
let server

async function cleanup() {
  await new Promise((resolveClose) => server?.close(resolveClose) || resolveClose())
  await prisma?.$disconnect().catch(() => {})
  await pg.stop().catch(() => {})
  await rm(directory, { recursive: true, force: true }).catch(() => {})
}

try {
  await pg.initialise(); await pg.start(); await pg.createDatabase(database)
  Object.assign(process.env, { DATABASE_URL: url, DATABASE_URL_TEST: url, FLOWCHAIN_PERSISTENCE_MODE: 'database', FLOWCHAIN_ENABLE_DB_RECEIVING_POSTING: 'true', FLOWCHAIN_ENABLE_DATA_IMPORT: 'true', FLOWCHAIN_STANDING_INSTRUCTIONS: 'true', FLOWCHAIN_DEFAULT_TENANT_ID: tenantId, FLOWCHAIN_ALLOW_LOCAL_ACTOR_BOOTSTRAP: 'false', FLOWCHAIN_LOCAL_SESSION_SECRET: `browser-${randomUUID()}`, FLOWCHAIN_ATTACHMENT_STORAGE_PROVIDER: 'local', FLOWCHAIN_UPLOAD_STORAGE_DIR: join(directory, 'attachments'), FLOWCHAIN_ALLOW_TEST_TEMP_ATTACHMENT_STORAGE: 'true', FLOWCHAIN_COMMIT_SHA: 'receiving-browser-smoke', FLOWCHAIN_BRANCH: 'test/receiving-browser-smoke', FLOWCHAIN_ENABLE_DB_MOBILE_SYNC: 'false', SCM_API_PORT: String(apiPort), ...productionHarnessMailEnv(), NODE_ENV: 'production' })
  await execFileAsync(node, [prismaCli, 'migrate', 'deploy'], { cwd: root, env: process.env, maxBuffer: 10 * 1024 * 1024 })
  prisma = await createPrismaClient(process.env)
  // Sales orders can be written here, as an imported one is shown to refuse it.
  process.env.FLOWCHAIN_ENABLE_DB_OUTBOUND_POSTING = 'true'
  await prisma.tenant.create({ data: { id: tenantId, name: 'Receiving Browser Tenant' } })
  await prisma.user.create({ data: { id: actorId, tenantId, email, name: 'Kim', role: 'manager', jobTitle: 'Supply Chain Manager' } })
  await prisma.warehouse.create({ data: { id: 'browser-warehouse', tenantId, code: 'BROWSER-WH', name: 'Browser Warehouse', status: 'active' } })
  await prisma.userWarehouseScope.create({ data: { id: randomUUID(), tenantId, userId: actorId, warehouseId: 'browser-warehouse', accessLevel: 'operate' } })
  await prisma.item.create({ data: { id: 'browser-item', tenantId, sku: 'BROWSER-SKU', name: 'Browser Item', unit: 'EA' } })
  // The item on the orders the open purchase order import brings in.
  await prisma.item.create({ data: { id: 'browser-import-item', tenantId, sku: 'BROWSER-IMPORT-SKU', name: 'Browser Pallet', unit: 'EA' } })
  // The customer on the past sales orders the sales history import brings in.
  await prisma.runtimeRecord.create({ data: { id: 'browser-import-customer', tenantId, namespace: CUSTOMER_NAMESPACE, recordKey: 'CUST-BROWSER', payload: { id: 'browser-import-customer', code: 'CUST-BROWSER', name: 'Redwood Retail', currency: 'USD', status: 'active' } } })
  // Master data for the purchase request to purchase order click-through.
  await prisma.supplier.create({ data: { id: 'browser-supplier', tenantId, code: 'SUP-BROWSER', name: 'Browser Packaging Supply', status: 'active', metadata: { defaultCurrency: 'USD' } } })
  await prisma.item.create({ data: { id: 'browser-pr-item', tenantId, sku: 'BROWSER-PR-SKU', name: 'Browser Carton', unit: 'EA', preferredSupplierId: 'browser-supplier', metadata: { defaultWarehouseId: 'browser-warehouse', referencePrice: '4.25' } } })
  await prisma.purchaseOrder.create({ data: { id: 'browser-po', tenantId, status: 'issued', supplierName: 'Browser Supplier', currency: 'CNY', lines: { create: [{ id: 'browser-po-line', itemId: 'browser-item', sku: 'BROWSER-SKU', itemName: 'Browser Item', orderedQuantity: '10', receivedQuantity: '0', unit: 'EA' }] } } })
  await prisma.receivingDocument.create({ data: { id: 'browser-grn', tenantId, documentNumber: 'GRN-BROWSER-001', poId: 'browser-po', supplierName: 'Browser Supplier', status: 'receiving', workflowStatus: 'approved', postingStatus: 'unposted', warehouseId: 'browser-warehouse', receiver: 'Receiving Browser Manager', arrivedAt: new Date(), currency: 'CNY', lines: { create: [{ id: 'browser-grn-line', purchaseOrderLineId: 'browser-po-line', itemId: 'browser-item', sku: 'BROWSER-SKU', itemName: 'Browser Item', acceptedQty: '4', rejectedQty: '0', unit: 'EA', warehouseId: 'browser-warehouse', location: 'A-01', locationKey: 'a-01' }] } } })
  // An issued PO for the desktop receive-and-post click-through.
  await prisma.purchaseOrder.create({ data: { id: 'browser-receive-po', tenantId, status: 'issued', receivingBaseStatus: 'issued', supplierId: 'browser-supplier', supplierName: 'Browser Packaging Supply', currency: 'USD', amount: '34', lines: { create: [{ id: 'browser-receive-po-line', itemId: 'browser-item', sku: 'BROWSER-SKU', itemName: 'Browser Item', orderedQuantity: '8', receivedQuantity: '0', unit: 'EA', unitPrice: '4.25', amount: '34' }] } } })
  // A draft PO to edit, submit, have returned and edit again.
  await prisma.purchaseOrder.create({ data: { id: 'browser-draft-po', number: 'PO-202612-0099', tenantId, status: 'draft', supplierId: 'browser-supplier', supplierName: 'Browser Packaging Supply', currency: 'USD', amount: '150', expectedDate: new Date('2027-01-20T12:00:00Z'), lines: { create: [
    { id: 'browser-draft-line-1', itemId: 'browser-item', sku: 'BROWSER-SKU', itemName: 'Browser Item', orderedQuantity: '10', receivedQuantity: '0', unit: 'EA', unitPrice: '10', amount: '100' },
    { id: 'browser-draft-line-2', itemId: 'browser-pr-item', sku: 'BROWSER-PR-SKU', itemName: 'Browser Carton', orderedQuantity: '5', receivedQuantity: '0', unit: 'EA', unitPrice: '10', amount: '50' },
  ] } } })
  // A part-received PO where the rest of one line will not come.
  await prisma.purchaseOrder.create({ data: { id: 'browser-line-close-po', number: 'PO-202612-0098', tenantId, status: 'partially_received', receivingBaseStatus: 'issued', supplierId: 'browser-supplier', supplierName: 'Browser Packaging Supply', currency: 'USD', amount: '150', expectedDate: new Date('2027-01-20T12:00:00Z'), lines: { create: [
    { id: 'browser-line-close-1', itemId: 'browser-item', sku: 'BROWSER-SKU', itemName: 'Browser Item', orderedQuantity: '10', receivedQuantity: '4', unit: 'EA', unitPrice: '10', amount: '100' },
    { id: 'browser-line-close-2', sku: 'BROWSER-LINER', itemName: 'Browser Liner', orderedQuantity: '5', receivedQuantity: '0', unit: 'EA', unitPrice: '10', amount: '50' },
  ] } } })
  // An issued PO that a buyer changes and Kim approves (order revisions).
  await prisma.user.create({ data: { id: 'browser-buyer', tenantId, email: 'buyer@example.com', name: 'Bea Buyer', role: 'buyer', jobTitle: 'Buyer' } })
  await prisma.userWarehouseScope.create({ data: { id: randomUUID(), tenantId, userId: 'browser-buyer', warehouseId: 'browser-warehouse', accessLevel: 'operate' } })
  await prisma.item.create({ data: { id: 'browser-crate', tenantId, sku: 'BROWSER-CRATE', name: 'Browser Crate', unit: 'EA' } })
  await prisma.item.create({ data: { id: 'browser-lid', tenantId, sku: 'BROWSER-LID', name: 'Browser Lid', unit: 'EA' } })
  await prisma.purchaseOrder.create({ data: { id: 'browser-change-po', number: 'PO-202612-0097', tenantId, status: 'partially_received', receivingBaseStatus: 'issued', issuedAt: new Date('2026-12-01T15:00:00Z'), supplierId: 'browser-supplier', supplierName: 'Browser Packaging Supply', currency: 'USD', amount: '150', expectedDate: new Date('2027-01-20T12:00:00Z'), metadata: { targetWarehouseId: 'browser-warehouse' }, lines: { create: [
    { id: 'browser-change-1', itemId: 'browser-crate', sku: 'BROWSER-CRATE', itemName: 'Browser Crate', orderedQuantity: '10', receivedQuantity: '4', unit: 'EA', unitPrice: '10', amount: '100' },
    { id: 'browser-change-2', sku: 'BROWSER-STRAP', itemName: 'Browser Strap', orderedQuantity: '5', receivedQuantity: '0', unit: 'EA', unitPrice: '10', amount: '50' },
  ] } } })
  // An approved order to email: its supplier has an address on record. Ada
  // turns supplier email on and may do nothing else: a second person who could
  // approve would change who approves in the other tests.
  await prisma.user.create({ data: { id: 'browser-settings', tenantId, email: 'ada@example.com', name: 'Ada', role: 'viewer', rolesAssignedAt: new Date() } })
  await prisma.tenantRole.create({ data: { id: 'browser-settings-role', tenantId, roleKey: 'browser-settings', name: 'Settings', permissions: { create: ['settings.workspace.read', 'settings.review_policy.read', 'settings.review_policy.manage'].map((permissionCode) => ({ id: `browser-${permissionCode}`, permissionCode })) } } })
  await prisma.userRoleAssignment.create({ data: { id: 'browser-settings-assignment', tenantId, userId: 'browser-settings', roleId: 'browser-settings-role' } })
  await prisma.supplier.create({ data: { id: 'browser-mail-supplier', tenantId, code: 'SUP-MAIL', name: 'Harbor Mail Supply', status: 'active', metadata: { defaultCurrency: 'USD', email: 'orders@harbor-mail.test', contactName: 'Dana Ruiz' } } })
  await prisma.purchaseOrder.create({ data: { id: 'browser-email-po', number: 'PO-202612-0096', tenantId, status: 'approved', receivingBaseStatus: 'approved', supplierId: 'browser-mail-supplier', supplierName: 'Harbor Mail Supply', currency: 'USD', amount: '150', expectedDate: new Date('2027-01-20T12:00:00Z'), metadata: { targetWarehouseId: 'browser-warehouse' }, lines: { create: [
    { id: 'browser-email-1', itemId: 'browser-crate', sku: 'BROWSER-CRATE', itemName: 'Browser Crate', orderedQuantity: '10', receivedQuantity: '0', unit: 'EA', unitPrice: '10', amount: '100' },
    { id: 'browser-email-2', sku: 'BROWSER-STRAP', itemName: 'Browser Strap', orderedQuantity: '5', receivedQuantity: '0', unit: 'EA', unitPrice: '10', amount: '50' },
  ] } } })
  // An issued order of the same supplier, whose delivery has rejected goods.
  await prisma.purchaseOrder.create({ data: { id: 'browser-reject-po', number: 'PO-202612-0095', tenantId, status: 'issued', receivingBaseStatus: 'issued', issuedAt: new Date('2026-12-01T15:00:00Z'), supplierId: 'browser-mail-supplier', supplierName: 'Harbor Mail Supply', currency: 'USD', amount: '150', expectedDate: new Date('2027-01-20T12:00:00Z'), metadata: { targetWarehouseId: 'browser-warehouse' }, lines: { create: [
    { id: 'browser-reject-1', itemId: 'browser-crate', sku: 'BROWSER-CRATE', itemName: 'Browser Crate', orderedQuantity: '10', receivedQuantity: '0', unit: 'EA', unitPrice: '10', amount: '100' },
    { id: 'browser-reject-2', itemId: 'browser-lid', sku: 'BROWSER-LID', itemName: 'Browser Lid', orderedQuantity: '5', receivedQuantity: '0', unit: 'EA', unitPrice: '10', amount: '50' },
  ] } } })
  // Two items to order now, one of them without a price, for the standing instruction that drafts them.
  const { saveItemSupplier } = await import('../server/domain/master-data-commands.mjs')
  for (const [id, sku, name, referencePrice] of [['browser-tape', 'BROWSER-TAPE', 'Browser Tape', 4], ['browser-film', 'BROWSER-FILM', 'Browser Film', null]]) {
    await prisma.item.create({ data: { id, tenantId, sku, name, unit: 'EA', reorderPoint: 20, orderUpToLevel: 50, metadata: { defaultWarehouseId: 'browser-warehouse' } } })
    await prisma.inventoryBalance.create({ data: { id: `${id}-balance`, tenantId, itemId: id, sku, itemName: name, warehouseId: 'browser-warehouse', warehouseKey: 'browser-warehouse', location: 'A-01', locationKey: 'a-01', onHandQuantity: '5', reservedQuantity: '0', availableQuantity: '5', unit: 'EA' } })
    await saveItemSupplier(prisma, id, null, { supplierId: 'browser-supplier', preferred: true, leadTimeDays: 7, minimumOrderQuantity: 1, referencePrice, currency: 'USD' }, actorId, { tenantId })
  }
  const { createScmServer } = await import('../server/scm-api.mjs')
  // Production mode refuses the email-only sign-in; the harness answers it
  // through a real email-link confirm so the browser specs keep working.
  server = answerLegacySignInThroughEmailLink(createScmServer({ mailer: productionHarnessMailer() }), { prisma, tenantId })
  server.listen(apiPort, '127.0.0.1', () => console.log(`Receiving browser API ready on ${apiPort}`))
} catch (error) {
  console.error(String(error?.stack || error).replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[REDACTED_DATABASE_URL]'))
  await cleanup(); process.exit(1)
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await cleanup(); process.exit(0) })
