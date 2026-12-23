import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";
import { backfillTenantAuthorization } from "../server/auth/authorization-backfill.mjs";
import { createPrismaClient } from "../server/persistence/prisma-client.mjs";
import { listItemSupplierRecords, saveItemSupplier } from "../server/domain/master-data-commands.mjs";
import { localDemoSupplier, seedLocalDemo } from "../tests/fixtures/workspace/master-data.mjs";
import { seedLocalScenario } from "../tests/fixtures/workspace/scenario.mjs";
import { createTempClusterDirectory } from "./test-support/temp-cluster.mjs";

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const prismaCli = join(root, "node_modules", "prisma", "build", "index.js");
const tenantId = "tenant-flowchain-local";
const email = "kim@example.com";
const actorId = `USR-${createHash("sha256").update(email).digest("hex").slice(0, 16)}`;
const adminEmail = "admin@flowchain.local";
const adminActorId = `USR-${createHash("sha256").update(adminEmail).digest("hex").slice(0, 16)}`;
const comparisonViewerEmail = "comparison-viewer@example.com";
const comparisonViewerActorId = `USR-${createHash("sha256").update(comparisonViewerEmail).digest("hex").slice(0, 16)}`;
const apiPort = Number(process.env.PLAYWRIGHT_API_PORT || 18787);
const unsafeScaledDecimal = "90071992547409.1234";
const freePort = () => new Promise((resolvePort, reject) => {
  const socket = createNetServer().on("error", reject);
  socket.listen(0, "127.0.0.1", () => {
    const { port } = socket.address();
    socket.close(() => resolvePort(port));
  });
});
const pgPort = await freePort();
const password = `local-${randomUUID()}`;
const directory = await createTempClusterDirectory("flowchain-product-recovery-");
const database = "flowchain_product_recovery_browser";
const url = `postgresql://flowchain_browser:${encodeURIComponent(password)}@127.0.0.1:${pgPort}/${database}?schema=public`;
const pg = new EmbeddedPostgres({
  databaseDir: directory,
  user: "flowchain_browser",
  password,
  port: pgPort,
  persistent: false,
  onLog: () => {},
  onError: () => {},
});
let prisma;
let server;
// PLAYWRIGHT_US_TRIAL=true turns on the documented US trial capability set
// (server/domain/us-trial-capabilities.test.mjs) and an English workspace
// default, so the English trial spec reaches finance, sales and inventory
// operations. Without it the walkthrough keeps receiving posting only.
const usTrial = process.env.PLAYWRIGHT_US_TRIAL === "true";
const usTrialFlags = usTrial ? {
  FLOWCHAIN_ENABLE_DB_OUTBOUND_POSTING: "true",
  FLOWCHAIN_ENABLE_DB_INVENTORY_OPERATIONS: "true",
  FLOWCHAIN_ENABLE_DB_OPERATIONAL_FINANCE: "true",
  FLOWCHAIN_ENABLE_DB_MOBILE_OPERATIONS: "true",
  FLOWCHAIN_ENABLE_DATA_IMPORT: "true",
} : {};
// PLAYWRIGHT_CONTRACTS=true turns contracts on, as the local walkthrough does
// (they are off in the trial), so the scenario seeds its three contracts.
// Signed files go inside the cluster directory, so they are removed with it.
const contracts = process.env.PLAYWRIGHT_CONTRACTS === "true";
const contractFlags = contracts ? { FLOWCHAIN_ENABLE_CONTRACTS: "true", FLOWCHAIN_UPLOAD_STORAGE_DIR: join(directory, "uploads") } : {};
// PLAYWRIGHT_ASSISTANT_V2=true adds the assistant v2 reorder showcase to the
// walkthrough data (seedAssistantV2Showcase). The phase that sets it also
// passes FLOWCHAIN_AI_ASSISTANT_MODE=assistant_v2 and the recorded turns
// (FLOWCHAIN_AI_ASSISTANT_SCRIPTED), which this process keeps.
const assistantV2Showcase = process.env.PLAYWRIGHT_ASSISTANT_V2 === "true";
// PLAYWRIGHT_PUBLIC_DATA_DIR=<research data folder> seeds public demand data
// (M5, UCI Online Retail II; scripts/setup-public-data-scenario.mjs) instead of
// the walkthrough, for the assistant v2 evaluation (tests/ai-eval/v2-public).
// PLAYWRIGHT_PUBLIC_DATA_SETS names the sets, m5_main,m5_intermittent by default.
const publicDataDirectory = String(process.env.PLAYWRIGHT_PUBLIC_DATA_DIR || "").trim();

