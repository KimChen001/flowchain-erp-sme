import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dirname, '..', '..')

function readSource(...parts) {
  return fs.readFileSync(path.join(repoRoot, ...parts), 'utf8')
}

test('sales order list exposes the canonical order number as a business link', () => {
  const source = readSource('src', 'modules', 'sales', 'OutboundWorkbench.tsx')

  assert.match(source, /BusinessEntityLink entityType="sales_order" entityId=\{row\.id\}/)
  assert.match(source, /\{row\.orderNumber\}/)
  // The number opens the order, and so does a click on its row: no View button.
  assert.doesNotMatch(source, />\s*\{copy\("查看"\)\}\s*<\/Link>/)
  assert.match(source, /销售订单查询/)
})

test('sales detail presents business-facing Chinese section names', () => {
  const source = readSource('src', 'modules', 'sales', 'OutboundWorkbench.tsx')

  for (const label of ['发货与发票', '时间线', '履约一致性检查', '分配与库存流水']) {
    assert.match(source, new RegExp(label))
  }
  // The order's records are named once: no chips that repeat the sections.
  for (const removedLabel of ['关联记录', '一致性检查与辅助说明', 'Smart Links', 'Evidence Timeline', 'Outbound Reconciliation', 'Reconciliation & AI Explain']) {
    assert.doesNotMatch(source, new RegExp(removedLabel))
  }
})

test('shipment risks name the shortage and open the order; an order\'s records are on its own page', () => {
  const source = readSource('src', 'modules', 'sales', 'Page.tsx')

  assert.match(source, /交付风险查询/)
  assert.match(source, /缺口指尚未预留或发货的数量。展开订单可查看能补上缺口的现货和在途采购。/)
  // The evidence page listed the orders a third time for records the order page shows.
  assert.doesNotMatch(source, /证据|sales\/evidence|evidence-graph/)
  assert.match(source, /EntityLink kind="sales_order"/)
  assert.match(source, /EntityLink kind="item" id=\{line\.itemId\}/)
  assert.doesNotMatch(source, /EntityLink kind="item" id=\{order\.sku\}/)
  assert.doesNotMatch(source, /客户订单 → SKU → 库存可用量 → 采购订单 → 供应商 → 收货单/)
})

test('sales order detail confirms a hold and shows unit prices as money', () => {
  const source = readSource('src', 'modules', 'sales', 'OutboundWorkbench.tsx')

  // Hold asks first, as Cancel order does; it never posts from the click.
  assert.match(source, /const dialog = useConfirm\(\)/)
  assert.match(source, /async function holdOrder\(\)[\s\S]*?await dialog\.confirm\([\s\S]*?if \(confirmed\) await lifecycle\("hold"\)/)
  assert.match(source, /testId: "hold-sales-order", label: copy\("暂停订单"\), run: \(\) => void holdOrder\(\)/)
  assert.doesNotMatch(source, /\(\) => void lifecycle\("hold"\)/)
  assert.match(source, /\{dialog\.element\}/)
  // "Unit price $180.00", not "Unit price 180 USD".
  assert.match(source, /say\("Unit price", "单价"\)\} \$\{formatLocaleAmount\(Number\(line\.unitPrice\), data\.order\.currency, locale/)
  assert.doesNotMatch(source, /formatQuantity\(line\.unitPrice\)/)
})
