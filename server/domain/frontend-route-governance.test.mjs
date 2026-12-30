import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { permissionCodeSet } from "../auth/permission-catalog.mjs";

let vite;
let routes;
let registry;
let invariants;
let manifest;
let fulfillment;

before(async () => {
  vite = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  registry = await vite.ssrLoadModule("/src/app/routeRegistry.tsx");
  invariants = await vite.ssrLoadModule("/src/app/routes/route-invariants.ts");
  manifest = await vite.ssrLoadModule("/src/app/routes/route-manifest.ts");
  fulfillment = await vite.ssrLoadModule("/src/modules/procurement/OrderFulfillmentLinesPage.tsx");
  routes = registry.appRouteRegistry;
});

after(async () => {
  await vite?.close();
});

test("frontend route manifest satisfies authority invariants", () => {
  assert.equal(routes.length, 162);
  assert.deepEqual(
    invariants.validateRouteManifest(routes, { permissionCatalog: permissionCodeSet }),
    [],
  );
  assert.equal(new Set(routes.map((route) => route.id)).size, routes.length);
  assert.equal(new Set(routes.map((route) => route.path)).size, routes.length);
  assert.ok(routes.every((route) => route.owner));
  assert.ok(routes.every((route) => route.directAccessBehavior));
});

test("route classification is explicit, exhaustive, and fail closed", () => {
  assert.equal(
    [...Object.values(manifest.routeClassificationIds)].reduce(
      (total, routeIds) => total + routeIds.size,
      0,
    ),
    162,
  );
  assert.throws(
    () =>
      manifest.authorityForRoute({
        id: "forgotten:new-route",
        path: "/app/forgotten",
        moduleId: "forgotten",
        moduleLabel: "Forgotten",
        label: "Forgotten",
        order: 999,
      }),
    /unclassified route: forgotten:new-route/,
  );
  assert.throws(
    () => manifest.buildRouteManifest(routes.filter((route) => route.id !== "overview:ai")),
    /classification policy references nonexistent route: overview:ai/,
  );
});

test("normal SME navigation is deterministic and excludes non-product surfaces", () => {
  const first = invariants.primaryNavigationRoutes(routes);
  const second = invariants.primaryNavigationRoutes(routes);
  assert.deepEqual(
    first.map((route) => route.id),
    [
      "overview",
      "procurement",
      "procurement:receiving",
      "inventory",
      "sales",
      "master-data:suppliers",
      "contracts",
      "master-data:items",
      "master-data",
      "finance",
      "reports",
      "universal-intake",
      "review-actions",
    ],
  );
  const finance = first.find((route) => route.id === "finance");
  assert.equal(finance.requiredCapability, "finance");
  assert.equal(finance.requiredPermission, "finance.overview.read");
  assert.equal(finance.defaultChildId, "finance:overview");
  assert.equal(
    invariants.isRouteVisibleInNavigation(finance, "PRIMARY", {
      capabilityLoadState: "ready",
      enabledCapabilityIds: new Set(),
      authorizationLoadState: "ready",
      effectivePermissionCodes: new Set(["finance.overview.read"]),
    }),
    false,
    "Finance stays out of navigation while its capability is off",
  );
  assert.equal(
    invariants.isRouteVisibleInNavigation(finance, "PRIMARY", {
      capabilityLoadState: "ready",
      enabledCapabilityIds: new Set(["finance"]),
      authorizationLoadState: "ready",
      effectivePermissionCodes: new Set(["finance.overview.read"]),
    }),
    true,
  );
  assert.deepEqual(
    second.map((route) => route.id),
    first.map((route) => route.id),
  );
  assert.ok(
    first.every(
      (route) =>
        !["LEGACY", "INTERNAL", "FROZEN"].includes(route.classification),
    ),
  );
  for (const route of first.filter((candidate) => !candidate.parentId)) {
    const hasChild = routes.some((candidate) => candidate.parentId === route.id);
    if (!hasChild) continue;
    assert.equal(route.entryBehavior, "redirect-to-default-child");
    assert.notEqual(route.defaultChildId, route.id);
  }
});

