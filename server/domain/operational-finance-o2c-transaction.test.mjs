import assert from "node:assert/strict";
import test from "node:test";
import { createPrismaClient } from "../persistence/prisma-client.mjs";
import { createOperationalFinanceO2cCommandService } from "./operational-finance-o2c-command-service.mjs";
import {
  agingBucket,
  agingDays,
  createOperationalFinanceO2cReadService,
  overdueBefore,
  overdueReceivableWhere,
} from "./operational-finance-o2c-read-service.mjs";
import { buildShipmentReversalPlan } from "./outbound-transaction-policy.mjs";
import { buildCustomerReturnReversalPlan } from "./customer-return-transaction-policy.mjs";

const databaseUrl =
  process.env.DATABASE_URL_TEST || process.env.DATABASE_URL || "";
const enabled = Boolean(databaseUrl);
const tenantId = "tenant-operational-finance-o2c";
const otherTenantId = "tenant-operational-finance-o2c-other";
const managerId = "manager-operational-finance-o2c";
const specialistId = "specialist-operational-finance-o2c";
const viewerId = "viewer-operational-finance-o2c";
const env = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  DATABASE_URL_TEST: databaseUrl,
  FLOWCHAIN_PERSISTENCE_MODE: "database",
  FLOWCHAIN_ENABLE_DB_OPERATIONAL_FINANCE: "true",
  FLOWCHAIN_ALLOW_LOCAL_ACTOR_BOOTSTRAP: "false",
  NODE_ENV: "test",
};
const identity = (userId, role, currentTenantId = tenantId) => ({
  authenticated: true,
  tenantId: currentTenantId,
  userId,
  role,
  source: "test",
});
const manager = { identity: identity(managerId, "manager") };
const specialist = {
  identity: identity(specialistId, "business-specialist"),
};
const viewer = { identity: identity(viewerId, "viewer") };
const capabilities = Object.fromEntries(
  ["customer-invoice", "receivable-obligation", "customer-credit-note"].map(
    (id) => [id, { id, enabled: true, maturity: "beta" }],
  ),
);

async function seed(prisma) {
  await prisma.tenant.createMany({
    data: [
      {
        id: tenantId,
        name: "Operational Finance O2C",
        timezone: "America/New_York",
      },
      { id: otherTenantId, name: "Other O2C Tenant" },
    ],
  });
  await prisma.user.createMany({
    data: [
      {
        id: managerId,
        tenantId,
        email: "manager-o2c@flowchain.invalid",
        name: "O2C Manager",
        role: "manager",
      },
      {
        id: specialistId,
        tenantId,
        email: "specialist-o2c@flowchain.invalid",
        name: "O2C Specialist",
        role: "business-specialist",
      },
      {
        id: viewerId,
        tenantId,
        email: "viewer-o2c@flowchain.invalid",
        name: "O2C Viewer",
        role: "viewer",
      },
      {
        id: "other-o2c-manager",
        tenantId: otherTenantId,
        email: "other-o2c@flowchain.invalid",
        name: "Other O2C Manager",
        role: "manager",
      },
    ],
  });
  await prisma.item.create({
    data: {
      id: "item-operational-finance-o2c",
      tenantId,
      sku: "FIN-O2C",
      name: "O2C Item",
      unit: "EA",
    },
  });
  await prisma.warehouse.create({
    data: {
      id: "warehouse-operational-finance-o2c",
      tenantId,
      code: "O2C-WH",
      name: "O2C Warehouse",
    },
  });
  await prisma.quarantineInventoryBalance.create({
    data: {
      id: "quarantine-operational-finance-o2c",
      tenantId,
      itemId: "item-operational-finance-o2c",
      sku: "FIN-O2C",
      itemName: "O2C Item",
      warehouseId: "warehouse-operational-finance-o2c",
      warehouseKey: "warehouse-operational-finance-o2c",
      location: "Q-01",
      locationKey: "q-01",
      onHandQuantity: "2.0000",
      unit: "EA",
    },
  });
}

