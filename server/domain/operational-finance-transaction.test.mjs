import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  createOperationalFinanceCommandService,
  OperationalFinanceError,
} from "./operational-finance-command-service.mjs";
import { createOperationalFinanceReadService } from "./operational-finance-read-service.mjs";
import { buildSupplierReturnReversalPlan } from "./supplier-return-transaction-policy.mjs";
import { createPrismaClient } from "../persistence/prisma-client.mjs";

const databaseUrl =
  process.env.DATABASE_URL_TEST || process.env.DATABASE_URL || "";
const enabled = Boolean(databaseUrl);
const tenantId = "tenant-operational-finance-p2p";
const otherTenantId = "tenant-operational-finance-other";
const managerId = "manager-operational-finance-p2p";
const specialistId = "specialist-operational-finance-p2p";
const viewerId = "viewer-operational-finance-p2p";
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
  [
    "supplier-invoice",
    "three-way-match",
    "payable-obligation",
    "supplier-credit-memo",
  ].map((id) => [id, { id, enabled: true, maturity: "beta" }]),
);

async function source(prisma, suffix, {
  quantity = "10.0000",
  price = "10.0000",
  currency = "CNY",
  tenant = tenantId,
  supplierId = "supplier-finance-p2p",
  supplierName = "Finance Supplier",
} = {}) {
  const poId = `PO-FIN-${suffix}`;
  const poLineId = `POL-FIN-${suffix}`;
  const grnId = `GRN-FIN-${suffix}`;
  const receivingLineId = `GRNL-FIN-${suffix}`;
  await prisma.purchaseOrder.create({
    data: {
      id: poId,
      tenantId: tenant,
      status: "approved",
      supplierId,
      supplierName,
      currency,
      lines: {
        create: {
          id: poLineId,
          itemId: "item-finance-p2p",
          sku: "FIN-P2P",
          itemName: "Finance Item",
          orderedQuantity: quantity,
          receivedQuantity: quantity,
          unit: "EA",
          unitPrice: price,
        },
      },
    },
  });
  await prisma.receivingDocument.create({
    data: {
      id: grnId,
      tenantId: tenant,
      documentNumber: `GRN-${suffix}`,
      poId,
      supplierId,
      supplierName,
      status: "received",
      workflowStatus: "posted",
      postingStatus: "posted",
      postedAt: new Date(),
      postedById: managerId,
      warehouseId: "warehouse-finance-p2p",
      currency,
      lines: {
        create: {
          id: receivingLineId,
          purchaseOrderLineId: poLineId,
          itemId: "item-finance-p2p",
          sku: "FIN-P2P",
          itemName: "Finance Item",
          acceptedQty: quantity,
          rejectedQty: "0.0000",
          unit: "EA",
          warehouseId: "warehouse-finance-p2p",
          location: "A-01",
          locationKey: "a-01",
        },
      },
    },
  });
  return { poId, poLineId, grnId, receivingLineId, quantity, price, currency, supplierId };
}

function invoicePayload(sourceFacts, suffix, {
  quantity = "4.0000",
  price = sourceFacts.price,
  lineAmount = "40.0000",
  tax = "2.0000",
  total = "42.0000",
  currency = sourceFacts.currency,
  invoiceNumber = `SUP-INV-${suffix}`,
  invoiceDate = "2026-07-17T00:00:00.000Z",
} = {}) {
  return {
    invoiceNumber,
    supplierId: sourceFacts.supplierId,
    currency,
    invoiceDate,
    dueDate: "2026-08-16T00:00:00.000Z",
    totalAmount: total,
    lines: [
      {
        purchaseOrderLineId: sourceFacts.poLineId,
        receivingLineId: sourceFacts.receivingLineId,
        quantity,
        unitPrice: price,
        lineAmount,
        enteredTaxAmount: tax,
      },
    ],
  };
}

async function seed(prisma) {
  await prisma.tenant.createMany({
    data: [
      {
        id: tenantId,
        name: "Operational Finance P2P",
        operationalSettings: {
          review: {
            quantityTolerance: "0.0000",
            pricePercentageTolerance: "0.0000",
            priceAbsoluteTolerance: "0.0000",
            amountTolerance: "0.0000",
          },
        },
      },
      { id: otherTenantId, name: "Other Finance Tenant" },
    ],
  });
  await prisma.user.createMany({
    data: [
      {
        id: managerId,
        tenantId,
        email: "manager-finance@flowchain.invalid",
        name: "Finance Manager",
        role: "manager",
      },
      {
        id: specialistId,
        tenantId,
        email: "specialist-finance@flowchain.invalid",
        name: "Finance Specialist",
        role: "business-specialist",
      },
      {
        id: viewerId,
        tenantId,
        email: "viewer-finance@flowchain.invalid",
        name: "Finance Viewer",
        role: "viewer",
      },
      {
        id: "other-manager-finance",
        tenantId: otherTenantId,
        email: "other-manager-finance@flowchain.invalid",
        name: "Other Manager",
        role: "manager",
      },
    ],
  });
  await prisma.supplier.create({
    data: {
      id: "supplier-finance-p2p",
      tenantId,
      code: "SUP-FIN",
      name: "Finance Supplier",
    },
  });
  await prisma.item.create({
    data: {
      id: "item-finance-p2p",
      tenantId,
      sku: "FIN-P2P",
      name: "Finance Item",
      unit: "EA",
      preferredSupplierId: "supplier-finance-p2p",
    },
  });
  await prisma.warehouse.create({
    data: {
      id: "warehouse-finance-p2p",
      tenantId,
      code: "FIN-WH",
      name: "Finance Warehouse",
    },
  });
  await prisma.inventoryBalance.create({
    data: {
      id: "balance-finance-p2p",
      tenantId,
      itemId: "item-finance-p2p",
      sku: "FIN-P2P",
      itemName: "Finance Item",
      warehouseId: "warehouse-finance-p2p",
      warehouseKey: "warehouse-finance-p2p",
      location: "A-01",
      locationKey: "a-01",
      onHandQuantity: "100.0000",
      reservedQuantity: "0.0000",
      availableQuantity: "100.0000",
      unit: "EA",
      status: "available",
    },
  });
}