test("capability and permission metadata remain declarative boundaries", () => {
  const extensions = routes.filter(
    (route) => route.classification === "EXTENSION",
  );
  assert.ok(extensions.length > 0);
  assert.ok(extensions.every((route) => route.requiredCapability));

  const procurement = routes.find((route) => route.id === "procurement");
  assert.equal(procurement.requiredPermission, "procurement.purchase_order.read");
  assert.ok(
    invariants
      .primaryNavigationRoutes(routes)
      .some((route) => route.id === procurement.id),
    "navigation metadata must not impersonate runtime authorization",
  );
  for (const [id, capability] of [
    ["finance:bank-statements", "bank-statement-reconciliation"],
    ["finance:bank-reconciliation", "bank-statement-reconciliation"],
  ]) {
    const route = routes.find((candidate) => candidate.id === id);
    assert.equal(route.classification, "EXTENSION", id);
    assert.equal(route.requiredCapability, capability, id);
  }
  // Owner decision: internal settlement, cashbook and the settlement workflow
  // are frozen. They keep their capability mapping but are never reachable.
  for (const [id, capability] of [
    ["finance:reconciliation", "cashbook"],
    ["finance:reconciliation-detail", "cashbook"],
    ["finance:settlement", "internal-settlement"],
    ["finance:settlement-detail", "internal-settlement"],
    ["mobile-operations:settlement-detail", "mobile-operations"],
    // The sales delivery and receipt pages listed an always-empty static
    // array and their "New" form saved nothing; shipments stay on the sales
    // order and shipment pages.
    ["sales:delivery", "sales-shipment-draft"],
    ["sales:delivery:new", "sales-shipment-draft"],
    ["sales:delivery:edit", "sales-shipment-draft"],
    ["sales:delivery-detail", "sales-shipment-draft"],
    ["sales:receipts", "sales-shipment-posting"],
    ["sales:receipts:new", "sales-shipment-posting"],
    ["sales:receipt-detail", "sales-shipment-posting"],
  ]) {
    const route = routes.find((candidate) => candidate.id === id);
    assert.equal(route.classification, "FROZEN", id);
    assert.equal(route.directAccessBehavior, "FROZEN_UNAVAILABLE", id);
    assert.equal(route.navigationVisibility, "HIDDEN", id);
    assert.equal(route.requiredCapability, capability, id);
  }
  assert.equal(
    routes.find((route) => route.id === "procurement:order-lines").requiredPermission,
    "procurement.purchase_order.read",
  );
  for (const id of ["procurement:bills", "procurement:bill-new", "procurement:bill-detail"])
    assert.equal(
      routes.find((route) => route.id === id).requiredPermission,
      "finance.supplier_invoice.read",
      id,
    );
  for (const id of ["sales:invoices", "sales:invoice-new", "sales:invoice-detail"])
    assert.equal(
      routes.find((route) => route.id === id).requiredPermission,
      "finance.customer_invoice.read",
      id,
    );
  // Recording a bill or an invoice is a transaction; reading one is not.
  assert.equal(
    routes.find((route) => route.id === "procurement:bill-new").requiredCapability,
    "supplier-invoice",
  );
  assert.equal(
    routes.find((route) => route.id === "sales:invoice-new").requiredCapability,
    "customer-invoice",
  );
  assert.equal(
    routes.find((route) => route.id === "procurement:bills").requiredCapability,
    undefined,
  );
  assert.equal(
    routes.find((route) => route.id === "procurement:match-detail").requiredPermission,
    "finance.three_way_match.read",
  );
  assert.equal(
    routes.find((route) => route.id === "inventory:transfer").requiredPermission,
    "inventory.transfer.read",
  );
  // The reorder list reads stock like the warnings page and writes nothing;
  // its action opens a purchase request a person submits.
  const reorder = routes.find((route) => route.id === "inventory:reorder");
  assert.equal(reorder.path, "/app/inventory/reorder");
  assert.equal(reorder.classification, "CORE");
  assert.equal(reorder.requiredPermission, "inventory.balance.read");
  assert.equal(reorder.requiredCapability, undefined);
  assert.equal(reorder.navigationVisibility, "SECONDARY");
  assert.equal(reorder.readMaturity, "AUTHORITATIVE");
  assert.equal(reorder.writeMaturity, "UNAVAILABLE");
  assert.equal(reorder.directAccessBehavior, "PERMISSION_REQUIRED");
  assert.equal(
    routes.find((route) => route.id === "finance:bank-statements").requiredPermission,
    "finance.bank_statement.read",
  );
});

test("hidden and searchable route projections respect classifications", () => {
  const searchable = invariants.searchableRouteManifest(routes);
  assert.ok(
    routes
      .filter((route) => ["FROZEN", "INTERNAL"].includes(route.classification))
      .every((route) => route.navigationVisibility === "HIDDEN"),
  );
  assert.ok(
    searchable.every(
        (route) =>
          !["FROZEN", "INTERNAL", "LEGACY"].includes(route.classification),
      ),
  );
  assert.ok(searchable.some((route) => route.id === "procurement:rfq"));
  assert.ok(searchable.some((route) => route.id === "procurement:order-lines"));
  assert.ok(searchable.some((route) => route.id === "sales"));
  assert.ok(searchable.some((route) => route.id === "reports"));
  for (const id of [
    "procurement:rfq-detail",
    "imports",
    "imports:pilot",
    "settings:advanced",
    "finance:reconciliation",
    "finance:settlement",
    "imports:failed",
    "procurement:invoice-detail",
    "procurement:match-detail",
  ]) {
    assert.equal(searchable.some((route) => route.id === id), false, id);
  }
  assert.ok(
    routes
      .filter((route) => route.compatibilityOnly)
      .every(
        (route) =>
          route.classification === "EXTENSION" &&
          route.navigationVisibility === "HIDDEN" &&
          route.requiredCapability &&
          route.requiredPermission,
      ),
  );
});

