import { FROZEN_PRODUCT_ROUTE_IDS } from "../../../shared/unavailable-product-routes.mjs";
import type {
  AppRouteDefinition,
  GovernedAppRouteDefinition,
  NavigationVisibility,
  RouteAuthorityMetadata,
  RouteClassification,
  RouteMaturity,
} from "./route-types";

const ids = (value: string) =>
  new Set(value.trim().split(/\s+/).filter(Boolean));

export const routeClassificationIds: Record<RouteClassification, Set<string>> = {
  CORE: ids(`
    overview overview:risks overview:ai
    master-data master-data:items master-data:suppliers master-data:customers
    master-data:supplier-evaluation master-data:supplier-risks
    master-data:item-suppliers
    master-data:warehouses master-data:bins master-data:payment-terms
    master-data:tax-codes master-data:print-templates
    master-data:supplier-detail master-data:item-detail
    master-data:customer-detail master-data:warehouse-detail
    master-data:bin-detail master-data:payment-term-detail
    master-data:tax-code-detail
    contracts contracts:list contracts:ending contracts:new contracts:detail
    procurement procurement:workbench procurement:requests procurement:rfq
    procurement:orders procurement:receiving procurement:order-lines
    procurement:bills procurement:bill-detail
    procurement:match procurement:request-detail
    procurement:rfq-detail procurement:rfq-comparison procurement:order-detail
    procurement:order-document
    procurement:receiving-detail
    procurement:match-detail
    inventory inventory:stock inventory:movements
    inventory:reorder inventory:demand inventory:lots inventory:serials inventory:bins
    inventory:exceptions
    sales sales:orders sales:shipments sales:risks sales:order-detail
    sales:invoices sales:invoice-detail sales:invoice-document
    reports reports:overview reports:procurement reports:sales
    reports:inventory reports:finance reports:suppliers reports:library
    settings settings:profile settings:warehouse-access settings:readiness
    settings:company settings:roles settings:numbering settings:review
    settings:ai settings:audit
  `),
  EXTENSION: ids(`
    procurement:receiving:new procurement:receiving:edit procurement:returns
    procurement:bill-new sales:invoice-new
    sales:order-new sales:returns sales:returns:new sales:shipment-detail
    inventory:operations inventory:returns inventory:return-requests
    inventory:return-request-new inventory:return-request-detail
    inventory:return-authorizations inventory:return-authorization-detail
    inventory:return-postings inventory:return-posting-detail
    inventory:quarantine inventory:adjustments inventory:adjustments:new
    inventory:adjustment-detail inventory:count inventory:count:new
    inventory:count-detail inventory:transfer inventory:transfer:new
    inventory:transfer-detail
    finance finance:overview finance:payables
    finance:receivables finance:aging
    finance:customer-credit-notes finance:credits
    finance:credit-new finance:customer-credit-note-new
    finance:customer-credit-note-detail
    finance:bank-statements finance:bank-reconciliation
    finance:match-detail
    finance:credit-memo-detail
    mobile-operations mobile-operations:tasks mobile-operations:receiving
    mobile-operations:task mobile-operations:po-detail
    mobile-operations:receiving-detail
    settings:custom-fields master-data:import
    universal-intake review-actions review-actions:waiting
    review-actions:data-limited
  `),
  INTERNAL: ids(`
  `),
  // Owner decision: internal settlement, cashbook and the settlement
  // workflow, and the empty sales delivery and receipt pages, are frozen
  // (FROZEN_PRODUCT_ROUTE_IDS); forecast / MRP is unavailable.
  FROZEN: new Set([
    ...ids(`
  `),
    ...FROZEN_PRODUCT_ROUTE_IDS,
  ]),
  LEGACY: ids(`
    imports imports:pilot imports:templates imports:validation imports:failed
    procurement:invoices procurement:invoice-detail
    finance:invoices finance:invoice-new finance:invoice-detail
    finance:three-way-match
    finance:customer-invoices finance:customer-invoice-new
    finance:customer-invoice-detail
    procurement:contracts
    inventory:warnings sales:evidence
  `),
};