test(
  "operational P2P finance is authoritative, idempotent, line-matched, and payment-free",
  { skip: !enabled },
  async () => {
    const prisma = await createPrismaClient(env);
    try {
      await seed(prisma);
      const command = createOperationalFinanceCommandService({ prisma, env });
      const read = createOperationalFinanceReadService({
        prisma,
        capabilities,
      });
      const exactSource = await source(prisma, "EXACT");
      const exactPayload = invoicePayload(exactSource, "EXACT");
      const beforeFacts = {
        balances: await prisma.inventoryBalance.count(),
        movements: await prisma.inventoryMovement.count(),
      };

      const preview = await command.previewSupplierInvoice(
        exactPayload,
        specialist,
      );
      assert.equal(preview.allowed, true);
      assert.equal(preview.invoice.totalAmount, "42.0000");
      assert.equal(preview.factsToCreate.payments, 0);
      assert.equal(preview.factsToCreate.journalEntries, 0);

      const createInput = {
        ...exactPayload,
        idempotencyKey: "create-exact",
      };
      const created = await command.createSupplierInvoice(
        createInput,
        specialist,
      );
      assert.equal(created.invoice.status, "draft");
      assert.equal(created.invoice.totalAmount, "42");
      const replay = await command.createSupplierInvoice(
        createInput,
        specialist,
      );
      assert.equal(replay.entityId, created.entityId);
      assert.equal(replay.idempotentReplay, true);
      await assert.rejects(
        command.createSupplierInvoice(
          {
            ...createInput,
            totalAmount: "43.0000",
          },
          specialist,
        ),
        (error) =>
          error instanceof OperationalFinanceError &&
          error.code === "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD",
      );

      const submitPreview = await command.previewSubmitSupplierInvoice(
        created.entityId,
        { expectedVersion: 0 },
        specialist,
      );
      assert.equal(submitPreview.allowed, true);
      const submitted = await command.submitSupplierInvoice(
        created.entityId,
        { expectedVersion: 0, idempotencyKey: "submit-exact" },
        specialist,
      );
      assert.equal(submitted.invoice.status, "submitted");

      const matchPreview = await command.previewMatchSupplierInvoice(
        created.entityId,
        { expectedVersion: 1 },
        specialist,
      );
      assert.equal(matchPreview.allowed, true);
      assert.equal(matchPreview.exceptions.length, 0);
      const matched = await command.matchSupplierInvoice(
        created.entityId,
        {
          expectedVersion: 1,
          matchNumber: "MATCH-EXACT",
          idempotencyKey: "match-exact",
        },
        specialist,
      );
      assert.equal(matched.invoice.status, "matched");
      assert.equal(matched.match.exceptionCount, 0);
      assert.equal(matched.reconciliation[0].status, "matched");

      const approvalPreview = await command.previewApproveSupplierInvoice(
        created.entityId,
        { expectedVersion: 2, obligationNumber: "AP-EXACT" },
        manager,
      );
      assert.equal(approvalPreview.allowed, true);
      assert.equal(approvalPreview.paymentExecution, false);
      const approved = await command.approveSupplierInvoice(
        created.entityId,
        {
          expectedVersion: 2,
          obligationNumber: "AP-EXACT",
          idempotencyKey: "approve-exact",
        },
        manager,
      );
      assert.equal(approved.invoice.status, "approved");
      assert.equal(approved.payable.status, "approved");
      assert.equal(approved.payable.outstandingAmount, "42");

      const held = await command.holdPayable(
        approved.payable.id,
        {
          expectedVersion: 0,
          reason: "Contract review",
          idempotencyKey: "hold-exact",
        },
        manager,
      );
      assert.equal(held.payable.status, "held");
      const released = await command.releasePayable(
        approved.payable.id,
        { expectedVersion: 1, idempotencyKey: "release-exact" },
        manager,
      );
      assert.equal(released.payable.status, "approved");
      const exportReady = await command.markPayableExportReady(
        approved.payable.id,
        { expectedVersion: 2, idempotencyKey: "export-ready-exact" },
        manager,
      );
      assert.equal(exportReady.payable.status, "export_ready");

      const invoiceDetail = await read.supplierInvoiceDetail(
        created.entityId,
        manager,
      );
      assert.equal(invoiceDetail.reconciliation.length, 1);
      assert.equal(invoiceDetail.reconciliation[0].matched, true);
      assert.equal(invoiceDetail.payable.settlementExecuted, false);

      const exceptionSource = await source(prisma, "EXCEPTION", {
        quantity: "5.0000",
      });
      const exceptionPayload = invoicePayload(
        exceptionSource,
        "EXCEPTION",
        {
          quantity: "2.0000",
          price: "12.0000",
          lineAmount: "24.0000",
          tax: "0.0000",
          total: "24.0000",
        },
      );
      const exceptionDraft = await command.createSupplierInvoice(
        {
          ...exceptionPayload,
          idempotencyKey: "create-exception",
        },
        specialist,
      );
      await command.submitSupplierInvoice(
        exceptionDraft.entityId,
        {
          expectedVersion: 0,
          idempotencyKey: "submit-exception",
        },
        specialist,
      );
      const exceptionMatch = await command.matchSupplierInvoice(
        exceptionDraft.entityId,
        {
          expectedVersion: 1,
          matchNumber: "MATCH-EXCEPTION",
          idempotencyKey: "match-exception",
        },
        specialist,
      );
      assert.equal(exceptionMatch.invoice.status, "exception");
      assert.ok(exceptionMatch.match.exceptionCount >= 1);
      const exceptions = await prisma.financeMatchException.findMany({
        where: { supplierInvoiceId: exceptionDraft.entityId },
        orderBy: { id: "asc" },
      });
      // An empty resolution is refused with its own code.
      const unexplained = await command.previewReviewMatchException(
        exceptions[0].id,
        { expectedVersion: 0, decision: "approved", resolution: " " },
        manager,
      );
      assert.equal(unexplained.allowed, false);
      assert.ok(unexplained.blockingIssues.some((issue) => issue.code === "MATCH_EXCEPTION_RESOLUTION_REQUIRED"));
      for (const [index, entry] of exceptions.entries()) {
        // Until the last exception is approved, the match stays an exception.
        const before = await prisma.threeWayMatch.findUnique({ where: { id: entry.matchId } });
        assert.equal(before.status, "exception", `match before review ${index + 1}`);
        const reviewPreview = await command.previewReviewMatchException(
          entry.id,
          {
            expectedVersion: 0,
            decision: "approved",
            resolution: "Manager accepted documented supplier variance.",
          },
          manager,
        );
        assert.equal(reviewPreview.allowed, true);
        await command.reviewMatchException(
          entry.id,
          {
            expectedVersion: 0,
            decision: "approved",
            resolution: "Manager accepted documented supplier variance.",
            idempotencyKey: `review-${entry.id}`,
          },
          manager,
        );
      }
      // Every exception approved: the match and the invoice's match status
      // say so; the invoice keeps its status and version for its approval.
      const resolvedMatch = await prisma.threeWayMatch.findUnique({ where: { id: exceptions[0].matchId } });
      assert.equal(resolvedMatch.status, "variance_approved");
      const resolvedInvoice = await prisma.supplierInvoice.findUnique({ where: { id: exceptionDraft.entityId } });
      assert.equal(resolvedInvoice.matchStatus, "variance_approved");
      assert.equal(resolvedInvoice.status, "exception");
      assert.equal(resolvedInvoice.version, 2);
      const exceptionApproved = await command.approveSupplierInvoice(
        exceptionDraft.entityId,
        {
          expectedVersion: 2,
          obligationNumber: "AP-EXCEPTION",
          idempotencyKey: "approve-exception",
        },
        manager,
      );
      assert.equal(exceptionApproved.payable.status, "approved");

      const overDraft = await command.createSupplierInvoice(
        {
          ...invoicePayload(exceptionSource, "OVER", {
            quantity: "4.0000",
            lineAmount: "40.0000",
            tax: "0.0000",
            total: "40.0000",
          }),
          idempotencyKey: "create-over",
        },
        specialist,
      );
      await assert.rejects(
        command.submitSupplierInvoice(
          overDraft.entityId,
          { expectedVersion: 0, idempotencyKey: "submit-over" },
          specialist,
        ),
        (error) =>
          error instanceof OperationalFinanceError &&
          error.code === "SUPPLIER_INVOICE_QUANTITY_EXCEEDS_RECEIVED",
      );

      const concurrencySource = await source(prisma, "CONCURRENT");
      const concurrencyDrafts = [];
      for (const suffix of ["A", "B"])
        concurrencyDrafts.push(
          await command.createSupplierInvoice(
            {
              ...invoicePayload(concurrencySource, `CONCURRENT-${suffix}`, {
                quantity: "6.0000",
                lineAmount: "60.0000",
                tax: "0.0000",
                total: "60.0000",
              }),
              idempotencyKey: `create-concurrent-${suffix}`,
            },
            specialist,
          ),
        );
      const concurrent = await Promise.allSettled(
        concurrencyDrafts.map((draft, index) =>
          command.submitSupplierInvoice(
            draft.entityId,
            {
              expectedVersion: 0,
              idempotencyKey: `submit-concurrent-${index}`,
            },
            specialist,
          ),
        ),
      );
      assert.equal(
        concurrent.filter((entry) => entry.status === "fulfilled").length,
        1,
      );
      assert.equal(
        concurrent.filter((entry) => entry.status === "rejected").length,
        1,
      );

      await assert.rejects(
        command.previewSupplierInvoice(exactPayload, viewer),
        (error) => error.code === "AUTHORIZATION_PERMISSION_DENIED",
      );
      await assert.rejects(
        read.supplierInvoiceDetail(created.entityId, {
          identity: identity(
            "other-manager-finance",
            "manager",
            otherTenantId,
          ),
        }),
        (error) => error.code === "SUPPLIER_INVOICE_NOT_FOUND",
      );

      const exactInvoice = await prisma.supplierInvoice.findUnique({
        where: { id: created.entityId },
        include: { lines: true },
      });
      const returnRequest = await prisma.returnRequest.create({
        data: {
          id: "RR-FIN-CREDIT",
          tenantId,
          requestNumber: "RR-FIN-CREDIT",
          returnType: "supplier_return",
          partnerId: "supplier-finance-p2p",
          partnerNameSnapshot: "Finance Supplier",
          sourceDocumentType: "ReceivingDocument",
          sourceDocumentId: exactSource.grnId,
          reasonCode: "supplier_credit",
          workflowStatus: "executed",
          requestedById: specialistId,
          lines: {
            create: {
              id: "RRL-FIN-CREDIT",
              sourceDocumentType: "ReceivingDocument",
              sourceDocumentId: exactSource.grnId,
              sourceDocumentLineId: exactSource.receivingLineId,
              sourceQuantity: "10.0000",
              itemId: "item-finance-p2p",
              sku: "FIN-P2P",
              itemName: "Finance Item",
              requestedQuantity: "2.0000",
              unit: "EA",
              reasonCode: "supplier_credit",
            },
          },
        },
      });
      const authorization = await prisma.returnAuthorization.create({
        data: {
          id: "RA-FIN-CREDIT",
          tenantId,
          authorizationNumber: "RA-FIN-CREDIT",
          returnRequestId: returnRequest.id,
          workflowStatus: "executed",
          lines: {
            create: {
              id: "RAL-FIN-CREDIT",
              returnRequestLineId: "RRL-FIN-CREDIT",
              authorizedQuantity: "2.0000",
              dispositionRoute: "return_from_available",
            },
          },
        },
      });
      const posting = await prisma.returnPostingDocument.create({
        data: {
          id: "RP-FIN-CREDIT",
          tenantId,
          postingNumber: "RP-FIN-CREDIT",
          returnAuthorizationId: authorization.id,
          postingType: "supplier_return_dispatch",
          workflowStatus: "ready",
          postingStatus: "posted",
          warehouseId: "warehouse-finance-p2p",
          readyAt: new Date(),
          readyById: managerId,
          postedAt: new Date(),
          postedById: managerId,
          lines: {
            create: {
              id: "RPL-FIN-CREDIT",
              returnAuthorizationLineId: "RAL-FIN-CREDIT",
              itemId: "item-finance-p2p",
              sku: "FIN-P2P",
              itemName: "Finance Item",
              quantity: "2.0000",
              unit: "EA",
              warehouseId: "warehouse-finance-p2p",
              location: "A-01",
              locationKey: "a-01",
              inventoryBalanceId: "balance-finance-p2p",
            },
          },
        },
      });
      const creditPayload = {
        creditMemoNumber: "SCM-FIN-001",
        supplierInvoiceId: exactInvoice.id,
        returnPostingId: posting.id,
        currency: "CNY",
        lines: [
          {
            supplierInvoiceLineId: exactInvoice.lines[0].id,
            returnPostingLineId: "RPL-FIN-CREDIT",
            quantity: "2.0000",
            pricingSource: "original_invoice",
            enteredTaxAmount: "0.0000",
          },
        ],
      };
      const creditPreview = await command.previewSupplierCreditMemo(
        creditPayload,
        specialist,
      );
      assert.equal(creditPreview.allowed, true);
      // The amounts show only to a role that may read them.
      assert.equal(creditPreview.creditMemo.totalAmount, null);
      assert.equal((await command.previewSupplierCreditMemo(creditPayload, manager)).creditMemo.totalAmount, "20.0000");
      const credit = await command.createSupplierCreditMemo(
        { ...creditPayload, idempotencyKey: "create-credit" },
        specialist,
      );
      const creditApprovalPreview =
        await command.previewApproveSupplierCreditMemo(
          credit.entityId,
          { expectedVersion: 0 },
          manager,
        );
      assert.equal(creditApprovalPreview.allowed, true);
      const creditApproved = await command.approveSupplierCreditMemo(
        credit.entityId,
        { expectedVersion: 0, idempotencyKey: "approve-credit" },
        manager,
      );
      assert.equal(creditApproved.creditMemo.status, "approved");
      const payableAfterCredit = await prisma.payableObligation.findUnique({
        where: { supplierInvoiceId: exactInvoice.id },
      });
      assert.equal(String(payableAfterCredit.outstandingAmount), "22");
      assert.equal(String(payableAfterCredit.approvedCreditAmount), "20");

      const excessiveCredit = await command.previewSupplierCreditMemo(
        {
          ...creditPayload,
          creditMemoNumber: "SCM-FIN-002",
          lines: [
            {
              ...creditPayload.lines[0],
              quantity: "1.0000",
            },
          ],
        },
        specialist,
      );
      assert.equal(excessiveCredit.allowed, false);
      assert.equal(
        excessiveCredit.blockingIssues[0].code,
        "SUPPLIER_CREDIT_QUANTITY_EXCEEDED",
      );
      // Credit memo numbers are unique per workspace; the preview names a
      // repeat instead of leaving the create to fail on the unique index.
      const repeatedCreditNumber = await command.previewSupplierCreditMemo(
        creditPayload,
        specialist,
      );
      assert.equal(repeatedCreditNumber.allowed, false);
      assert.ok(
        repeatedCreditNumber.blockingIssues.some(
          (entry) =>
            entry.code === "SUPPLIER_CREDIT_MEMO_NUMBER_DUPLICATE" &&
            entry.status === 409 &&
            entry.message.includes("SCM-FIN-001"),
        ),
      );

      assert.deepEqual(
        {
          balances: await prisma.inventoryBalance.count(),
          movements: await prisma.inventoryMovement.count(),
        },
        beforeFacts,
      );
      assert.equal(await prisma.auditLog.count({ where: { tenantId } }) > 0, true);
      assert.equal(
        await prisma.businessCommandExecution.count({
          where: { tenantId, status: "completed" },
        }) > 0,
        true,
      );
    } finally {
      await prisma.$disconnect();
    }
  },
);