async function shipment(prisma, suffix, currency = "CNY") {
  const orderId = `SO-O2C-${suffix}`;
  const orderLineId = `SOL-O2C-${suffix}`;
  const shipmentId = `SHIP-O2C-${suffix}`;
  const shipmentLineId = `SHIPL-O2C-${suffix}`;
  await prisma.salesOrder.create({
    data: {
      id: orderId,
      tenantId,
      orderNumber: `SO-${suffix}`,
      customerId: `customer-${suffix}`,
      customerName: `Customer ${suffix}`,
      workflowStatus: "confirmed",
      reservationStatus: "fully_reserved",
      fulfillmentStatus: "fully_fulfilled",
      currency,
      lines: {
        create: {
          id: orderLineId,
          itemId: "item-operational-finance-o2c",
          sku: "FIN-O2C",
          itemName: "O2C Item",
          orderedQuantity: "10.0000",
          fulfilledQuantity: "10.0000",
          unit: "EA",
          unitPrice: "12.5000",
          amount: "125.0000",
        },
      },
    },
  });
  await prisma.shipmentDocument.create({
    data: {
      id: shipmentId,
      tenantId,
      shipmentNumber: `SHIP-${suffix}`,
      salesOrderId: orderId,
      workflowStatus: "ready",
      postingStatus: "posted",
      postedAt: new Date("2026-07-01T12:00:00.000Z"),
      postedById: managerId,
      lines: {
        create: {
          id: shipmentLineId,
          salesOrderLineId: orderLineId,
          itemId: "item-operational-finance-o2c",
          sku: "FIN-O2C",
          requestedQuantity: "10.0000",
          postedQuantity: "10.0000",
          unit: "EA",
        },
      },
    },
  });
  return { orderId, orderLineId, shipmentId, shipmentLineId, currency };
}

// The invoice number a client sends is ignored: the server assigns
// CI-YYYYMM-NNNN when the draft is created.
const invoiceInput = (source, suffix, quantity = "4.0000") => ({
  invoiceNumber: `CUS-INV-${suffix}`,
  shipmentId: source.shipmentId,
  currency: source.currency,
  invoiceDate: "2026-07-01T00:00:00.000Z",
  dueDate: "2026-07-10T00:00:00.000Z",
  totalAmount: String(Number(quantity) * 12.5 + 2),
  lines: [
    {
      shipmentLineId: source.shipmentLineId,
      quantity,
      enteredTaxAmount: "2.0000",
    },
  ],
});

async function issueInvoice(command, input, suffix) {
  const created = await command.createCustomerInvoice(
    { ...input, idempotencyKey: `create-${suffix}` },
    specialist,
  );
  await command.submitCustomerInvoice(
    created.invoice.id,
    {
      expectedVersion: 0,
      idempotencyKey: `submit-${suffix}`,
    },
    specialist,
  );
  await command.approveCustomerInvoice(
    created.invoice.id,
    {
      expectedVersion: 1,
      idempotencyKey: `approve-${suffix}`,
    },
    manager,
  );
  return command.issueCustomerInvoice(
    created.invoice.id,
    {
      expectedVersion: 2,
      obligationNumber: `AR-${suffix}`,
      idempotencyKey: `issue-${suffix}`,
    },
    manager,
  );
}

async function postedCustomerReturn(prisma, source, suffix) {
  const requestId = `RR-O2C-${suffix}`;
  const requestLineId = `RRL-O2C-${suffix}`;
  const authorizationId = `RA-O2C-${suffix}`;
  const authorizationLineId = `RAL-O2C-${suffix}`;
  const postingId = `RP-O2C-${suffix}`;
  const postingLineId = `RPL-O2C-${suffix}`;
  await prisma.returnRequest.create({
    data: {
      id: requestId,
      tenantId,
      requestNumber: `RR-${suffix}`,
      returnType: "customer_return",
      partnerId: `customer-${suffix}`,
      partnerNameSnapshot: `Customer ${suffix}`,
      sourceDocumentType: "ShipmentDocument",
      sourceDocumentId: source.shipmentId,
      sourceDocumentNumber: `SHIP-${suffix}`,
      reasonCode: "customer_return",
      workflowStatus: "authorized",
      requestedById: managerId,
      submittedAt: new Date(),
      submittedById: managerId,
      lines: {
        create: {
          id: requestLineId,
          sourceDocumentType: "ShipmentDocument",
          sourceDocumentId: source.shipmentId,
          sourceDocumentLineId: source.shipmentLineId,
          sourceQuantity: "10.0000",
          itemId: "item-operational-finance-o2c",
          sku: "FIN-O2C",
          itemName: "O2C Item",
          requestedQuantity: "2.0000",
          unit: "EA",
          reasonCode: "customer_return",
        },
      },
    },
  });
  await prisma.returnAuthorization.create({
    data: {
      id: authorizationId,
      tenantId,
      authorizationNumber: `RA-${suffix}`,
      returnRequestId: requestId,
      workflowStatus: "executed",
      authorizedAt: new Date(),
      authorizedById: managerId,
      lines: {
        create: {
          id: authorizationLineId,
          returnRequestLineId: requestLineId,
          authorizedQuantity: "2.0000",
          dispositionRoute: "receive_to_quarantine",
        },
      },
    },
  });
  await prisma.returnPostingDocument.create({
    data: {
      id: postingId,
      tenantId,
      postingNumber: `RP-${suffix}`,
      returnAuthorizationId: authorizationId,
      postingType: "customer_return_receipt",
      workflowStatus: "ready",
      postingStatus: "posted",
      warehouseId: "warehouse-operational-finance-o2c",
      readyAt: new Date(),
      readyById: managerId,
      postedAt: new Date(),
      postedById: managerId,
      lines: {
        create: {
          id: postingLineId,
          returnAuthorizationLineId: authorizationLineId,
          itemId: "item-operational-finance-o2c",
          sku: "FIN-O2C",
          itemName: "O2C Item",
          quantity: "2.0000",
          unit: "EA",
          warehouseId: "warehouse-operational-finance-o2c",
          location: "Q-01",
          locationKey: "q-01",
          quarantineBalanceId: "quarantine-operational-finance-o2c",
        },
      },
    },
  });
  return { postingId, postingLineId };
}