const classificationById = new Map<string, RouteClassification>();
for (const [classification, routeIds] of Object.entries(
  routeClassificationIds,
) as Array<[RouteClassification, Set<string>]>) {
  for (const routeId of routeIds) {
    if (classificationById.has(routeId))
      throw new Error(`route has multiple classifications: ${routeId}`);
    classificationById.set(routeId, classification);
  }
}

const primaryNavigation: Record<
  string,
  { navigationOrder: number; navigationLabel: string }
> = {
  overview: { navigationOrder: 10, navigationLabel: "今日" },
  procurement: { navigationOrder: 20, navigationLabel: "采购" },
  "procurement:receiving": {
    navigationOrder: 30,
    navigationLabel: "收货",
  },
  inventory: { navigationOrder: 40, navigationLabel: "库存" },
  sales: { navigationOrder: 50, navigationLabel: "销售" },
  "master-data:suppliers": {
    navigationOrder: 60,
    navigationLabel: "供应商",
  },
  // Contracts sit right after Suppliers (docs/contracts-module-design.md, D8),
  // shown only while the contracts capability and contracts.contract.read are
  // both present.
  contracts: { navigationOrder: 65, navigationLabel: "合同" },
  "master-data:items": { navigationOrder: 70, navigationLabel: "物料" },
  // Customers, warehouses, locations, payment terms, tax codes, imports and
  // print templates, which had no sidebar entry (design audit L6-07, L7-40).
  "master-data": { navigationOrder: 72, navigationLabel: "基础资料" },
  // Money owed to suppliers and by customers. Shown only while the
  // operational finance capability and the finance.overview.read permission
  // are both present. Bills and invoices themselves live under Purchasing and
  // Sales.
  finance: { navigationOrder: 75, navigationLabel: "应付与应收" },
  reports: { navigationOrder: 80, navigationLabel: "报表" },
  "universal-intake": { navigationOrder: 90, navigationLabel: "数据接入" },
  "review-actions": { navigationOrder: 100, navigationLabel: "复核队列" },
};

// Retired routes that moved. A stored link, a typed URL or a navigation by
// the old id lands on the replacement; `search` replaces the query string,
// but a link's own value for the parameter `keeps` names stays. A link that
// names a record in the parameter `opens.by` lands on that record's page.
// Supplier invoices ("bills") moved under Purchasing and customer invoices
// under Sales on 2026-10-03 (docs/bills-invoices-and-accounting-handoff.md).
export const legacyRouteRedirects: Record<
  string,
  { to: string; search?: string; keeps?: string; opens?: { by: string; to: string } }
> = {
  imports: { to: "master-data:import" },
  "procurement:invoices": { to: "procurement:bills" },
  "procurement:invoice-detail": { to: "procurement:bill-detail" },
  "finance:invoices": { to: "procurement:bills" },
  "finance:invoice-new": { to: "procurement:bill-new" },
  "finance:invoice-detail": { to: "procurement:bill-detail" },
  "finance:three-way-match": { to: "procurement:bills", search: "status=exception" },
  "finance:customer-invoices": { to: "sales:invoices" },
  "finance:customer-invoice-new": { to: "sales:invoice-new" },
  "finance:customer-invoice-detail": { to: "sales:invoice-detail" },
  // The frozen "framework agreements" placeholder gave way to the Contracts
  // module on 2026-10-09 (docs/contracts-module-design.md).
  "procurement:contracts": { to: "contracts:list" },
  // The warnings were the balances again, fewer of them: a filter there since
  // 2026-12-30.
  "inventory:warnings": { to: "inventory:stock", search: "signal=attention", keeps: "signal" },
  // An order's evidence was its items, shipments and invoices, which its own
  // page shows: retired 2026-12-30.
  "sales:evidence": { to: "sales:orders", opens: { by: "orderId", to: "sales:order-detail" } },
};

// Bill and invoice pages anyone with the read permission can open; recording,
// matching, approving and issuing need the operational finance capability.
const financeWriteGatedRouteIds = ids(`
  procurement:bills procurement:bill-detail sales:invoices sales:invoice-detail
`);

const compatibilityRouteIds = ids(`
  finance:bank-statements finance:bank-reconciliation
`);

