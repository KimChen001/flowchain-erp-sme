import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// Round 8 of the UI review: the parts of every page around the content.
// A walk of the main pages at 1440 px and on a 390 px phone found the same
// word three times on top of Today (trail, tab, title), two entries to the
// assistant, tab rows folding onto two lines (ten under Settings, six on a
// phone), column names scrolling away on 50-row lists and Today's tiles drawn
// unlike the cards on every other page.

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')

test('a one-step trail is not shown, and a list page keeps its trail off a phone', async () => {
  const crumb = await read('src/components/navigation/AppBreadcrumb.tsx')
  assert.match(crumb, /if \(items\.length < 2\) return null;/)
  assert.match(crumb, /route\.pageType === "detail" \? "" : "max-sm:hidden"/)
})

test('the assistant has one entry, its button in the top bar', async () => {
  const app = await read('src/app/FlowChainApp.tsx')
  assert.doesNotMatch(app, /\{t\("nav\.ai"\)\}/)
  const panel = await read('src/modules/ai-assistant/Panel.tsx')
  assert.match(panel, /data-testid="ai-assistant-toggle"/)
  // It lay over the bottom right corner until 2026-12-31, on top of
  // "Record payment" and whatever else a page had there.
  assert.match(panel, /createPortal\([\s\S]*ai-assistant-toggle[\s\S]*launcherSlot,\s+\)/)
  assert.doesNotMatch(panel, /fixed bottom-/)
  const header = app.slice(app.indexOf('<header'), app.indexOf('</header>'))
  assert.match(header, /<div ref=\{setAssistantSlot\} className="contents" \/>/)
})

test('the public data note takes no room on a page: the header opens it in a dialog', async () => {
  const note = await read('src/app/PublicDataNote.tsx')
  assert.match(note, /<Modal open onClose=\{onClose\} title=\{t\("publicData\.title"\)\}/)
  assert.doesNotMatch(note, /bg-sky-|localStorage/)
  const app = await read('src/app/FlowChainApp.tsx')
  assert.match(app, /onClick=\{\(\) => setPublicDataOpen\(true\)\}/)
  assert.equal(app.match(/<PublicDataNoteDialog /g)?.length, 1)
})