test(
  "a supplier invoice number is recorded once per supplier and a repeat names the number",
  { skip: !enabled },
  async () => {
    const prisma = await createPrismaClient(env);
    try {
      const numberTenantId = "tenant-operational-finance-invoice-number";
      const clerkId = "clerk-operational-finance-invoice-number";
      const clerk = {
        identity: identity(clerkId, "business-specialist", numberTenantId),
      };
      await prisma.tenant.create({
        data: { id: numberTenantId, name: "Invoice Number Uniqueness" },
      });
      await prisma.user.create({
        data: {
          id: clerkId,
          tenantId: numberTenantId,
          email: "clerk-invoice-number@flowchain.invalid",
          name: "Invoice Clerk",
          role: "business-specialist",
        },
      });
      await prisma.supplier.createMany({
        data: [
          { id: "supplier-invoice-number-a", tenantId: numberTenantId, code: "SUP-NUM-A", name: "Numbering Supplier A" },
          { id: "supplier-invoice-number-b", tenantId: numberTenantId, code: "SUP-NUM-B", name: "Numbering Supplier B" },
        ],
      });
      const fromA = await source(prisma, "NUMBER-A", {
        tenant: numberTenantId,
        supplierId: "supplier-invoice-number-a",
        supplierName: "Numbering Supplier A",
      });
      const fromB = await source(prisma, "NUMBER-B", {
        tenant: numberTenantId,
        supplierId: "supplier-invoice-number-b",
        supplierName: "Numbering Supplier B",
      });
      const command = createOperationalFinanceCommandService({ prisma, env });
      const create = (facts, invoiceNumber, idempotencyKey) =>
        command.createSupplierInvoice(
          { ...invoicePayload(facts, idempotencyKey, { invoiceNumber }), idempotencyKey },
          clerk,
        );
      const repeatedNumber = (invoiceNumber) => (error) =>
        error instanceof OperationalFinanceError &&
        error.status === 409 &&
        error.code === "SUPPLIER_INVOICE_NUMBER_DUPLICATE" &&
        error.message.includes(invoiceNumber);
      const recorded = (supplierId, invoiceNumber) =>
        prisma.supplierInvoice.count({
          where: { tenantId: numberTenantId, supplierId, invoiceNumber },
        });

      const first = await create(fromA, "INV-7001", "number-first");
      await assert.rejects(create(fromA, "INV-7001", "number-again"), repeatedNumber("INV-7001"));
      await assert.rejects(create(fromA, "  INV-7001 ", "number-padded"), repeatedNumber("INV-7001"));
      const replay = await create(fromA, "INV-7001", "number-first");
      assert.equal(replay.entityId, first.entityId);
      assert.equal(replay.idempotentReplay, true);
      await create(fromB, "INV-7001", "number-other-supplier");
      assert.equal(await recorded("supplier-invoice-number-a", "INV-7001"), 1);
      assert.equal(await recorded("supplier-invoice-number-b", "INV-7001"), 1);

      const second = await create(fromA, "INV-7002", "number-second");
      const revise = (invoiceNumber, idempotencyKey) =>
        command.reviseSupplierInvoice(
          second.entityId,
          {
            ...invoicePayload(fromA, idempotencyKey, { invoiceNumber }),
            expectedVersion: 0,
            idempotencyKey,
          },
          clerk,
        );
      await assert.rejects(revise("INV-7001", "number-revise-onto-recorded"), repeatedNumber("INV-7001"));
      const kept = await revise("INV-7002", "number-revise-keep");
      assert.equal(kept.invoice.invoiceNumber, "INV-7002");
      assert.equal(kept.invoice.version, 1);

      for (let round = 0; round < 4; round += 1) {
        const invoiceNumber = `INV-RACE-${round}`;
        const settled = await Promise.allSettled(
          [0, 1].map((index) => create(fromA, invoiceNumber, `number-race-${round}-${index}`)),
        );
        assert.equal(settled.filter((entry) => entry.status === "fulfilled").length, 1);
        const loser = settled.find((entry) => entry.status === "rejected").reason;
        assert.ok(
          loser instanceof OperationalFinanceError &&
            loser.status === 409 &&
            ["SUPPLIER_INVOICE_NUMBER_DUPLICATE", "FINANCE_CONCURRENCY_CONFLICT"].includes(loser.code),
          `unexpected concurrent create outcome: ${loser?.status} ${loser?.code}`,
        );
        assert.equal(await recorded("supplier-invoice-number-a", invoiceNumber), 1);
      }

      // The guarantee is a hand-written partial unique index that
      // schema.prisma cannot declare, so check it survives every migration.
      const [index] = await prisma.$queryRawUnsafe(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'SupplierInvoice_tenant_supplier_number_key'`,
      );
      // A cancelled invoice keeps its number but no longer reserves it.
      assert.match(
        index?.indexdef || "",
        /UNIQUE INDEX .*\("tenantId", "supplierId", "invoiceNumber"\) WHERE \(\("invoiceNumber" IS NOT NULL\) AND \(status <> 'cancelled'::text\)\)/,
      );
    } finally {
      await prisma.$disconnect();
    }
  },
);

test(
  "suppliers that share an invoice number each get their own payable number",
  { skip: !enabled },
  async () => {
    const prisma = await createPrismaClient(env);
    try {
      // A workspace with a clerk who records invoices, an approver, and one
      // supplier with received goods per key.
      const workspace = async (tenant, label, supplierCodes) => {
        const clerkId = `clerk-${label}`;
        const approverId = `manager-${label}`;
        await prisma.tenant.create({
          data: { id: tenant, name: `Payable Number ${label}` },
        });
        await prisma.user.createMany({
          data: [
            { id: clerkId, tenantId: tenant, email: `${clerkId}@flowchain.invalid`, name: "Payable Clerk", role: "business-specialist" },
            { id: approverId, tenantId: tenant, email: `${approverId}@flowchain.invalid`, name: "Payable Approver", role: "manager" },
          ],
        });
        await prisma.supplier.createMany({
          data: Object.entries(supplierCodes).map(([key, code]) => ({
            id: `supplier-${label}-${key}`,
            tenantId: tenant,
            code,
            name: `Payable Supplier ${key}`,
          })),
        });
        const sources = {};
        for (const key of Object.keys(supplierCodes))
          sources[key] = await source(prisma, `${label}-${key}`.toUpperCase(), {
            tenant,
            supplierId: `supplier-${label}-${key}`,
            supplierName: `Payable Supplier ${key}`,
          });
        return {
          label,
          sources,
          clerk: { identity: identity(clerkId, "business-specialist", tenant) },
          approver: { identity: identity(approverId, "manager", tenant) },
        };
      };
      const codes = Object.fromEntries(
        [..."ABCDEFGH"].map((key) => [key, `SUP-PAY-${key}`]),
      );
      // A backslash is the LIKE escape character, so a prefix search would
      // not find numbers built from this code.
      codes.S = "SUP\\PAY-S";
      const main = await workspace(
        "tenant-operational-finance-payable-number",
        "payable-number",
        codes,
      );
      const other = await workspace(
        "tenant-operational-finance-payable-number-other",
        "payable-number-other",
        { X: "SUP-PAY-X" },
      );
      const { approver } = main;
      const command = createOperationalFinanceCommandService({ prisma, env });
      // Received facts come from source(); this records, submits and matches
      // an invoice against them so it is ready for approval.
      // A second invoice of the same supplier and total is dated later than
      // the duplicate check's 7-day window, so it is not flagged.
      const later = "2026-07-27T00:00:00.000Z";
      const matchedInvoice = async (key, invoiceNumber, { label, sources, clerk } = main, invoiceDate) => {
        const tag = `${label}-${key}-${invoiceNumber}`;
        const created = await command.createSupplierInvoice(
          { ...invoicePayload(sources[key], tag, { invoiceNumber, invoiceDate }), idempotencyKey: `create-${tag}` },
          clerk,
        );
        await command.submitSupplierInvoice(
          created.entityId,
          { expectedVersion: 0, idempotencyKey: `submit-${tag}` },
          clerk,
        );
        const matched = await command.matchSupplierInvoice(
          created.entityId,
          { expectedVersion: 1, idempotencyKey: `match-${tag}` },
          clerk,
        );
        assert.equal(matched.invoice.status, "matched");
        return created.entityId;
      };
      const approve = (invoiceId, idempotencyKey, extra = {}, actor = approver) =>
        command.approveSupplierInvoice(
          invoiceId,
          { expectedVersion: 2, idempotencyKey, ...extra },
          actor,
        );
      const bound = (target, key) => {
        const entry = Reflect.get(target, key);
        return typeof entry === "function" ? entry.bind(target) : entry;
      };
      // Replaces payableObligation.findMany on a client, leaving the rest.
      const withPayableLookup = (client, findMany) =>
        new Proxy(client, {
          get: (target, key) =>
            key === "payableObligation"
              ? new Proxy(target.payableObligation, {
                  get: (delegate, method) =>
                    method === "findMany" ? findMany : bound(delegate, method),
                })
              : bound(target, key),
        });
      // The preview names the number the approval will record.
      const previewThenApprove = async (invoiceId, idempotencyKey) => {
        const preview = await command.previewApproveSupplierInvoice(
          invoiceId,
          { expectedVersion: 2 },
          approver,
        );
        assert.equal(preview.allowed, true);
        const approved = await approve(invoiceId, idempotencyKey);
        assert.equal(approved.payable.obligationNumber, preview.after.obligationNumber);
        return approved.payable.obligationNumber;
      };

      const fromA = await matchedInvoice("A", "1001");
      const fromB = await matchedInvoice("B", "1001");
      assert.equal(await previewThenApprove(fromA, "approve-payable-A"), "AP-1001");
      assert.equal(await previewThenApprove(fromB, "approve-payable-B"), "AP-SUP-PAY-B-1001");
      const replay = await approve(fromB, "approve-payable-B");
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.payable.obligationNumber, "AP-SUP-PAY-B-1001");

      // A number typed in by hand already holds supplier C's qualified number,
      // so C's invoice 1001 counts up instead.
      const typedForC = await matchedInvoice("C", "2001");
      assert.equal(
        (await approve(typedForC, "approve-payable-C-typed", { obligationNumber: "AP-SUP-PAY-C-1001" })).payable.obligationNumber,
        "AP-SUP-PAY-C-1001",
      );
      const fromC = await matchedInvoice("C", "1001", main, later);
      assert.equal(await previewThenApprove(fromC, "approve-payable-C"), "AP-SUP-PAY-C-1001-2");

      // The same holds when the supplier code contains a backslash: the
      // typed number is matched exactly, so S's invoice 1001 counts up too.
      const typedForS = await matchedInvoice("S", "2001");
      assert.equal(
        (await approve(typedForS, "approve-payable-S-typed", { obligationNumber: "AP-SUP\\PAY-S-1001" })).payable.obligationNumber,
        "AP-SUP\\PAY-S-1001",
      );
      const fromS = await matchedInvoice("S", "1001", main, later);
      assert.equal(await previewThenApprove(fromS, "approve-payable-S"), "AP-SUP\\PAY-S-1001-2");

      // A typed number that is already used is refused with its number, in
      // the preview and by the approval, and records nothing.
      const typedDuplicate = await matchedInvoice("D", "4001");
      const duplicatePreview = await command.previewApproveSupplierInvoice(
        typedDuplicate,
        { expectedVersion: 2, obligationNumber: "AP-1001" },
        approver,
      );
      assert.equal(duplicatePreview.allowed, false);
      assert.equal(duplicatePreview.blockingIssues[0].code, "PAYABLE_OBLIGATION_NUMBER_DUPLICATE");
      await assert.rejects(
        approve(typedDuplicate, "approve-payable-D-duplicate", { obligationNumber: "AP-1001" }),
        (error) =>
          error instanceof OperationalFinanceError &&
          error.status === 409 &&
          error.code === "PAYABLE_OBLIGATION_NUMBER_DUPLICATE" &&
          error.message.includes("AP-1001"),
      );
      assert.equal(
        (await prisma.supplierInvoice.findUnique({ where: { id: typedDuplicate } })).status,
        "matched",
      );
      assert.equal(await prisma.payableObligation.count({ where: { supplierInvoiceId: typedDuplicate } }), 0);

      // Once a whole batch of candidates is taken the lookup moves on to the
      // next batch. A stand-in lookup that answers only exact-number probes
      // reports the first twelve candidates for D's invoice 4001 as taken.
      const takenForD = new Set([
        "AP-4001",
        "AP-SUP-PAY-D-4001",
        ...Array.from({ length: 10 }, (_, index) => `AP-SUP-PAY-D-4001-${index + 2}`),
      ]);
      const crowdedCommand = createOperationalFinanceCommandService({
        prisma: withPayableLookup(prisma, async ({ where }) =>
          where.obligationNumber.in
            .filter((number) => takenForD.has(number))
            .map((obligationNumber) => ({ obligationNumber })),
        ),
        env,
      });
      const crowded = await crowdedCommand.previewApproveSupplierInvoice(
        typedDuplicate,
        { expectedVersion: 2 },
        approver,
      );
      assert.equal(crowded.after.obligationNumber, "AP-SUP-PAY-D-4001-12");

      // Two approvals racing for the same free number both succeed: the
      // loser runs again by itself and takes the next free number.
      const racing = [await matchedInvoice("E", "5001"), await matchedInvoice("F", "5001")];
      const raced = (
        await Promise.all(
          racing.map((invoiceId, index) => approve(invoiceId, `approve-payable-race-${index}`)),
        )
      ).map((approved) => approved.payable.obligationNumber).sort();
      assert.equal(raced[0], "AP-5001");
      assert.match(raced[1], /^AP-SUP-PAY-[EF]-5001$/);

      // Approvals that do not share a number all succeed together, in the
      // same workspace and in another one, even though each reads the
      // payable numbers inside its serializable transaction. Postgres often
      // commits only one of them at a time and aborts the others, which then
      // retry by themselves, so the last can need a retry per approval
      // ahead of it.
      const unrelated = [
        { invoiceId: await matchedInvoice("G", "6001"), actor: approver },
        { invoiceId: await matchedInvoice("H", "6002"), actor: approver },
        { invoiceId: await matchedInvoice("X", "6001", other), actor: other.approver },
      ];
      assert.deepEqual(
        (
          await Promise.all(
            unrelated.map(({ invoiceId, actor }, index) =>
              approve(invoiceId, `approve-payable-unrelated-${index}`, {}, actor),
            ),
          )
        ).map((approved) => approved.payable.obligationNumber),
        ["AP-6001", "AP-6002", "AP-6001"],
      );

      // The unique index is the last guard. Hide taken numbers from the
      // in-transaction lookup so a taken number reaches the insert, as it
      // would if another approval committed it in between. The automatic
      // retries see the same hidden lookup, so the conflict reaches the
      // caller once they run out.
      let blindAttempts = 0;
      const blindCommand = createOperationalFinanceCommandService({
        prisma: new Proxy(prisma, {
          get: (target, key) =>
            key === "$transaction"
              ? (work, options) => {
                  blindAttempts += 1;
                  return target.$transaction(
                    (tx) => work(withPayableLookup(tx, async () => [])),
                    options,
                  );
                }
              : bound(target, key),
        }),
        env,
      });
      const guarded = await matchedInvoice("D", "1001", main, later);
      await assert.rejects(
        blindCommand.approveSupplierInvoice(
          guarded,
          { expectedVersion: 2, idempotencyKey: "approve-payable-D-guarded" },
          approver,
        ),
        (error) =>
          error instanceof OperationalFinanceError &&
          error.status === 409 &&
          error.code === "PAYABLE_OBLIGATION_NUMBER_CONFLICT" &&
          error.details?.retryable === true &&
          error.message.includes("AP-1001"),
      );
      // One attempt plus five automatic retries.
      assert.equal(blindAttempts, 6);
      assert.equal(
        (await prisma.supplierInvoice.findUnique({ where: { id: guarded } })).status,
        "matched",
      );
      assert.equal(
        (await approve(guarded, "approve-payable-D-guarded")).payable.obligationNumber,
        "AP-SUP-PAY-D-1001",
      );
    } finally {
      await prisma.$disconnect();
    }
  },
);

// Design audit 2026-11-15, batch A8 (credit core): a draft credit memo can be
// cancelled and gives its quantity back; a credit is capped per return line
// across bills; one approved before its bill is taken off the payable when
// the bill is approved; approval checks the return and the payable again;
// and a bill or return a credit names is not cancelled or reversed.
test(
  "supplier credit memos follow their return and their bill (design audit A8)",
  { skip: !enabled },
  async () => {
    const prisma = await createPrismaClient(env);
    try {
      const tenant = "tenant-operational-finance-credit-core";
      const clerkId = "clerk-credit-core";
      const approverId = "manager-credit-core";
      const supplierId = "supplier-credit-core";
      const clerk = { identity: identity(clerkId, "business-specialist", tenant) };
      const approver = { identity: identity(approverId, "manager", tenant) };
      await prisma.tenant.create({ data: { id: tenant, name: "Credit Core" } });
      await prisma.user.createMany({
        data: [
          { id: clerkId, tenantId: tenant, email: `${clerkId}@flowchain.invalid`, name: "Credit Clerk", role: "business-specialist" },
          { id: approverId, tenantId: tenant, email: `${approverId}@flowchain.invalid`, name: "Credit Approver", role: "manager" },
        ],
      });
      await prisma.supplier.create({
        data: { id: supplierId, tenantId: tenant, code: "SUP-CREDIT-CORE", name: "Credit Core Supplier" },
      });
      const command = createOperationalFinanceCommandService({ prisma, env });
      const codes = (plan) => plan.blockingIssues.map((entry) => entry.code);
      const rejectsWith = (code) => (error) =>
        error instanceof OperationalFinanceError && error.code === code;
      const from = (suffix) =>
        source(prisma, suffix, { tenant, supplierId, supplierName: "Credit Core Supplier" });
      const bill = async (facts, suffix, options = {}) => {
        const created = await command.createSupplierInvoice(
          { ...invoicePayload(facts, suffix, options), idempotencyKey: `create-${suffix}` },
          clerk,
        );
        return created.entityId;
      };
      const submit = (id, suffix) =>
        command.submitSupplierInvoice(id, { expectedVersion: 0, idempotencyKey: `submit-${suffix}` }, clerk);
      const approveBill = async (id, suffix) => {
        await command.matchSupplierInvoice(
          id,
          { expectedVersion: 1, matchNumber: `MATCH-${suffix}`, idempotencyKey: `match-${suffix}` },
          clerk,
        );
        return command.approveSupplierInvoice(
          id,
          { expectedVersion: 2, idempotencyKey: `approve-${suffix}` },
          approver,
        );
      };
      // A posted supplier return of `quantity` from the receipt line.
      const returned = async (facts, suffix, quantity) => {
        await prisma.returnRequest.create({
          data: {
            id: `RR-${suffix}`,
            tenantId: tenant,
            requestNumber: `RR-${suffix}`,
            returnType: "supplier_return",
            partnerId: supplierId,
            partnerNameSnapshot: "Credit Core Supplier",
            sourceDocumentType: "ReceivingDocument",
            sourceDocumentId: facts.grnId,
            reasonCode: "damaged",
            workflowStatus: "executed",
            requestedById: clerkId,
            lines: {
              create: {
                id: `RRL-${suffix}`,
                sourceDocumentType: "ReceivingDocument",
                sourceDocumentId: facts.grnId,
                sourceDocumentLineId: facts.receivingLineId,
                sourceQuantity: facts.quantity,
                itemId: "item-finance-p2p",
                sku: "FIN-P2P",
                itemName: "Finance Item",
                requestedQuantity: quantity,
                unit: "EA",
                reasonCode: "damaged",
              },
            },
          },
        });
        await prisma.returnAuthorization.create({
          data: {
            id: `RA-${suffix}`,
            tenantId: tenant,
            authorizationNumber: `RA-${suffix}`,
            returnRequestId: `RR-${suffix}`,
            workflowStatus: "executed",
            lines: {
              create: {
                id: `RAL-${suffix}`,
                returnRequestLineId: `RRL-${suffix}`,
                authorizedQuantity: quantity,
                dispositionRoute: "return_from_available",
              },
            },
          },
        });
        await prisma.returnPostingDocument.create({
          data: {
            id: `RP-${suffix}`,
            tenantId: tenant,
            postingNumber: `RP-${suffix}`,
            returnAuthorizationId: `RA-${suffix}`,
            postingType: "supplier_return_dispatch",
            workflowStatus: "ready",
            postingStatus: "posted",
            warehouseId: "warehouse-finance-p2p",
            readyAt: new Date(),
            readyById: approverId,
            postedAt: new Date(),
            postedById: approverId,
            lines: {
              create: {
                id: `RPL-${suffix}`,
                returnAuthorizationLineId: `RAL-${suffix}`,
                itemId: "item-finance-p2p",
                sku: "FIN-P2P",
                itemName: "Finance Item",
                quantity,
                unit: "EA",
                warehouseId: "warehouse-finance-p2p",
                location: "A-01",
                locationKey: "a-01",
                inventoryBalanceId: "balance-finance-p2p",
              },
            },
          },
        });
        return { postingId: `RP-${suffix}`, postingLineId: `RPL-${suffix}` };
      };
      const creditInput = async (invoiceId, ret, number, quantity, tax = "0.0000") => {
        const invoice = await prisma.supplierInvoice.findUnique({ where: { id: invoiceId }, include: { lines: true } });
        return {
          creditMemoNumber: number,
          supplierInvoiceId: invoiceId,
          returnPostingId: ret.postingId,
          currency: "CNY",
          lines: [
            {
              supplierInvoiceLineId: invoice.lines[0].id,
              returnPostingLineId: ret.postingLineId,
              quantity,
              pricingSource: "original_invoice",
              enteredTaxAmount: tax,
            },
          ],
        };
      };
      const createCredit = async (input) =>
        command.createSupplierCreditMemo({ ...input, idempotencyKey: `create-${input.creditMemoNumber}` }, clerk);
      const reversalCodes = async (postingId) =>
        codes(await buildSupplierReturnReversalPlan({ prisma, tenantId: tenant, postingId }));

      // 1. A credit approved before its bill: the payable opens net of it.
      const netSource = await from("CC-NET");
      const netBill = await bill(netSource, "CC-NET");
      const netReturn = await returned(netSource, "CC-NET", "2.0000");
      // A draft bill can still change its lines, so it carries no credit.
      assert.deepEqual(
        codes(await command.previewSupplierCreditMemo(await creditInput(netBill, netReturn, "SCM-CC-DRAFT", "2.0000"), clerk)),
        ["SUPPLIER_CREDIT_INVOICE_STATUS_INVALID"],
      );
      await submit(netBill, "CC-NET");
      // Bill line: 4 units with 2.0000 tax, so 2 units carry at most 1.0000.
      assert.deepEqual(
        codes(await command.previewSupplierCreditMemo(await creditInput(netBill, netReturn, "SCM-CC-NET", "2.0000", "1.0001"), clerk)),
        ["SUPPLIER_CREDIT_TAX_EXCEEDS_INVOICE"],
      );
      const netCredit = await createCredit(await creditInput(netBill, netReturn, "SCM-CC-NET", "2.0000", "1.0000"));
      assert.equal(netCredit.creditMemo.totalAmount, "21");
      const earlyPreview = await command.previewApproveSupplierCreditMemo(netCredit.entityId, { expectedVersion: 0 }, approver);
      assert.equal(earlyPreview.allowed, true);
      assert.equal(earlyPreview.payableImpact, null);
      assert.equal(earlyPreview.deductedAtBillApproval, true);
      await command.approveSupplierCreditMemo(netCredit.entityId, { expectedVersion: 0, idempotencyKey: "approve-SCM-CC-NET" }, approver);
      await command.matchSupplierInvoice(netBill, { expectedVersion: 1, matchNumber: "MATCH-CC-NET", idempotencyKey: "match-CC-NET" }, clerk);
      const billPreview = await command.previewApproveSupplierInvoice(netBill, { expectedVersion: 2 }, approver);
      assert.equal(billPreview.allowed, true);
      assert.equal(billPreview.after.approvedCreditAmount, "21.0000");
      assert.equal(billPreview.after.outstandingAmount, "21.0000");
      const netApproved = await command.approveSupplierInvoice(netBill, { expectedVersion: 2, idempotencyKey: "approve-CC-NET" }, approver);
      const netPayable = await prisma.payableObligation.findUnique({ where: { id: netApproved.payable.id } });
      assert.equal(String(netPayable.originalAmount), "42");
      assert.equal(String(netPayable.approvedCreditAmount), "21");
      assert.equal(String(netPayable.outstandingAmount), "21");
      assert.equal(netPayable.status, "approved");
      // An approved credit holds its return and its bill.
      assert.ok((await reversalCodes(netReturn.postingId)).includes("RETURN_REVERSAL_BLOCKED_BY_CREDIT"));

      // 2. Cancelling a draft gives its quantity back (the way out for the
      //    checks below), and until then the bill and return are held.
      const cancelSource = await from("CC-CANCEL");
      const cancelBill = await bill(cancelSource, "CC-CANCEL");
      await submit(cancelBill, "CC-CANCEL");
      const cancelReturn = await returned(cancelSource, "CC-CANCEL", "2.0000");
      const wrong = await createCredit(await creditInput(cancelBill, cancelReturn, "SCM-CC-WRONG", "2.0000"));
      assert.deepEqual(
        codes(await command.previewSupplierCreditMemo(await creditInput(cancelBill, cancelReturn, "SCM-CC-RIGHT", "1.0000"), clerk)),
        ["SUPPLIER_CREDIT_QUANTITY_EXCEEDED"],
      );
      assert.ok((await reversalCodes(cancelReturn.postingId)).includes("RETURN_REVERSAL_BLOCKED_BY_CREDIT"));
      const billCancelPreview = await command.previewCancelSupplierInvoice(cancelBill, { expectedVersion: 1, reason: "Wrong bill" }, clerk);
      assert.deepEqual(codes(billCancelPreview), ["SUPPLIER_INVOICE_HAS_CREDITS"]);
      await assert.rejects(
        command.cancelSupplierInvoice(cancelBill, { expectedVersion: 1, reason: "Wrong bill", idempotencyKey: "cancel-bill-CC-CANCEL" }, clerk),
        rejectsWith("SUPPLIER_INVOICE_HAS_CREDITS"),
      );
      assert.deepEqual(
        codes(await command.previewCancelSupplierCreditMemo(wrong.entityId, { expectedVersion: 0, reason: " " }, clerk)),
        ["SUPPLIER_CREDIT_CANCEL_REASON_REQUIRED"],
      );
      const cancelled = await command.cancelSupplierCreditMemo(
        wrong.entityId,
        { expectedVersion: 0, reason: "Entered against the wrong quantity", idempotencyKey: "cancel-SCM-CC-WRONG" },
        clerk,
      );
      assert.equal(cancelled.creditMemo.status, "cancelled");
      const stored = await prisma.supplierCreditMemo.findUnique({ where: { id: wrong.entityId } });
      assert.equal(stored.cancellationReason, "Entered against the wrong quantity");
      assert.equal(stored.cancelledById, clerkId);
      assert.equal(
        await prisma.auditLog.count({ where: { tenantId: tenant, action: "supplier_credit_memo_cancelled", entityId: wrong.entityId } }),
        1,
      );
      await assert.rejects(
        command.cancelSupplierCreditMemo(wrong.entityId, { expectedVersion: 1, reason: "Again", idempotencyKey: "cancel-SCM-CC-WRONG-again" }, clerk),
        rejectsWith("SUPPLIER_CREDIT_STATUS_INVALID"),
      );
      await assert.rejects(
        command.approveSupplierCreditMemo(wrong.entityId, { expectedVersion: 1, idempotencyKey: "approve-SCM-CC-WRONG" }, approver),
        rejectsWith("SUPPLIER_CREDIT_STATUS_INVALID"),
      );
      // The capacity is back, and the return and the bill are free again.
      assert.equal(
        (await command.previewSupplierCreditMemo(await creditInput(cancelBill, cancelReturn, "SCM-CC-RIGHT", "2.0000"), clerk)).allowed,
        true,
      );
      assert.ok(!(await reversalCodes(cancelReturn.postingId)).includes("RETURN_REVERSAL_BLOCKED_BY_CREDIT"));
      assert.equal((await command.previewCancelSupplierInvoice(cancelBill, { expectedVersion: 1, reason: "Wrong bill" }, clerk)).allowed, true);

      // 3. Approval checks the return again: one reversed after the draft
      //    was made (here written directly, as a reversal from before this
      //    guard would have left it) is refused, and the draft is cancelled.
      const stale = await createCredit(await creditInput(cancelBill, cancelReturn, "SCM-CC-STALE", "2.0000"));
      await prisma.returnPostingDocument.update({
        where: { id: cancelReturn.postingId },
        data: { postingStatus: "reversed", reversedAt: new Date() },
      });
      assert.deepEqual(
        codes(await command.previewApproveSupplierCreditMemo(stale.entityId, { expectedVersion: 0 }, approver)),
        ["SUPPLIER_RETURN_POSTING_REQUIRED"],
      );
      await assert.rejects(
        command.approveSupplierCreditMemo(stale.entityId, { expectedVersion: 0, idempotencyKey: "approve-SCM-CC-STALE" }, approver),
        rejectsWith("SUPPLIER_RETURN_POSTING_REQUIRED"),
      );
      await command.cancelSupplierCreditMemo(stale.entityId, { expectedVersion: 0, reason: "Return reversed", idempotencyKey: "cancel-SCM-CC-STALE" }, clerk);

      // 4. One return billed on two bills is credited once (L8-01).
      const splitSource = await from("CC-SPLIT");
      const billA = await bill(splitSource, "CC-SPLIT-A", { quantity: "6.0000", lineAmount: "60.0000", tax: "0.0000", total: "60.0000" });
      const billB = await bill(splitSource, "CC-SPLIT-B", { quantity: "4.0000", lineAmount: "40.0000", tax: "0.0000", total: "40.0000" });
      await submit(billA, "CC-SPLIT-A");
      await submit(billB, "CC-SPLIT-B");
      const splitReturn = await returned(splitSource, "CC-SPLIT", "5.0000");
      await createCredit(await creditInput(billA, splitReturn, "SCM-CC-SPLIT-A", "5.0000"));
      await assert.rejects(
        createCredit(await creditInput(billB, splitReturn, "SCM-CC-SPLIT-B", "1.0000")),
        rejectsWith("SUPPLIER_CREDIT_QUANTITY_EXCEEDED"),
      );

      // 5. A held payable takes no credit until released; a credit that
      //    clears the bill settles its payable (L8-26, L2-13).
      // Its own amount and date, so it is not flagged as a duplicate bill.
      const heldSource = await from("CC-HELD");
      const heldBill = await bill(heldSource, "CC-HELD", {
        quantity: "3.0000",
        lineAmount: "30.0000",
        tax: "1.5000",
        total: "31.5000",
        invoiceDate: "2026-03-02T00:00:00.000Z",
      });
      await submit(heldBill, "CC-HELD");
      const heldApproved = await approveBill(heldBill, "CC-HELD");
      const payableId = heldApproved.payable.id;
      const heldReturn = await returned(heldSource, "CC-HELD", "3.0000");
      const full = await createCredit(await creditInput(heldBill, heldReturn, "SCM-CC-HELD", "3.0000", "1.5000"));
      assert.equal(full.creditMemo.totalAmount, "31.5");
      await command.holdPayable(payableId, { expectedVersion: 0, reason: "Supplier dispute", idempotencyKey: "hold-CC-HELD" }, approver);
      assert.deepEqual(
        codes(await command.previewApproveSupplierCreditMemo(full.entityId, { expectedVersion: 0 }, approver)),
        ["SUPPLIER_CREDIT_PAYABLE_HELD"],
      );
      await assert.rejects(
        command.approveSupplierCreditMemo(full.entityId, { expectedVersion: 0, idempotencyKey: "approve-SCM-CC-HELD-held" }, approver),
        rejectsWith("SUPPLIER_CREDIT_PAYABLE_HELD"),
      );
      await command.releasePayable(payableId, { expectedVersion: 1, idempotencyKey: "release-CC-HELD" }, approver);
      const fullPreview = await command.previewApproveSupplierCreditMemo(full.entityId, { expectedVersion: 0 }, approver);
      assert.equal(fullPreview.allowed, true);
      assert.equal(fullPreview.payableImpact.statusAfter, "settled");
      await command.approveSupplierCreditMemo(full.entityId, { expectedVersion: 0, idempotencyKey: "approve-SCM-CC-HELD" }, approver);
      const cleared = await prisma.payableObligation.findUnique({ where: { id: payableId } });
      assert.equal(String(cleared.outstandingAmount), "0");
      assert.equal(String(cleared.approvedCreditAmount), "31.5");
      assert.equal(cleared.status, "settled");
    } finally {
      await prisma.$disconnect();
    }
  },
);