// Supplier evaluation writes a supplier's tier (master_data.supplier.manage,
// with a reason and an audit row). The contract form and detail page record,
// activate, renew and terminate contracts and their files
// (contracts.contract.manage).
const authoritativeWriteRouteIds = ids(`
  master-data master-data:items master-data:suppliers master-data:customers
  master-data:supplier-evaluation
  contracts:new contracts:detail
  master-data:warehouses master-data:payment-terms master-data:tax-codes
  master-data:supplier-detail master-data:item-detail
  master-data:customer-detail master-data:warehouse-detail
  master-data:payment-term-detail master-data:tax-code-detail
  procurement:requests procurement:request-detail
  procurement:orders procurement:order-detail
  settings settings:profile settings:warehouse-access settings:company
  settings:roles settings:numbering settings:review
  settings:ai
`);

// The printable business documents live in their own module, whatever
// module their route sits under.
const businessDocumentRouteIds = ids(`
  procurement:order-document sales:invoice-document
`);

const ownerByModule: Record<string, string> = {
  overview: "src/modules/overview",
  "master-data": "src/modules/master-data",
  contracts: "src/modules/contracts",
  procurement: "src/modules/procurement",
  sales: "src/modules/sales",
  inventory: "src/modules/inventory",
  finance: "src/modules/finance",
  "mobile-operations": "src/modules/mobile",
  reports: "src/modules/reports",
  settings: "src/modules/settings",
  "universal-intake": "src/modules/intake",
  "review-actions": "src/modules/action-drafts",
};

const apiByModule: Record<string, string> = {
  overview: "/api/business-read-context",
  "master-data": "/api/master-data/*",
  contracts: "/api/contracts/*",
  procurement: "/api/procurement/*",
  sales: "/api/sales-orders/*",
  inventory: "/api/inventory-*",
  finance: "/api/finance/*",
  "mobile-operations": "/api/mobile/*",
  reports: "/api/reports/*",
  settings: "/api/settings/*",
  imports: "retired legacy import APIs",
  "universal-intake": "/api/intake/*",
  "review-actions": "/api/review-first-action-workflow",
};

const routeCapability = new Map<string, string>();
export function assignUniquePolicy(
  map: Map<string, string>,
  routeId: string,
  value: string,
  policyName: string,
) {
  const existing = map.get(routeId);
  if (existing !== undefined && existing !== value) {
    throw new Error(
      `${policyName} conflict for ${routeId}: ${existing} vs ${value}`,
    );
  }
  map.set(routeId, value);
}

const mapCapability = (capability: string, routeIds: string) => {
  for (const routeId of ids(routeIds))
    assignUniquePolicy(routeCapability, routeId, capability, "capability policy");
};
// The shipment list and page are read with the sales capability; drafting,
// posting and reversing keep their own capabilities, checked by the API
// (design audit L4-28: the page needed the write switch to be read).
mapCapability(
  "sales",
  "sales sales:orders sales:risks sales:evidence sales:order-detail sales:invoices sales:invoice-detail sales:invoice-document sales:shipments sales:shipment-detail",
);
mapCapability(
  "stock-transfer",
  "inventory:operations inventory:transfer inventory:transfer:new inventory:transfer-detail",
);
mapCapability(
  "inventory-adjustment-document",
  "inventory:adjustments inventory:adjustments:new inventory:adjustment-detail",
);
mapCapability(
  "cycle-count",
  "inventory:count inventory:count:new inventory:count-detail",
);
mapCapability(
  "return-request",
  "inventory:returns inventory:return-requests inventory:return-request-new inventory:return-request-detail procurement:returns sales:returns sales:returns:new",
);
mapCapability(
  "return-authorization",
  "inventory:return-authorizations inventory:return-authorization-detail",
);
mapCapability(
  "return-posting",
  "inventory:return-postings inventory:return-posting-detail",
);
mapCapability("quarantine-inventory", "inventory:quarantine");
mapCapability(
  "receiving-posting",
  "procurement:receiving:new procurement:receiving:edit",
);
mapCapability("supplier-invoice", "procurement:bill-new");
mapCapability("three-way-match", "finance:match-detail");
mapCapability("payable-obligation", "finance:payables");
mapCapability("customer-invoice", "sales:invoice-new");
mapCapability("receivable-obligation", "finance:receivables finance:aging");
mapCapability(
  "customer-credit-note",
  "finance:customer-credit-notes finance:customer-credit-note-new finance:customer-credit-note-detail",
);
mapCapability(
  "supplier-credit-memo",
  "finance:credits finance:credit-new finance:credit-memo-detail",
);
mapCapability(
  "cashbook",
  "finance:reconciliation finance:reconciliation-detail",
);
mapCapability(
  "internal-settlement",
  "finance:settlement finance:settlement-detail",
);
mapCapability(
  "bank-statement-reconciliation",
  "finance:bank-statements finance:bank-reconciliation",
);
mapCapability("finance", "finance finance:overview");
mapCapability(
  "mobile-operations",
  "mobile-operations mobile-operations:tasks mobile-operations:receiving mobile-operations:task mobile-operations:po-detail mobile-operations:receiving-detail mobile-operations:settlement-detail",
);
mapCapability("universal-intake", "universal-intake settings:custom-fields");
mapCapability("data-import", "master-data:import");
mapCapability(
  "review-actions",
  "review-actions review-actions:waiting review-actions:data-limited",
);
// Off in the trial and on in the walkthrough until verified (D10).
mapCapability(
  "contracts",
  "contracts contracts:list contracts:ending contracts:new contracts:detail",
);

