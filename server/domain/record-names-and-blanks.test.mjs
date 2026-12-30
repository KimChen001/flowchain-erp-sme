// What a record is called and what its page leaves out (UI check 12/23): a
// link shows the number people read, not the stored id; the item page leaves
// out blank descriptive fields.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (path) => readFile(resolve(root, path), 'utf8')

async function load(contents) {
  const directory = await mkdtemp(join(tmpdir(), 'flowchain-record-names-'))
  const result = await build({ stdin: { contents, resolveDir: root, loader: 'tsx', sourcefile: 'entry.tsx' }, bundle: true, platform: 'node', format: 'cjs', write: false, jsx: 'automatic', define: { 'import.meta.env.DEV': 'false' }, logLevel: 'silent', loader: { '.css': 'empty', '.svg': 'empty', '.png': 'empty' } })
  const file = join(directory, 'entry.cjs')
  await writeFile(file, result.outputFiles[0].text)
  try { return (await import(pathToFileURL(file).href)).default } finally { await rm(directory, { recursive: true, force: true }) }
}

test('a link shows the number it is given for any kind of record, and the id only without one', async () => {
  const { html } = await load(`
    import { renderToStaticMarkup } from 'react-dom/server'
    import { MemoryRouter } from 'react-router'
    import { EntityLink } from './src/components/business/EntityLink'
    export const html = (props) => renderToStaticMarkup(<MemoryRouter><EntityLink {...props} /></MemoryRouter>)
  `)
  const uuid = '656dde2d-0701-4b90-b085-d025ba972408'
  const invoice = html({ kind: 'supplier_invoice', id: uuid, number: 'INV-SUP-22-0049' })
  assert.match(invoice, />INV-SUP-22-0049<\/a>/)
  assert.match(invoice, new RegExp(`href="/app/procurement/bills/${uuid}"`))
  assert.match(html({ kind: 'purchase_order', id: 'PO-A', number: 'PO-202611-0030' }), />PO-202611-0030<\/a>/)
  assert.match(html({ kind: 'supplier_invoice', id: 'INV-1' }), />INV-1<\/a>/)
  assert.match(html({ kind: 'supplier', id: 'SUP-1', children: 'Acme' }), />Acme<\/a>/)
})

test('the item page leaves out blank descriptive fields and keeps the replenishment ones', async () => {
  const { itemPageFields } = await load(`export { itemPageFields } from './src/modules/master-data/ItemMasterWorkbench.tsx'`)
  const blank = { sku: 'SKU-1', itemName: 'Valve', itemType: 'finished_good', category: 'Valves', baseUnit: 'EA', purchaseUnit: '', brand: ' ', barcode: '', comments: undefined, safetyStock: null, reorderPoint: null }
  const keys = itemPageFields(blank).map(([key]) => key)
  assert.deepEqual(keys, ['itemType', 'category', 'baseUnit', 'purchaseUnit', 'defaultWarehouseId', 'safetyStock', 'reorderPoint', 'minimumOrderQuantity', 'purchaseLeadTimeDays'])
  // Refinements few items have, and a purchase unit that says the base unit again.
  assert.deepEqual(itemPageFields({ ...blank, purchaseUnit: 'EA', lotSize: 12 }).map(([key]) => key).filter((key) => ['purchaseUnit', 'orderUpToLevel', 'lotSize'].includes(key)), ['lotSize'])
  assert.ok(itemPageFields({ ...blank, brand: 'Acme' }).some(([key]) => key === 'brand'), 'a filled one is shown')
})

test('a quotation is named by its supplier, and a customer invoice line ends with its amount', async () => {
  const rfq = await read('src/modules/procurement/CanonicalRfqDetailPage.tsx')
  assert.doesNotMatch(rfq, /Quotation ID/)
  assert.doesNotMatch(rfq, /<td[^>]*>\{quotation\.id\}<\/td>/)
  const invoice = await read('src/modules/finance/OperationalFinanceO2cWorkbench.tsx')
  const head = invoice.slice(invoice.indexOf('data-testid="customer-invoice-lines"')).match(/<thead>[\s\S]*?<\/thead>/)[0]
  assert.deepEqual([...head.matchAll(/t\("finance\.(\w+)"\)/g)].map((match) => match[1]), ['quantity', 'unitPrice', 'tax', 'amount'])
})