test(
  "O2C invoice and receivable lifecycle is shipment-backed, idempotent, tenant-safe, and collection-free",
  { skip: !enabled },
  async () => {
    const prisma = await createPrismaClient(env);
    try {
      await seed(prisma);
      const command = createOperationalFinanceO2cCommandService({
        prisma,
        env,
        now: () => new Date("2026-07-17T16:00:00.000Z"),
      });
      const read = createOperationalFinanceO2cReadService({
        prisma,
        capabilities,
        now: () => new Date("2026-07-17T16:00:00.000Z"),
      });
      const cny = await shipment(prisma, "CNY", "CNY");
      const payload = invoiceInput(cny, "CNY");
      const preview = await command.previewCustomerInvoice(payload, specialist);
      assert.equal(preview.allowed, true);
      // The preview has no number yet; without one it is still allowed.
      assert.equal(preview.invoice.invoiceNumber, null);
      const { invoiceNumber: _typed, ...unnumbered } = payload;
      assert.equal((await command.previewCustomerInvoice(unnumbered, specialist)).allowed, true);
      assert.equal(preview.invoice.totalAmount, "52.0000");
      assert.equal(preview.source.shipmentId, cny.shipmentId);
      assert.equal(preview.fxConverted, false);

      await assert.rejects(
        command.createCustomerInvoice(
          { ...payload, idempotencyKey: "viewer-create" },
          viewer,
        ),
        (error) => error.code === "AUTHORIZATION_PERMISSION_DENIED",
      );
      const issued = await issueInvoice(command, payload, "CNY");
      assert.equal(issued.invoice.status, "issued");
      // July 17 in the workspace (New York): the first invoice of July.
      assert.equal(issued.invoice.invoiceNumber, "CI-202607-0001");
      assert.equal(issued.receivable.status, "open");
      assert.equal(issued.receivable.outstandingAmount, "52");
      assert.equal(issued.receivable.settlementVerified, false);
      const replay = await command.issueCustomerInvoice(
        issued.invoice.id,
        {
          expectedVersion: 2,
          obligationNumber: "AR-CNY",
          idempotencyKey: "issue-CNY",
        },
        manager,
      );
      assert.equal(replay.idempotentReplay, true);
      assert.equal(
        await prisma.receivableObligation.count({
          where: { customerInvoiceId: issued.invoice.id },
        }),
        1,
      );

      const excess = await command.previewCustomerInvoice(
        invoiceInput(cny, "EXCESS", "7.0000"),
        specialist,
      );
      assert.equal(excess.allowed, true);
      const excessDraft = await command.createCustomerInvoice(
        {
          ...invoiceInput(cny, "EXCESS", "7.0000"),
          idempotencyKey: "create-excess",
        },
        specialist,
      );
      assert.equal(excessDraft.invoice.invoiceNumber, "CI-202607-0002");
      await assert.rejects(
        command.submitCustomerInvoice(
          excessDraft.invoice.id,
          { expectedVersion: 0, idempotencyKey: "submit-excess" },
          specialist,
        ),
        (error) =>
          error.code === "CUSTOMER_INVOICE_QUANTITY_EXCEEDS_SHIPPED",
      );

      const detail = await read.customerInvoiceDetail(
        issued.invoice.id,
        viewer,
      );
      assert.equal(detail.evidence[1].postingStatus, "posted");
      assert.equal(detail.reconciliation.fxConverted, false);
      assert.deepEqual(detail.availableActions, []);
      const returned = await postedCustomerReturn(prisma, cny, "CNY");
      const creditInput = {
        creditNoteNumber: "CUS-CN-CNY",
        customerInvoiceId: issued.invoice.id,
        returnPostingId: returned.postingId,
        currency: "CNY",
        lines: [
          {
            customerInvoiceLineId: detail.lines[0].id,
            returnPostingLineId: returned.postingLineId,
            quantity: "2.0000",
            pricingSource: "original_invoice",
            enteredTaxAmount: "0.0000",
          },
        ],
      };
      const creditPreview = await command.previewCustomerCreditNote(
        creditInput,
        specialist,
      );
      assert.equal(creditPreview.allowed, true);
      // The amounts show only to a role that may read them.
      assert.equal(creditPreview.creditNote.totalAmount, null);
      assert.equal((await command.previewCustomerCreditNote(creditInput, manager)).creditNote.totalAmount, "25.0000");
      assert.equal(creditPreview.refundExecution, false);
      const credit = await command.createCustomerCreditNote(
        { ...creditInput, idempotencyKey: "create-customer-credit-cny" },
        specialist,
      );
      const approvedCredit = await command.approveCustomerCreditNote(
        credit.creditNote.id,
        {
          expectedVersion: 0,
          idempotencyKey: "approve-customer-credit-cny",
        },
        manager,
      );
      assert.equal(approvedCredit.creditNote.status, "approved");
      const receivableAfterCredit =
        await prisma.receivableObligation.findUnique({
          where: { id: issued.receivable.id },
        });
      assert.equal(String(receivableAfterCredit.outstandingAmount), "27");
      assert.equal(String(receivableAfterCredit.approvedCreditAmount), "25");
      const creditList = await read.listCustomerCreditNotes({}, viewer);
      assert.equal(creditList.total, 1);
      assert.equal(creditList.items[0].returnPostingId, returned.postingId);
      assert.equal(creditList.items[0].refundExecuted, false);

      const receivableId = issued.receivable.id;
      const disputePreview = await command.previewReceivableAction(
        "dispute",
        receivableId,
        { expectedVersion: 1, reason: "Customer contests quantity" },
        manager,
      );
      assert.equal(disputePreview.allowed, true);
      const disputed = await command.disputeReceivable(
        receivableId,
        {
          expectedVersion: 1,
          reason: "Customer contests quantity",
          idempotencyKey: "dispute-cny",
        },
        manager,
      );
      assert.equal(disputed.receivable.status, "disputed");
      assert.equal(disputed.receivable.disputeStatus, "open");
      const resolved = await command.resolveReceivableDispute(
        receivableId,
        {
          expectedVersion: 2,
          reason: "Evidence accepted",
          idempotencyKey: "resolve-cny",
        },
        manager,
      );
      assert.equal(resolved.receivable.status, "overdue");
      assert.equal(resolved.receivable.disputeStatus, "resolved");
      const referenced = await command.recordExternalSettlementReference(
        receivableId,
        {
          expectedVersion: 3,
          externalReference: "BANK-UNVERIFIED-001",
          idempotencyKey: "reference-cny",
        },
        manager,
      );
      assert.equal(referenced.receivable.status, "overdue");
      assert.equal(referenced.receivable.outstandingAmount, "27");
      assert.equal(referenced.receivable.settlementVerified, false);

      const usd = await shipment(prisma, "USD", "USD");
      const usdNumber = (await issueInvoice(command, invoiceInput(usd, "USD"), "USD")).invoice.invoiceNumber;
      assert.equal(usdNumber, "CI-202607-0003");
      // The viewer reads the aging buckets but not their amounts.
      const hiddenAging = await read.aging({}, viewer);
      assert.deepEqual(hiddenAging.currencies, ["CNY", "USD"]);
      assert.ok(hiddenAging.groups.every((group) => group.total === null && group.current === null && group.count > 0));
      assert.ok(hiddenAging.items.every((item) => item.outstandingAmount === null));
      const aging = await read.aging({}, manager);
      assert.equal(aging.timezone, "America/New_York");
      assert.equal(
        aging.currencyAggregationStatus,
        "multi_currency_unconverted",
      );
      assert.equal(aging.fxConverted, false);
      assert.deepEqual(aging.currencies, ["CNY", "USD"]);
      assert.equal(aging.groups.length, 2);
      assert.equal(
        aging.groups.find((group) => group.currency === "CNY").total,
        "27.0000",
      );
      assert.equal(
        aging.groups.find((group) => group.currency === "USD").total,
        "52.0000",
      );
      const landing = await read.landing(viewer);
      assert.equal(landing.cards.customerCreditNotes, 1);
      assert.equal(landing.cards.disputedReceivables, 0);
      assert.equal(
        landing.currencyLimitations.aggregationStatus,
        "multi_currency_unconverted",
      );
      assert.equal(landing.currencyLimitations.fxConverted, false);
      assert.equal(landing.settlementClaims.receivableMeansCollected, false);
      assert.equal(landing.settlementClaims.payableMeansPaid, false);
      assert.equal(
        await prisma.inventoryMovement.count({ where: { tenantId } }),
        0,
      );
      assert.equal(
        await prisma.auditLog.count({
          where: {
            tenantId,
            module: "finance",
          },
        }),
        14,
      );

      // Overdue is derived from the due date: both receivables are past due on
      // 2026-07-17, though only the CNY one has the stored status "overdue".
      // The landing count and the list filter it links to must agree, and a
      // receivable not yet due stays out of both.
      const notDue = await shipment(prisma, "NOT-DUE", "CNY");
      const notDueNumber = (await issueInvoice(
        command,
        { ...invoiceInput(notDue, "NOT-DUE"), dueDate: "2026-08-10T00:00:00.000Z" },
        "NOT-DUE",
      )).invoice.invoiceNumber;
      const cnyNumber = issued.invoice.invoiceNumber;
      const overdueLanding = await read.landing(viewer);
      assert.equal(overdueLanding.cards.overdueReceivables, 2);
      const overdueList = await read.listReceivables({ status: "overdue" }, viewer);
      assert.equal(overdueList.total, overdueLanding.cards.overdueReceivables);
      assert.deepEqual(
        overdueList.items.map((row) => row.customerInvoiceNumber).sort(),
        [cnyNumber, usdNumber],
      );
      // An invoice past due reads what its customer is asked to pay: their
      // past-due invoices in its currency, less what is paid or credited.
      const pastDue = (await read.customerInvoiceDetail(issued.invoice.id, manager)).pastDue;
      // Not for a role that may not read the amounts.
      assert.equal((await read.customerInvoiceDetail(issued.invoice.id, viewer)).pastDue, null);
      assert.deepEqual([pastDue.count, Number(pastDue.total)], [1, 27]);
      assert.deepEqual(pastDue.invoices.map((row) => [row.id, row.invoiceNumber, Number(row.outstandingAmount)]), [[issued.invoice.id, cnyNumber, 27]]);
      assert.ok(Number(pastDue.invoices[0].originalAmount) > 27);
      const notDueRow = await prisma.customerInvoice.findFirst({ where: { tenantId, invoiceNumber: notDueNumber } });
      assert.equal((await read.customerInvoiceDetail(notDueRow.id, manager)).pastDue, null);
      // Another customer's invoices are never in it.
      const later = createOperationalFinanceO2cReadService({ prisma, capabilities, now: () => new Date("2026-08-20T12:00:00.000Z") });
      assert.deepEqual((await later.customerInvoiceDetail(notDueRow.id, manager)).pastDue.invoices.map((row) => row.invoiceNumber), [notDueNumber]);
      const { customerId } = await prisma.customerInvoice.findFirst({ where: { tenantId, id: issued.invoice.id } });
      await prisma.customerInvoice.update({ where: { id: notDueRow.id }, data: { customerId } });
      // Once both are past due the later one asks for both, oldest first; a disputed one is left out.
      const both = (await later.customerInvoiceDetail(notDueRow.id, manager)).pastDue;
      assert.deepEqual([both.count, both.invoices.map((row) => row.invoiceNumber)], [2, [cnyNumber, notDueNumber]]);
      assert.equal(Number(both.total), both.invoices.reduce((sum, row) => sum + Number(row.outstandingAmount), 0));
      await prisma.receivableObligation.updateMany({ where: { tenantId, customerInvoiceId: issued.invoice.id }, data: { disputeStatus: "open" } });
      assert.deepEqual((await later.customerInvoiceDetail(notDueRow.id, manager)).pastDue.invoices.map((row) => row.invoiceNumber), [notDueNumber]);
      assert.equal((await later.customerInvoiceDetail(issued.invoice.id, manager)).pastDue, null);
      await prisma.receivableObligation.updateMany({ where: { tenantId, customerInvoiceId: issued.invoice.id }, data: { disputeStatus: "resolved" } });
      const openList = await read.listReceivables({ status: "open" }, viewer);
      assert.deepEqual(
        openList.items.map((row) => row.customerInvoiceNumber).sort(),
        [usdNumber, notDueNumber],
      );
      const disputedList = await read.listReceivables({ disputeStatus: "resolved" }, viewer);
      assert.deepEqual(disputedList.items.map((row) => row.customerInvoiceNumber), [cnyNumber]);

      // A shipment billed by a submitted-or-later invoice cannot be reversed;
      // one with only a draft invoice, or none, is not held.
      const reversalIssues = async (shipmentId) =>
        (await buildShipmentReversalPlan({ prisma, tenantId, shipmentId, reason: "Correction" }))
          .blockingIssues.map((issue) => issue.code);
      const billed = await buildShipmentReversalPlan({ prisma, tenantId, shipmentId: cny.shipmentId, reason: "Correction" });
      const block = billed.blockingIssues.find((issue) => issue.code === "SHIPMENT_REVERSAL_BLOCKED_BY_INVOICE");
      assert.equal(block.status, 409);
      assert.equal(block.details.invoiceNumber, cnyNumber);
      assert.equal(block.details.invoiceStatus, "issued");
      const draftOnly = await shipment(prisma, "DRAFT-ONLY", "CNY");
      await command.createCustomerInvoice(
        { ...invoiceInput(draftOnly, "DRAFT-ONLY"), idempotencyKey: "create-DRAFT-ONLY" },
        specialist,
      );
      assert.ok(!(await reversalIssues(draftOnly.shipmentId)).includes("SHIPMENT_REVERSAL_BLOCKED_BY_INVOICE"));
      const unbilled = await shipment(prisma, "UNBILLED", "CNY");
      assert.ok(!(await reversalIssues(unbilled.shipmentId)).includes("SHIPMENT_REVERSAL_BLOCKED_BY_INVOICE"));

      const otherRead = await createOperationalFinanceO2cReadService({
        prisma,
        capabilities,
      }).listCustomerInvoices(
        {},
        {
          identity: identity(
            "other-o2c-manager",
            "manager",
            otherTenantId,
          ),
        },
      );
      assert.equal(otherRead.total, 0);

      // Numbering: no invoice carries the number its client sent, the drafts
      // run in order through the month, and the month is the workspace's.
      assert.equal(await prisma.customerInvoice.count({ where: { tenantId, invoiceNumber: { startsWith: "CUS-INV-" } } }), 0);
      assert.deepEqual(
        (await prisma.customerInvoice.findMany({ where: { tenantId }, orderBy: { invoiceNumber: "asc" }, select: { invoiceNumber: true } })).map((row) => row.invoiceNumber),
        ["CI-202607-0001", "CI-202607-0002", "CI-202607-0003", "CI-202607-0004", "CI-202607-0005"],
      );
      // 03:30 UTC on Aug 1 is still July 31 in New York.
      const monthEnd = createOperationalFinanceO2cCommandService({ prisma, env, now: () => new Date("2026-08-01T03:30:00.000Z") });
      const lateJuly = await shipment(prisma, "LATE-JULY", "CNY");
      const lateJulyDraft = await monthEnd.createCustomerInvoice({ ...invoiceInput(lateJuly, "LATE-JULY"), idempotencyKey: "create-LATE-JULY" }, specialist);
      assert.equal(lateJulyDraft.invoice.invoiceNumber, "CI-202607-0006");
      assert.equal((await prisma.customerInvoice.findUnique({ where: { id: lateJulyDraft.invoice.id } })).invoiceNumber, "CI-202607-0006");
      await prisma.tenant.update({ where: { id: tenantId }, data: { timezone: "Asia/Shanghai" } });
      const august = await shipment(prisma, "AUGUST", "CNY");
      const augustDraft = await monthEnd.createCustomerInvoice({ ...invoiceInput(august, "AUGUST"), idempotencyKey: "create-AUGUST" }, specialist);
      assert.equal(augustDraft.invoice.invoiceNumber, "CI-202608-0001");
    } finally {
      await prisma.$disconnect();
    }
  },
);