test("contracts are their own module, gated by the contracts capability and contracts.contract.read", () => {
  const byId = (id) => routes.find((route) => route.id === id);
  const ids = ["contracts", "contracts:list", "contracts:ending", "contracts:new", "contracts:detail"];
  for (const id of ids) {
    const route = byId(id);
    assert.equal(route.classification, "CORE", id);
    assert.equal(route.requiredCapability, "contracts", id);
    assert.equal(route.requiredPermission, "contracts.contract.read", id);
    assert.equal(route.directAccessBehavior, "CAPABILITY_REQUIRED", id);
    assert.equal(route.owner, "src/modules/contracts", id);
    assert.equal(route.readMaturity, "AUTHORITATIVE", id);
  }
  // The form and the detail page write; the lists only read.
  assert.deepEqual(ids.map((id) => byId(id).writeMaturity), ["UNAVAILABLE", "UNAVAILABLE", "UNAVAILABLE", "AUTHORITATIVE", "AUTHORITATIVE"]);
  assert.equal(byId("contracts").entryBehavior, "redirect-to-default-child");
  assert.equal(byId("contracts").defaultChildId, "contracts:list");
  assert.deepEqual(registry.routesForModule("contracts").map((route) => route.id), ["contracts:list", "contracts:ending"]);
  assert.deepEqual(ids.map((id) => byId(id).navigationVisibility), ["PRIMARY", "SECONDARY", "SECONDARY", "CONTEXTUAL", "CONTEXTUAL"]);
  // Static paths win over the detail path Today links to.
  assert.equal(registry.routeByPath("/app/contracts/list").id, "contracts:list");
  assert.equal(registry.routeByPath("/app/contracts/ending").id, "contracts:ending");
  assert.equal(registry.routeByPath("/app/contracts/new").id, "contracts:new");
  assert.equal(registry.routeByPath("/app/contracts/3f2a6c1e-0b6d-4c35-9a7e-2f0d8c1b4e55").id, "contracts:detail");
  assert.equal(registry.entityIdForRoutePath(byId("contracts:detail"), "/app/contracts/LOCAL-DEMO-CT-001"), "LOCAL-DEMO-CT-001");
  // The old frozen placeholder is gone; its address redirects to the list.
  const placeholder = byId("procurement:contracts");
  assert.equal(placeholder.classification, "LEGACY");
  assert.equal(placeholder.directAccessBehavior, "LEGACY_REDIRECT");
  assert.equal(placeholder.canonicalReplacement, "contracts:list");
  assert.equal(registry.redirectTargetForPath("/app/procurement/contracts"), "/app/contracts/list");
  // Off in the trial: no sidebar entry without the capability or the permission.
  const contracts = byId("contracts");
  const access = (capabilities, permissions) => ({
    capabilityLoadState: "ready",
    enabledCapabilityIds: new Set(capabilities),
    authorizationLoadState: "ready",
    effectivePermissionCodes: new Set(permissions),
  });
  assert.equal(invariants.isRouteVisibleInNavigation(contracts, "PRIMARY", access([], ["contracts.contract.read"])), false);
  assert.equal(invariants.isRouteVisibleInNavigation(contracts, "PRIMARY", access(["contracts"], [])), false);
  assert.equal(invariants.isRouteVisibleInNavigation(contracts, "PRIMARY", access(["contracts"], ["contracts.contract.read"])), true);
});