const routePermission = new Map<string, string>();
const mapPermission = (permission: string, routeIds: string) => {
  for (const routeId of ids(routeIds))
    assignUniquePolicy(routePermission, routeId, permission, "permission policy");
};
mapPermission(
  "procurement.purchase_order.read",
  "procurement procurement:workbench procurement:orders procurement:order-lines procurement:order-detail procurement:order-document",
);
mapPermission(
  "receiving.read",
  "procurement:receiving procurement:receiving:new procurement:receiving:edit procurement:receiving-detail",
);
mapPermission(
  "finance.supplier_invoice.read",
  "procurement:bills procurement:bill-new procurement:bill-detail",
);
mapPermission(
  "finance.three_way_match.read",
  "procurement:match procurement:match-detail finance:match-detail",
);
mapPermission("procurement.prices.read", "procurement:rfq-comparison");
mapPermission("returns.request.read", "procurement:returns");
mapPermission(
  "inventory.balance.read",
  "inventory inventory:stock inventory:movements inventory:warnings inventory:reorder inventory:demand inventory:lots inventory:serials inventory:bins inventory:exceptions inventory:operations",
);
mapPermission(
  "inventory.transfer.read",
  "inventory:transfer inventory:transfer:new inventory:transfer-detail",
);
mapPermission(
  "inventory.count.read",
  "inventory:count inventory:count:new inventory:count-detail",
);
mapPermission(
  "inventory.adjustment.read",
  "inventory:adjustments inventory:adjustments:new inventory:adjustment-detail",
);
mapPermission(
  "returns.request.read",
  "inventory:returns inventory:return-requests inventory:return-request-new inventory:return-request-detail sales:returns sales:returns:new",
);
mapPermission(
  "returns.authorization.read",
  "inventory:return-authorizations inventory:return-authorization-detail",
);
mapPermission(
  "returns.posting.read",
  "inventory:return-postings inventory:return-posting-detail",
);
mapPermission("returns.quarantine.read", "inventory:quarantine");
mapPermission(
  "sales_order.read",
  "sales sales:orders sales:order-new sales:risks sales:evidence sales:order-detail",
);
mapPermission(
  "shipment.read",
  "sales:delivery sales:delivery:new sales:delivery:edit sales:receipts sales:receipts:new sales:shipments sales:shipment-detail sales:delivery-detail sales:receipt-detail",
);
mapPermission("finance.overview.read", "finance finance:overview");
mapPermission("finance.payable.read", "finance:payables");
mapPermission(
  "finance.customer_invoice.read",
  "sales:invoices sales:invoice-new sales:invoice-detail sales:invoice-document",
);
mapPermission("finance.receivable.read", "finance:receivables finance:aging");
mapPermission(
  "finance.customer_credit.read",
  "finance:customer-credit-notes finance:customer-credit-note-new finance:customer-credit-note-detail",
);
mapPermission(
  "finance.supplier_credit.read",
  "finance:credits finance:credit-new finance:credit-memo-detail",
);
mapPermission(
  "finance.cashbook.read",
  "finance:reconciliation finance:reconciliation-detail",
);
mapPermission(
  "finance.settlement.read",
  "finance:settlement finance:settlement-detail",
);
mapPermission("finance.bank_statement.read", "finance:bank-statements");
mapPermission(
  "finance.bank_reconciliation.read",
  "finance:bank-reconciliation",
);
mapPermission(
  "mobile.tasks.read",
  "mobile-operations mobile-operations:tasks mobile-operations:task mobile-operations:po-detail mobile-operations:settlement-detail",
);
mapPermission(
  "mobile.receiving.read",
  "mobile-operations:receiving mobile-operations:receiving-detail",
);
mapPermission("intake.batch.read", "universal-intake");
// My profile (settings:profile) is not gated: every member sets their own
// interface language, default warehouse and approval emails there, and the
// server answers /api/me/profile for every member (product review 2026-11-20).
mapPermission(
  "settings.workspace.read",
  "settings settings:warehouse-access settings:company settings:ai",
);
mapPermission("settings.diagnostics.read", "settings:readiness");
mapPermission("settings.roles.read", "settings:roles");
mapPermission("settings.numbering.read", "settings:numbering");
mapPermission("custom_field.read", "settings:custom-fields");
mapPermission("settings.review_policy.read", "settings:review");
mapPermission("audit.read", "settings:audit");
mapPermission(
  "contracts.contract.read",
  "contracts contracts:list contracts:ending contracts:new contracts:detail",
);

