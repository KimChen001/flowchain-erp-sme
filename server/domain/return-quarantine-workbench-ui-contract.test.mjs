import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");
const page = (name) => read(`src/modules/inventory/returns/${name}.tsx`);

test("return pages keep their addresses, their read-only state and their checks", async () => {
  const [create, request, approval, posting, lists, kit, readService, routes, app, packageJson, workflow, browser] =
    await Promise.all([
      page("ReturnCreate"),
      page("ReturnRequestDetail"),
      page("ReturnAuthorizationDetail"),
      page("ReturnPostingDetail"),
      page("ReturnLists"),
      page("returnsKit"),
      read("server/domain/supplier-return-read-service.mjs"),
      read("src/app/routeRegistry.tsx"),
      read("src/app/FlowChainApp.tsx"),
      read("package.json"),
      read(".github/workflows/receiving-postgres.yml"),
      read("tests/browser/returns-quarantine.spec.ts"),
    ]);
  assert.match(create, /return-request-create/);
  assert.match(request, /return-request-workbench/);
  assert.match(approval, /return-authorization-workbench/);
  assert.match(posting, /return-posting-workbench/);
  assert.match(posting, /return-reconciliation/);
  assert.match(lists, /quarantine-inventory-workbench/);
  assert.match(kit, /returns-readonly/);
  assert.match(readService, /crossLineNettingAllowed:\s*false/);
  assert.match(readService, /lineIsolation:\s*true/);
  for (const path of [
    "/app/inventory/returns",
    "/app/inventory/returns/requests",
    "/app/inventory/returns/authorizations",
    "/app/inventory/returns/postings",
    "/app/inventory/quarantine",
  ])
    assert.match(routes, new RegExp(path.replaceAll("/", "\\/")));
  assert.match(app, /returns-quarantine/);
  assert.match(packageJson, /test:browser:returns-quarantine/);
  assert.match(workflow, /npm run test:browser:returns-quarantine/);
  for (const marker of [
    "returns-browser-available-source",
    "returns-browser-quarantine",
    "viewer@example.com",
    "readonly@example.com",
  ])
    assert.match(browser, new RegExp(marker));
});

test("nobody types a return's number, and no page asks for one", async () => {
  for (const name of ["ReturnCreate", "ReturnRequestDetail", "ReturnExecution"]) {
    const source = await page(name);
    assert.doesNotMatch(source, /(requestNumber|authorizationNumber|postingNumber):/, name);
  }
});

test("a return starts from the document that moved the goods", async () => {
  const [action, receiving, outbound, purchasing, sales] = await Promise.all([
    read("src/components/business/ReturnAction.tsx"),
    read("src/modules/receiving/ReceivingPostingWorkbench.tsx"),
    read("src/modules/sales/OutboundWorkbench.tsx"),
    read("src/modules/procurement/Page.tsx"),
    read("src/modules/sales/Page.tsx"),
  ]);
  // Hidden while returns are off or the role may not start one.
  assert.match(action, /returns\.request\.create/);
  assert.match(action, /returns\.customer_request\.manage/);
  assert.match(action, /canOpenRoute\("inventory:return-request-new"\)/);
  // Also on an imported receipt: opening stock counts its goods, and the
  // server takes the return.
  assert.match(receiving, /postingStatus === 'posted' && <ReturnAction receiptId=/);
  assert.match(outbound, /\{posted && <ReturnAction shipmentId=/);
  assert.match(purchasing, /<ReturnList kind="requests" only="supplier_return" \/>/);
  assert.match(sales, /<ReturnList kind="requests" only="customer_return" \/>/);
});