// Design audit C8: a shipment list under Sales (L4-28, L7-25), the shipment
// page read with the sales capability and shipment.read, not the outbound
// write switch (L4-28), and a Master data sidebar entry for customers and the
// other master data pages (L6-07, L7-40).
test("shipments are listed under Sales and readable with outbound writes off; master data has a sidebar entry", () => {
  const byId = (id) => routes.find((route) => route.id === id);
  const access = (capabilities, permissions) => ({
    capabilityLoadState: "ready",
    enabledCapabilityIds: new Set(capabilities),
    authorizationLoadState: "ready",
    effectivePermissionCodes: new Set(permissions),
  });
  // Only the sales capability: every outbound write switch is off.
  const readOnly = access(["sales"], ["shipment.read"]);
  for (const id of ["sales:shipments", "sales:shipment-detail"]) {
    const route = byId(id);
    assert.equal(route.requiredCapability, "sales", id);
    assert.equal(route.requiredPermission, "shipment.read", id);
    assert.equal(invariants.isRouteCapabilityEnabled(route, readOnly), true, id);
    assert.equal(invariants.isRoutePermissionEnabled(route, readOnly), true, id);
    assert.equal(invariants.isRoutePermissionEnabled(route, access(["sales"], ["sales_order.read"])), false, id);
  }
  const list = byId("sales:shipments");
  assert.equal(list.parentId, "sales");
  assert.equal(invariants.isRouteVisibleInNavigation(list, "SECONDARY", readOnly), true);
  assert.ok(registry.routesForModule("sales").some((route) => route.id === "sales:shipments"));
  assert.equal(byId("sales:shipment-detail").parentId, "sales:shipments");
  assert.equal(registry.routeByPath("/app/sales/shipments").id, "sales:shipments");
  assert.equal(registry.routeByPath("/app/sales/shipments/SHIP-1").id, "sales:shipment-detail");
  // The frozen delivery page stays frozen; the list is a new page, not it.
  assert.equal(byId("sales:delivery").classification, "FROZEN");
  // Master data: a sidebar entry that opens Customers; Items and Suppliers
  // keep their own entries.
  const masterData = byId("master-data");
  assert.equal(masterData.navigationVisibility, "PRIMARY");
  assert.equal(masterData.defaultChildId, "master-data:customers");
  const primary = invariants.primaryNavigationRoutes(routes).map((route) => route.id);
  assert.ok(["master-data", "master-data:items", "master-data:suppliers"].every((id) => primary.includes(id)));
  assert.equal(registry.primarySurfaceRoute(byId("master-data:customers")).id, "master-data");
  assert.equal(registry.primarySurfaceRoute(byId("master-data:tax-codes")).id, "master-data");
  assert.equal(registry.primarySurfaceRoute(byId("master-data:items")).id, "master-data:items");
});

test("legacy redirects and canonical operational deep links remain exact", () => {
  const byId = (id) => routes.find((route) => route.id === id);
  for (const route of routes.filter(
    (candidate) => candidate.directAccessBehavior === "LEGACY_REDIRECT",
  )) {
    assert.ok(byId(route.canonicalReplacement));
  }
  assert.equal(byId("imports").canonicalReplacement, "master-data:import");
  for (const id of [
    "imports:pilot",
    "imports:templates",
    "imports:validation",
    "imports:failed",
  ]) {
    assert.equal(byId(id).directAccessBehavior, "LEGACY_UNAVAILABLE");
    assert.equal(byId(id).canonicalReplacement, undefined);
  }
  assert.equal(
    byId("procurement:rfq-detail").directAccessBehavior,
    "RENDER",
  );
  assert.equal(byId("procurement:rfq-detail").readMaturity, "AUTHORITATIVE");
  assert.equal(byId("procurement:rfq-detail").writeMaturity, "UNAVAILABLE");
  assert.equal(byId("procurement:rfq-comparison").path, "/app/procurement/rfq/:id/comparison");
  assert.equal(byId("procurement:rfq-comparison").readMaturity, "AUTHORITATIVE");
  assert.equal(byId("procurement:rfq-comparison").writeMaturity, "UNAVAILABLE");
  assert.equal(byId("procurement:rfq-comparison").requiredPermission, "procurement.prices.read");
  assert.equal(byId("procurement:rfq-comparison").apiDependency, "/api/procurement/rfqs/:rfqId/comparison");
  assert.equal(byId("procurement:rfq-comparison").businessObject, "rfq_supplier_comparison");
  assert.equal(byId("procurement:rfq-comparison").navigationVisibility, "CONTEXTUAL");
  assert.equal(byId("procurement:rfq-comparison").repositoryAuthority, "Tenant-scoped PostgreSQL RFQ Supplier Comparison Read Model");
  assert.equal(
    byId("procurement:order-lines").path,
    "/app/procurement/order-lines",
  );
  assert.equal(
    byId("procurement:order-detail").path,
    "/app/procurement/orders/:id",
  );
  assert.equal(
    byId("procurement:receiving-detail").path,
    "/app/procurement/receiving/:id",
  );
  assert.equal(
    byId("procurement:invoice-detail").path,
    "/app/procurement/invoices/:id",
  );
  assert.equal(
    byId("procurement:match-detail").path,
    "/app/procurement/three-way-match/:id",
  );
  assert.equal(registry.routeByPath("/app/procurement/orders/PO-002").id, "procurement:order-detail");
  // The PO document reads with exactly the PO's read permission.
  assert.equal(registry.routeByPath("/app/procurement/orders/PO-002/document").id, "procurement:order-document");
  assert.equal(byId("procurement:order-document").requiredPermission, byId("procurement:order-detail").requiredPermission);
  assert.equal(byId("procurement:order-document").requiredCapability, undefined);
  assert.equal(byId("procurement:order-document").parentId, "procurement:order-detail");
  assert.equal(byId("procurement:order-document").navigationVisibility, "CONTEXTUAL");
  assert.equal(byId("procurement:order-document").apiDependency, "/api/procurement/orders/:id/document");
  assert.equal(byId("procurement:order-document").writeMaturity, "UNAVAILABLE");
  // The invoice document reads with exactly the invoice's read permission and
  // the sales capability of the other invoice pages; it writes nothing.
  assert.equal(registry.routeByPath("/app/sales/invoices/CI-001/document").id, "sales:invoice-document");
  assert.equal(registry.routeByPath("/app/sales/invoices/CI-001").id, "sales:invoice-detail");
  assert.equal(byId("sales:invoice-document").requiredPermission, byId("sales:invoice-detail").requiredPermission);
  assert.equal(byId("sales:invoice-document").requiredPermission, "finance.customer_invoice.read");
  assert.equal(byId("sales:invoice-document").requiredCapability, byId("sales:invoice-detail").requiredCapability);
  assert.equal(byId("sales:invoice-document").requiredCapability, "sales");
  assert.equal(byId("sales:invoice-document").parentId, "sales:invoice-detail");
  assert.equal(byId("sales:invoice-document").classification, "CORE");
  assert.equal(byId("sales:invoice-document").navigationVisibility, "CONTEXTUAL");
  assert.equal(byId("sales:invoice-document").apiDependency, "/api/finance/customer-invoices/:id/document");
  assert.equal(byId("sales:invoice-document").writeMaturity, "UNAVAILABLE");
  assert.equal(
    registry.routeByPath("/app/procurement/receiving/GRN-001").id,
    "procurement:receiving-detail",
  );
  assert.equal(
    registry.routeByPath("/app/procurement/bills/INV-001").id,
    "procurement:bill-detail",
  );
  assert.equal(
    registry.routeByPath("/app/procurement/bills/new").id,
    "procurement:bill-new",
  );
  assert.equal(
    registry.routeByPath("/app/sales/invoices/new").id,
    "sales:invoice-new",
  );
  assert.equal(
    registry.routeByPath("/app/procurement/three-way-match/MATCH-INV-001").id,
    "procurement:match-detail",
  );
});

