import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The Demand & forecast page under Inventory (owner 12/21: "Build it"): one
// item's weekly shipments, next week's forecast and how recent forecasts
// compared with what shipped, read from GET /api/inventory/demand/:itemId.

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const page = read('src/modules/inventory/ItemDemandPage.tsx')
const copy = read('src/modules/inventory/itemDemandCopy.ts')
const registry = read('src/app/routeRegistry.tsx')
const app = read('src/app/FlowChainApp.tsx')
const manifest = read('src/app/routes/route-manifest.ts')
const reorder = read('src/modules/inventory/ReorderListPage.tsx')
const reorderCopy = read('src/modules/inventory/reorderListCopy.ts')

test('the page sits under Inventory, behind stock read access, and loads on its own', () => {
  assert.ok(registry.includes('id: "inventory:demand",\n    path: "/app/inventory/demand",'))
  assert.ok(registry.includes('panelId: "inventory-demand",'))
  assert.ok(read('src/i18n/workspaceCopy.ts').includes("'需求与预测': 'Demand & forecast'"))
  assert.ok(manifest.includes('inventory:reorder inventory:demand inventory:lots inventory:serials inventory:bins inventory:exceptions inventory:operations'))
  // The chart library stays out of the main bundle.
  assert.ok(app.includes('const ItemDemandPage = React.lazy(() => import("../modules/inventory/ItemDemandPage"));'))
  assert.ok(app.includes('"inventory-demand": <ItemDemandPage />,'))
  // The product route guard keeps /app/forecast closed; this page is not there.
  assert.ok(!registry.includes('"/app/forecast'))
})

test('it reads one item at a time and keeps the item in the address', () => {
  // The weeks first, then the forecast, which takes the model a few seconds.
  assert.ok(page.includes('const path = `/api/inventory/demand/${encodeURIComponent(itemId)}`;'))
  assert.ok(page.includes('apiJson<Demand>(`${path}?forecast=0`)'))
  assert.ok(page.includes('apiJson<Demand>(path)'))
  assert.ok(page.includes('{forecastLoading && <p'))
  assert.ok(page.includes('const itemId = searchParams.get("item") || "";'))
  assert.ok(page.includes('onClick={() => setParams({ item: item.id, q: "" })}'))
  // Reorder points come from the reorder list's own endpoints, read only.
  assert.ok(page.includes('apiJson<ReorderListReply>("/api/inventory/reorder-list")'))
  assert.ok(page.includes('apiJson<ReorderForecastReply>("/api/inventory/reorder-list/forecast")'))
  assert.ok(!/method: "(PATCH|POST|PUT|DELETE)"/.test(page))
})

test('a missing forecast is explained, never left blank', () => {
  for (const reason of ['not_configured', 'not_enough_history', 'forecast_unavailable', 'history_truncated', 'warehouse_scope']) assert.ok(page.includes(`${reason}: "reason`), reason)
  assert.ok(page.includes('{reasonText && <p className="text-sm" style={{ color: A.sub }} data-testid="item-demand-reason">{reasonText}</p>}'))
})

test('every line has an English and a Chinese text, and the reorder list links here', () => {
  const keys = (language) => {
    const start = copy.indexOf(`"${language}": {`)
    const end = copy.indexOf('\n  },', start)
    return [...copy.slice(start, end).matchAll(/^    (\w+):/gm)].map((match) => match[1])
  }
  assert.ok(keys('en-US').length > 30)
  assert.deepEqual(keys('zh-CN'), keys('en-US'))
  assert.ok(reorder.includes('const demandHref = (itemId: string) => `/app/inventory/demand?item=${encodeURIComponent(itemId)}`;'))
  // The daily demand figure is the link, so the row keeps its height.
  assert.equal(reorder.split('<Link to={demandHref(row.itemId)}').length - 1, 2)
  assert.ok(reorder.includes('<span className="sr-only"> · {t("demandLink")}</span></Link>'))
  assert.ok(reorderCopy.includes('demandLink: "Weekly demand",'))
  assert.ok(reorderCopy.includes('demandLink: "每周需求",'))
})