async function seedComparisonQuotation(client, quote) {
  await client.supplierQuotation.create({
    data: {
      id: quote.id,
      tenantId,
      rfqId: quote.rfqId,
      supplierId: quote.supplierId,
      supplierName: quote.supplierName,
      status: quote.status,
      quotedAmount: quote.amount,
      currency: quote.currency,
      metadata: { browserAcceptance: true },
    },
  });
  await client.supplierQuotationRevision.create({
    data: {
      id: quote.revisionId,
      tenantId,
      quotationId: quote.id,
      revisionNumber: 1,
      status: quote.status,
      currency: quote.currency,
      quotedAmount: quote.amount,
      submittedAt: ["submitted", "shortlisted", "not_selected", "withdrawn"].includes(quote.status) ? new Date("2030-01-06T08:30:00.000Z") : null,
      validUntil: new Date("2030-03-31T00:00:00.000Z"),
      deliveryDate: new Date(`${quote.deliveryDate}T00:00:00.000Z`),
      paymentTerms: quote.paymentTerms,
      source: "internal_recording",
      metadata: { browserAcceptance: true },
      lines: {
        create: [{
          id: `${quote.revisionId}-LINE-001`,
          rfqLineId: quote.lineId,
          itemId: "LOCAL-DEMO-ITEM-001",
          skuSnapshot: "TST-001",
          itemNameSnapshot: "Flow Controller",
          quantity: 50,
          unit: "pcs",
          unitPrice: quote.unitPrice,
          amount: quote.amount,
          deliveryDate: new Date("2030-02-18T00:00:00.000Z"),
          metadata: { browserAcceptance: true },
        }],
      },
    },
  });
}