export function classificationForRouteId(routeId: string) {
  return classificationById.get(routeId);
}

function capabilityFor(route: AppRouteDefinition) {
  const governedCapability = routeCapability.get(route.id);
  if (
    governedCapability &&
    route.capabilityId &&
    governedCapability !== route.capabilityId
  ) {
    throw new Error(
      `route capability drift for ${route.id}: ${route.capabilityId} vs ${governedCapability}`,
    );
  }
  return governedCapability || route.capabilityId;
}

function permissionFor(route: AppRouteDefinition) {
  return routePermission.get(route.id);
}

function navigationFor(
  route: AppRouteDefinition,
  classification: RouteClassification,
): NavigationVisibility {
  if (compatibilityRouteIds.has(route.id)) return "HIDDEN";
  if (primaryNavigation[route.id]) return "PRIMARY";
  if (["INTERNAL", "FROZEN", "LEGACY"].includes(classification))
    return "HIDDEN";
  if (
    route.pageType === "detail" ||
    route.pageType === "create" ||
    route.pageType === "edit"
  )
    return "CONTEXTUAL";
  return "SECONDARY";
}

function readMaturityFor(
  route: AppRouteDefinition,
  classification: RouteClassification,
): RouteMaturity {
  if (classification === "EXTENSION") {
    if (route.moduleId === "universal-intake" || route.moduleId === "review-actions")
      return "PREVIEW";
    return "CAPABILITY_GATED";
  }
  if (classification === "FROZEN") return "UNAVAILABLE";
  if (classification === "INTERNAL") return "INTERNAL_PREVIEW";
  if (classification === "LEGACY") return "RETIRED";
  return "AUTHORITATIVE";
}

function writeMaturityFor(
  route: AppRouteDefinition,
  classification: RouteClassification,
): RouteMaturity {
  if (route.id === "procurement:rfq-detail") return "UNAVAILABLE";
  if (classification === "EXTENSION") {
    if (route.moduleId === "universal-intake" || route.moduleId === "review-actions")
      return "PREVIEW";
    return "CAPABILITY_GATED";
  }
  if (classification === "FROZEN") return "UNAVAILABLE";
  if (classification === "INTERNAL") return "INTERNAL_PREVIEW";
  if (classification === "LEGACY") return "RETIRED";
  if (financeWriteGatedRouteIds.has(route.id)) return "CAPABILITY_GATED";
  return authoritativeWriteRouteIds.has(route.id)
    ? "AUTHORITATIVE"
    : "UNAVAILABLE";
}