test('the sidebar and the top bar carry names only, with no colour where nothing needs handling', async () => {
  const app = await read('src/app/FlowChainApp.tsx')
  const sidebar = app.slice(app.indexOf('function renderNavigation('), app.indexOf('function handleLogin('))
  assert.doesNotMatch(sidebar, /AI-powered|nav\.primary"\)\}<|bg-blue-/)
  // A part still in beta says so in the grey of the other names.
  assert.match(sidebar, /style=\{\{ color: A\.sidebarSub \}\}>\s*\{t\("capability\.beta"\)\}/)
  const header = app.slice(app.indexOf('data-testid="mobile-navigation-toggle"'), app.indexOf('data-testid="open-search"'))
  assert.doesNotMatch(header, /bg-(?:amber|sky)-/)
  assert.match(header, /"Local development" : "本地开发"/)
})

test('a page its tab already names is read out, not drawn again (owner 11/13, 12/26)', async () => {
  const shell = await read('src/components/navigation/ModuleShell.tsx')
  assert.ok(shell.includes('const namedByTab = hasTabs && (activeMenuId === route.id && subRoutes.some((item) => item.id === route.id) || NAMED_BY_OWN_SWITCH.has(route.id));'))
  assert.ok(shell.includes('{showPageHeader && namedByTab ? ('))
  assert.ok(shell.includes('<h1 className="sr-only" data-testid="page-title">{routeLabel(route)}</h1>'))
})

test('module tabs stay on one row that scrolls, with arrows from a tablet up', async () => {
  const shell = await read('src/components/navigation/ModuleShell.tsx')
  assert.match(shell, /<div className="fc-subnav-track" ref=\{subnav\.ref\}/)
  assert.match(shell, /data-testid="module-subnav-earlier"/)
  assert.match(shell, /data-testid="module-subnav-more"/)
  // The active tab is brought into view until the reader moves the row.
  assert.match(shell, /if \(moved\.current \|\| !active/)
  const css = await read('src/styles/theme.css')
  assert.match(css, /\.fc-subnav-track \{[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;/)
  assert.match(css, /\.fc-subnav-arrow \{[^}]*hidden[^}]*sm:flex/)
  assert.doesNotMatch(css, /\.fc-module-subnav \{ @apply flex flex-wrap/)
})

test('a long list keeps its column names in view from a tablet up', async () => {
  const css = await read('src/styles/theme.css')
  const block = css.slice(css.indexOf('@media screen and (min-width: 640px) {'))
  assert.match(block, /\.overflow-x-auto:has\(> table\[data-list-cards\]\) \{\s*max-height: calc\(100dvh - 120px\);/)
  assert.match(block, /> thead > tr > th \{\s*position: sticky;\s*top: 0;\s*z-index: 30;/)
  // Above the sticky first and Actions cells, below an open row menu's cell (50).
  const menu = await read('src/components/ui/listLayout.tsx')
  assert.match(menu, /cell\.style\.zIndex = "50"/)
})

test('cut-off text in a list shows in full on hover', async () => {
  const table = await read('src/components/ui/workbenchTable.ts')
  assert.match(table, /tables\.forEach\(labelListTable\);\s*titleTruncatedText\(element\);/)
  assert.match(table, /if \(node\.title && node\.dataset\.autoTitle !== "true"\) continue;/)
})

test("Today's tiles are drawn like the cards on the list pages", async () => {
  const page = await read('src/modules/overview/Page.tsx')
  // Count first, then its name, as ActionableMetricCard reads.
  // The count reads "—" until Today has loaded (UI review 10).
  assert.match(page, /<div className=\{TILE_VALUE\}>\{overview \? tile\.value : "—"\}<\/div>\s*<div className="fc-label relative"/)
})

test('a page that is not available here always offers a way on', async () => {
  const app = await read('src/app/FlowChainApp.tsx')
  // Frozen and turned-off parts lead to their module's first page, or Today.
  // Menus & modules cannot turn a feature on yet, so it is not offered.
  assert.match(app, /const moduleHome = home && home\.id !== route\.id && canOpenRoute\(home\.id\) \? home : null;/)
  assert.doesNotMatch(app, /blocked-route-settings/)
  assert.match(app, /"This part of FlowChain is not available\."[^\n]*\n\s*\{blockedRouteLinks\(activeRoute\)\}/)
  assert.match(app, /"You have access, but this feature is turned off for this workspace\."[^\n]*\n\s*\{blockedRouteLinks\(activeRoute\)\}/)
})

test('shared list and form buttons are 36 px tall on a phone, and a list of one page has no pager', async () => {
  const list = await read('src/components/ui/listLayout.tsx')
  for (const tone of ['bg-slate-50', 'bg-blue-50', 'bg-blue-600']) assert.ok(list.includes(`inline-flex h-8 items-center gap-1.5 rounded-lg ${tone} px-3 max-sm:h-9`), tone)
  const form = await read('src/components/ui/formLayout.tsx')
  assert.ok(form.includes('text-blue-600 hover:underline max-sm:min-h-9'), 'back link')
  assert.ok(/aria-label=\{remove\.label\}[\s\S]{0,400}?max-sm:flex max-sm:h-9 max-sm:w-9/.test(form), 'line remove button')
  assert.match(await read('src/app/FlowChainApp.tsx'), /data-testid="public-data-pill"\s+aria-haspopup="dialog"\s+className="[^"]*max-sm:h-9 max-sm:w-9/)
  const pager = await read('src/modules/procurement/listPaging.tsx')
  // "Page 1 of 1" between two buttons that do nothing told a reader nothing;
  // a page past the last one keeps the way back.
  assert.ok(pager.includes('if (total <= 0 || (pages === 1 && page <= 1)) return null'))
})

test("a customer's issued invoices read where their payment stands, as on the invoice page", async () => {
  const page = await read('src/components/business/CustomerRelatedRecords.tsx')
  assert.ok(page.includes('const shownInvoiceStatus = (invoice: { status: string; paymentStatus?: string | null }) => (invoice.status === "issued" && invoice.paymentStatus ? invoice.paymentStatus : invoice.status);'))
  assert.ok(page.includes('settled: ["Paid", "已结清"],'))
  assert.ok(page.includes('label={pair(INVOICE_STATUS[shownInvoiceStatus(invoice)], shownInvoiceStatus(invoice))}'))
})

test("an order's invoices read where their payment stands too", async () => {
  const read_ = await read('server/domain/outbound-workbench-read-service.mjs')
  assert.ok(read_.includes('paymentStatus: customerInvoicePaymentStatus(invoice.status, obligationPaymentState(invoice.receivableObligation)),'))
  assert.ok(read_.includes('select: { id: true, invoiceNumber: true, status: true, shipmentId: true, receivableObligation: { select: OBLIGATION_STATE_SELECT } },'))
  const page = await read('src/modules/sales/OutboundWorkbench.tsx')
  assert.ok(page.includes('const code = invoice.status === "issued" && invoice.paymentStatus ? invoice.paymentStatus : invoice.status;'))
  assert.ok(page.includes('<span className="text-xs text-slate-500">{invoiceStatus(invoice)}</span>'))
})

test('close buttons and a record page trail are 36 px tall on a phone', async () => {
  assert.match(await read('src/components/ui/ConfirmDialog.tsx'), /aria-label=\{say\("close"\)\}[^>]*max-sm:h-9 max-sm:w-9/)
  assert.match(await read('src/components/ui/index.tsx'), /aria-label=\{copy\("关闭"\)\}[^>]*max-sm:h-9 max-sm:w-9/)
  assert.match(await read('src/components/navigation/AppBreadcrumb.tsx'), /rounded max-sm:min-h-9/)
})

test('an icon beside wrapping text keeps its size', async () => {
  const theme = await read('src/styles/theme.css')
  assert.match(theme, /svg\.lucide \{\s*flex-shrink: 0;\s*\}/)
})