async function seedCanonicalRfqBrowserScenario(client) {
  const comparisonAcceptance = process.env.PLAYWRIGHT_CANONICAL_RFQ_COMPARISON === "true";
  const supplierResponseAcceptance = process.env.PLAYWRIGHT_CANONICAL_RFQ_SUPPLIER_RESPONSE === "true";
  await client.rfq.create({
    data: {
      id: "LOCAL-DEMO-RFQ-001",
      tenantId,
      title: "Flow Controller RFQ",
      category: "Controllers",
      status: "collecting_quotes",
      supplierCount: comparisonAcceptance ? 5 : 4,
      respondedSupplierCount: comparisonAcceptance ? 2 : 1,
      dueDate: new Date("2030-01-10T00:00:00.000Z"),
      sourceRequestId: "LOCAL-DEMO-PR-001",
      linkedPoId: "LOCAL-DEMO-PO-001",
      currency: "CNY",
      metadata: {
        browserAcceptance: true,
        description: "Scenario record for verifying authoritative RFQ detail retrieval.",
      },
      lines: {
        create: [{
          id: "LOCAL-DEMO-RFQL-001",
          itemId: "LOCAL-DEMO-ITEM-001",
          sku: "TST-001",
          itemName: "Flow Controller",
          quantity: 50,
          unit: "pcs",
          metadata: {
            browserAcceptance: true,
            targetUnitPrice: 100,
            requiredDate: "2030-01-15",
            deliveryLocation: "LOCAL-DEMO-WH-001",
          },
        }, ...(supplierResponseAcceptance ? [{
          id: "LOCAL-DEMO-RFQL-002",
          itemId: "LOCAL-DEMO-ITEM-002",
          sku: "TST-002",
          itemName: "Temperature Sensor",
          quantity: 25,
          unit: "pcs",
          metadata: {
            browserAcceptance: true,
            targetUnitPrice: 40,
            requiredDate: "2030-01-16",
            deliveryLocation: "LOCAL-DEMO-WH-001",
          },
        }] : [])],
      },
    },
  });
  await client.supplierQuotation.create({
    data: {
      id: "LOCAL-DEMO-QUOTE-001",
      tenantId,
      rfqId: "LOCAL-DEMO-RFQ-001",
      supplierId: "LOCAL-DEMO-SUP-001",
      supplierName: localDemoSupplier("LOCAL-DEMO-SUP-001").name,
      status: "submitted",
      quotedAmount: 4900,
      currency: "CNY",
      submittedAt: new Date("2030-01-05T08:30:00.000Z"),
      metadata: {
        browserAcceptance: true,
        deliveryDate: "2030-01-14",
        paymentTerms: "NET30",
        validity: "2030-01-20",
      },
      lines: {
        create: [{
          id: "LOCAL-DEMO-QUOTEL-001",
          itemId: "LOCAL-DEMO-ITEM-001",
          sku: "TST-001",
          itemName: "Flow Controller",
          quantity: 50,
          unit: "pcs",
          unitPrice: 98,
          amount: 4900,
          metadata: { browserAcceptance: true },
        }],
      },
    },
  });
  await client.supplierQuotationRevision.create({
    data: {
      id: "LOCAL-DEMO-REV-001",
      tenantId,
      quotationId: "LOCAL-DEMO-QUOTE-001",
      revisionNumber: 1,
      status: "submitted",
      quotedAmount: 5000,
      currency: "CNY",
      submittedAt: new Date("2030-01-04T08:30:00.000Z"),
      deliveryDate: new Date("2030-01-16T00:00:00.000Z"),
      paymentTerms: "NET15",
      source: "internal_recording",
      metadata: { browserAcceptance: true },
      lines: {
        create: [{
          id: "LOCAL-DEMO-REVLINE-001",
          sourceQuotationLineId: "LOCAL-DEMO-QUOTEL-001",
          rfqLineId: "LOCAL-DEMO-RFQL-001",
          itemId: "LOCAL-DEMO-ITEM-001",
          skuSnapshot: "TST-001",
          itemNameSnapshot: "Flow Controller",
          quantity: 50,
          unit: "pcs",
          unitPrice: 100,
          amount: 5000,
          metadata: { browserAcceptance: true },
        }],
      },
    },
  });
  await client.supplierQuotationRevision.create({
    data: {
      id: "LOCAL-DEMO-REV-002",
      tenantId,
      quotationId: "LOCAL-DEMO-QUOTE-001",
      revisionNumber: 2,
      status: "submitted",
      quotedAmount: supplierResponseAcceptance ? unsafeScaledDecimal : 4900,
      currency: "CNY",
      submittedAt: new Date("2030-01-05T08:30:00.000Z"),
      deliveryDate: new Date("2030-01-14T00:00:00.000Z"),
      paymentTerms: "NET30",
      validUntil: new Date("2030-01-20T00:00:00.000Z"),
      source: "internal_recording",
      metadata: { browserAcceptance: true },
      lines: {
        create: [{
          id: "LOCAL-DEMO-REVLINE-002",
          sourceQuotationLineId: "LOCAL-DEMO-QUOTEL-001",
          rfqLineId: "LOCAL-DEMO-RFQL-001",
          itemId: "LOCAL-DEMO-ITEM-001",
          skuSnapshot: "TST-001",
          itemNameSnapshot: "Flow Controller",
          quantity: supplierResponseAcceptance ? unsafeScaledDecimal : 50,
          unit: "pcs",
          unitPrice: supplierResponseAcceptance ? "1.0000" : 98,
          amount: supplierResponseAcceptance ? unsafeScaledDecimal : 4900,
          metadata: { browserAcceptance: true },
        }],
      },
    },
  });
  if (comparisonAcceptance) {
    await seedComparisonQuotation(client, { id: "LOCAL-DEMO-QUOTE-002", rfqId: "LOCAL-DEMO-RFQ-001", lineId: "LOCAL-DEMO-RFQL-001", supplierId: "LOCAL-DEMO-SUP-002", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-002").name, status: "submitted", currency: "CNY", amount: 4875, unitPrice: 97.5, revisionId: "LOCAL-DEMO-REV-003", paymentTerms: "NET45", deliveryDate: "2030-02-20" });
    // Resolved from LOCAL_DEMO_SUPPLIERS so this harness cannot disagree with
    // the shared demo seed, which has already created these rows by the time
    // seedCanonicalRfqBrowserScenario runs. The P2002 tolerance below is kept
    // deliberately: the create is a no-op in that normal case, and still seeds
    // the participant when the scenario is exercised without the shared seed.
    for (const supplier of [
      localDemoSupplier("LOCAL-DEMO-SUP-005"),
      localDemoSupplier("LOCAL-DEMO-SUP-006"),
    ]) await client.supplier.create({ data: { id: supplier.id, code: supplier.code, name: supplier.name, tenantId, category: supplier.category, status: "active", metadata: { browserAcceptance: true } } }).catch((error) => {
      if (error?.code !== "P2002") throw error;
    });

    for (const scenario of [
      { id: "LOCAL-DEMO-RFQ-COMPARISON-SAME", lineId: "LOCAL-DEMO-RFQL-COMPARISON-SAME", title: "Same-currency supplier tie" },
      { id: "LOCAL-DEMO-RFQ-COMPARISON-MIXED", lineId: "LOCAL-DEMO-RFQL-COMPARISON-MIXED", title: "Multi-currency quote history" },
      { id: "LOCAL-DEMO-RFQ-COMPARISON-NO-QUOTE", lineId: "LOCAL-DEMO-RFQL-COMPARISON-NO-QUOTE", title: "Participants without quotations" },
      { id: "LOCAL-DEMO-RFQ-COMPARISON-DRAFT", lineId: "LOCAL-DEMO-RFQL-COMPARISON-DRAFT", title: "Draft quotations only" },
      { id: "LOCAL-DEMO-RFQ-COMPARISON-SINGLE", lineId: "LOCAL-DEMO-RFQL-COMPARISON-SINGLE", title: "One valid quotation" },
      { id: "LOCAL-DEMO-RFQ-COMPARISON-HISTORICAL", lineId: "LOCAL-DEMO-RFQL-COMPARISON-HISTORICAL", title: "Historical and withdrawn quotations" },
    ]) await client.rfq.create({ data: { id: scenario.id, tenantId, title: scenario.title, status: "collecting_quotes", supplierCount: 6, respondedSupplierCount: 2, currency: "CNY", metadata: { browserAcceptance: true }, lines: { create: [{ id: scenario.lineId, itemId: "LOCAL-DEMO-ITEM-001", sku: "TST-001", itemName: "Flow Controller", quantity: 50, unit: "pcs", metadata: { browserAcceptance: true } }] } } });

    for (const quote of [
      { id: "LOCAL-DEMO-QUOTE-SAME-A", rfqId: "LOCAL-DEMO-RFQ-COMPARISON-SAME", lineId: "LOCAL-DEMO-RFQL-COMPARISON-SAME", supplierId: "LOCAL-DEMO-SUP-001", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-001").name, status: "submitted", currency: "CNY", amount: 4900, unitPrice: 98, revisionId: "LOCAL-DEMO-REV-SAME-A", paymentTerms: "NET30", deliveryDate: "2030-02-20" },
      { id: "LOCAL-DEMO-QUOTE-SAME-B", rfqId: "LOCAL-DEMO-RFQ-COMPARISON-SAME", lineId: "LOCAL-DEMO-RFQL-COMPARISON-SAME", supplierId: "LOCAL-DEMO-SUP-002", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-002").name, status: "submitted", currency: "CNY", amount: 4875, unitPrice: 97.5, revisionId: "LOCAL-DEMO-REV-SAME-B", paymentTerms: "NET45", deliveryDate: "2030-02-20" },
      { id: "LOCAL-DEMO-QUOTE-MIXED-A", rfqId: "LOCAL-DEMO-RFQ-COMPARISON-MIXED", lineId: "LOCAL-DEMO-RFQL-COMPARISON-MIXED", supplierId: "LOCAL-DEMO-SUP-001", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-001").name, status: "submitted", currency: "CNY", amount: 4900, unitPrice: 98, revisionId: "LOCAL-DEMO-REV-MIXED-A", paymentTerms: "NET30", deliveryDate: "2030-02-20" },
      { id: "LOCAL-DEMO-QUOTE-MIXED-B", rfqId: "LOCAL-DEMO-RFQ-COMPARISON-MIXED", lineId: "LOCAL-DEMO-RFQL-COMPARISON-MIXED", supplierId: "LOCAL-DEMO-SUP-002", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-002").name, status: "shortlisted", currency: "USD", amount: 1200, unitPrice: 24, revisionId: "LOCAL-DEMO-REV-MIXED-B", paymentTerms: "NET45", deliveryDate: "2030-02-20" },
      { id: "LOCAL-DEMO-QUOTE-MIXED-C", rfqId: "LOCAL-DEMO-RFQ-COMPARISON-MIXED", lineId: "LOCAL-DEMO-RFQL-COMPARISON-MIXED", supplierId: "LOCAL-DEMO-SUP-003", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-003").name, status: "draft", currency: "CNY", amount: 4700, unitPrice: 94, revisionId: "LOCAL-DEMO-REV-MIXED-C", paymentTerms: "Not provided", deliveryDate: "2030-02-20" },
      { id: "LOCAL-DEMO-QUOTE-MIXED-D", rfqId: "LOCAL-DEMO-RFQ-COMPARISON-MIXED", lineId: "LOCAL-DEMO-RFQL-COMPARISON-MIXED", supplierId: "LOCAL-DEMO-SUP-004", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-004").name, status: "not_selected", currency: "CNY", amount: 4800, unitPrice: 96, revisionId: "LOCAL-DEMO-REV-MIXED-D", paymentTerms: "NET30", deliveryDate: "2030-02-20" },
      { id: "LOCAL-DEMO-QUOTE-MIXED-E", rfqId: "LOCAL-DEMO-RFQ-COMPARISON-MIXED", lineId: null, supplierId: "LOCAL-DEMO-SUP-005", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-005").name, status: "withdrawn", currency: "CNY", amount: 4850, unitPrice: 97, revisionId: "LOCAL-DEMO-REV-MIXED-E", paymentTerms: "NET30", deliveryDate: "2030-02-20" },
      { id: "LOCAL-DEMO-QUOTE-DRAFT-C", rfqId: "LOCAL-DEMO-RFQ-COMPARISON-DRAFT", lineId: "LOCAL-DEMO-RFQL-COMPARISON-DRAFT", supplierId: "LOCAL-DEMO-SUP-003", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-003").name, status: "draft", currency: "CNY", amount: 4700, unitPrice: 94, revisionId: "LOCAL-DEMO-REV-DRAFT-C", paymentTerms: "Not provided", deliveryDate: "2030-02-20" },
      { id: "LOCAL-DEMO-QUOTE-SINGLE-A", rfqId: "LOCAL-DEMO-RFQ-COMPARISON-SINGLE", lineId: "LOCAL-DEMO-RFQL-COMPARISON-SINGLE", supplierId: "LOCAL-DEMO-SUP-001", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-001").name, status: "submitted", currency: "CNY", amount: 4900, unitPrice: 98, revisionId: "LOCAL-DEMO-REV-SINGLE-A", paymentTerms: "NET30", deliveryDate: "2030-02-20" },
      { id: "LOCAL-DEMO-QUOTE-HISTORICAL-D", rfqId: "LOCAL-DEMO-RFQ-COMPARISON-HISTORICAL", lineId: "LOCAL-DEMO-RFQL-COMPARISON-HISTORICAL", supplierId: "LOCAL-DEMO-SUP-004", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-004").name, status: "not_selected", currency: "CNY", amount: 4800, unitPrice: 96, revisionId: "LOCAL-DEMO-REV-HISTORICAL-D", paymentTerms: "NET30", deliveryDate: "2030-02-20" },
      { id: "LOCAL-DEMO-QUOTE-HISTORICAL-E", rfqId: "LOCAL-DEMO-RFQ-COMPARISON-HISTORICAL", lineId: "LOCAL-DEMO-RFQL-COMPARISON-HISTORICAL", supplierId: "LOCAL-DEMO-SUP-005", supplierName: localDemoSupplier("LOCAL-DEMO-SUP-005").name, status: "withdrawn", currency: "CNY", amount: 4850, unitPrice: 97, revisionId: "LOCAL-DEMO-REV-HISTORICAL-E", paymentTerms: "NET30", deliveryDate: "2030-02-20" },
    ]) await seedComparisonQuotation(client, quote);

    await client.rfqSupplierParticipation.createMany({ data: [
      ...["001", "002", "003", "004", "005"].map((suffix) => ({ id: `LOCAL-DEMO-RFQSP-MIXED-${suffix}`, tenantId, rfqId: "LOCAL-DEMO-RFQ-COMPARISON-MIXED", supplierId: `LOCAL-DEMO-SUP-${suffix}`, status: suffix === "003" ? "planned" : "response_recorded", metadata: { browserAcceptance: true } })),
      { id: "LOCAL-DEMO-RFQSP-MIXED-006", tenantId, rfqId: "LOCAL-DEMO-RFQ-COMPARISON-MIXED", supplierId: "LOCAL-DEMO-SUP-006", status: "planned", metadata: { browserAcceptance: true } },
      { id: "LOCAL-DEMO-RFQSP-NO-QUOTE-006", tenantId, rfqId: "LOCAL-DEMO-RFQ-COMPARISON-NO-QUOTE", supplierId: "LOCAL-DEMO-SUP-006", status: "planned", metadata: { browserAcceptance: true } },
      { id: "LOCAL-DEMO-RFQSP-SAME-001", tenantId, rfqId: "LOCAL-DEMO-RFQ-COMPARISON-SAME", supplierId: "LOCAL-DEMO-SUP-001", status: "response_recorded", metadata: { browserAcceptance: true } },
      { id: "LOCAL-DEMO-RFQSP-SAME-002", tenantId, rfqId: "LOCAL-DEMO-RFQ-COMPARISON-SAME", supplierId: "LOCAL-DEMO-SUP-002", status: "response_recorded", metadata: { browserAcceptance: true } },
      { id: "LOCAL-DEMO-RFQSP-DRAFT-003", tenantId, rfqId: "LOCAL-DEMO-RFQ-COMPARISON-DRAFT", supplierId: "LOCAL-DEMO-SUP-003", status: "planned", metadata: { browserAcceptance: true } },
      { id: "LOCAL-DEMO-RFQSP-SINGLE-001", tenantId, rfqId: "LOCAL-DEMO-RFQ-COMPARISON-SINGLE", supplierId: "LOCAL-DEMO-SUP-001", status: "response_recorded", metadata: { browserAcceptance: true } },
      { id: "LOCAL-DEMO-RFQSP-HISTORICAL-004", tenantId, rfqId: "LOCAL-DEMO-RFQ-COMPARISON-HISTORICAL", supplierId: "LOCAL-DEMO-SUP-004", status: "response_recorded", metadata: { browserAcceptance: true } },
      { id: "LOCAL-DEMO-RFQSP-HISTORICAL-005", tenantId, rfqId: "LOCAL-DEMO-RFQ-COMPARISON-HISTORICAL", supplierId: "LOCAL-DEMO-SUP-005", status: "response_recorded", metadata: { browserAcceptance: true } },
    ] });
  }
  await client.rfqSupplierParticipation.createMany({
    data: [
      { id: "LOCAL-DEMO-RFQSP-001", tenantId, rfqId: "LOCAL-DEMO-RFQ-001", supplierId: "LOCAL-DEMO-SUP-001", status: "response_recorded", invitedAt: new Date("2030-01-02T00:00:00.000Z"), respondedAt: new Date("2030-01-05T08:30:00.000Z"), metadata: { browserAcceptance: true } },
      { id: "LOCAL-DEMO-RFQSP-002", tenantId, rfqId: "LOCAL-DEMO-RFQ-001", supplierId: "LOCAL-DEMO-SUP-002", status: comparisonAcceptance ? "response_recorded" : supplierResponseAcceptance ? "planned" : "invited_internal", invitedAt: supplierResponseAcceptance ? null : new Date("2030-01-02T00:00:00.000Z"), respondedAt: comparisonAcceptance ? new Date("2030-01-06T08:30:00.000Z") : null, metadata: { browserAcceptance: true } },
      { id: "LOCAL-DEMO-RFQSP-003", tenantId, rfqId: "LOCAL-DEMO-RFQ-001", supplierId: "LOCAL-DEMO-SUP-003", status: "declined", invitedAt: new Date("2030-01-02T00:00:00.000Z"), metadata: { browserAcceptance: true } },
      { id: "LOCAL-DEMO-RFQSP-004", tenantId, rfqId: "LOCAL-DEMO-RFQ-001", supplierId: "LOCAL-DEMO-SUP-004", status: "withdrawn", invitedAt: new Date("2030-01-02T00:00:00.000Z"), withdrawnAt: new Date("2030-01-06T00:00:00.000Z"), metadata: { browserAcceptance: true } },
      ...(comparisonAcceptance ? [{ id: "LOCAL-DEMO-RFQSP-005", tenantId, rfqId: "LOCAL-DEMO-RFQ-001", supplierId: "LOCAL-DEMO-SUP-005", status: "planned", metadata: { browserAcceptance: true } }] : []),
    ],
  });
  await client.rfq.create({
    data: {
      id: "LOCAL-DEMO-RFQ EMPTY",
      tenantId,
      title: "Valid RFQ without lines or quotations",
      status: "draft",
      dueDate: new Date("2030-02-01T00:00:00.000Z"),
      currency: "CNY",
      metadata: { browserAcceptance: true },
    },
  });
  if (supplierResponseAcceptance) {
    await client.rfq.create({
      data: {
        id: "LOCAL-DEMO-RFQ-CLOSED",
        tenantId,
        title: "Closed supplier response RFQ",
        status: "closed",
        currency: "CNY",
        metadata: { browserAcceptance: true },
        lines: { create: [{ id: "LOCAL-DEMO-RFQL-CLOSED", itemId: "LOCAL-DEMO-ITEM-001", sku: "TST-001", itemName: "Flow Controller", quantity: 1, unit: "pcs", metadata: { browserAcceptance: true } }] },
      },
    });
    await client.rfqSupplierParticipation.create({
      data: { id: "LOCAL-DEMO-RFQSP-CLOSED", tenantId, rfqId: "LOCAL-DEMO-RFQ-CLOSED", supplierId: "LOCAL-DEMO-SUP-002", status: "planned", metadata: { browserAcceptance: true } },
    });
  }
}

// US trial only, on the walkthrough data: two more sales orders for the
// English trial spec's delivery risk checks. One has three lines, so the read
// API names it after its first item; the other is on hold, so it is blocked.
// Both were confirmed, so each is what confirming now requires (design audit
// C5): a customer from Customers, active, and a price on every line. No
// stock is reserved for either, and no other phase sees them.
const US_TRIAL_CUSTOMERS = Object.freeze({
  harbor: { id: "TRIAL-HARBOR-ID", code: "TRIAL-HARBOR", name: "Harbor Supply Co" },
  lakeside: { id: "TRIAL-LAKESIDE-ID", code: "TRIAL-LAKESIDE", name: "Lakeside Outfitters" },
});
async function seedUsTrialSalesOrders(client) {
  const items = Object.fromEntries((await client.item.findMany({ where: { tenantId, sku: { in: ["TST-001", "TST-002", "TST-003"] } } })).map((item) => [item.sku, item]));
  const metadata = { browserAcceptance: true, usTrial: true };
  const promisedDate = new Date(Date.now() + 7 * 86_400_000);
  await client.runtimeRecord.createMany({
    data: Object.values(US_TRIAL_CUSTOMERS).map((customer) => ({
      id: randomUUID(), tenantId, namespace: "master-data.customers", recordKey: customer.code,
      payload: { ...customer, status: "active", currency: "USD", version: 1, ...metadata },
    })),
  });
  // The sales price of each item (USD); quantity times price is the line amount.
  const PRICES = { "TST-001": 58, "TST-002": 26.5, "TST-003": 12 };
  const line = (id, sku, orderedQuantity) => ({ id, itemId: items[sku].id, sku, itemName: items[sku].name, orderedQuantity, unit: items[sku].unit || "pcs", unitPrice: PRICES[sku], amount: orderedQuantity * PRICES[sku], metadata });
  await client.salesOrder.create({
    data: {
      id: "LOCAL-TRIAL-SO-101", tenantId, orderNumber: "LOCAL-TRIAL-SO-101", customerId: US_TRIAL_CUSTOMERS.harbor.id, customerName: US_TRIAL_CUSTOMERS.harbor.name, workflowStatus: "confirmed",
      promisedDate, currency: "USD", metadata,
      lines: { create: [line("LOCAL-TRIAL-SOL-101-1", "TST-001", 12), line("LOCAL-TRIAL-SOL-101-2", "TST-002", 8), line("LOCAL-TRIAL-SOL-101-3", "TST-003", 20)] },
    },
  });
  await client.salesOrder.create({
    data: {
      id: "LOCAL-TRIAL-SO-102", tenantId, orderNumber: "LOCAL-TRIAL-SO-102", customerId: US_TRIAL_CUSTOMERS.lakeside.id, customerName: US_TRIAL_CUSTOMERS.lakeside.name, workflowStatus: "on_hold",
      promisedDate, currency: "USD", metadata,
      lines: { create: [line("LOCAL-TRIAL-SOL-102-1", "TST-002", 5)] },
    },
  });
}

// The reorder showcase of assistant v2 (docs/ai-assistant-v2-design.md §11
// S4), on the walkthrough data: two more items fall below their stock levels,
// and each item the form suggests has a preferred supplier with a reference
// price and a lead time, so the in-chat form can create the request. TST-001
// stays covered by the walkthrough's open request. An open RFQ is there for
// the invitation card. No other phase sees it.
async function seedAssistantV2Showcase(client) {
  for (const [sku, levels] of [["TST-002", { safetyStock: 1500, reorderPoint: 2000 }], ["TST-006", { safetyStock: 1200, reorderPoint: 1500 }]]) {
    await client.item.updateMany({ where: { tenantId, sku }, data: levels });
  }
  // The walkthrough seed may already link the supplier; that link is updated.
  for (const [sku, supplierId, referencePrice, leadTimeDays] of [["TST-001", "LOCAL-DEMO-SUP-001", 42.5, 14], ["TST-002", "LOCAL-DEMO-SUP-001", 18.75, 14], ["TST-006", "LOCAL-DEMO-SUP-002", 0.85, 10]]) {
    const item = await client.item.findFirst({ where: { tenantId, sku } });
    const [link] = item ? await listItemSupplierRecords(client, tenantId, { itemId: item.id, supplierId }) : [];
    const values = { preferred: true, referencePrice, leadTimeDays, currency: "USD" };
    await saveItemSupplier(client, sku, link?.id ?? null, link ? { ...values, expectedVersion: Number(link.payload?.version || 1) } : { ...values, supplierId }, adminActorId, { tenantId });
  }
  // An open RFQ two suppliers are still to be invited to; a third declined.
  const asked = await client.item.findMany({ where: { tenantId, sku: { in: ["TST-002", "TST-006"] } }, orderBy: { sku: "asc" } });
  await client.rfq.create({
    data: {
      id: "SHOWCASE-RFQ-001",
      tenantId,
      number: "RFQ-203001-0001",
      title: "Spring sensor order",
      status: "open",
      supplierCount: 3,
      dueDate: new Date("2030-01-10T00:00:00.000Z"),
      currency: "USD",
      metadata: { browserAcceptance: true },
      lines: { create: asked.map((item, index) => ({ id: `SHOWCASE-RFQL-00${index + 1}`, itemId: item.id, sku: item.sku, itemName: item.name, quantity: 1200 * (index + 1), unit: "pcs", metadata: { browserAcceptance: true, ...(index ? {} : { requiredDate: "2030-02-15" }) } })) },
    },
  });
  await client.rfqSupplierParticipation.createMany({ data: ["planned", "planned", "declined"].map((status, index) => ({ id: `SHOWCASE-RFQSP-00${index + 1}`, tenantId, rfqId: "SHOWCASE-RFQ-001", supplierId: `LOCAL-DEMO-SUP-00${index + 1}`, status, metadata: { browserAcceptance: true } })) });
}

async function cleanup() {
  await new Promise((resolveClose) => server?.close(resolveClose) || resolveClose());
  await prisma?.$disconnect().catch(() => {});
  await pg.stop().catch(() => {});
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}

try {
  await pg.initialise();
  await pg.start();
  await pg.createDatabase(database);
  Object.assign(process.env, {
    DATABASE_URL: url,
    DATABASE_URL_TEST: url,
    FLOWCHAIN_APPROVAL_EMAILS: process.env.FLOWCHAIN_APPROVAL_EMAILS || "off",
    FLOWCHAIN_PERSISTENCE_MODE: "database",
    FLOWCHAIN_DEV_LOCAL: "true",
    FLOWCHAIN_ENABLE_DB_OUTBOUND_POSTING: "false",
    FLOWCHAIN_ENABLE_DB_RECEIVING_POSTING: "true",
    FLOWCHAIN_DEFAULT_TENANT_ID: tenantId,
    FLOWCHAIN_ALLOW_LOCAL_ACTOR_BOOTSTRAP: "false",
    FLOWCHAIN_LOCAL_SESSION_SECRET: `product-recovery-${randomUUID()}-secure`,
    SCM_API_PORT: String(apiPort),
    NODE_ENV: "development",
    ...usTrialFlags,
    ...contractFlags,
    // An order change card for a sales order saves only with outbound on.
    ...(assistantV2Showcase ? { FLOWCHAIN_ENABLE_DB_OUTBOUND_POSTING: "true" } : {}),
  });
  await execFileAsync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: root,
    env: process.env,
    maxBuffer: 10 * 1024 * 1024,
  });
  prisma = await createPrismaClient(process.env);
  await prisma.tenant.create({ data: { id: tenantId, name: "Product Recovery Browser Tenant", defaultLanguage: usTrial ? "en-US" : "zh-CN", countryCode: "US", locale: "en-US", currency: publicDataDirectory && /uci/.test(String(process.env.PLAYWRIGHT_PUBLIC_DATA_SETS || "")) ? "GBP" : "USD", timezone: "America/New_York" } });
  await prisma.user.create({
    data: {
      id: adminActorId,
      tenantId,
      email: adminEmail,
      name: "Initial Admin",
      role: "admin",
      jobTitle: "Workspace Administrator",
    },
  });
  if (process.env.PLAYWRIGHT_CANONICAL_RFQ_COMPARISON === "true") await prisma.user.create({
    data: {
      id: comparisonViewerActorId,
      tenantId,
      email: comparisonViewerEmail,
      name: "Comparison Viewer",
      role: "viewer",
      jobTitle: "Read-only Viewer",
    },
  });
  await prisma.user.create({
    data: {
      id: actorId,
      tenantId,
      email,
      name: "Kim",
      role: "manager",
      jobTitle: "Supply Chain Manager",
    },
  });
  // As pilot:setup does: provision roles before the scenario posts its receipts.
  await backfillTenantAuthorization(prisma, tenantId, { actorId: adminActorId });
  if (publicDataDirectory) {
    const { readPublicDataInstances } = await import("./public-data-instance.mjs");
    const { seedPublicDataScenario } = await import("./setup-public-data-scenario.mjs");
    const seeded = await seedPublicDataScenario(prisma, process.env, { instances: readPublicDataInstances(publicDataDirectory, process.env.PLAYWRIGHT_PUBLIC_DATA_SETS) });
    console.log(`Public data seeded: ${JSON.stringify(seeded)}`);
  } else await seedLocalDemo(prisma, process.env);
  if (!publicDataDirectory && process.env.PLAYWRIGHT_PRODUCT_RECOVERY_EMPTY !== "true") {
    await seedLocalScenario(prisma, process.env);
    if (usTrial) await seedUsTrialSalesOrders(prisma);
    if (assistantV2Showcase) await seedAssistantV2Showcase(prisma);
    if (process.env.PLAYWRIGHT_CANONICAL_RFQ_DETAIL === "true" || process.env.PLAYWRIGHT_CANONICAL_RFQ_COMPARISON === "true" || process.env.PLAYWRIGHT_CANONICAL_RFQ_SUPPLIER_RESPONSE === "true") {
      await seedCanonicalRfqBrowserScenario(prisma);
    }
  }
  await backfillTenantAuthorization(prisma, tenantId, { actorId: adminActorId });
  const { createScmServer } = await import("../server/scm-api.mjs");
  server = createScmServer();
  server.listen(apiPort, "127.0.0.1", () => {
    console.log(`Product Recovery browser API ready on ${apiPort}`);
  });
} catch (error) {
  console.error(String(error?.stack || error).replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[REDACTED_DATABASE_URL]"));
  await cleanup();
  process.exit(1);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await cleanup();
    process.exit(0);
  });
}