function directAccessFor(
  route: AppRouteDefinition,
  classification: RouteClassification,
  requiredCapability?: string,
  requiredPermission?: string,
) {
  if (legacyRouteRedirects[route.id]) return "LEGACY_REDIRECT" as const;
  if (classification === "LEGACY") return "LEGACY_UNAVAILABLE" as const;
  if (classification === "FROZEN") return "FROZEN_UNAVAILABLE" as const;
  if (classification === "INTERNAL") return "INTERNAL_ONLY" as const;
  if (requiredCapability) return "CAPABILITY_REQUIRED" as const;
  if (requiredPermission) return "PERMISSION_REQUIRED" as const;
  return "RENDER" as const;
}

function limitationFor(
  route: AppRouteDefinition,
  classification: RouteClassification,
) {
  if (route.id === "procurement:rfq-detail")
    return "只读展示当前租户的询价单、行项目、参与记录、最大 revisionNumber 报价和明确证据关系；内部 response/revision command 与 Comparison read contract 不在此 UI 路由内。";
  if (route.id === "procurement:rfq-comparison")
    return "只读展示当前租户询价单的供应商报价比较、Participation 摘要与非有效响应；不排名、不推荐、不授标、不转换 PO，币种不做汇率换算。";
  if (route.id === "procurement:order-document")
    return "Read-only PO document to print or save as PDF; printable from approval on and only with procurement.prices.read. FlowChain does not send it.";
  if (route.id === "sales:invoice-document")
    return "Read-only invoice document to print or save as PDF; printable once issued and only with finance.amounts.read and finance.partner_snapshot.read. FlowChain does not send it.";
  // Readable by every signed-in user, like the supplier list; what each
  // reader may not see is hidden by the API, never shown as 0.
  if (route.id === "master-data:supplier-evaluation")
    return "Indicators follow the reader's purchase order, price, scorecard and issue access; a hidden one shows as —. Setting a tier needs master_data.supplier.manage and a reason; FlowChain suggests no tier.";
  if (route.id === "master-data:supplier-risks")
    return "Read only. Lists the open issues behind the supplier list's Open issues, earliest date first, never by a score; each kind follows the reader's purchase order, receipt or supplier invoice access.";
  if (route.id === "master-data:item-suppliers")
    return "Read only; links are edited where they are today. A reference price needs procurement.prices.read, as on the per-item read; without it the price is hidden, never 0.";
  if (route.moduleId === "contracts")
    return "Needs the contracts capability and contracts.contract.read; recording, activating, renewing, terminating and files need contracts.contract.manage; the total value needs procurement.prices.read and is hidden, never 0, without it. States are read from the dates on the workspace day; FlowChain never moves a date.";
  if (compatibilityRouteIds.has(route.id))
    return "Compatibility extension; not part of the default SME Core surface.";
  if (route.id === "imports")
    return "Retired legacy root; redirects to the data import page.";
  if (legacyRouteRedirects[route.id])
    return `Moved; redirects to ${legacyRouteRedirects[route.id].to}.`;
  if (financeWriteGatedRouteIds.has(route.id))
    return "Reading needs only the read permission; recording, matching, approving and issuing need the operational finance capability, checked by the API.";
  if (route.id === "sales:shipments" || route.id === "sales:shipment-detail")
    return "Reading needs shipment.read; a reader limited to some warehouses sees the shipments in them. Drafting, posting and reversing need the outbound capabilities, checked by the API.";
  if (classification === "LEGACY")
    return "Retired legacy route; no one-to-one Universal Intake replacement exists.";
  if (classification === "EXTENSION")
    return "Available only when its exact capability and permission are enabled.";
  if (classification === "FROZEN")
    return "No authoritative enabled product capability is claimed.";
  if (classification === "INTERNAL")
    return "Internal governance surface; excluded from normal SME navigation.";
  if (
    route.id.startsWith("procurement:requests") ||
    route.id.startsWith("procurement:rfq")
  )
    return "No dedicated frontend read permission exists; backend tenant and authorization checks remain authoritative.";
  return "Runtime authorization and tenant scope remain enforced by the API.";
}