test("read and write maturity are independent from CORE classification", () => {
  const byId = (id) => routes.find((route) => route.id === id);
  for (const id of [
    "overview",
    "overview:risks",
    "procurement:rfq",
    "procurement:receiving",
    "procurement:order-lines",
    "inventory:stock",
  ]) {
    assert.equal(byId(id).readMaturity, "AUTHORITATIVE", id);
    assert.equal(byId(id).writeMaturity, "UNAVAILABLE", id);
  }
  assert.equal(byId("procurement:requests").writeMaturity, "AUTHORITATIVE");
  assert.equal(byId("settings:audit").writeMaturity, "UNAVAILABLE");
  // Sales pages also need the sales module capability, like the sales order
  // pages next to them.
  for (const [id, access] of [
    ["procurement:bill-detail", "PERMISSION_REQUIRED"],
    ["sales:invoice-detail", "CAPABILITY_REQUIRED"],
  ]) {
    assert.equal(byId(id).classification, "CORE", id);
    assert.equal(byId(id).readMaturity, "AUTHORITATIVE", id);
    assert.equal(byId(id).writeMaturity, "CAPABILITY_GATED", id);
    assert.equal(byId(id).navigationVisibility, "CONTEXTUAL", id);
    assert.equal(byId(id).directAccessBehavior, access, id);
  }
  for (const id of ["procurement:match-detail"]) {
    assert.equal(byId(id).classification, "CORE", id);
    assert.equal(byId(id).readMaturity, "AUTHORITATIVE", id);
    assert.equal(byId(id).writeMaturity, "UNAVAILABLE", id);
    assert.equal(byId(id).navigationVisibility, "CONTEXTUAL", id);
    assert.equal(byId(id).requiredCapability, undefined, id);
    assert.equal(byId(id).directAccessBehavior, "PERMISSION_REQUIRED", id);
  }
  assert.ok(
    routes
      .filter((route) => route.classification === "FROZEN")
      .every(
        (route) =>
          route.readMaturity === "UNAVAILABLE" &&
          route.writeMaturity === "UNAVAILABLE",
      ),
  );
});

test("runtime access helpers fail closed for exact capabilities and permissions", () => {
  const bank = routes.find((route) => route.id === "finance:bank-statements");
  const access = {
    capabilityLoadState: "ready",
    enabledCapabilityIds: new Set(["bank-statement-reconciliation"]),
    authorizationLoadState: "ready",
    effectivePermissionCodes: new Set(["finance.overview.read"]),
  };
  assert.equal(invariants.isRouteCapabilityEnabled(bank, access), true);
  assert.equal(invariants.isRoutePermissionEnabled(bank, access), false);
  assert.equal(
    invariants.isRouteVisibleInNavigation(bank, "SECONDARY", access),
    false,
  );
  assert.equal(
    invariants.isRouteCapabilityEnabled(bank, {
      ...access,
      capabilityLoadState: "failed",
    }),
    false,
  );
});

