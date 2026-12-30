import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Source contracts for the second UI review: actions that change records ask
// first, as their siblings do; ids and old formats are not shown; and every
// detail page has one H1 title in the shared page-title style.
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("setting a customer active or inactive asks first, as a supplier does", () => {
  const source = read("src/modules/master-data/StandardMasterTables.tsx");
  assert.match(source, /const confirmDialog = useConfirm\(\)/);
  assert.match(source, /const setStatus = async[\s\S]*?await confirmDialog\.confirm\([\s\S]*?if \(!confirmed\) return;[\s\S]*?\? "activate" : "deactivate"/);
  assert.match(source, /say\(`Set \$\{name\} inactive\?`, `停用 \$\{name\}？`\)/);
  assert.match(source, /\{confirmDialog\.element\}/);
});

test("withdrawing a purchase request from the list asks first", () => {
  const source = read("src/modules/purchase-requests/CanonicalProcurementPanel.tsx");
  assert.match(source, /withdrawTitle: \["Withdraw \{number\}\?", "撤回 \{number\}？"\]/);
  assert.match(source, /action === "withdraw" &&\s*!\(await confirmDialog\.confirm\(\{[\s\S]*?tr\("withdrawTitle"\)[\s\S]*?\}\)\)\s*\)\s*return;[\s\S]*?\/api\/procurement\/requests\/\$\{pr\.id\}\/\$\{action\}/);
});