test("aging reads the due date as its calendar day and today in the workspace", () => {
  // The invoice form stores a due date of Nov 6 as 00:00 UTC.
  const due = new Date("2026-11-06T00:00:00.000Z");
  const newYork = (local) => new Date(`${local}-05:00`);
  // Before this, the due day read in New York was Nov 5, so the invoice aged
  // a day on its own due date.
  assert.equal(agingDays(due, newYork("2026-11-06T09:00:00"), "America/New_York"), 0);
  // 23:30 in New York is already Nov 7 in UTC; it is still the due day.
  assert.equal(agingDays(due, newYork("2026-11-06T23:30:00"), "America/New_York"), 0);
  assert.equal(agingDays(due, newYork("2026-11-07T00:30:00"), "America/New_York"), 1);
  assert.equal(agingDays(due, newYork("2026-11-05T20:00:00"), "America/New_York"), -1);
  // Overdue starts on the workspace's next day, not at 19:00 the day before.
  assert.equal(overdueBefore(newYork("2026-11-05T20:00:00"), "America/New_York").toISOString(), "2026-11-05T00:00:00.000Z");
  assert.equal(overdueBefore(newYork("2026-11-06T23:30:00"), "America/New_York").toISOString(), "2026-11-06T00:00:00.000Z");
  assert.ok(due >= overdueBefore(newYork("2026-11-06T23:30:00"), "America/New_York"));
  assert.ok(due < overdueBefore(newYork("2026-11-07T00:30:00"), "America/New_York"));
  assert.deepEqual(overdueReceivableWhere(newYork("2026-11-07T00:30:00"), "America/New_York").dueDate, { lt: new Date("2026-11-07T00:00:00.000Z") });
  assert.equal(agingBucket(0), "current");
  assert.equal(agingBucket(30), "1_30");
  assert.equal(agingBucket(31), "31_60");
  assert.equal(agingBucket(91), "90_plus");
});

