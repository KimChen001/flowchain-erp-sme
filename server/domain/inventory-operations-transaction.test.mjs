import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { createPrismaClient } from "../persistence/prisma-client.mjs";
import { realPostgresSuiteGate } from "../persistence/test-db-harness.mjs";
import { createInventoryOperationsCommandService } from "./inventory-operations-command-service.mjs";
import { createInventoryOperationsReadService } from "./inventory-operations-read-service.mjs";
import {
  buildInventoryAdjustmentPostingPlan,
  buildStockTransferPostingPlan,
  inventoryOperationDecimalUnits as units,
} from "./inventory-operations-policy.mjs";

const gate = realPostgresSuiteGate("npm run test:db:inventory-operations");
const realPostgres = gate.enabled;
const env = {
  ...process.env,
  FLOWCHAIN_PERSISTENCE_MODE: "database",
  FLOWCHAIN_ENABLE_DB_INVENTORY_OPERATIONS: "true",
};
let prisma;
if (!realPostgres) {
  // Must report SKIP, not a pass. See the same guard in
  // outbound-posting-transaction.test.mjs.
  if (gate.failure) {
    test("inventory operations PostgreSQL transaction suite is misconfigured", () => {
      throw new Error(gate.failure);
    });
  } else {
    test("inventory operations PostgreSQL transactions run in the isolated test:db:inventory-operations gate", { skip: gate.skipReason }, () => {});
  }
} else {
  before(async () => {
    prisma = await createPrismaClient(env);
  });
  after(async () => {
    await prisma?.$disconnect();
  });

  const identity = (tenantId, userId, role = "manager") => ({
    identity: {
      authenticated: true,
      tenantId,
      userId,
      role,
      source: "signed-session",
    },
  });
  const capabilities = {
    "stock-transfer": { enabled: true },
    "cycle-count": { enabled: true },
    "inventory-adjustment-document": { enabled: true },
  };

  async function seed() {
    const suffix = randomUUID(),
      tenantId = `tenant-${suffix}`,
      managerId = `manager-${suffix}`,
      specialistId = `specialist-${suffix}`,
      viewerId = `viewer-${suffix}`;
    const warehouseA = `warehouse-a-${suffix}`,
      warehouseB = `warehouse-b-${suffix}`,
      itemId = `item-${suffix}`,
      balanceA = `balance-a-${suffix}`,
      balanceB = `balance-b-${suffix}`;
    await prisma.tenant.create({
      data: { id: tenantId, name: "Inventory Operations Test" },
    });
    await prisma.user.createMany({
      data: [
        {
          id: managerId,
          tenantId,
          email: `${managerId}@example.com`,
          name: "Manager",
          role: "manager",
        },
        {
          id: specialistId,
          tenantId,
          email: `${specialistId}@example.com`,
          name: "Specialist",
          role: "business-specialist",
        },
        {
          id: viewerId,
          tenantId,
          email: `${viewerId}@example.com`,
          name: "Viewer",
          role: "viewer",
        },
      ],
    });
    await prisma.warehouse.createMany({
      data: [
        {
          id: warehouseA,
          tenantId,
          code: `A-${suffix}`,
          name: "Warehouse A",
          status: "active",
        },
        {
          id: warehouseB,
          tenantId,
          code: `B-${suffix}`,
          name: "Warehouse B",
          status: "active",
        },
      ],
    });
    await prisma.userWarehouseScope.createMany({
      data: [
        ...[managerId, specialistId].flatMap((userId) =>
          [warehouseA, warehouseB].map((warehouseId) => ({
            id: randomUUID(),
            tenantId,
            userId,
            warehouseId,
            accessLevel: "operate",
          })),
        ),
        {
          id: randomUUID(),
          tenantId,
          userId: viewerId,
          warehouseId: warehouseA,
          accessLevel: "read",
        },
      ],
    });
    await prisma.item.create({
      data: {
        id: itemId,
        tenantId,
        sku: `SKU-${suffix}`,
        name: "Inventory Test Item",
        unit: "EA",
        status: "active",
      },
    });
    await prisma.inventoryBalance.createMany({
      data: [
        {
          id: balanceA,
          tenantId,
          itemId,
          sku: `SKU-${suffix}`,
          itemName: "Inventory Test Item",
          warehouseId: warehouseA,
          warehouseKey: warehouseA,
          location: "A-01",
          locationKey: "a-01",
          onHandQuantity: "10",
          reservedQuantity: "2",
          availableQuantity: "8",
          unit: "EA",
          status: "available",
        },
        {
          id: balanceB,
          tenantId,
          itemId,
          sku: `SKU-${suffix}`,
          itemName: "Inventory Test Item",
          warehouseId: warehouseB,
          warehouseKey: warehouseB,
          location: "B-01",
          locationKey: "b-01",
          onHandQuantity: "5",
          reservedQuantity: "0",
          availableQuantity: "5",
          unit: "EA",
          status: "available",
        },
      ],
    });
    return {
      tenantId,
      managerId,
      specialistId,
      viewerId,
      warehouseA,
      warehouseB,
      itemId,
      balanceA,
      balanceB,
      sku: `SKU-${suffix}`,
    };
  }

  test("stock transfer posts two balanced movements, replays once, and reverses safely", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const created = await service.createTransfer(
      {
        idempotencyKey: "transfer-create",
        lines: [
          {
            itemId: ids.itemId,
            quantity: "3",
            source: { warehouseId: ids.warehouseA, location: "A-01" },
            destination: { warehouseId: ids.warehouseB, location: "B-01" },
          },
        ],
      },
      ctx,
    );
    assert.equal(
      await prisma.inventoryMovement.count({
        where: { tenantId: ids.tenantId },
      }),
      0,
    );
    const ready = await service.readyTransfer(
      created.transfer.id,
      { expectedTransferVersion: 0, idempotencyKey: "transfer-ready" },
      ctx,
    );
    const posted = await service.postTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: ready.transfer.version,
        idempotencyKey: "transfer-post",
      },
      ctx,
    );
    assert.equal(posted.movementIds.length, 2);
    assert.equal(
      (
        await service.postTransfer(
          created.transfer.id,
          {
            expectedTransferVersion: ready.transfer.version,
            idempotencyKey: "transfer-post",
          },
          ctx,
        )
      ).idempotentReplay,
      true,
    );
    const [a, b] = await Promise.all([
      prisma.inventoryBalance.findUnique({ where: { id: ids.balanceA } }),
      prisma.inventoryBalance.findUnique({ where: { id: ids.balanceB } }),
    ]);
    assert.deepEqual(
      [
        a.onHandQuantity.toString(),
        a.reservedQuantity.toString(),
        a.availableQuantity.toString(),
      ],
      ["7", "2", "5"],
    );
    assert.deepEqual(
      [
        b.onHandQuantity.toString(),
        b.reservedQuantity.toString(),
        b.availableQuantity.toString(),
      ],
      ["8", "0", "8"],
    );
    const movements = await prisma.inventoryMovement.findMany({
      where: { tenantId: ids.tenantId, sourceDocumentId: created.transfer.id },
    });
    assert.deepEqual(
      new Set(movements.map((row) => row.postingBatchId)),
      new Set([posted.postingBatchId]),
    );
    const reversed = await service.reverseTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: posted.transfer.version,
        idempotencyKey: "transfer-reverse",
        reason: "Test correction",
      },
      ctx,
    );
    assert.equal(reversed.movementIds.length, 2);
    const [restoredA, restoredB] = await Promise.all([
      prisma.inventoryBalance.findUnique({ where: { id: ids.balanceA } }),
      prisma.inventoryBalance.findUnique({ where: { id: ids.balanceB } }),
    ]);
    assert.deepEqual(
      [
        restoredA.onHandQuantity.toString(),
        restoredA.reservedQuantity.toString(),
        restoredA.availableQuantity.toString(),
      ],
      ["10", "2", "8"],
    );
    assert.deepEqual(
      [
        restoredB.onHandQuantity.toString(),
        restoredB.availableQuantity.toString(),
      ],
      ["5", "5"],
    );
    await assert.rejects(
      () =>
        service.reverseTransfer(
          created.transfer.id,
          {
            expectedTransferVersion: reversed.transfer.version,
            idempotencyKey: "transfer-reverse-again",
            reason: "Again",
          },
          ctx,
        ),
      (error) => error.code === "TRANSFER_ALREADY_REVERSED",
    );
    const workbench = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).transferWorkbench(created.transfer.id, ctx);
    assert.equal(workbench.reconciliation.status, "matched");
    assert.equal(workbench.movements.length, 4);
  });

  test("transfer posting aggregates repeated balances and uses the same cumulative preview plan", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const created = await service.createTransfer(
      {
        idempotencyKey: "transfer-aggregate-create",
        lines: ["3", "4"].map((quantity) => ({
          itemId: ids.itemId,
          quantity,
          source: { warehouseId: ids.warehouseA, location: "A-01" },
          destination: { warehouseId: ids.warehouseB, location: "B-01" },
        })),
      },
      ctx,
    );
    const ready = await service.readyTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: created.transfer.version,
        idempotencyKey: "transfer-aggregate-ready",
      },
      ctx,
    );
    const preview = await buildStockTransferPostingPlan({
      prisma,
      tenantId: ids.tenantId,
      transferId: created.transfer.id,
    });
    assert.equal(preview.allowed, true);
    assert.equal(preview.balanceImpacts.length, 2);
    assert.equal(
      preview.balanceImpacts.find((row) => row.balanceId === ids.balanceA)
        .totalOut,
      "7.0000",
    );
    const before = await prisma.inventoryBalance.findMany({
      where: { id: { in: [ids.balanceA, ids.balanceB] } },
      orderBy: { id: "asc" },
    });
    const posted = await service.postTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: ready.transfer.version,
        idempotencyKey: "transfer-aggregate-post",
      },
      ctx,
    );
    assert.equal(posted.movementIds.length, 4);
    const after = await prisma.inventoryBalance.findMany({
      where: { id: { in: [ids.balanceA, ids.balanceB] } },
      orderBy: { id: "asc" },
    });
    assert.deepEqual(
      after.map((row, index) => row.version - before[index].version),
      [1, 1],
    );
    assert.deepEqual(
      after.map((row) => row.onHandQuantity.toString()),
      ["3", "12"],
    );
    const workbench = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).transferWorkbench(created.transfer.id, ctx);
    assert.equal(workbench.reconciliation.status, "matched");
    const reversed = await service.reverseTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: posted.transfer.version,
        idempotencyKey: "transfer-aggregate-reverse",
        reason: "Aggregate reversal",
      },
      ctx,
    );
    assert.equal(reversed.movementIds.length, 4);
    const restored = await prisma.inventoryBalance.findMany({
      where: { id: { in: [ids.balanceA, ids.balanceB] } },
      orderBy: { id: "asc" },
    });
    assert.deepEqual(
      restored.map((row) => row.onHandQuantity.toString()),
      ["10", "5"],
    );

    const insufficient = await service.createTransfer(
      {
        idempotencyKey: "transfer-aggregate-fail-create",
        lines: ["5", "4"].map((quantity) => ({
          itemId: ids.itemId,
          quantity,
          source: { warehouseId: ids.warehouseA, location: "A-01" },
          destination: { warehouseId: ids.warehouseB, location: "B-01" },
        })),
      },
      ctx,
    );
    const insufficientReady = await service.readyTransfer(
      insufficient.transfer.id,
      {
        expectedTransferVersion: insufficient.transfer.version,
        idempotencyKey: "transfer-aggregate-fail-ready",
      },
      ctx,
    );
    const deniedPreview = await buildStockTransferPostingPlan({
      prisma,
      tenantId: ids.tenantId,
      transferId: insufficient.transfer.id,
    });
    assert.equal(deniedPreview.allowed, false);
    assert.equal(
      deniedPreview.blockingIssues[0].code,
      "TRANSFER_INSUFFICIENT_AVAILABLE",
    );
    await assert.rejects(
      () =>
        service.postTransfer(
          insufficient.transfer.id,
          {
            expectedTransferVersion: insufficientReady.transfer.version,
            idempotencyKey: "transfer-aggregate-fail-post",
          },
          ctx,
        ),
      (error) => error.code === "TRANSFER_INSUFFICIENT_AVAILABLE",
    );
  });

  test("transfer aggregation handles balances used by multiple source and destination legs deterministically", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const created = await service.createTransfer(
      {
        idempotencyKey: "transfer-net-create",
        lines: [
          {
            itemId: ids.itemId,
            quantity: "3",
            source: { warehouseId: ids.warehouseA, location: "A-01" },
            destination: { warehouseId: ids.warehouseB, location: "B-01" },
          },
          {
            itemId: ids.itemId,
            quantity: "1",
            source: { warehouseId: ids.warehouseB, location: "B-01" },
            destination: { warehouseId: ids.warehouseA, location: "A-01" },
          },
        ],
      },
      ctx,
    );
    const ready = await service.readyTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: created.transfer.version,
        idempotencyKey: "transfer-net-ready",
      },
      ctx,
    );
    const preview = await buildStockTransferPostingPlan({
      prisma,
      tenantId: ids.tenantId,
      transferId: created.transfer.id,
    });
    assert.equal(preview.balanceImpacts.length, 2);
    assert.equal(
      preview.balanceImpacts.find((row) => row.balanceId === ids.balanceA)
        .quantity,
      "-2.0000",
    );
    assert.equal(
      preview.balanceImpacts.find((row) => row.balanceId === ids.balanceB)
        .quantity,
      "2.0000",
    );
    await service.postTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: ready.transfer.version,
        idempotencyKey: "transfer-net-post",
      },
      ctx,
    );
    const workbench = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).transferWorkbench(created.transfer.id, ctx);
    assert.equal(workbench.reconciliation.status, "matched");
  });

  test("transfer reversal fails closed when any original movement fact is corrupted", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const created = await service.createTransfer(
      {
        idempotencyKey: "transfer-integrity-create",
        lines: [
          {
            itemId: ids.itemId,
            quantity: "3",
            source: { warehouseId: ids.warehouseA, location: "A-01" },
            destination: { warehouseId: ids.warehouseB, location: "B-01" },
          },
        ],
      },
      ctx,
    );
    const ready = await service.readyTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: created.transfer.version,
        idempotencyKey: "transfer-integrity-ready",
      },
      ctx,
    );
    const posted = await service.postTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: ready.transfer.version,
        idempotencyKey: "transfer-integrity-post",
      },
      ctx,
    );
    const original = await prisma.inventoryMovement.findFirst({
      where: {
        sourceDocumentId: created.transfer.id,
        movementType: "stock_transfer_out",
      },
    });
    const corruptions = [
      { quantityOut: "4" },
      { movementType: "inventory_adjustment" },
      { warehouseId: ids.warehouseB },
      { metadata: { balanceId: ids.balanceB } },
      { postingBatchId: randomUUID() },
    ];
    for (const [index, data] of corruptions.entries()) {
      await prisma.inventoryMovement.update({
        where: { id: original.id },
        data,
      });
      const corruptedWorkbench = await createInventoryOperationsReadService({
        prisma,
        capabilities,
      }).transferWorkbench(created.transfer.id, ctx);
      assert.equal(corruptedWorkbench.reconciliation.status, "mismatch");
      await assert.rejects(
        () =>
          service.reverseTransfer(
            created.transfer.id,
            {
              expectedTransferVersion: posted.transfer.version,
              idempotencyKey: `transfer-integrity-reverse-${index}`,
              reason: "Integrity test",
            },
            ctx,
          ),
        (error) =>
          error.code === "TRANSFER_REVERSAL_NOT_SAFE" && error.status === 409,
      );
      assert.equal(
        await prisma.inventoryMovement.count({
          where: {
            sourceDocumentId: created.transfer.id,
            reversalOfMovementId: { not: null },
          },
        }),
        0,
      );
      await prisma.inventoryMovement.update({
        where: { id: original.id },
        data: {
          quantityOut: original.quantityOut,
          movementType: original.movementType,
          warehouseId: original.warehouseId,
          metadata: original.metadata,
          postingBatchId: original.postingBatchId,
        },
      });
    }
  });

  test("blind cycle count protects snapshot, requires review, and posts fixed-scale variance", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env });
    const specialist = identity(
        ids.tenantId,
        ids.specialistId,
        "business-specialist",
      ),
      manager = identity(ids.tenantId, ids.managerId);
    const created = await service.createCount(
      {
        warehouseId: ids.warehouseA,
        blindCount: true,
        balanceIds: [ids.balanceA],
        idempotencyKey: "count-create",
      },
      specialist,
    );
    const blind = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).countWorkbench(created.session.id, specialist);
    assert.equal(blind.lines[0].recordedOnHandQuantity, null);
    const managerDraft = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).countWorkbench(created.session.id, manager);
    assert.equal(managerDraft.lines[0].recordedOnHandQuantity, null);
    // A line nobody counted is not a count of 0.
    for (const blank of ["", " ", null, undefined])
      await assert.rejects(
        () =>
          service.reviseCount(
            created.session.id,
            {
              expectedSessionVersion: 0,
              idempotencyKey: `count-blank-${JSON.stringify(blank)}`,
              counts: [
                {
                  countLineId: created.session.lines[0].id,
                  countedQuantity: blank,
                  expectedLineVersion: 0,
                },
              ],
            },
            specialist,
          ),
        (error) => error.code === "COUNT_LINE_INCOMPLETE",
      );
    assert.equal(
      (
        await prisma.cycleCountLine.findUnique({
          where: { id: created.session.lines[0].id },
        })
      ).countedQuantity,
      null,
    );
    const entered = await service.reviseCount(
      created.session.id,
      {
        expectedSessionVersion: 0,
        idempotencyKey: "count-enter",
        counts: [
          {
            countLineId: created.session.lines[0].id,
            countedQuantity: "11",
            expectedLineVersion: 0,
          },
        ],
      },
      specialist,
    );
    const submitted = await service.submitCount(
      created.session.id,
      {
        expectedSessionVersion: entered.session.version,
        idempotencyKey: "count-submit",
      },
      specialist,
    );
    const specialistSubmitted = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).countWorkbench(created.session.id, specialist);
    assert.equal(specialistSubmitted.lines[0].recordedOnHandQuantity, null);
    const managerSubmitted = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).countWorkbench(created.session.id, manager);
    assert.equal(managerSubmitted.lines[0].recordedOnHandQuantity, "10.0000");
    await assert.rejects(
      () =>
        service.postCount(
          created.session.id,
          {
            expectedSessionVersion: submitted.session.version,
            idempotencyKey: "count-specialist-post",
          },
          specialist,
        ),
      (error) => error.code === "AUTHORIZATION_PERMISSION_DENIED",
    );
    const reviewed = await service.reviewCount(
      created.session.id,
      {
        expectedSessionVersion: submitted.session.version,
        idempotencyKey: "count-review",
      },
      manager,
    );
    const [snapshotLine, currentBalance] = await Promise.all([
      prisma.cycleCountLine.findUnique({
        where: { id: created.session.lines[0].id },
      }),
      prisma.inventoryBalance.findUnique({ where: { id: ids.balanceA } }),
    ]);
    assert.deepEqual(
      [
        currentBalance.version,
        currentBalance.onHandQuantity.toString(),
        currentBalance.reservedQuantity.toString(),
        currentBalance.availableQuantity.toString(),
      ],
      [
        snapshotLine.recordedBalanceVersion,
        snapshotLine.recordedOnHandQuantity.toString(),
        snapshotLine.recordedReservedQuantity.toString(),
        snapshotLine.recordedAvailableQuantity.toString(),
      ],
    );
    const posted = await service.postCount(
      created.session.id,
      {
        expectedSessionVersion: reviewed.session.version,
        idempotencyKey: "count-post",
      },
      manager,
    );
    assert.equal(posted.movementIds.length, 1);
    const balance = await prisma.inventoryBalance.findUnique({
      where: { id: ids.balanceA },
    });
    assert.deepEqual(
      [
        balance.onHandQuantity.toString(),
        balance.reservedQuantity.toString(),
        balance.availableQuantity.toString(),
      ],
      ["11", "2", "9"],
    );
    const workbench = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).countWorkbench(created.session.id, manager);
    assert.equal(workbench.reconciliation.status, "matched");
    assert.equal(workbench.lines[0].varianceQuantity, "1.0000");
    // Stock that moves after the count does not make the count wrong.
    await prisma.inventoryBalance.update({
      where: { id: ids.balanceA },
      data: {
        onHandQuantity: "7",
        availableQuantity: "5",
        version: { increment: 1 },
      },
    });
    const later = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).countWorkbench(created.session.id, manager);
    assert.equal(later.reconciliation.status, "matched");
  });

  test("cycle count fails closed when balance changes after snapshot", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const created = await service.createCount(
      {
        warehouseId: ids.warehouseA,
        blindCount: false,
        balanceIds: [ids.balanceA],
        idempotencyKey: "stale-count-create",
      },
      ctx,
    );
    const entered = await service.reviseCount(
      created.session.id,
      {
        expectedSessionVersion: 0,
        idempotencyKey: "stale-count-enter",
        counts: [
          {
            countLineId: created.session.lines[0].id,
            countedQuantity: "10",
            expectedLineVersion: 0,
          },
        ],
      },
      ctx,
    );
    const submitted = await service.submitCount(
      created.session.id,
      {
        expectedSessionVersion: entered.session.version,
        idempotencyKey: "stale-count-submit",
      },
      ctx,
    );
    const reviewed = await service.reviewCount(
      created.session.id,
      {
        expectedSessionVersion: submitted.session.version,
        idempotencyKey: "stale-count-review",
      },
      ctx,
    );
    await prisma.inventoryBalance.update({
      where: { id: ids.balanceA },
      data: {
        onHandQuantity: "9",
        availableQuantity: "7",
        version: { increment: 1 },
      },
    });
    await assert.rejects(
      () =>
        service.postCount(
          created.session.id,
          {
            expectedSessionVersion: reviewed.session.version,
            idempotencyKey: "stale-count-post",
          },
          ctx,
        ),
      (error) => error.code === "COUNT_BALANCE_CHANGED",
    );
    assert.equal(
      await prisma.inventoryMovement.count({
        where: { tenantId: ids.tenantId, sourceDocumentId: created.session.id },
      }),
      0,
    );
  });

  // "Change count" on an item's page: the counted quantity of one stock
  // record, typed as it was counted.
  const stockOf = async (id) => {
    const row = await prisma.inventoryBalance.findUnique({ where: { id } });
    return [row.onHandQuantity, row.reservedQuantity, row.availableQuantity].map(String);
  };
  const refusedWith = (code) => (error) => error.code === code;

  test("a changed count posts an adjustment for the difference at once, once, and is undone like one", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      manager = identity(ids.tenantId, ids.managerId);
    const change = { balanceId: ids.balanceA, expectedOnHand: "10.0000", countedQuantity: "7.5", reasonCode: "damage", idempotencyKey: "count-1" };
    const saved = await service.changeStockCount(change, manager);
    assert.deepEqual([saved.posted, saved.onHandBefore, saved.countedQuantity], [true, "10.0000", "7.5000"]);
    assert.deepEqual(await stockOf(ids.balanceA), ["7.5", "2", "5.5"]);
    assert.deepEqual(await stockOf(ids.balanceB), ["5", "0", "5"]);

    const document = await prisma.inventoryAdjustmentDocument.findUnique({ where: { id: saved.entityId }, include: { lines: true } });
    assert.deepEqual([document.adjustmentNumber, document.reasonCode, document.postingStatus], [saved.adjustmentNumber, "damage", "posted"]);
    assert.deepEqual(document.lines.map((line) => String(line.adjustmentQuantity)), ["-2.5"]);
    const movements = await prisma.inventoryMovement.findMany({ where: { tenantId: ids.tenantId } });
    assert.deepEqual(movements.map((movement) => [String(movement.adjustmentQty), String(movement.quantityOut)]), [["-2.5", "2.5"]]);
    const history = await prisma.auditLog.findMany({ where: { tenantId: ids.tenantId, entityId: saved.entityId } });
    const line = history.find((entry) => entry.action === "stock_count_changed");
    assert.equal(line.summary, `Count of ${ids.sku} changed from 10 to 7.5 by ${saved.adjustmentNumber}.`);
    assert.equal(line.actorId, ids.managerId);

    // Sent again after a lost answer: the same change, made once.
    const again = await service.changeStockCount(change, manager);
    assert.equal(again.entityId, saved.entityId);
    assert.deepEqual(await stockOf(ids.balanceA), ["7.5", "2", "5.5"]);
    assert.equal(await prisma.inventoryAdjustmentDocument.count({ where: { tenantId: ids.tenantId } }), 1);

    await service.reverseAdjustment(saved.entityId, { expectedAdjustmentVersion: document.version, idempotencyKey: "count-undo", reason: "Counted the wrong shelf" }, manager);
    assert.deepEqual(await stockOf(ids.balanceA), ["10", "2", "8"]);
  });

  test("someone who may not post leaves the count for someone who may", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      read = createInventoryOperationsReadService({ prisma, capabilities }),
      specialist = identity(ids.tenantId, ids.specialistId, "business-specialist"),
      manager = identity(ids.tenantId, ids.managerId);
    assert.equal((await read.stockCounts({ sku: ids.sku }, specialist)).posts, false);
    const asked = await service.changeStockCount(
      { balanceId: ids.balanceA, expectedOnHand: "10", countedQuantity: "12", reasonCode: "found_stock", idempotencyKey: "count-ask" },
      specialist,
    );
    assert.equal(asked.posted, false);
    assert.deepEqual(await stockOf(ids.balanceA), ["10", "2", "8"]);
    assert.equal(await prisma.inventoryMovement.count({ where: { tenantId: ids.tenantId } }), 0);

    // The item page names it, and the same difference is not taken twice.
    const seen = await read.stockCounts({ sku: ids.sku }, manager);
    assert.equal(seen.posts, true);
    assert.deepEqual(seen.records.map((row) => [row.id, row.waiting?.adjustmentNumber ?? null]), [[ids.balanceA, asked.adjustmentNumber], [ids.balanceB, null]]);
    await assert.rejects(
      service.changeStockCount({ balanceId: ids.balanceA, expectedOnHand: "10", countedQuantity: "12", reasonCode: "found_stock", idempotencyKey: "count-twice" }, manager),
      refusedWith("STOCK_COUNT_WAITING"),
    );
    const draft = await prisma.inventoryAdjustmentDocument.findUnique({ where: { id: asked.entityId } });
    const ready = draft.workflowStatus === "ready"
      ? { adjustment: draft }
      : await service.readyAdjustment(asked.entityId, { expectedAdjustmentVersion: draft.version, idempotencyKey: "count-ready" }, manager);
    await service.postAdjustment(asked.entityId, { expectedAdjustmentVersion: ready.adjustment.version, idempotencyKey: "count-post" }, manager);
    assert.deepEqual(await stockOf(ids.balanceA), ["12", "2", "10"]);
    assert.equal((await read.stockCounts({ sku: ids.sku }, manager)).records[0].waiting, null);
  });

  test("a count is refused when it would be wrong, and then nothing is saved", async () => {
    const ids = await seed(),
      other = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      read = createInventoryOperationsReadService({ prisma, capabilities }),
      manager = identity(ids.tenantId, ids.managerId),
      viewer = identity(ids.tenantId, ids.viewerId, "viewer");
    const base = { balanceId: ids.balanceA, expectedOnHand: "10", countedQuantity: "9", reasonCode: "shrinkage" };
    const cases = [
      ["STOCK_COUNT_STOCK_MOVED", { expectedOnHand: "11" }],
      ["STOCK_COUNT_STOCK_MOVED", { expectedOnHand: undefined }],
      ["STOCK_COUNT_SAME", { countedQuantity: "10.0" }],
      ["STOCK_COUNT_BELOW_RESERVED", { countedQuantity: "1.5" }],
      ["STOCK_COUNT_INVALID", { countedQuantity: "-1" }],
      ["STOCK_COUNT_INVALID", { countedQuantity: "" }],
      ["STOCK_COUNT_NOT_FOUND", { balanceId: other.balanceA }],
      ["STOCK_COUNT_NOT_FOUND", { balanceId: "no-such-record" }],
    ];
    for (const [index, [code, change]] of cases.entries())
      await assert.rejects(service.changeStockCount({ ...base, ...change, idempotencyKey: `count-no-${index}` }, manager), refusedWith(code), `${code} ${JSON.stringify(change)}`);
    await assert.rejects(service.changeStockCount({ ...base, reasonCode: "because", idempotencyKey: "count-no-reason" }, manager));
    await assert.rejects(service.changeStockCount({ ...base, idempotencyKey: "count-viewer" }, viewer), refusedWith("AUTHORIZATION_PERMISSION_DENIED"));
    await assert.rejects(read.stockCounts({ sku: ids.sku }, viewer), (error) => error.status === 403);

    // A warehouse the person only reads.
    await prisma.userWarehouseScope.updateMany({ where: { tenantId: ids.tenantId, userId: ids.managerId, warehouseId: ids.warehouseB }, data: { accessLevel: "read" } });
    await assert.rejects(service.changeStockCount({ ...base, balanceId: ids.balanceB, expectedOnHand: "5", countedQuantity: "4", idempotencyKey: "count-read-only" }, manager));
    assert.deepEqual((await read.stockCounts({ sku: ids.sku }, manager)).records.map((row) => row.canOperate), [true, false]);

    assert.deepEqual(await stockOf(ids.balanceA), ["10", "2", "8"]);
    assert.deepEqual(await stockOf(ids.balanceB), ["5", "0", "5"]);
    assert.equal(await prisma.inventoryAdjustmentDocument.count({ where: { tenantId: ids.tenantId } }), 0);
  });

  test("two people who count the same stock at once: one is recorded, the other is told it moved", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      manager = identity(ids.tenantId, ids.managerId);
    const outcomes = await Promise.allSettled(
      ["8", "6"].map((countedQuantity) =>
        service.changeStockCount({ balanceId: ids.balanceA, expectedOnHand: "10", countedQuantity, reasonCode: "shrinkage", idempotencyKey: `count-at-once-${countedQuantity}` }, manager),
      ),
    );
    const made = outcomes.filter((outcome) => outcome.status === "fulfilled");
    assert.equal(made.length, 1);
    assert.equal(outcomes.find((outcome) => outcome.status === "rejected").reason.code, "STOCK_COUNT_STOCK_MOVED");
    assert.equal(Number((await stockOf(ids.balanceA))[0]), Number(made[0].value.countedQuantity));
  });

  test("governed adjustment posts, enforces roles and reserved inventory, then reverses", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env });
    const specialist = identity(
        ids.tenantId,
        ids.specialistId,
        "business-specialist",
      ),
      manager = identity(ids.tenantId, ids.managerId);
    const created = await service.createAdjustment(
      {
        reasonCode: "damage",
        notes: "Damaged stock",
        idempotencyKey: "adjust-create",
        lines: [{ inventoryBalanceId: ids.balanceA, adjustmentQuantity: "-2" }],
      },
      specialist,
    );
    assert.equal(
      (
        await prisma.inventoryBalance.findUnique({
          where: { id: ids.balanceA },
        })
      ).onHandQuantity.toString(),
      "10",
    );
    const ready = await service.readyAdjustment(
      created.adjustment.id,
      { expectedAdjustmentVersion: 0, idempotencyKey: "adjust-ready" },
      specialist,
    );
    await assert.rejects(
      () =>
        service.postAdjustment(
          created.adjustment.id,
          {
            expectedAdjustmentVersion: ready.adjustment.version,
            idempotencyKey: "adjust-specialist-post",
          },
          specialist,
        ),
      (error) => error.code === "AUTHORIZATION_PERMISSION_DENIED",
    );
    const posted = await service.postAdjustment(
      created.adjustment.id,
      {
        expectedAdjustmentVersion: ready.adjustment.version,
        idempotencyKey: "adjust-post",
      },
      manager,
    );
    let balance = await prisma.inventoryBalance.findUnique({
      where: { id: ids.balanceA },
    });
    assert.deepEqual(
      [
        balance.onHandQuantity.toString(),
        balance.reservedQuantity.toString(),
        balance.availableQuantity.toString(),
      ],
      ["8", "2", "6"],
    );
    const reversed = await service.reverseAdjustment(
      created.adjustment.id,
      {
        expectedAdjustmentVersion: posted.adjustment.version,
        idempotencyKey: "adjust-reverse",
        reason: "Correction",
      },
      manager,
    );
    balance = await prisma.inventoryBalance.findUnique({
      where: { id: ids.balanceA },
    });
    assert.deepEqual(
      [
        balance.onHandQuantity.toString(),
        balance.reservedQuantity.toString(),
        balance.availableQuantity.toString(),
      ],
      ["10", "2", "8"],
    );
    assert.equal(reversed.movementIds.length, 1);
    const workbench = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).adjustmentWorkbench(created.adjustment.id, manager);
    assert.equal(workbench.reconciliation.status, "matched");
  });

  test("adjustment posting aggregates duplicate balances and rejects net-zero plans", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const created = await service.createAdjustment(
      {
        reasonCode: "data_correction",
        notes: "Aggregate duplicate balance lines",
        idempotencyKey: "adjust-aggregate-create",
        lines: [
          { inventoryBalanceId: ids.balanceA, adjustmentQuantity: "3" },
          { inventoryBalanceId: ids.balanceA, adjustmentQuantity: "-1" },
        ],
      },
      ctx,
    );
    const ready = await service.readyAdjustment(
      created.adjustment.id,
      {
        expectedAdjustmentVersion: created.adjustment.version,
        idempotencyKey: "adjust-aggregate-ready",
      },
      ctx,
    );
    const preview = await buildInventoryAdjustmentPostingPlan({
      prisma,
      tenantId: ids.tenantId,
      adjustmentId: created.adjustment.id,
    });
    assert.equal(preview.allowed, true);
    assert.equal(preview.balanceImpacts.length, 1);
    assert.equal(preview.balanceImpacts[0].quantity, "2.0000");
    const before = await prisma.inventoryBalance.findUnique({
      where: { id: ids.balanceA },
    });
    const posted = await service.postAdjustment(
      created.adjustment.id,
      {
        expectedAdjustmentVersion: ready.adjustment.version,
        idempotencyKey: "adjust-aggregate-post",
      },
      ctx,
    );
    assert.equal(posted.movementIds.length, 2);
    const after = await prisma.inventoryBalance.findUnique({
      where: { id: ids.balanceA },
    });
    assert.equal(after.onHandQuantity.toString(), "12");
    assert.equal(after.version, before.version + 1);
    await service.reverseAdjustment(
      created.adjustment.id,
      {
        expectedAdjustmentVersion: posted.adjustment.version,
        idempotencyKey: "adjust-aggregate-reverse",
        reason: "Reverse aggregate",
      },
      ctx,
    );
    assert.equal(
      (
        await prisma.inventoryBalance.findUnique({
          where: { id: ids.balanceA },
        })
      ).onHandQuantity.toString(),
      "10",
    );

    const zero = await service.createAdjustment(
      {
        reasonCode: "data_correction",
        notes: "Net-zero duplicate balance lines",
        idempotencyKey: "adjust-zero-create",
        lines: [
          { inventoryBalanceId: ids.balanceA, adjustmentQuantity: "1" },
          { inventoryBalanceId: ids.balanceA, adjustmentQuantity: "-1" },
        ],
      },
      ctx,
    );
    const zeroReady = await service.readyAdjustment(
      zero.adjustment.id,
      {
        expectedAdjustmentVersion: zero.adjustment.version,
        idempotencyKey: "adjust-zero-ready",
      },
      ctx,
    );
    const zeroPreview = await buildInventoryAdjustmentPostingPlan({
      prisma,
      tenantId: ids.tenantId,
      adjustmentId: zero.adjustment.id,
    });
    assert.equal(zeroPreview.allowed, false);
    assert.equal(
      zeroPreview.blockingIssues[0].code,
      "ADJUSTMENT_NET_ZERO_NOT_ALLOWED",
    );
    assert.equal(
      zeroPreview.movementFacts.some((row) => units(row.adjustmentQty) === 0n),
      false,
    );
    await assert.rejects(
      () =>
        service.postAdjustment(
          zero.adjustment.id,
          {
            expectedAdjustmentVersion: zeroReady.adjustment.version,
            idempotencyKey: "adjust-zero-post",
          },
          ctx,
        ),
      (error) => error.code === "ADJUSTMENT_NET_ZERO_NOT_ALLOWED",
    );
  });

  test("adjustment reversal and reconciliation fail closed on corrupted movement facts", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const created = await service.createAdjustment(
      {
        reasonCode: "damage",
        notes: "Integrity test",
        idempotencyKey: "adjust-integrity-create",
        lines: [{ inventoryBalanceId: ids.balanceA, adjustmentQuantity: "-2" }],
      },
      ctx,
    );
    const ready = await service.readyAdjustment(
      created.adjustment.id,
      {
        expectedAdjustmentVersion: created.adjustment.version,
        idempotencyKey: "adjust-integrity-ready",
      },
      ctx,
    );
    const posted = await service.postAdjustment(
      created.adjustment.id,
      {
        expectedAdjustmentVersion: ready.adjustment.version,
        idempotencyKey: "adjust-integrity-post",
      },
      ctx,
    );
    const movement = await prisma.inventoryMovement.findFirst({
      where: {
        sourceDocumentId: created.adjustment.id,
        movementType: "inventory_adjustment",
      },
    });
    await prisma.inventoryMovement.update({
      where: { id: movement.id },
      data: { adjustmentQty: "-3", quantityOut: "3" },
    });
    const workbench = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).adjustmentWorkbench(created.adjustment.id, ctx);
    assert.equal(workbench.reconciliation.status, "mismatch");
    await assert.rejects(
      () =>
        service.reverseAdjustment(
          created.adjustment.id,
          {
            expectedAdjustmentVersion: posted.adjustment.version,
            idempotencyKey: "adjust-integrity-reverse",
            reason: "Integrity test",
          },
          ctx,
        ),
      (error) =>
        error.code === "ADJUSTMENT_REVERSAL_NOT_SAFE" && error.status === 409,
    );
    assert.equal(
      await prisma.inventoryMovement.count({
        where: {
          sourceDocumentId: created.adjustment.id,
          reversalOfMovementId: { not: null },
        },
      }),
      0,
    );
  });

  test("capability, role, tenant, and warehouse boundaries fail closed", async () => {
    const ids = await seed(),
      disabled = createInventoryOperationsCommandService({
        prisma,
        env: { ...env, FLOWCHAIN_ENABLE_DB_INVENTORY_OPERATIONS: "false" },
      });
    await assert.rejects(
      () =>
        disabled.createAdjustment(
          {
            reasonCode: "damage",
            idempotencyKey: "disabled",
            lines: [
              { inventoryBalanceId: ids.balanceA, adjustmentQuantity: "1" },
            ],
          },
          identity(ids.tenantId, ids.managerId),
        ),
      (error) => error.code === "INVENTORY_OPERATIONS_CAPABILITY_NOT_AVAILABLE",
    );
    const service = createInventoryOperationsCommandService({ prisma, env });
    const readable = await service.createTransfer(
      {
        idempotencyKey: "capability-read-create",
        lines: [
          {
            itemId: ids.itemId,
            quantity: "1",
            source: { warehouseId: ids.warehouseA, location: "A-01" },
            destination: { warehouseId: ids.warehouseB, location: "B-01" },
          },
        ],
      },
      identity(ids.tenantId, ids.managerId),
    );
    const failClosedRead = createInventoryOperationsReadService({
      prisma,
      capabilities: {},
    });
    const failClosedWorkbench = await failClosedRead.transferWorkbench(
      readable.transfer.id,
      identity(ids.tenantId, ids.managerId),
    );
    assert.equal(failClosedWorkbench.availableActions.canEdit, false);
    assert.ok(
      failClosedWorkbench.availableActions.blockingReasonCodes.includes(
        "INVENTORY_OPERATIONS_CAPABILITY_NOT_AVAILABLE",
      ),
    );
    const partialWorkbench = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).transferWorkbench(
      readable.transfer.id,
      identity(ids.tenantId, ids.viewerId, "viewer"),
    );
    assert.equal(partialWorkbench.reconciliation.status, "unavailable");
    assert.deepEqual(partialWorkbench.reconciliation.limitationCodes, [
      "PARTIAL_WAREHOUSE_SCOPE",
    ]);
    assert.equal(partialWorkbench.lines[0].destination, null);
    await assert.rejects(
      () =>
        service.createCount(
          {
            warehouseId: ids.warehouseA,
            balanceIds: [ids.balanceA],
            idempotencyKey: "viewer",
          },
          identity(ids.tenantId, ids.viewerId, "viewer"),
        ),
      (error) => error.code === "AUTHORIZATION_PERMISSION_DENIED",
    );
    const read = createInventoryOperationsReadService({ prisma, capabilities });
    await assert.rejects(
      () =>
        read.adjustmentWorkbench(
          "missing",
          identity(ids.tenantId, ids.viewerId, "viewer"),
        ),
      (error) => error.code === "ADJUSTMENT_NOT_FOUND" && error.status === 404,
    );
  });

  // Opening stock: a line names item + warehouse + location instead of an
  // existing stock record, and posting creates the record.
  const openingLine = (ids, overrides = {}) => ({
    itemId: ids.itemId,
    warehouseId: ids.warehouseB,
    location: "OPEN-01",
    adjustmentQuantity: "5",
    ...overrides,
  });
  const keyBalance = (ids, warehouseId, locationKey) =>
    prisma.inventoryBalance.findUnique({
      where: {
        tenantId_sku_warehouseKey_locationKey: {
          tenantId: ids.tenantId,
          sku: ids.sku,
          warehouseKey: warehouseId,
          locationKey,
        },
      },
    });
  async function readyNewAdjustment(service, ctx, tag, body) {
    const created = await service.createAdjustment(
      {
        idempotencyKey: `${tag}-create`,
        ...body,
      },
      ctx,
    );
    const ready = await service.readyAdjustment(
      created.adjustment.id,
      {
        expectedAdjustmentVersion: created.adjustment.version,
        idempotencyKey: `${tag}-ready`,
      },
      ctx,
    );
    return { created, ready };
  }

  test("opening stock creates the stock record on posting, replays once, and reverses to zero", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env });
    const specialist = identity(
        ids.tenantId,
        ids.specialistId,
        "business-specialist",
      ),
      manager = identity(ids.tenantId, ids.managerId);
    const created = await service.createAdjustment(
      {
        reasonCode: "opening_balance",
        notes: "Go-live stock",
        idempotencyKey: "opening-create",
        lines: [openingLine(ids)],
      },
      specialist,
    );
    assert.equal(created.adjustment.lines[0].inventoryBalanceId, null);
    assert.equal(created.adjustment.lines[0].unit, "EA");
    assert.equal(created.adjustment.lines[0].locationKey, "open-01");
    assert.equal(await keyBalance(ids, ids.warehouseB, "open-01"), null);
    const ready = await service.readyAdjustment(
      created.adjustment.id,
      {
        expectedAdjustmentVersion: created.adjustment.version,
        idempotencyKey: "opening-ready",
      },
      manager,
    );
    const preview = await buildInventoryAdjustmentPostingPlan({
      prisma,
      tenantId: ids.tenantId,
      adjustmentId: created.adjustment.id,
    });
    assert.equal(preview.allowed, true);
    assert.equal(preview.balanceImpacts[0].createsBalance, true);
    assert.equal(preview.balanceImpacts[0].onHandAfter, "5.0000");
    assert.equal(await keyBalance(ids, ids.warehouseB, "open-01"), null);
    const post = {
      expectedAdjustmentVersion: ready.adjustment.version,
      idempotencyKey: "opening-post",
    };
    const posted = await service.postAdjustment(
      created.adjustment.id,
      post,
      manager,
    );
    const record = await keyBalance(ids, ids.warehouseB, "open-01");
    assert.deepEqual(
      [
        record.onHandQuantity.toString(),
        record.availableQuantity.toString(),
        record.reservedQuantity.toString(),
        record.unit,
        record.warehouseId,
        record.warehouseKey,
        record.location,
        record.itemId,
        record.status,
        record.version,
      ],
      [
        "5",
        "5",
        "0",
        "EA",
        ids.warehouseB,
        ids.warehouseB,
        "OPEN-01",
        ids.itemId,
        "available",
        1,
      ],
    );
    const movements = await prisma.inventoryMovement.findMany({
      where: { tenantId: ids.tenantId, sourceDocumentId: created.adjustment.id },
    });
    assert.equal(movements.length, 1);
    assert.equal(movements[0].movementType, "inventory_adjustment");
    assert.equal(movements[0].reason, "opening_balance");
    assert.equal(movements[0].metadata.balanceId, record.id);
    assert.equal(movements[0].metadata.reasonCode, "opening_balance");
    assert.equal(movements[0].metadata.createdBalance, true);
    assert.equal(movements[0].quantityIn.toString(), "5");
    const line = await prisma.inventoryAdjustmentLine.findFirst({
      where: { adjustmentId: created.adjustment.id },
    });
    assert.equal(line.inventoryBalanceId, record.id);
    const postAudit = await prisma.auditLog.findFirst({
      where: {
        tenantId: ids.tenantId,
        entityId: created.adjustment.id,
        action: "inventory_adjustment_posted",
      },
    });
    assert.deepEqual(postAudit.metadata.createdBalanceIds, [record.id]);
    const replayed = await service.postAdjustment(
      created.adjustment.id,
      post,
      manager,
    );
    assert.equal(replayed.idempotentReplay, true);
    assert.equal(
      await prisma.inventoryBalance.count({
        where: {
          tenantId: ids.tenantId,
          sku: ids.sku,
          warehouseKey: ids.warehouseB,
          locationKey: "open-01",
        },
      }),
      1,
    );
    const read = createInventoryOperationsReadService({ prisma, capabilities });
    assert.equal(
      (await read.adjustmentWorkbench(created.adjustment.id, manager))
        .reconciliation.status,
      "matched",
    );
    await service.reverseAdjustment(
      created.adjustment.id,
      {
        expectedAdjustmentVersion: posted.adjustment.version,
        idempotencyKey: "opening-reverse",
        reason: "Wrong count",
      },
      manager,
    );
    const reversed = await keyBalance(ids, ids.warehouseB, "open-01");
    assert.equal(reversed.onHandQuantity.toString(), "0");
    assert.equal(reversed.availableQuantity.toString(), "0");
    assert.equal(
      (await read.adjustmentWorkbench(created.adjustment.id, manager))
        .reconciliation.status,
      "matched",
    );
    // A zero record left by the reversal can take a fresh opening entry.
    const again = await readyNewAdjustment(service, manager, "opening-again", {
      reasonCode: "opening_balance",
      lines: [openingLine(ids, { adjustmentQuantity: "4" })],
    });
    assert.equal(again.created.adjustment.lines[0].inventoryBalanceId, record.id);
    await service.postAdjustment(
      again.created.adjustment.id,
      {
        expectedAdjustmentVersion: again.ready.adjustment.version,
        idempotencyKey: "opening-again-post",
      },
      manager,
    );
    assert.equal(
      (await keyBalance(ids, ids.warehouseB, "open-01")).onHandQuantity.toString(),
      "4",
    );
  });

  test("opening stock is refused on stock, below zero, and outside items, scope or reason", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const inactiveItem = `inactive-${randomUUID()}`,
      outsideWarehouse = `warehouse-c-${randomUUID()}`;
    await prisma.item.create({
      data: {
        id: inactiveItem,
        tenantId: ids.tenantId,
        sku: `SKU-OLD-${randomUUID()}`,
        name: "Retired Item",
        unit: "EA",
        status: "inactive",
      },
    });
    await prisma.warehouse.create({
      data: {
        id: outsideWarehouse,
        tenantId: ids.tenantId,
        code: `C-${randomUUID()}`,
        name: "Warehouse C",
        status: "active",
      },
    });
    const attempt = (tag, reasonCode, line) =>
      service.createAdjustment(
        {
          reasonCode,
          notes: tag,
          idempotencyKey: `${tag}-create`,
          lines: [line],
        },
        ctx,
      );
    await assert.rejects(
      () =>
        attempt(
          "opening-on-stock",
          "opening_balance",
          openingLine(ids, { warehouseId: ids.warehouseA, location: "a-01" }),
        ),
      (error) =>
        error.code === "ADJUSTMENT_OPENING_BALANCE_EXISTS" &&
        error.status === 409,
    );
    await assert.rejects(
      () =>
        attempt("opening-on-record", "opening_balance", {
          inventoryBalanceId: ids.balanceA,
          adjustmentQuantity: "5",
        }),
      (error) => error.code === "ADJUSTMENT_OPENING_BALANCE_EXISTS",
    );
    await assert.rejects(
      () =>
        attempt(
          "opening-negative",
          "opening_balance",
          openingLine(ids, { adjustmentQuantity: "-1" }),
        ),
      (error) =>
        error.code === "ADJUSTMENT_NEGATIVE_INVENTORY" && error.status === 422,
    );
    await assert.rejects(
      () =>
        attempt(
          "opening-inactive",
          "opening_balance",
          openingLine(ids, { itemId: inactiveItem }),
        ),
      (error) => error.code === "ADJUSTMENT_NOT_FOUND" && error.status === 404,
    );
    await assert.rejects(
      () =>
        attempt(
          "opening-scope",
          "opening_balance",
          openingLine(ids, { warehouseId: outsideWarehouse }),
        ),
      (error) => error.code === "WAREHOUSE_SCOPE_DENIED" && error.status === 403,
    );
    await assert.rejects(
      () => attempt("damage-new", "damage", openingLine(ids)),
      (error) =>
        error.code === "ADJUSTMENT_BALANCE_REQUIRED" && error.status === 422,
    );
    // A decrease with no stock record picked asks for the record, not for a
    // missing item or warehouse.
    await assert.rejects(
      () => attempt("damage-blank", "damage", { adjustmentQuantity: "-1" }),
      (error) =>
        error.code === "ADJUSTMENT_BALANCE_REQUIRED" &&
        /existing stock record/.test(error.message),
    );
    await assert.rejects(
      () =>
        attempt("found-blank", "found_stock", {
          location: "OPEN-01",
          adjustmentQuantity: "1",
        }),
      (error) =>
        error.code === "ADJUSTMENT_BALANCE_REQUIRED" &&
        /item and a warehouse/.test(error.message),
    );
    // Found stock posted first puts stock on the key, so the opening entry
    // that was readied earlier is refused at posting.
    const opening = await readyNewAdjustment(service, ctx, "opening-late", {
      reasonCode: "opening_balance",
      lines: [openingLine(ids)],
    });
    const found = await readyNewAdjustment(service, ctx, "found-first", {
      reasonCode: "found_stock",
      lines: [openingLine(ids, { adjustmentQuantity: "2" })],
    });
    await service.postAdjustment(
      found.created.adjustment.id,
      {
        expectedAdjustmentVersion: found.ready.adjustment.version,
        idempotencyKey: "found-first-post",
      },
      ctx,
    );
    await assert.rejects(
      () =>
        service.postAdjustment(
          opening.created.adjustment.id,
          {
            expectedAdjustmentVersion: opening.ready.adjustment.version,
            idempotencyKey: "opening-late-post",
          },
          ctx,
        ),
      (error) =>
        error.code === "ADJUSTMENT_OPENING_BALANCE_EXISTS" &&
        error.status === 409,
    );
    assert.equal(
      (await keyBalance(ids, ids.warehouseB, "open-01")).onHandQuantity.toString(),
      "2",
    );
  });

  async function postNewTransfer(service, ctx, tag, from, to, quantity) {
    const created = await service.createTransfer(
      {
        idempotencyKey: `${tag}-create`,
        lines: [
          {
            itemId: from.itemId,
            quantity,
            source: { warehouseId: from.warehouseId, location: from.location },
            destination: { warehouseId: to.warehouseId, location: to.location },
          },
        ],
      },
      ctx,
    );
    const ready = await service.readyTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: created.transfer.version,
        idempotencyKey: `${tag}-ready`,
      },
      ctx,
    );
    return service.postTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: ready.transfer.version,
        idempotencyKey: `${tag}-post`,
      },
      ctx,
    );
  }

  test("opening stock is refused on a stock record emptied by trading, when saved and when posted", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const a01 = {
        itemId: ids.itemId,
        warehouseId: ids.warehouseA,
        location: "A-01",
      },
      at = (location) => ({
        itemId: ids.itemId,
        warehouseId: ids.warehouseB,
        location,
      });
    // Go-live: 5 opened at OPEN-01, then all 5 moved out by a transfer.
    const opened = await readyNewAdjustment(service, ctx, "golive", {
      reasonCode: "opening_balance",
      lines: [openingLine(ids)],
    });
    await service.postAdjustment(
      opened.created.adjustment.id,
      {
        expectedAdjustmentVersion: opened.ready.adjustment.version,
        idempotencyKey: "golive-post",
      },
      ctx,
    );
    await postNewTransfer(service, ctx, "empty-open", at("OPEN-01"), a01, "5");
    assert.equal(
      (await keyBalance(ids, ids.warehouseB, "open-01")).onHandQuantity.toString(),
      "0",
    );
    await assert.rejects(
      () =>
        service.createAdjustment(
          {
            reasonCode: "opening_balance",
            idempotencyKey: "opening-again-create",
            lines: [openingLine(ids)],
          },
          ctx,
        ),
      (error) =>
        error.code === "ADJUSTMENT_OPENING_BALANCE_EXISTS" &&
        error.status === 409,
    );
    // An opening entry readied for a new location that trading then creates
    // and empties before the entry is posted.
    const late = await readyNewAdjustment(service, ctx, "late-open", {
      reasonCode: "opening_balance",
      lines: [openingLine(ids, { location: "OPEN-02" })],
    });
    await postNewTransfer(service, ctx, "fill-02", a01, at("OPEN-02"), "2");
    await postNewTransfer(service, ctx, "drain-02", at("OPEN-02"), a01, "2");
    await assert.rejects(
      () =>
        service.postAdjustment(
          late.created.adjustment.id,
          {
            expectedAdjustmentVersion: late.ready.adjustment.version,
            idempotencyKey: "late-open-post",
          },
          ctx,
        ),
      (error) =>
        error.code === "ADJUSTMENT_OPENING_BALANCE_EXISTS" &&
        error.status === 409,
    );
    assert.equal(
      (await keyBalance(ids, ids.warehouseB, "open-02")).onHandQuantity.toString(),
      "0",
    );
    assert.equal(
      await prisma.inventoryMovement.count({
        where: {
          tenantId: ids.tenantId,
          sourceDocumentId: late.created.adjustment.id,
        },
      }),
      0,
    );
  });

  test("posting does not create a stock record for an item or warehouse retired after ready", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const opening = await readyNewAdjustment(service, ctx, "retired-wh", {
      reasonCode: "opening_balance",
      lines: [openingLine(ids)],
    });
    const transfer = await service.createTransfer(
      {
        idempotencyKey: "retired-transfer-create",
        lines: [
          {
            itemId: ids.itemId,
            quantity: "1",
            source: { warehouseId: ids.warehouseA, location: "A-01" },
            destination: { warehouseId: ids.warehouseB, location: "RETIRED-BIN" },
          },
        ],
      },
      ctx,
    );
    const readyTransfer = await service.readyTransfer(
      transfer.transfer.id,
      {
        expectedTransferVersion: transfer.transfer.version,
        idempotencyKey: "retired-transfer-ready",
      },
      ctx,
    );
    await prisma.warehouse.update({
      where: { id: ids.warehouseB },
      data: { status: "inactive" },
    });
    await assert.rejects(
      () =>
        service.postAdjustment(
          opening.created.adjustment.id,
          {
            expectedAdjustmentVersion: opening.ready.adjustment.version,
            idempotencyKey: "retired-wh-post",
          },
          ctx,
        ),
      (error) => error.code === "ADJUSTMENT_NOT_FOUND" && error.status === 404,
    );
    await assert.rejects(
      () =>
        service.postTransfer(
          transfer.transfer.id,
          {
            expectedTransferVersion: readyTransfer.transfer.version,
            idempotencyKey: "retired-transfer-post",
          },
          ctx,
        ),
      (error) => error.code === "TRANSFER_INVALID_ROUTE" && error.status === 422,
    );
    assert.equal(await keyBalance(ids, ids.warehouseB, "open-01"), null);
    assert.equal(await keyBalance(ids, ids.warehouseB, "retired-bin"), null);
    // A retired item is refused the same way once the warehouse is back.
    await prisma.warehouse.update({
      where: { id: ids.warehouseB },
      data: { status: "active" },
    });
    await prisma.item.update({
      where: { id: ids.itemId },
      data: { status: "inactive" },
    });
    await assert.rejects(
      () =>
        service.postAdjustment(
          opening.created.adjustment.id,
          {
            expectedAdjustmentVersion: opening.ready.adjustment.version,
            idempotencyKey: "retired-item-post",
          },
          ctx,
        ),
      (error) => error.code === "ADJUSTMENT_NOT_FOUND",
    );
    assert.equal(await keyBalance(ids, ids.warehouseB, "open-01"), null);
  });

  test("two opening entries for the same new location posted together create one record", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const first = await readyNewAdjustment(service, ctx, "race-a", {
      reasonCode: "opening_balance",
      lines: [openingLine(ids, { adjustmentQuantity: "3" })],
    });
    const second = await readyNewAdjustment(service, ctx, "race-b", {
      reasonCode: "opening_balance",
      lines: [openingLine(ids, { adjustmentQuantity: "7" })],
    });
    const results = await Promise.allSettled(
      [first, second].map((entry, index) =>
        service.postAdjustment(
          entry.created.adjustment.id,
          {
            expectedAdjustmentVersion: entry.ready.adjustment.version,
            idempotencyKey: `race-post-${index}`,
          },
          ctx,
        ),
      ),
    );
    const fulfilled = results.filter((row) => row.status === "fulfilled"),
      rejected = results.filter((row) => row.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.status, 409);
    const rows = await prisma.inventoryBalance.findMany({
      where: {
        tenantId: ids.tenantId,
        sku: ids.sku,
        warehouseKey: ids.warehouseB,
        locationKey: "open-01",
      },
    });
    assert.equal(rows.length, 1);
    assert.ok(["3", "7"].includes(rows[0].onHandQuantity.toString()));
  });

  test("a transfer to a location with no stock record creates it on posting and reverses to zero", async () => {
    const ids = await seed(),
      service = createInventoryOperationsCommandService({ prisma, env }),
      ctx = identity(ids.tenantId, ids.managerId);
    const created = await service.createTransfer(
      {
        idempotencyKey: "transfer-new-create",
        lines: [
          {
            itemId: ids.itemId,
            quantity: "3",
            source: { warehouseId: ids.warehouseA, location: "A-01" },
            destination: { warehouseId: ids.warehouseB, location: "NEW-BIN" },
          },
        ],
      },
      ctx,
    );
    const ready = await service.readyTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: created.transfer.version,
        idempotencyKey: "transfer-new-ready",
      },
      ctx,
    );
    const preview = await buildStockTransferPostingPlan({
      prisma,
      tenantId: ids.tenantId,
      transferId: created.transfer.id,
    });
    assert.equal(preview.allowed, true);
    assert.equal(
      preview.balanceImpacts.filter((row) => row.createsBalance).length,
      1,
    );
    assert.equal(await keyBalance(ids, ids.warehouseB, "new-bin"), null);
    const posted = await service.postTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: ready.transfer.version,
        idempotencyKey: "transfer-new-post",
      },
      ctx,
    );
    const record = await keyBalance(ids, ids.warehouseB, "new-bin");
    assert.deepEqual(
      [
        record.onHandQuantity.toString(),
        record.availableQuantity.toString(),
        record.reservedQuantity.toString(),
        record.unit,
        record.location,
        record.version,
      ],
      ["3", "3", "0", "EA", "NEW-BIN", 1],
    );
    const postAudit = await prisma.auditLog.findFirst({
      where: {
        tenantId: ids.tenantId,
        entityId: created.transfer.id,
        action: "stock_transfer_posted",
      },
    });
    assert.deepEqual(postAudit.metadata.createdBalanceIds, [record.id]);
    await service.reverseTransfer(
      created.transfer.id,
      {
        expectedTransferVersion: posted.transfer.version,
        idempotencyKey: "transfer-new-reverse",
        reason: "Wrong bin",
      },
      ctx,
    );
    assert.equal(
      (await keyBalance(ids, ids.warehouseB, "new-bin")).onHandQuantity.toString(),
      "0",
    );
    assert.equal(
      (
        await prisma.inventoryBalance.findUnique({
          where: { id: ids.balanceA },
        })
      ).onHandQuantity.toString(),
      "10",
    );
    const workbench = await createInventoryOperationsReadService({
      prisma,
      capabilities,
    }).transferWorkbench(created.transfer.id, ctx);
    assert.equal(workbench.reconciliation.status, "matched");
  });

  test("a posting that fails leaves no empty stock record behind", async () => {
    const ids = await seed(),
      ctx = identity(ids.tenantId, ids.managerId);
    // Blocked by the plan: the source holds 8 available, the transfer asks 9.
    const service = createInventoryOperationsCommandService({ prisma, env });
    const transfer = await service.createTransfer(
      {
        idempotencyKey: "transfer-short-create",
        lines: [
          {
            itemId: ids.itemId,
            quantity: "9",
            source: { warehouseId: ids.warehouseA, location: "A-01" },
            destination: { warehouseId: ids.warehouseB, location: "SHORT-BIN" },
          },
        ],
      },
      ctx,
    );
    const ready = await service.readyTransfer(
      transfer.transfer.id,
      {
        expectedTransferVersion: transfer.transfer.version,
        idempotencyKey: "transfer-short-ready",
      },
      ctx,
    );
    await assert.rejects(
      () =>
        service.postTransfer(
          transfer.transfer.id,
          {
            expectedTransferVersion: ready.transfer.version,
            idempotencyKey: "transfer-short-post",
          },
          ctx,
        ),
      (error) => error.code === "TRANSFER_INSUFFICIENT_AVAILABLE",
    );
    assert.equal(await keyBalance(ids, ids.warehouseB, "short-bin"), null);
    // A failure after the record was created inside the transaction: the ids
    // drawn while posting are the execution, the new record, then the
    // posting batch, which this factory refuses.
    let armed = false,
      calls = 0;
    const failing = createInventoryOperationsCommandService({
      prisma,
      env,
      idFactory: () => {
        calls += 1;
        if (armed && calls === 3)
          throw new Error("Injected failure after the stock record was created.");
        return randomUUID();
      },
    });
    const opening = await readyNewAdjustment(failing, ctx, "opening-fail", {
      reasonCode: "opening_balance",
      lines: [openingLine(ids)],
    });
    armed = true;
    calls = 0;
    await assert.rejects(
      () =>
        failing.postAdjustment(
          opening.created.adjustment.id,
          {
            expectedAdjustmentVersion: opening.ready.adjustment.version,
            idempotencyKey: "opening-fail-post",
          },
          ctx,
        ),
      /Injected failure/,
    );
    assert.equal(await keyBalance(ids, ids.warehouseB, "open-01"), null);
    assert.equal(
      (
        await prisma.inventoryAdjustmentLine.findFirst({
          where: { adjustmentId: opening.created.adjustment.id },
        })
      ).inventoryBalanceId,
      null,
    );
  });

  // Document numbers (shared/document-numbering.mjs, owner decisions
  // 2026-11-04): the server numbers each new transfer, count and adjustment
  // PREFIX-YYYYMM-NNNN in the workspace's month, and ignores a number the
  // client sends.
  const numbered = {
    transfer: {
      prefix: "TR",
      model: "stockTransferDocument",
      field: "transferNumber",
      create: async (service, ids, ctx, idempotencyKey, extra = {}) =>
        (
          await service.createTransfer(
            {
              idempotencyKey,
              lines: [
                {
                  itemId: ids.itemId,
                  quantity: "1",
                  source: { warehouseId: ids.warehouseA, location: "A-01" },
                  destination: { warehouseId: ids.warehouseB, location: "B-01" },
                },
              ],
              ...extra,
            },
            ctx,
          )
        ).transfer,
    },
    count: {
      prefix: "CC",
      model: "cycleCountSession",
      field: "countNumber",
      create: async (service, ids, ctx, idempotencyKey, extra = {}) =>
        (
          await service.createCount(
            {
              idempotencyKey,
              warehouseId: ids.warehouseA,
              balanceIds: [ids.balanceA],
              blindCount: true,
              ...extra,
            },
            ctx,
          )
        ).session,
    },
    adjustment: {
      prefix: "ADJ",
      model: "inventoryAdjustmentDocument",
      field: "adjustmentNumber",
      create: async (service, ids, ctx, idempotencyKey, extra = {}) =>
        (
          await service.createAdjustment(
            {
              idempotencyKey,
              reasonCode: "damage",
              lines: [
                { inventoryBalanceId: ids.balanceA, adjustmentQuantity: "-1" },
              ],
              ...extra,
            },
            ctx,
          )
        ).adjustment,
    },
  };

  for (const [kind, spec] of Object.entries(numbered)) {
    test(`a new ${kind} is numbered by the server: a sent number is ignored, numbers run on, the month is the workspace's`, async () => {
      const ids = await seed(),
        ctx = identity(ids.tenantId, ids.managerId);
      await prisma.tenant.update({
        where: { id: ids.tenantId },
        data: { timezone: "America/New_York" },
      });
      // 03:30 UTC on 1 December 2026 is still 30 November in New York.
      const service = createInventoryOperationsCommandService({
        prisma,
        env,
        now: () => new Date("2026-12-01T03:30:00Z"),
      });
      const typed = `${spec.prefix}-TYPED-1`;
      const first = await spec.create(service, ids, ctx, `${kind}-number-1`, {
        [spec.field]: typed,
      });
      const second = await spec.create(service, ids, ctx, `${kind}-number-2`);
      assert.deepEqual(
        [first[spec.field], second[spec.field]],
        [`${spec.prefix}-202611-0001`, `${spec.prefix}-202611-0002`],
      );
      assert.equal(
        await prisma[spec.model].count({
          where: { tenantId: ids.tenantId, [spec.field]: typed },
        }),
        0,
      );
      // A retry with the same key replays the first result and uses no number.
      const replayed = await spec.create(service, ids, ctx, `${kind}-number-2`);
      assert.equal(replayed[spec.field], second[spec.field]);
      // In Shanghai the same moment is already December: a new sequence.
      await prisma.tenant.update({
        where: { id: ids.tenantId },
        data: { timezone: "Asia/Shanghai" },
      });
      const december = await spec.create(service, ids, ctx, `${kind}-number-3`);
      assert.equal(december[spec.field], `${spec.prefix}-202612-0001`);
      // Another workspace starts its own sequence.
      const other = await seed();
      const elsewhere = await spec.create(
        createInventoryOperationsCommandService({
          prisma,
          env,
          now: () => new Date("2026-11-15T15:00:00Z"),
        }),
        other,
        identity(other.tenantId, other.managerId),
        `${kind}-number-other`,
      );
      assert.equal(elsewhere[spec.field], `${spec.prefix}-202611-0001`);
    });
  }

  test("transfers saved at the same time all succeed with consecutive numbers", async () => {
    const ids = await seed(),
      ctx = identity(ids.tenantId, ids.managerId),
      service = createInventoryOperationsCommandService({
        prisma,
        env,
        now: () => new Date("2026-11-15T15:00:00Z"),
      });
    const created = await Promise.all(
      [1, 2, 3].map((index) =>
        numbered.transfer.create(service, ids, ctx, `transfer-together-${index}`),
      ),
    );
    assert.deepEqual(
      created.map((row) => row.transferNumber).sort(),
      ["TR-202611-0001", "TR-202611-0002", "TR-202611-0003"],
    );
  });
}