test("Users & roles names a role change before it applies and shows warehouses by name", () => {
  const source = read("src/modules/settings/AuthorizationWorkbench.tsx");
  assert.match(source, /const assign = async \(user: User, roleId: string, enabled: boolean\) => \{[\s\S]*?await confirmDialog\.confirm\(\{[\s\S]*?`Give \$\{who\} the \$\{what\} role\?`[\s\S]*?`Remove the \$\{what\} role from \$\{who\}\?`[\s\S]*?if \(!confirmed\) return;[\s\S]*?\/api\/authorization\/users\//);
  assert.match(source, /\/api\/master-data\/warehouses/);
  assert.match(source, /String\(row\.name \|\| ""\)\.trim\(\) \|\| String\(row\.code \|\| ""\)\.trim\(\)/);
  assert.match(source, /\$\{warehouseLabel\(scope\.warehouseId\)\} · \$\{accessName\(scope\.accessLevel\)\}/);
  assert.doesNotMatch(source, /\$\{scope\.warehouseId\} ·/);
});

test("Add supplied item is disabled until an item is picked", () => {
  const source = read("src/modules/srm/Page.tsx");
  assert.match(source, /data-testid="add-supplied-item"[\s\S]{0,120}disabled=\{!relationForm\.itemId\}/);
});

test("Supplied items are paged 25 at a time with the shared list pager and the true total", () => {
  const source = read("src/modules/srm/Page.tsx");
  assert.match(source, /const SUPPLIED_ITEM_PAGE_SIZE = 25;/);
  assert.match(source, /usePagedRows\(relationships, SUPPLIED_ITEM_PAGE_SIZE, selected\?\.id \|\| "", "item-page"\)/);
  assert.match(source, /suppliedItems\.pageRows\.map\(\(r, index\) =>/);
  assert.match(source, /<ListPager page=\{suppliedItems\.page\} pageSize=\{SUPPLIED_ITEM_PAGE_SIZE\} total=\{relationships\.length\}[^>]*testId="supplied-item-pager"/);
  // The add-supplied-item row stays above the table.
  assert.ok(source.indexOf('data-testid="add-supplied-item"') < source.indexOf("suppliedItems.pageRows.map"));
});

test("the order and request lists have one search box, and dates behind one button", () => {
  const orders = read("src/modules/purchasing/Page.tsx");
  const search = orders.slice(orders.indexOf("<ListSearchCard"), orders.indexOf("</ListSearchCard>"));
  assert.equal(search.match(/<input /g).length, 1);
  assert.match(search, /<DateRangeFilter label=\{copy\("预计到货"\)\}/);
  const requests = read("src/modules/purchase-requests/CanonicalProcurementPanel.tsx");
  assert.equal(requests.slice(requests.indexOf("<ListSearchCard"), requests.indexOf("</ListSearchCard>")).match(/<input /g).length, 1);
  // Both days are picked from a calendar, not typed as text.
  assert.equal(read("src/components/ui/listFilters.tsx").match(/type="date"/g).length, 2);
});

test("Today says when nothing changed today and words units in the interface language", () => {
  const page = read("src/modules/overview/Page.tsx");
  const copy = read("src/modules/overview/todayCopy.ts");
  assert.match(page, /import \{ unitLabel \} from "\.\.\/\.\.\/i18n\/unitLabels"/);
  assert.match(page, /unitLabel\(unit, t\.language, Number\(value\)\)/);
  assert.match(page, /t\("changesNone"\)/);
  assert.match(page, /t\("changesNoneLast", \{ date: day\(lastChangeDay\) \}\)/);
  assert.doesNotMatch(page, /t\("changesShort", \{ date: day\(today\) \}\)/);
  assert.match(copy, /changesNone: "Nothing changed today"/);
  assert.match(copy, /changesNone: "今天没有更改"/);
});

// They were an array and needed keys; now each stands in its place on the page.
test("contract detail actions are written out, not an unkeyed array", () => {
  const source = read("src/modules/contracts/ContractDetailPage.tsx");
  assert.doesNotMatch(source, /actions\.push\(/);
  for (const action of ["activate", "renew", "edit", "terminate", "delete", "add-file"]) assert.match(source, new RegExp(`data-testid="contract-action-${action}"`));
});

test("detail page titles are one H1 in the shared page-title style", () => {
  const titled = {
    "src/components/document/DocumentShell.tsx": /<h1 className="fc-page-title"[^>]*>\{copy\(title\)\}<\/h1>/,
    "src/modules/finance/SupplierInvoiceScreens.tsx": /<h1 className="fc-page-title"[^>]*>\{data\.invoiceNumber\}<\/h1>/,
    "src/modules/finance/OperationalFinanceO2cWorkbench.tsx": /<h1 className="fc-page-title"[^>]*>\{data\.invoiceNumber\}<\/h1>/,
    "src/modules/procurement/ProcurementDocumentDetailPage.tsx": /<h1 className="fc-page-title"[^>]*data-testid="procurement-document-heading">\{heading\}<\/h1>/,
    "src/modules/sales/OutboundWorkbench.tsx": /<h1 className="fc-page-title">\{data\.order\.orderNumber\}<\/h1>/,
    "src/modules/srm/Page.tsx": /<h1 className="fc-page-title">\{selected\.supplierName\}<\/h1>/,
    // The request's header is the PO's (DocumentShell, design audit U-09).
    "src/modules/purchase-requests/CanonicalProcurementPanel.tsx": /<DocumentShell\s+title=\{numberOf\(selected\)\}/,
    "src/modules/receiving/ReceivingPostingWorkbench.tsx": /<h1 className="fc-page-title">\{grn\.documentNumber\}<\/h1>/,
    // The status beside the title since design audit U-17.
    "src/modules/procurement/CanonicalRfqDetailPage.tsx": /<h1 className="fc-page-title">\{record\.title \|\| rfqNumber\}<\/h1>/,
    "src/modules/procurement/CanonicalRfqComparisonPage.tsx": /<h1 className="fc-page-title">\{comparison\.rfqTitle \|\| rfqNumber\}<\/h1>/,
    "src/components/business/BusinessEntityDetailPage.tsx": /<h1 className="fc-page-title tabular-nums"/,
  };
  for (const [path, pattern] of Object.entries(titled)) assert.match(read(path), pattern, path);
  // The item is the H1 on its own page, an H2 when opened in place under the list's H1.
  const item = read("src/modules/master-data/ItemMasterWorkbench.tsx");
  assert.match(item, /const ItemTitle = onDetailRoute \? "h1" : "h2"/);
  // "Back to items" sits above the card since UI review 9, so the title starts the card.
  assert.match(item, /<ItemTitle className=\{onDetailRoute \? "fc-page-title"/);
});