// Design audit 2026-11-15, batch A8 (credit core), customer side: a draft
// credit note can be cancelled and gives its quantity back; one approved
// before its invoice is issued is taken off the receivable at issue; approval
// checks the return receipt again (V-C-07); a return receipt a credit names is
// not reversed; and the receivable's status follows its amounts. Runs after
// the lifecycle test above, in the workspace it seeded.
test(
  "customer credit notes follow their return receipt and their invoice (design audit A8)",
  { skip: !enabled },
  async () => {
    const prisma = await createPrismaClient(env);
    try {
      const command = createOperationalFinanceO2cCommandService({
        prisma,
        env,
        now: () => new Date("2026-07-17T16:00:00.000Z"),
      });
      const codes = (plan) => plan.blockingIssues.map((entry) => entry.code);
      const rejectsWith = (code) => (error) => error.code === code;
      const approvedInvoice = async (input, suffix) => {
        const created = await command.createCustomerInvoice({ ...input, idempotencyKey: `create-${suffix}` }, specialist);
        await command.submitCustomerInvoice(created.invoice.id, { expectedVersion: 0, idempotencyKey: `submit-${suffix}` }, specialist);
        await command.approveCustomerInvoice(created.invoice.id, { expectedVersion: 1, idempotencyKey: `approve-${suffix}` }, manager);
        return created.invoice.id;
      };
      const creditInput = async (invoiceId, ret, number, quantity, tax = "0.0000") => {
        const [line] = await prisma.customerInvoiceLine.findMany({ where: { customerInvoiceId: invoiceId } });
        return {
          creditNoteNumber: number,
          customerInvoiceId: invoiceId,
          returnPostingId: ret.postingId,
          currency: "CNY",
          lines: [
            {
              customerInvoiceLineId: line.id,
              returnPostingLineId: ret.postingLineId,
              quantity,
              pricingSource: "original_invoice",
              enteredTaxAmount: tax,
            },
          ],
        };
      };
      const createCredit = (input) =>
        command.createCustomerCreditNote({ ...input, idempotencyKey: `create-${input.creditNoteNumber}` }, specialist);
      const reversalCodes = async (postingId) =>
        codes(await buildCustomerReturnReversalPlan({ prisma, tenantId, postingId }));

      // 1. A credit approved while the invoice is approved but not issued:
      //    the receivable opens net of it.
      const net = await shipment(prisma, "CC-NET", "CNY");
      const netInvoice = await approvedInvoice(invoiceInput(net, "CC-NET"), "CC-NET");
      const netReturn = await postedCustomerReturn(prisma, net, "CC-NET");
      // Invoice line: 4 units with 2.0000 tax, so 2 units carry at most 1.0000.
      const netCredit = await createCredit(await creditInput(netInvoice, netReturn, "CN-CC-NET", "2.0000", "1.0000"));
      assert.equal(netCredit.creditNote.totalAmount, "26");
      const earlyPreview = await command.previewApproveCustomerCreditNote(netCredit.creditNote.id, { expectedVersion: 0 }, manager);
      assert.equal(earlyPreview.allowed, true);
      assert.equal(earlyPreview.deductedAtIssue, true);
      await command.approveCustomerCreditNote(netCredit.creditNote.id, { expectedVersion: 0, idempotencyKey: "approve-CN-CC-NET" }, manager);
      const issued = await command.issueCustomerInvoice(
        netInvoice,
        { expectedVersion: 2, obligationNumber: "AR-CC-NET", idempotencyKey: "issue-CC-NET" },
        manager,
      );
      const netReceivable = await prisma.receivableObligation.findUnique({ where: { id: issued.receivable.id } });
      assert.equal(String(netReceivable.originalAmount), "52");
      assert.equal(String(netReceivable.approvedCreditAmount), "26");
      assert.equal(String(netReceivable.outstandingAmount), "26");
      assert.equal(netReceivable.status, "open");
      assert.ok((await reversalCodes(netReturn.postingId)).includes("RETURN_REVERSAL_BLOCKED_BY_CREDIT"));

      // 2. Cancelling a draft gives its quantity back and frees the return.
      const cancel = await shipment(prisma, "CC-CANCEL", "CNY");
      const cancelInvoice = (await issueInvoice(command, invoiceInput(cancel, "CC-CANCEL"), "CC-CANCEL")).invoice.id;
      const cancelReturn = await postedCustomerReturn(prisma, cancel, "CC-CANCEL");
      const wrong = await createCredit(await creditInput(cancelInvoice, cancelReturn, "CN-CC-WRONG", "2.0000"));
      assert.deepEqual(
        codes(await command.previewCustomerCreditNote(await creditInput(cancelInvoice, cancelReturn, "CN-CC-RIGHT", "1.0000"), specialist)),
        ["CUSTOMER_CREDIT_QUANTITY_EXCEEDED"],
      );
      assert.ok((await reversalCodes(cancelReturn.postingId)).includes("RETURN_REVERSAL_BLOCKED_BY_CREDIT"));
      assert.deepEqual(
        codes(await command.previewCancelCustomerCreditNote(wrong.creditNote.id, { expectedVersion: 0, reason: "" }, specialist)),
        ["CUSTOMER_CREDIT_CANCEL_REASON_REQUIRED"],
      );
      await assert.rejects(
        command.cancelCustomerCreditNote(wrong.creditNote.id, { expectedVersion: 0, reason: "Wrong", idempotencyKey: "cancel-CN-CC-WRONG-viewer" }, viewer),
        rejectsWith("AUTHORIZATION_PERMISSION_DENIED"),
      );
      const cancelled = await command.cancelCustomerCreditNote(
        wrong.creditNote.id,
        { expectedVersion: 0, reason: "Entered twice", idempotencyKey: "cancel-CN-CC-WRONG" },
        specialist,
      );
      assert.equal(cancelled.creditNote.status, "cancelled");
      assert.equal(
        await prisma.auditLog.count({ where: { tenantId, action: "customer_credit_note_cancelled", entityId: wrong.creditNote.id } }),
        1,
      );
      assert.equal(
        (await command.previewCustomerCreditNote(await creditInput(cancelInvoice, cancelReturn, "CN-CC-RIGHT", "2.0000"), specialist)).allowed,
        true,
      );
      assert.ok(!(await reversalCodes(cancelReturn.postingId)).includes("RETURN_REVERSAL_BLOCKED_BY_CREDIT"));

      // 3. Approval checks the return receipt again (V-C-07).
      const stale = await createCredit(await creditInput(cancelInvoice, cancelReturn, "CN-CC-STALE", "2.0000"));
      await prisma.returnPostingDocument.update({
        where: { id: cancelReturn.postingId },
        data: { postingStatus: "reversed", reversedAt: new Date() },
      });
      assert.deepEqual(
        codes(await command.previewApproveCustomerCreditNote(stale.creditNote.id, { expectedVersion: 0 }, manager)),
        ["CUSTOMER_RETURN_RECEIPT_REQUIRED"],
      );
      await assert.rejects(
        command.approveCustomerCreditNote(stale.creditNote.id, { expectedVersion: 0, idempotencyKey: "approve-CN-CC-STALE" }, manager),
        rejectsWith("CUSTOMER_RETURN_RECEIPT_REQUIRED"),
      );
      await command.cancelCustomerCreditNote(stale.creditNote.id, { expectedVersion: 0, reason: "Return reversed", idempotencyKey: "cancel-CN-CC-STALE" }, specialist);

      // 4. A credit that clears a receivable settles it (L2-13); a disputed
      //    one stays disputed until resolved, then reads settled.
      const full = await shipment(prisma, "CC-FULL", "CNY");
      const fullIssued = await issueInvoice(command, invoiceInput(full, "CC-FULL", "2.0000"), "CC-FULL");
      const fullReturn = await postedCustomerReturn(prisma, full, "CC-FULL");
      const fullCredit = await createCredit(await creditInput(fullIssued.invoice.id, fullReturn, "CN-CC-FULL", "2.0000", "2.0000"));
      assert.equal(fullCredit.creditNote.totalAmount, "27");
      await command.approveCustomerCreditNote(fullCredit.creditNote.id, { expectedVersion: 0, idempotencyKey: "approve-CN-CC-FULL" }, manager);
      const settled = await prisma.receivableObligation.findUnique({ where: { id: fullIssued.receivable.id } });
      assert.equal(String(settled.outstandingAmount), "0");
      assert.equal(settled.status, "settled");

      const disputed = await shipment(prisma, "CC-DISPUTE", "CNY");
      const disputedIssued = await issueInvoice(command, invoiceInput(disputed, "CC-DISPUTE", "2.0000"), "CC-DISPUTE");
      const receivableId = disputedIssued.receivable.id;
      await command.disputeReceivable(receivableId, { expectedVersion: 0, reason: "Goods damaged", idempotencyKey: "dispute-CC-DISPUTE" }, manager);
      const disputedReturn = await postedCustomerReturn(prisma, disputed, "CC-DISPUTE");
      const disputedCredit = await createCredit(await creditInput(disputedIssued.invoice.id, disputedReturn, "CN-CC-DISPUTE", "2.0000", "2.0000"));
      await command.approveCustomerCreditNote(disputedCredit.creditNote.id, { expectedVersion: 0, idempotencyKey: "approve-CN-CC-DISPUTE" }, manager);
      const stillDisputed = await prisma.receivableObligation.findUnique({ where: { id: receivableId } });
      assert.equal(String(stillDisputed.outstandingAmount), "0");
      assert.equal(stillDisputed.status, "disputed");
      const resolved = await command.resolveReceivableDispute(
        receivableId,
        { expectedVersion: 2, reason: "Credited in full", idempotencyKey: "resolve-CC-DISPUTE" },
        manager,
      );
      assert.equal(resolved.receivable.status, "settled");
    } finally {
      await prisma.$disconnect();
    }
  },
);