test("policy assignment, references, and route-level capability drift fail closed", () => {
  const capabilityMap = new Map();
  manifest.assignUniquePolicy(capabilityMap, "route", "alpha", "capability policy");
  manifest.assignUniquePolicy(capabilityMap, "route", "alpha", "capability policy");
  assert.equal(capabilityMap.get("route"), "alpha");
  assert.throws(
    () => manifest.assignUniquePolicy(capabilityMap, "route", "beta", "capability policy"),
    /capability policy conflict for route: alpha vs beta/,
  );

  const permissionMap = new Map();
  manifest.assignUniquePolicy(permissionMap, "route", "read.alpha", "permission policy");
  assert.throws(
    () => manifest.assignUniquePolicy(permissionMap, "route", "read.beta", "permission policy"),
    /permission policy conflict for route: read.alpha vs read.beta/,
  );

  for (const policyName of [
    "classification policy",
    "capability policy",
    "permission policy",
    "primary navigation",
    "compatibility policy",
    "authoritative write policy",
  ]) {
    assert.throws(
      () =>
        manifest.validateRoutePolicyReferences(new Set(["known"]), {
          [policyName]: ["missing"],
        }),
      new RegExp(`${policyName} references nonexistent route: missing`),
    );
  }

  const reconciliation = routes.find((route) => route.id === "finance:reconciliation");
  assert.equal(reconciliation.requiredCapability, "cashbook");
  assert.throws(
    () =>
      manifest.authorityForRoute({
        ...reconciliation,
        capabilityId: "internal-settlement",
      }),
    /route capability drift for finance:reconciliation: internal-settlement vs cashbook/,
  );
});

test("order fulfillment lines join receiving and invoice evidence by exact PO line", () => {
  const rows = fulfillment.buildOrderFulfillmentLines({
    purchaseOrders: [{
      po: "PO-1",
      supplier: "Supplier A",
      status: "已发出",
      currency: "CNY",
      lines: [{
        poLineId: "PO-1-L1",
        sku: "SHARED-SKU",
        itemName: "Item A",
        quantityOrdered: 10,
        quantityReceived: 4,
        unit: "pcs",
        unitPrice: 25,
        currency: "CNY",
      }],
    }],
    receivingDocs: [{
      grn: "GRN-EXACT",
      lines: [{ poLineId: "PO-1-L1", sku: "SHARED-SKU", receivedQty: 4 }],
    }, {
      grn: "GRN-SAME-SKU-WRONG-LINE",
      lines: [{ poLineId: "PO-2-L1", sku: "SHARED-SKU", receivedQty: 9 }],
    }],
    supplierInvoices: [{
      id: "INV-EXACT",
      lines: [{ poLine: "PO-1-L1", sku: "SHARED-SKU", quantity: 3, varianceAmount: 5 }],
    }, {
      id: "INV-SAME-SKU-WRONG-LINE",
      lines: [{ poLine: "PO-2-L1", sku: "SHARED-SKU", quantity: 8, varianceAmount: 0 }],
    }],
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].lineAmount, 250);
  assert.equal(rows[0].receivedQuantity, 4);
  assert.equal(rows[0].invoicedQuantity, 3);
  assert.equal(rows[0].remainingToReceive, 6);
  assert.equal(rows[0].receivedNotInvoiced, 1);
  assert.equal(rows[0].receivingEvidence.length, 1);
  assert.equal(rows[0].receivingEvidence[0].document.grn, "GRN-EXACT");
  assert.equal(rows[0].invoiceEvidence.length, 1);
  assert.equal(rows[0].invoiceEvidence[0].invoice.id, "INV-EXACT");
  assert.equal(rows[0].varianceAmount, 5);
  assert.equal(rows[0].status, "部分收货");
});

