import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// A record opened from another record says where its reader was; its Back goes
// there, on every detail page. Without it, Back goes to the list.
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')

test('every detail page\'s Back reads where the reader came from by one rule', () => {
  const rule = read('src/components/navigation/returnTo.ts')
  // Only a page of this app, never the page itself.
  assert.ok(rule.includes('if (!to.startsWith("/app/") || !label || to.split("?")[0] === pathname) return null;'))
  const list = read('src/modules/procurement/BackToListLink.tsx')
  assert.ok(list.includes('const cameFrom = useCameFrom();'))
  assert.ok(list.includes('<Link to={cameFrom?.to || listAddress(to)}'))
  assert.ok(list.includes('{cameFrom?.label || label[language === "en-US" ? 0 : 1]}'))
  const items = read('src/components/navigation/useDetailBack.ts')
  assert.ok(items.includes('navigate(cameFrom?.to || listAddress(listPath))'))
})

test('an RFQ and its request open each other and their orders with the way back', () => {
  assert.ok(read('src/modules/procurement/RfqPurchaseOrderAction.tsx').includes('${encodeURIComponent(id)}${returnQuery()}`'))
  const panel = read('src/modules/purchase-requests/CanonicalProcurementPanel.tsx')
  assert.ok(panel.includes('<BusinessEntityLink entityType="rfq" entityId={selected.linkedRfq}'))
  assert.ok(panel.includes('<BusinessEntityLink key={id} entityType="purchase_order" entityId={id} />'))
})