export function authorityForRoute(
  route: AppRouteDefinition,
): RouteAuthorityMetadata {
  const classification = classificationForRouteId(route.id);
  if (!classification) throw new Error(`unclassified route: ${route.id}`);
  const requiredCapability = capabilityFor(route);
  const requiredPermission = permissionFor(route);

  return {
    classification,
    navigationVisibility: navigationFor(route, classification),
    ...primaryNavigation[route.id],
    directAccessBehavior: directAccessFor(
      route,
      classification,
      requiredCapability,
      requiredPermission,
    ),
    owner: businessDocumentRouteIds.has(route.id)
      ? "src/modules/business-documents"
      : ownerByModule[route.moduleId] || "src/app/FlowChainApp.tsx",
    businessObject: route.entityType || route.moduleId,
    apiDependency:
      route.id === "master-data:import"
        ? "/api/data-import/*"
        : route.id === "master-data:supplier-evaluation"
        ? "/api/master-data/suppliers, /api/master-data/supplier-insights, /api/master-data/suppliers/:id/tier"
        : route.id === "master-data:supplier-risks"
        ? "/api/master-data/supplier-risks"
        : route.id === "master-data:item-suppliers"
        ? "/api/master-data/item-suppliers"
        : route.id === "contracts:detail"
        ? "/api/contracts/:id, /api/uploads/stage, /api/attachments/:id/download"
        : route.id === "procurement:rfq"
        ? "/api/procurement/documents?type=rfq"
        : route.id === "procurement:rfq-detail"
          ? "/api/procurement/documents/rfq/:id"
          : route.id === "procurement:rfq-comparison"
            ? "/api/procurement/rfqs/:rfqId/comparison"
          : route.id === "procurement:order-document"
            ? "/api/procurement/orders/:id/document"
          : route.id === "sales:invoice-document"
            ? "/api/finance/customer-invoices/:id/document"
          : apiByModule[route.panelId === "finance" ? "finance" : route.moduleId],
    repositoryAuthority:
      classification === "LEGACY"
        ? "Retired legacy route"
        : route.id === "procurement:rfq-detail"
          ? "Tenant-scoped PostgreSQL direct document repository"
          : route.id === "procurement:rfq-comparison"
            ? "Tenant-scoped PostgreSQL RFQ Supplier Comparison Read Model"
          : classification === "FROZEN"
            ? "Capability or direct-route boundary"
          : classification === "INTERNAL"
            ? "Internal preview boundary"
            : "Tenant-scoped PostgreSQL repositories",
    readMaturity: readMaturityFor(route, classification),
    writeMaturity: writeMaturityFor(route, classification),
    requiredCapability,
    requiredPermission,
    compatibilityOnly: compatibilityRouteIds.has(route.id) || undefined,
    canonicalReplacement: legacyRouteRedirects[route.id]?.to,
    canonicalSearch: legacyRouteRedirects[route.id]?.search,
    canonicalKeeps: legacyRouteRedirects[route.id]?.keeps,
    canonicalOpens: legacyRouteRedirects[route.id]?.opens,
    knownLimitations: limitationFor(route, classification),
  };
}

export function buildRouteManifest(
  routes: AppRouteDefinition[],
): GovernedAppRouteDefinition[] {
  const declaredIds = new Set(routes.map((route) => route.id));
  validateRoutePolicyReferences(declaredIds);
  for (const route of routes) {
    if (!classificationById.has(route.id))
      throw new Error(`unclassified route: ${route.id}`);
  }
  return routes.map((route) =>
    Object.freeze({
      ...route,
      ...authorityForRoute(route),
    }),
  );
}

type RoutePolicyReferences = Partial<
  Record<
    | "classification policy"
    | "capability policy"
    | "permission policy"
    | "primary navigation"
    | "compatibility policy"
    | "authoritative write policy",
    Iterable<string>
  >
>;

export function validateRoutePolicyReferences(
  declaredIds: Set<string>,
  references: RoutePolicyReferences = {
    "classification policy": classificationById.keys(),
    "capability policy": routeCapability.keys(),
    "permission policy": routePermission.keys(),
    "primary navigation": Object.keys(primaryNavigation),
    "compatibility policy": compatibilityRouteIds,
    "authoritative write policy": authoritativeWriteRouteIds,
  },
) {
  for (const [policyName, policyIds] of Object.entries(references)) {
    for (const routeId of policyIds || []) {
      if (!declaredIds.has(routeId)) {
        throw new Error(`${policyName} references nonexistent route: ${routeId}`);
      }
    }
  }
}