test("procurement details use canonical single-document reads and preserve status-aware failures", () => {
  const apiSource = readFileSync(
    new URL("../../src/modules/procurement/procurementApi.ts", import.meta.url),
    "utf8",
  );
  const detailSource = readFileSync(
    new URL("../../src/modules/procurement/ProcurementDocumentDetailPage.tsx", import.meta.url),
    "utf8",
  );

  assert.match(apiSource, /getDocument:\s*\(type: ProcurementDocumentType, id: string\)/);
  assert.match(apiSource, /encodeURIComponent\(type\).*encodeURIComponent\(id\)/s);
  assert.match(detailSource, /procurementApi\.getDocument\(kind, documentId\)/);
  assert.match(detailSource, /procurementApi\.getDocument\("threeWayMatch", matchReference\.id\)/);
  assert.doesNotMatch(detailSource, /listDocuments\(/);
  for (const status of [401, 403, 404]) {
    assert.match(detailSource, new RegExp(`error\\.status === ${status}`));
  }
  assert.doesNotMatch(detailSource, /执行匹配|批准发票|发票过账|付款/);
});

test("moved bill and invoice routes redirect to their new pages", () => {
  const byId = (id) => routes.find((route) => route.id === id);
  for (const [id, replacement] of [
    ["procurement:invoices", "procurement:bills"],
    ["procurement:invoice-detail", "procurement:bill-detail"],
    ["finance:invoices", "procurement:bills"],
    ["finance:invoice-new", "procurement:bill-new"],
    ["finance:invoice-detail", "procurement:bill-detail"],
    ["finance:three-way-match", "procurement:bills"],
    ["finance:customer-invoices", "sales:invoices"],
    ["finance:customer-invoice-new", "sales:invoice-new"],
    ["finance:customer-invoice-detail", "sales:invoice-detail"],
  ]) {
    assert.equal(byId(id).classification, "LEGACY", id);
    assert.equal(byId(id).navigationVisibility, "HIDDEN", id);
    assert.equal(byId(id).directAccessBehavior, "LEGACY_REDIRECT", id);
    assert.equal(byId(id).canonicalReplacement, replacement, id);
    assert.equal(registry.currentRouteFor(byId(id)).id, replacement, id);
  }
  // Parameters survive the move; the visited query string is kept unless the
  // redirect names its own.
  for (const [from, search, to] of [
    ["/app/finance/invoices", "?status=matched", "/app/procurement/bills?status=matched"],
    ["/app/finance/invoices/new", "", "/app/procurement/bills/new"],
    ["/app/finance/invoices/inv 1", "", "/app/procurement/bills/inv%201"],
    ["/app/procurement/invoices/LOCAL-DEMO-INV-001", "", "/app/procurement/bills/LOCAL-DEMO-INV-001"],
    ["/app/finance/three-way-match", "?status=open", "/app/procurement/bills?status=exception"],
    ["/app/finance/customer-invoices/CI-7", "", "/app/sales/invoices/CI-7"],
    // The warnings are a filter of the balances; an older link's own signal stays.
    ["/app/inventory/warnings", "", "/app/inventory/stock?signal=attention"],
    ["/app/inventory/warnings", "?signal=below_safety", "/app/inventory/stock?signal=below_safety"],
    // An order's records are on its own page; a link that names the order opens it.
    ["/app/sales/evidence", "?orderId=SO%2F7", "/app/sales/orders/SO%2F7"],
    ["/app/sales/evidence", "", "/app/sales/orders"],
  ])
    assert.equal(registry.redirectTargetForPath(from, search), to, from);
  assert.equal(registry.redirectTargetForPath("/app/procurement/bills"), null);
  assert.equal(registry.routePathForId("finance:invoices"), "/app/procurement/bills");
  // Bills sit under Purchasing next to three-way match; Receiving keeps receipts.
  const tabs = (rootId) =>
    routes
      .filter((route) => route.parentId === rootId && route.navigationVisibility === "SECONDARY")
      .map((route) => route.id);
  assert.ok(tabs("procurement").includes("procurement:bills"));
  assert.ok(tabs("procurement").includes("procurement:match"));
  assert.deepEqual(tabs("procurement:receiving"), ["procurement:order-lines"]);
  assert.ok(tabs("sales").includes("sales:invoices"));
  assert.ok(!tabs("finance").includes("finance:invoices"));
});

test("Suppliers and Items have second-level tabs whose paths never reach their detail routes", () => {
  const byId = (id) => routes.find((route) => route.id === id);
  // What ModuleShell renders as the sub-nav of a standalone primary surface.
  const subnav = (rootId) =>
    registry
      .routesForPrimarySurface(byId(rootId))
      .filter((route) => route.id === rootId || route.navigationVisibility === "SECONDARY")
      .map((route) => route.id);
  assert.deepEqual(subnav("master-data:suppliers"), [
    "master-data:suppliers",
    "master-data:supplier-evaluation",
    "master-data:supplier-risks",
  ]);
  assert.deepEqual(subnav("master-data:items"), ["master-data:items", "master-data:item-suppliers"]);
  // The Items tab reads "Items", the surface's own name.
  assert.equal(byId("master-data:items").label, "物料资料");
  for (const [path, id] of [
    ["/app/master-data/supplier-evaluation", "master-data:supplier-evaluation"],
    ["/app/master-data/supplier-risks", "master-data:supplier-risks"],
    ["/app/master-data/item-suppliers", "master-data:item-suppliers"],
    ["/app/master-data/suppliers/supplier-evaluation", "master-data:supplier-detail"],
    ["/app/master-data/suppliers/SUP-1", "master-data:supplier-detail"],
    ["/app/master-data/items/item-suppliers", "master-data:item-detail"],
  ])
    assert.equal(registry.routeByPath(path).id, id, path);
  for (const [id, surface] of [
    ["master-data:supplier-evaluation", "master-data:suppliers"],
    ["master-data:supplier-risks", "master-data:suppliers"],
    ["master-data:item-suppliers", "master-data:items"],
  ]) {
    const route = byId(id);
    assert.equal(route.parentId, surface, id);
    assert.equal(route.classification, "CORE", id);
    assert.equal(route.navigationVisibility, "SECONDARY", id);
    assert.equal(route.showInModuleNav, true, id);
    // Readable by every signed-in user, like the supplier list; the API hides
    // what the reader may not see.
    assert.equal(route.requiredPermission, undefined, id);
    assert.equal(route.requiredCapability, undefined, id);
    assert.equal(route.directAccessBehavior, "RENDER", id);
    assert.deepEqual(registry.breadcrumbRoutes(route).map((item) => item.id), ["overview", surface, id]);
  }
  // Supplier evaluation sets tiers; Supplier risks and Supplier prices only read.
  assert.equal(byId("master-data:supplier-evaluation").writeMaturity, "AUTHORITATIVE");
  assert.equal(byId("master-data:supplier-risks").writeMaturity, "UNAVAILABLE");
  assert.equal(byId("master-data:item-suppliers").writeMaturity, "UNAVAILABLE");
});

test("human-readable route authority matrix covers the executable manifest", () => {
  const matrix = readFileSync(
    new URL("../../docs/frontend-route-authority-matrix.md", import.meta.url),
    "utf8",
  );
  const cell = (value) =>
    String(value ?? "—").replaceAll("|", "\\|").replaceAll("\n", " ");
  for (const route of routes) {
    const expected = `| \`${cell(route.id)}\` | \`${cell(route.path)}\` | ${cell(route.label)} | \`${cell(route.moduleId)}\` | ${cell(route.classification)} | ${cell(route.navigationVisibility)} | ${route.compatibilityOnly ? "yes" : "no"} | ${cell(route.businessObject)} | \`${cell(route.owner)}\` | ${cell(route.apiDependency)} | ${cell(route.repositoryAuthority)} | ${cell(route.readMaturity)} | ${cell(route.writeMaturity)} | ${cell(route.requiredCapability)} | ${cell(route.requiredPermission)} | ${cell(route.directAccessBehavior)} | ${cell(route.canonicalReplacement)} | ${cell(route.knownLimitations)} |`;
    assert.ok(matrix.includes(expected), route.id);
  }
  assert.match(matrix, /Default SME navigation/);
  assert.match(matrix, /162\/162 frontend route stability audit/);
});

test("the assistant's no-answer links offer only pages each default role may open", async () => {
  // Product review 2026-11-20, item 23 (#407 review): the Finance Specialist
  // has no inventory.balance.read, so "Reorder list" would land on Access denied.
  const { defaultRoleTemplates } = await import("../auth/permission-catalog.mjs");
  const { elsewhereLinks, ELSEWHERE_LINKS } = await vite.ssrLoadModule("/src/modules/ai-assistant/v2/assistantElsewhere.ts");
  const byId = (id) => routes.find((route) => route.id === id);
  for (const [routeId] of ELSEWHERE_LINKS) assert.ok(byId(routeId), routeId);
  const offered = (permissions) => elsewhereLinks((routeId) => invariants.hasRoutePermission(byId(routeId), new Set(permissions))).map(([routeId]) => routeId);
  const role = (key) => defaultRoleTemplates.find((row) => row.roleKey === key).permissions;
  assert.ok(!offered(role("finance-specialist")).includes("inventory:reorder"));
  assert.ok(offered(role("finance-specialist")).includes("overview:risks"));
  for (const template of defaultRoleTemplates) {
    for (const routeId of offered(template.permissions)) assert.ok(invariants.hasRoutePermission(byId(routeId), new Set(template.permissions)), `${template.roleKey} ${routeId}`);
  }
  assert.deepEqual(offered([]).filter((routeId) => byId(routeId).requiredPermission), []);
});

test("My profile is every member's own page; the rest of Settings keeps its permission", () => {
  // Product review 2026-11-20: Procurement, Operations and Finance specialists
  // lack settings.workspace.read, so a gated profile locked them out of their
  // own language, default warehouse and approval emails.
  const byId = (id) => routes.find((route) => route.id === id);
  assert.equal(byId("settings:profile").requiredPermission, undefined);
  assert.equal(byId("settings:profile").directAccessBehavior, "RENDER");
  for (const id of ["settings", "settings:company", "settings:warehouse-access", "settings:ai"]) {
    assert.equal(byId(id).requiredPermission, "settings.workspace.read", id);
  }
});
