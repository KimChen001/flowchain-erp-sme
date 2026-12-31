import { resolveProvisionedActor } from "./pilot-identity.mjs";
import {
  outboundDecimalString as fixed,
  outboundDecimalUnits as units,
  SHIPMENT_HOLDING_CUSTOMER_INVOICE_STATUSES,
} from "./outbound-transaction-policy.mjs";
import { importedSalesOrderFields, isImportedSalesOrder } from "./imported-history.mjs";
import { closedLineQuantity, remainderCloseIssues, reopenIssue, salesOrderCloseKind } from "./sales-order-close.mjs";
import { currentSalesOrderLines, salesOrderRevisionIssue } from "./sales-order-revision.mjs";
import { SalesWorkbenchError } from "./sales-order-workbench-service.mjs";
import { customerInvoicePaymentStatus } from "./operational-finance-o2c-read-service.mjs";
import { OBLIGATION_STATE_SELECT, obligationPaymentState } from "./obligation-status-policy.mjs";
import { lessReleasedGoods } from "./return-quantity-ledger.mjs";
import { assertAuthorized, can } from "../auth/authorization-service.mjs";

const fail = (code, message, status = 400) => {
  throw new SalesWorkbenchError(code, message, status);
};
const iso = (value) => (value ? new Date(value).toISOString() : null);
const text = (value) => String(value ?? "").trim();
const q = (value) => fixed(units(value || 0));
const activeReservation = (row) =>
  units(row.reservedQuantity) -
  units(row.consumedQuantity) -
  units(row.releasedQuantity);
const allocatable = (row) =>
  activeReservation(row) - units(row.allocatedQuantity);
const permission = (actor, code) => can({ actor, permission: code, tenantId: actor.tenantId });
const canRead = (actor, warehouseId) =>
  actor.allWarehouses || actor.readWarehouseIds?.has(text(warehouseId));
const canOperate = (actor, warehouseId) =>
  actor.allWarehouses || actor.operateWarehouseIds?.has(text(warehouseId));

// The steps that bring an order to its customer: confirm the draft, reserve
// stock for it, put what is reserved on a shipment, and post that shipment.
// One rule for the order page, the shipment page and the order's card in the
// chat (ai-assistant-v2-ui-tools.mjs).
export function salesOrderSteps({ actor, order, balances = [], reservations = [], capabilities = {} }) {
  const confirmed = order.workflowStatus === "confirmed",
    openToReserve = order.lines.some(
      (line) =>
        units(line.orderedQuantity) -
          units(line.reservedQuantity) -
          units(line.fulfilledQuantity) >
        0n,
    );
  return {
    canConfirm:
      capabilities.lifecycle?.enabled === true &&
      permission(actor, "sales_order.submit") &&
      order.workflowStatus === "draft" &&
      order.lines.length > 0,
    canReserve:
      capabilities.reservation?.enabled === true &&
      permission(actor, "shipment.prepare") &&
      confirmed &&
      openToReserve &&
      balances.some((row) => canOperate(actor, row.warehouseId) && units(row.availableQuantity) > 0n),
    canCreateShipment:
      capabilities.shipmentDraft?.enabled === true &&
      permission(actor, "shipment.prepare") &&
      confirmed &&
      reservations.some((row) => canOperate(actor, row.warehouseId) && allocatable(row) > 0n),
  };
}
export const canPostShipment = ({ actor, order, shipment, allocations, capabilities = {} }) =>
  capabilities.shipmentPosting?.enabled === true &&
  permission(actor, "shipment.post") &&
  allocations.every((row) => canOperate(actor, row.warehouseId)) &&
  order.workflowStatus === "confirmed" &&
  shipment.postingStatus === "unposted" &&
  shipment.workflowStatus === "ready";

function orderHeader(order) {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    customerId: order.customerId,
    customerName: order.customerName,
    promisedDate: iso(order.promisedDate),
    currency: order.currency,
    workflowStatus: order.workflowStatus,
    reservationStatus: order.reservationStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    version: order.version,
    createdAt: iso(order.createdAt),
    updatedAt: iso(order.updatedAt),
    ...importedSalesOrderFields(order),
    // Why the rest was closed, for an order closed with some of it not shipped.
    remainderClose: salesOrderCloseKind(order) === "remainder" && !isImportedSalesOrder(order)
      ? { reasonCode: text(order.metadata?.closeReason), note: text(order.metadata?.closeNote), closedAt: iso(order.metadata?.closedAt) }
      : null,
  };
}
function lineModel(line, visibleReservations, partialScope) {
  const ordered = units(line.orderedQuantity);
  const scoped = visibleReservations.filter(
    (row) => row.salesOrderLineId === line.id,
  );
  const reserved = partialScope
    ? scoped.reduce((sum, row) => sum + activeReservation(row), 0n)
    : units(line.reservedQuantity);
  const fulfilled = partialScope
    ? scoped.reduce((sum, row) => sum + units(row.consumedQuantity), 0n)
    : units(line.fulfilledQuantity);
  // What was still open when the order was closed will not ship.
  const closedQuantity = closedLineQuantity(line);
  const wanted = ordered - units(closedQuantity ?? 0);
  return {
    id: line.id,
    itemId: line.itemId,
    sku: line.sku,
    itemName: line.itemName,
    orderedQuantity: fixed(ordered),
    reservedQuantity: fixed(reserved),
    fulfilledQuantity: fixed(fulfilled),
    remainingToReserve: partialScope
      ? null
      : fixed(wanted - reserved - fulfilled),
    remainingToFulfill: partialScope ? null : fixed(wanted - fulfilled),
    closedQuantity,
    quantityScope: partialScope ? "visible_warehouses_only" : "full",
    unit: line.unit,
    // A line without a price cannot be invoiced, so the page shows it.
    unitPrice:
      line.unitPrice === null || line.unitPrice === undefined
        ? null
        : fixed(units(line.unitPrice)),
    version: line.version,
  };
}
function reservationModel(row) {
  return {
    id: row.id,
    salesOrderLineId: row.salesOrderLineId,
    itemId: row.itemId,
    sku: row.sku,
    warehouseId: row.warehouseId,
    location: row.location || "",
    locationKey: row.locationKey,
    reservedQuantity: q(row.reservedQuantity),
    allocatedQuantity: q(row.allocatedQuantity),
    consumedQuantity: q(row.consumedQuantity),
    releasedQuantity: q(row.releasedQuantity),
    activeReservedQuantity: fixed(activeReservation(row)),
    allocatableQuantity: fixed(allocatable(row)),
    status: row.status,
    version: row.version,
  };
}
function shipmentModel(row) {
  return {
    id: row.id,
    shipmentNumber: row.shipmentNumber,
    salesOrderId: row.salesOrderId,
    workflowStatus: row.workflowStatus,
    postingStatus: row.postingStatus,
    version: row.version,
    postedAt: iso(row.postedAt),
    postedBy: row.postedBy
      ? { id: row.postedBy.id, name: row.postedBy.name }
      : null,
    reversedAt: iso(row.reversedAt),
    reversedBy: row.reversedBy
      ? { id: row.reversedBy.id, name: row.reversedBy.name }
      : null,
    reversalReason: row.reversalReason,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

// The shipment list's status filters, each a stored status: an unposted
// draft (still to post), posted, reversed or cancelled.
const SHIPMENT_LIST_STATUSES = Object.freeze({
  to_post: { workflowStatus: { in: ["draft", "ready"] }, postingStatus: "unposted" },
  posted: { postingStatus: "posted" },
  reversed: { postingStatus: "reversed" },
  cancelled: { workflowStatus: "cancelled" },
});

function smartLinks({ order, reservations, shipments, movements, balances }) {
  const oneShipment = shipments.length === 1 ? shipments[0] : null;
  const oneBalance = balances.length === 1 ? balances[0] : null;
  const movementSources = [
    ...new Set(movements.map((row) => row.sourceDocumentId).filter(Boolean)),
  ];
  const postingBatches = [
    ...new Set(movements.map((row) => row.postingBatchId).filter(Boolean)),
  ];
  return [
    {
      id: `order-${order.id}-reservations`,
      label: "预留记录",
      count: reservations.length,
      targetRouteId: "sales:order-detail",
      targetType: "reservation",
      targetId: order.id,
      filter: { section: "reservations" },
      enabled: reservations.length > 0,
      unavailableReason: reservations.length ? null : "暂无预留记录",
    },
    {
      id: `order-${order.id}-shipments`,
      label: "发货单",
      count: shipments.length,
      targetRouteId: oneShipment
        ? "sales:shipment-detail"
        : "sales:order-detail",
      targetType: "shipment",
      targetId: oneShipment?.id || order.id,
      filter: oneShipment ? {} : { section: "shipments" },
      enabled: shipments.length > 0,
      unavailableReason: shipments.length ? null : "暂无发货单",
    },
    {
      id: `order-${order.id}-balances`,
      label: "库存余额",
      count: balances.length,
      targetRouteId: "inventory:stock",
      targetType: "inventory_balance",
      targetId: oneBalance?.id || null,
      filter: oneBalance
        ? {
            sku: oneBalance.sku,
            warehouseId: oneBalance.warehouseId,
            locationKey: oneBalance.locationKey,
          }
        : {},
      enabled: Boolean(oneBalance),
      unavailableReason: oneBalance
        ? null
        : balances.length
          ? "存在多个库存目标，请在库存页面手动筛选"
          : "当前授权仓库没有余额记录",
    },
    {
      id: `order-${order.id}-movements`,
      label: "库存流水",
      count: movements.length,
      targetRouteId: "inventory:movements",
      targetType: "inventory_movement",
      targetId: order.id,
      filter: {
        relatedSalesOrderId: order.id,
        ...(movementSources.length === 1
          ? { sourceDocumentId: movementSources[0] }
          : {}),
        ...(postingBatches.length === 1
          ? { postingBatchId: postingBatches[0] }
          : {}),
      },
      enabled: movements.length > 0,
      unavailableReason: movements.length ? null : "暂无库存流水",
    },
    {
      id: `order-${order.id}-audit`,
      label: "审计记录",
      count: null,
      targetRouteId: "settings:audit",
      targetType: "audit",
      targetId: order.id,
      // entityLabel names the order on the audit page by its number.
      filter: { entityType: "SalesOrder", entityId: order.id, entityLabel: order.orderNumber },
      enabled: true,
      unavailableReason: null,
    },
  ];
}

function reconciliation(order, balances, movements, partialScope = false) {
  const checks = [];
  for (const row of balances) {
    const calculated = units(row.onHandQuantity) - units(row.reservedQuantity),
      recorded = units(row.availableQuantity);
    checks.push({
      status: calculated === recorded ? "matched" : "mismatch",
      rule: "available = onHand - reserved",
      affectedEntity: { type: "InventoryBalance", id: row.id },
      calculated: fixed(calculated),
      recorded: fixed(recorded),
      difference: fixed(recorded - calculated),
      evidenceLinks: [{ type: "inventory_balance", id: row.id }],
    });
  }
  for (const line of partialScope ? [] : order.lines) {
    const ordered = units(line.orderedQuantity),
      reserved = units(line.reservedQuantity),
      fulfilled = units(line.fulfilledQuantity),
      valid =
        reserved >= 0n && fulfilled >= 0n && reserved + fulfilled <= ordered;
    checks.push({
      status: valid ? "matched" : "mismatch",
      rule: "reserved + fulfilled <= ordered",
      affectedEntity: { type: "SalesOrderLine", id: line.id },
      calculated: fixed(reserved + fulfilled),
      recorded: fixed(ordered),
      difference: fixed(ordered - reserved - fulfilled),
      evidenceLinks: [{ type: "sales_order", id: order.id }],
    });
  }
  for (const row of order.reservations) {
    const valid =
      units(row.consumedQuantity) + units(row.releasedQuantity) <=
        units(row.reservedQuantity) &&
      units(row.allocatedQuantity) <= activeReservation(row);
    checks.push({
      status: valid ? "matched" : "mismatch",
      rule: "reservation quantities reconcile",
      affectedEntity: { type: "InventoryReservation", id: row.id },
      calculated: fixed(
        units(row.consumedQuantity) +
          units(row.releasedQuantity) +
          units(row.allocatedQuantity),
      ),
      recorded: q(row.reservedQuantity),
      difference: fixed(activeReservation(row) - units(row.allocatedQuantity)),
      evidenceLinks: [{ type: "reservation", id: row.id }],
    });
  }
  for (const shipment of order.shipments)
    for (const line of shipment.lines || []) {
      const allocationIds = new Set(line.allocations.map((row) => row.id)),
        effective = movements
          .filter((row) => allocationIds.has(row.sourceDocumentLineId))
          .reduce(
            (sum, row) =>
              sum +
              (row.movementType === "shipment_posting"
                ? units(row.quantityOut)
                : row.movementType === "shipment_reversal"
                  ? -units(row.quantityIn)
                  : 0n),
            0n,
          );
      const recorded =
        shipment.postingStatus === "reversed" ? 0n : units(line.postedQuantity);
      checks.push({
        status: effective === recorded ? "matched" : "mismatch",
        rule: "posted quantity = posting movements - reversals",
        affectedEntity: { type: "ShipmentLine", id: line.id },
        calculated: fixed(effective),
        recorded: fixed(recorded),
        difference: fixed(recorded - effective),
        evidenceLinks: [{ type: "shipment", id: shipment.id }],
      });
    }
  return {
    status: checks.some((row) => row.status === "mismatch")
      ? "mismatch"
      : checks.length
        ? "matched"
        : "unavailable",
    checks,
  };
}

// Audit rows keep the summary the command wrote, in English ("Shipment
// SH-202611-0001 posted."). The timeline titles them by action when it is
// read, like its reservation and movement titles, and the page translates
// the title (src/modules/sales/outboundCopy.ts). The summary names the
// shipment or order and any reason given; the stored row is unchanged.
export const OUTBOUND_AUDIT_TITLES = Object.freeze({
  sales_inventory_reserved: "已为订单预留库存",
  sales_reservation_released: "已释放库存预留",
  shipment_draft_created: "发货单已创建",
  shipment_draft_cancelled: "发货单已取消",
  sales_shipment_posted: "发货单已过账",
  sales_shipment_reversed: "发货单已冲销",
  create_sales_order_draft: "销售订单草稿已创建",
  revise_sales_order_draft: "销售订单草稿已修改",
  confirm_sales_order: "销售订单已确认",
  hold_sales_order: "销售订单已暂停",
  resume_sales_order: "销售订单已恢复",
  sales_order_cancelled: "销售订单已取消",
  sales_order_remainder_closed: "销售订单剩余数量已关闭",
  sales_order_reopened: "销售订单已重新打开",
  sales_order_changed: "销售订单已修改",
  sales_order_imported: "已作为历史订单导入",
});

export function outboundAuditTimelineText(row, { orderNumber = "", shipmentNumbers = new Map() } = {}) {
  const title = OUTBOUND_AUDIT_TITLES[row.action];
  if (!title) return { title: row.summary, summary: row.summary };
  const number = row.entityType === "ShipmentDocument" ? shipmentNumbers.get(row.entityId) || "" : orderNumber;
  // "…cancelled: <reason>" / "…reversed: <reason>" / "…released: <reason>".
  const reason = /^[^:]*:\s+(.+)$/.exec(String(row.summary || ""))?.[1]?.trim() || "";
  return { title, summary: [number, reason].filter(Boolean).join(" · ") };
}

// The outbound commands that post and reverse a shipment
// (OUTBOUND_COMMAND_TYPES in outbound-posting-command-service.mjs).
const SHIPMENT_POSTING_COMMAND = "post_sales_shipment",
  SHIPMENT_REVERSAL_COMMAND = "reverse_sales_shipment";
const commandKey = (commandType, idempotencyKey) => `${text(commandType)}\u0000${text(idempotencyKey)}`;
const timeOf = (value) => {
  const time = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(time) ? time : null;
};

// Every event on the order timeline is placed and shown at its business time,
// on one clock. A history import replays an order's commands at the business
// time it imports, while the records themselves are written when the import
// runs: a posted shipment and its stock movements carry the business time, but
// the reservation events and audit records carry the import run. Ordered by
// those creation times, the goods left a day before the shipment existed. So:
// a stock movement is at its occurredAt; an event of a shipment posting or
// reversal at the shipment's postedAt or reversedAt (the time on its
// movements); an event of any other command at the time the command
// completed, which the command takes from the same clock; anything else at the
// time it was recorded. Events at the same time keep the order they were
// recorded in, so a command's reservation events, movements and audit record
// read in the order they were written.
function timelineClock(shipments, executions) {
  const shipmentsById = new Map(shipments.map((row) => [row.id, row])),
    byId = new Map(),
    byKey = new Map();
  for (const execution of executions) {
    if (!execution?.id) continue;
    byId.set(execution.id, execution);
    if (execution.idempotencyKey) byKey.set(commandKey(execution.commandType, execution.idempotencyKey), execution);
  }
  const shipmentTime = (commandType, shipmentId) => {
    const shipment = shipmentsById.get(text(shipmentId));
    if (commandType === SHIPMENT_POSTING_COMMAND) return timeOf(shipment?.postedAt);
    if (commandType === SHIPMENT_REVERSAL_COMMAND) return timeOf(shipment?.reversedAt);
    return null;
  };
  const commandTime = (execution, commandType, shipmentId) =>
    shipmentTime(commandType, shipmentId) ?? timeOf(execution?.completedAt);
  // The command an audit record wrote, by its execution id or by its command
  // type and idempotency key.
  const auditExecution = (row) =>
    byId.get(text(row.metadata?.commandExecutionId)) ||
    byKey.get(commandKey(row.metadata?.commandType || row.action, row.metadata?.idempotencyKey));
  return {
    auditExecution,
    audit: (row) => {
      const execution = auditExecution(row),
        commandType = text(row.metadata?.commandType || execution?.commandType || row.action),
        shipmentId = row.entityType === "ShipmentDocument" ? row.entityId : execution?.entityId;
      return commandTime(execution, commandType, shipmentId) ?? timeOf(row.createdAt);
    },
    reservationEvent: (row) => {
      const execution = row.commandExecution;
      return commandTime(execution, text(execution?.commandType || row.commandType), execution?.entityId) ?? timeOf(row.createdAt);
    },
    movement: (row) => timeOf(row.occurredAt) ?? timeOf(row.createdAt),
  };
}

// The command executions behind audit records that the reservation events do
// not already name (an order's draft, confirm, hold and resume commands, say).
async function auditExecutions(prisma, tenantId, audits, known) {
  const clock = timelineClock([], known);
  const missing = audits.filter((row) => !clock.auditExecution(row));
  const ids = [...new Set(missing.map((row) => text(row.metadata?.commandExecutionId)).filter(Boolean))],
    keys = [...new Set(missing.map((row) => text(row.metadata?.idempotencyKey)).filter(Boolean))];
  if (!ids.length && !keys.length) return [];
  return prisma.businessCommandExecution.findMany({
    where: {
      tenantId,
      OR: [
        ...(ids.length ? [{ id: { in: ids } }] : []),
        ...(keys.length ? [{ idempotencyKey: { in: keys } }] : []),
      ],
    },
    select: { id: true, commandType: true, idempotencyKey: true, entityType: true, entityId: true, completedAt: true },
  });
}

async function evidence(
  prisma,
  actor,
  order,
  visibleShipments,
  visibleReservations,
) {
  const shipmentNumbers = new Map(visibleShipments.map((row) => [row.id, row.shipmentNumber]));
  const shipmentIds = visibleShipments.map((row) => row.id),
    reservationIds = visibleReservations.map((row) => row.id);
  const [audits, events, movements] = await Promise.all([
    prisma.auditLog.findMany({
      where: {
        tenantId: actor.tenantId,
        OR: [
          { entityType: "SalesOrder", entityId: order.id },
          ...(shipmentIds.length
            ? [
                {
                  entityType: "ShipmentDocument",
                  entityId: { in: shipmentIds },
                },
              ]
            : []),
        ],
      },
      include: { actor: true },
      orderBy: { createdAt: "asc" },
    }),
    reservationIds.length
      ? prisma.inventoryReservationEvent.findMany({
          where: {
            tenantId: actor.tenantId,
            reservationId: { in: reservationIds },
          },
          include: { actor: true, commandExecution: true },
          orderBy: { createdAt: "asc" },
        })
      : [],
    prisma.inventoryMovement.findMany({
      where: { tenantId: actor.tenantId, relatedSalesOrderId: order.id },
      orderBy: { occurredAt: "asc" },
    }),
  ]);
  const lifecycleActions = new Set([
    "create_sales_order_draft",
    "revise_sales_order_draft",
    "confirm_sales_order",
    "hold_sales_order",
    "resume_sales_order",
    // An order ended or opened again, whether or not stock was reserved for it.
    "sales_order_cancelled",
    "sales_order_remainder_closed",
    "sales_order_reopened",
    "sales_order_changed",
    "sales_order_imported",
  ]);
  const visibleReservationIds = new Set(reservationIds);
  const visibleAudits = audits.filter((row) => {
    if (row.entityType === "ShipmentDocument")
      return shipmentIds.includes(row.entityId);
    if (row.entityType !== "SalesOrder" || row.entityId !== order.id)
      return false;
    if (lifecycleActions.has(row.action)) return true;
    const affectedReservationIds = Array.isArray(row.metadata?.reservationIds)
      ? row.metadata.reservationIds.map(text).filter(Boolean)
      : [];
    return (
      affectedReservationIds.length > 0 &&
      affectedReservationIds.every((id) => visibleReservationIds.has(id))
    );
  });
  const knownExecutions = events.map((row) => row.commandExecution).filter(Boolean);
  const clock = timelineClock(visibleShipments, [
    ...knownExecutions,
    ...(await auditExecutions(prisma, actor.tenantId, visibleAudits, knownExecutions)),
  ]);
  // A row at its business time (`at`, shown as occurredAt) and the time it
  // was recorded (recordedAt), both kept in milliseconds for the sort below.
  const stamped = (at, recordedAt, fields) => {
    const recorded = timeOf(recordedAt) ?? at;
    return { at, recorded, row: { ...fields, occurredAt: iso(at), recordedAt: iso(recorded) } };
  };
  const rows = [
    ...visibleAudits.map((row) => stamped(clock.audit(row), row.createdAt, {
      eventType: row.action,
      ...outboundAuditTimelineText(row, { orderNumber: order.orderNumber, shipmentNumbers }),
      // What a change to the order changed, for the page to say in words.
      ...(row.action === "sales_order_changed" && row.metadata?.changes ? { changes: row.metadata.changes } : {}),
      actor: row.actor ? { id: row.actor.id, name: row.actor.name } : null,
      entityType: row.entityType,
      entityId: row.entityId,
      commandType: row.metadata?.commandType || row.action,
      commandExecutionId: row.metadata?.commandExecutionId || null,
      idempotencyKey: row.metadata?.idempotencyKey || null,
      evidenceLinks: [{ type: row.entityType, id: row.entityId }],
      limitations: [],
    })),
    ...events.map((row) => stamped(clock.reservationEvent(row), row.createdAt, {
      eventType: `reservation_${row.eventType}`,
      title: `库存预留${{ reserved: "已创建", released: "已释放", allocated: "已分配", deallocated: "已取消分配", consumed: "已消耗", restored: "已恢复" }[row.eventType] || "已更新"}`,
      summary: `${q(row.quantity)} · ${row.reservationId}`,
      actor: row.actor ? { id: row.actor.id, name: row.actor.name } : null,
      entityType: "InventoryReservation",
      entityId: row.reservationId,
      commandType: row.commandType,
      commandExecutionId: row.commandExecutionId,
      idempotencyKey: row.commandExecution?.idempotencyKey || null,
      evidenceLinks: [{ type: "reservation", id: row.reservationId }],
      limitations: [],
    })),
    ...movements
      .filter((row) => canRead(actor, row.warehouseId))
      .map((row) => stamped(clock.movement(row), row.createdAt, {
        eventType: row.movementType,
        title:
          row.movementType === "shipment_reversal"
            ? "发货冲销流水已创建"
            : "发货出库流水已创建",
        summary: `${row.sku} · ${row.warehouseId || "未指定仓库"} · ${q(row.quantityOut || row.quantityIn)}`,
        actor: row.actorId ? { id: row.actorId, name: row.actorId } : null,
        entityType: "InventoryMovement",
        entityId: row.id,
        commandType: row.movementType,
        commandExecutionId: null,
        idempotencyKey: null,
        evidenceLinks: [{ type: "inventory_movement", id: row.id }],
        limitations: [],
      })),
  ]
    // By business time, then by when each was recorded; a row with neither
    // time last. The sort is stable, so ties keep the order above.
    .sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || (a.recorded ?? Infinity) - (b.recorded ?? Infinity))
    .map((entry) => entry.row);
  const visibleMovements = movements.filter((row) =>
    canRead(actor, row.warehouseId),
  );
  return {
    timeline: rows,
    hiddenMovementFacts:
      visibleMovements.length !== movements.length ||
      visibleAudits.length !== audits.length,
    movements: visibleMovements.map((row) => ({
      id: row.id,
      movementType: row.movementType,
      sku: row.sku,
      itemName: row.itemName,
      warehouseId: row.warehouseId,
      location: row.location || "",
      quantityIn: q(row.quantityIn),
      quantityOut: q(row.quantityOut),
      postingBatchId: row.postingBatchId,
      sourceDocumentId: row.sourceDocumentId,
      sourceDocumentLineId: row.sourceDocumentLineId,
      reversalOfMovementId: row.reversalOfMovementId,
      reversedByMovementId: row.reversedByMovementId,
      occurredAt: iso(row.occurredAt),
    })),
  };
}

// How far an order's shipped goods are invoiced, for display on the order and
// shipment pages. Read only: what may be invoiced stays with operational
// finance. A line counts as invoiced once an invoice holding its shipment
// bills it (SHIPMENT_HOLDING_CUSTOMER_INVOICE_STATUSES: submitted, approved,
// issued, disputed), the statuses that rule counts too; a draft does not, nor
// does an invoice that a credit note cancelled.
// Only a reader who may read customer invoices gets it, and only for the
// shipments that reader can see; anyone else gets null.
async function orderInvoicing(prisma, actor, order, visibleShipments) {
  if (!permission(actor, "finance.customer_invoice.read")) return null;
  const shipmentIds = new Set(visibleShipments.map((row) => row.id));
  const rows = shipmentIds.size
    ? await lessReleasedGoods({ prisma, tenantId: actor.tenantId, sourceDocumentType: "ShipmentDocument", lines: await prisma.customerInvoiceLine.findMany({
        where: {
          customerInvoice: {
            tenantId: actor.tenantId,
            salesOrderId: order.id,
            shipmentId: { in: [...shipmentIds] },
          },
        },
        select: {
          id: true,
          salesOrderLineId: true,
          shipmentLineId: true,
          quantity: true,
          customerInvoice: {
            select: { id: true, invoiceNumber: true, status: true, shipmentId: true, receivableObligation: { select: { ...OBLIGATION_STATE_SELECT, outstandingAmount: true, dueDate: true } } },
          },
        },
      }) })
    : [];
  const holding = new Set(SHIPMENT_HOLDING_CUSTOMER_INVOICE_STATUSES);
  const amountsVisible = permission(actor, "finance.amounts.read");
  const byOrderLine = new Map(),
    byShipmentLine = new Map(),
    invoices = new Map();
  for (const row of rows) {
    const invoice = row.customerInvoice;
    if (!invoice) continue;
    if (!invoices.has(invoice.id))
      invoices.set(invoice.id, {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        status: invoice.status,
        // Once issued, where its payment stands (to_be_paid,
        // partially_settled, settled), as the invoice pages show it.
        paymentStatus: customerInvoicePaymentStatus(invoice.status, obligationPaymentState(invoice.receivableObligation)),
        // What is still owed on it and by when; the amount only for a role
        // that may see finance amounts.
        outstandingAmount: amountsVisible && invoice.receivableObligation?.outstandingAmount != null ? String(invoice.receivableObligation.outstandingAmount) : null,
        dueDate: invoice.receivableObligation?.dueDate ? new Date(invoice.receivableObligation.dueDate).toISOString().slice(0, 10) : null,
        shipmentId: invoice.shipmentId,
      });
    if (!holding.has(invoice.status)) continue;
    byOrderLine.set(row.salesOrderLineId, (byOrderLine.get(row.salesOrderLineId) || 0n) + units(row.quantity));
    byShipmentLine.set(row.shipmentLineId, (byShipmentLine.get(row.shipmentLineId) || 0n) + units(row.quantity));
  }
  return {
    invoicedByOrderLine: (lineId) => fixed(byOrderLine.get(lineId) || 0n),
    invoicedByShipmentLine: (lineId) => fixed(byShipmentLine.get(lineId) || 0n),
    invoices: [...invoices.values()].sort((a, b) => text(a.invoiceNumber).localeCompare(text(b.invoiceNumber))),
  };
}

export function createOutboundWorkbenchReadService({
  prisma,
  capabilities = {},
} = {}) {
  if (!prisma) throw new Error("prisma is required");
  async function loadOrder(id, context) {
    const actor = await resolveProvisionedActor(
      prisma,
      context?.identity || context,
    );
    assertAuthorized({ actor, permission: "sales_order.read", tenantId: actor.tenantId });
    const order = await prisma.salesOrder.findFirst({
      where: { id: text(id), tenantId: actor.tenantId },
      include: {
        lines: { orderBy: { id: "asc" } },
        reservations: { orderBy: { reservedAt: "asc" } },
        shipments: {
          include: {
            postedBy: true,
            reversedBy: true,
            lines: { include: { allocations: true }, orderBy: { id: "asc" } },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (!order)
      fail("SALES_ORDER_NOT_FOUND", "Sales order was not found.", 404);
    // A line removed from the order is in its history, not on the order.
    return { actor, order: { ...order, lines: currentSalesOrderLines(order.lines) } };
  }
  async function orderWorkbench(id, context) {
    const { actor, order } = await loadOrder(id, context),
      itemIds = order.lines.map((line) => line.itemId);
    const allBalances = await prisma.inventoryBalance.findMany({
      where: { tenantId: actor.tenantId, itemId: { in: itemIds } },
      orderBy: [{ sku: "asc" }, { warehouseId: "asc" }, { locationKey: "asc" }],
    });
    const balances = allBalances.filter((row) =>
      canRead(actor, row.warehouseId),
    );
    const reservations = order.reservations.filter((row) =>
      canRead(actor, row.warehouseId),
    );
    const visibleShipments = order.shipments.filter((shipment) =>
      shipment.lines
        .flatMap((line) => line.allocations)
        .every((allocation) => canRead(actor, allocation.warehouseId)),
    );
    const [ev, invoicing] = await Promise.all([
      evidence(prisma, actor, order, visibleShipments, reservations),
      // What an imported order was invoiced for is in the system used before.
      isImportedSalesOrder(order) ? null : orderInvoicing(prisma, actor, order, visibleShipments),
    ]);
    const hiddenWarehouseFacts =
      balances.length !== allBalances.length ||
      reservations.length !== order.reservations.length ||
      visibleShipments.length !== order.shipments.length ||
      ev.hiddenMovementFacts;
    const scopeCoverage = {
      status: hiddenWarehouseFacts ? "partial" : "full",
      visibleWarehouseCount: new Set(
        [
          ...balances.map((row) => row.warehouseId),
          ...reservations.map((row) => row.warehouseId),
        ].filter(Boolean),
      ).size,
      hiddenWarehouseFacts,
      limitationCodes: hiddenWarehouseFacts ? ["PARTIAL_WAREHOUSE_SCOPE"] : [],
    };
    const mutable = ["sales_order.revise", "sales_order.submit", "shipment.prepare"].some((code) => permission(actor, code)),
      lifecycleEnabled = capabilities.lifecycle?.enabled === true,
      reservationEnabled = capabilities.reservation?.enabled === true,
      confirmed = order.workflowStatus === "confirmed",
      // A fully shipped order has nothing left to hold, reserve or ship.
      shippedInFull = order.fulfillmentStatus === "fully_fulfilled",
      steps = salesOrderSteps({ actor, order, balances, reservations, capabilities }),
      operateWarehouses = balances.filter((row) =>
        canOperate(actor, row.warehouseId),
      );
    const availableActions = {
      canEditDraft:
        lifecycleEnabled &&
        permission(actor, "sales_order.revise") &&
        order.workflowStatus === "draft",
      canConfirm: steps.canConfirm,
      canHold: lifecycleEnabled && permission(actor, "sales_order.revise") && confirmed && !shippedInFull,
      canResume:
        lifecycleEnabled && permission(actor, "sales_order.revise") && order.workflowStatus === "on_hold",
      // Cancelling releases the order's reservations and cancels its unposted
      // shipments; an order with goods shipped is not cancelled.
      canCancel:
        lifecycleEnabled &&
        permission(actor, "sales_order.cancel") &&
        ["draft", "confirmed", "on_hold"].includes(order.workflowStatus) &&
        !order.shipments.some((shipment) => shipment.postingStatus === "posted"),
      // Quantities, prices, lines and the promised date (sales-order-revision.mjs).
      canChange: lifecycleEnabled && permission(actor, "sales_order.revise") && salesOrderRevisionIssue(order) === null,
      // An order that shipped in part can be closed for the rest, and opened
      // again (sales-order-close.mjs).
      canCloseRemainder: lifecycleEnabled && permission(actor, "sales_order.cancel") && remainderCloseIssues(order).length === 0,
      canReopen: lifecycleEnabled && permission(actor, "sales_order.cancel") && reopenIssue(order) === null,
      // A new order with the same customer and lines, for those who may enter one.
      canCopy: lifecycleEnabled && permission(actor, "sales_order.create"),
      canReserve: steps.canReserve,
      canRelease:
        reservationEnabled &&
        permission(actor, "shipment.prepare") &&
        confirmed &&
        reservations.some(
          (row) => canOperate(actor, row.warehouseId) && allocatable(row) > 0n,
        ),
      canCreateShipment: steps.canCreateShipment,
      blockingReasonCodes: [],
      primaryAction: null,
    };
    if (
      !lifecycleEnabled ||
      !reservationEnabled ||
      capabilities.shipmentDraft?.enabled !== true
    )
      availableActions.blockingReasonCodes.push(
        "OUTBOUND_CAPABILITY_NOT_AVAILABLE",
      );
    if (!mutable)
      availableActions.blockingReasonCodes.push("PERMISSION_DENIED");
    if (confirmed && !operateWarehouses.length)
      availableActions.blockingReasonCodes.push("WAREHOUSE_SCOPE_DENIED");
    availableActions.primaryAction = availableActions.canConfirm
      ? "confirm"
      : availableActions.canResume
        ? "resume"
        : availableActions.canReserve
          ? "reserve"
          : null;
    const availability = order.lines.map((line) => ({
      salesOrderLineId: line.id,
      itemId: line.itemId,
      sku: line.sku,
      itemName: line.itemName,
      totalOnHand: fixed(
        balances
          .filter((row) => row.itemId === line.itemId)
          .reduce((sum, row) => sum + units(row.onHandQuantity), 0n),
      ),
      totalReserved: fixed(
        balances
          .filter((row) => row.itemId === line.itemId)
          .reduce((sum, row) => sum + units(row.reservedQuantity), 0n),
      ),
      totalAvailable: fixed(
        balances
          .filter((row) => row.itemId === line.itemId)
          .reduce((sum, row) => sum + units(row.availableQuantity), 0n),
      ),
      balances: balances
        .filter((row) => row.itemId === line.itemId)
        .map((row) => ({
          id: row.id,
          warehouseId: row.warehouseId,
          location: row.location || "",
          locationKey: row.locationKey,
          onHandQuantity: q(row.onHandQuantity),
          reservedQuantity: q(row.reservedQuantity),
          availableQuantity: q(row.availableQuantity),
          actorScope: canOperate(actor, row.warehouseId) ? "operate" : "read",
          selectable: canOperate(actor, row.warehouseId),
        })),
    }));
    const links = smartLinks({
      order,
      reservations,
      shipments: visibleShipments,
      movements: ev.movements,
      balances,
    });
    const projectedOrder = {
      ...order,
      reservations,
      shipments: visibleShipments,
    };
    const visibleReconciliation = reconciliation(
      projectedOrder,
      balances,
      ev.movements,
      hiddenWarehouseFacts,
    );
    const recon = hiddenWarehouseFacts
      ? {
          status: "unavailable",
          reasonCode: "PARTIAL_WAREHOUSE_SCOPE",
          checks: visibleReconciliation.checks,
          visibleChecks: visibleReconciliation.checks,
        }
      : visibleReconciliation;
    return {
      dataSource: "Authoritative PostgreSQL",
      order: orderHeader(order),
      // invoicedQuantity is null for a reader who may not read customer invoices.
      lines: order.lines.map((line) => ({
        // Imported history names no warehouse, so nothing on it is hidden.
        ...lineModel(line, reservations, hiddenWarehouseFacts && !isImportedSalesOrder(order)),
        invoicedQuantity: invoicing ? invoicing.invoicedByOrderLine(line.id) : null,
      })),
      // The order's customer invoices (null without customer invoice access).
      invoices: invoicing ? invoicing.invoices : null,
      availability,
      reservations: reservations.map(reservationModel),
      shipments: visibleShipments.map(shipmentModel),
      movements: ev.movements,
      scopeCoverage,
      availableActions,
      smartLinks: links,
      evidence: ev.timeline,
      reconciliation: recon,
      aiExplain: {
        conclusion: hiddenWarehouseFacts
          ? "当前仅能解释已授权仓库范围，完整履约事实已隐藏。"
          : recon.status === "matched"
            ? "当前订单的库存、预留与履约事实一致。"
            : "当前订单存在需要人工复核的对账差异。",
        keyEvidence: ev.timeline
          .slice(-5)
          .map((row) => ({
            label: row.title,
            entityType: row.entityType,
            entityId: row.entityId,
          })),
        businessImpact: availableActions.canReserve
          ? "可继续预留或创建发货草稿。"
          : "当前状态、能力或权限阻止下一步交易。",
        suggestedAction: availableActions.primaryAction || "查看证据与对账结果",
        links: links.filter((row) => row.enabled).slice(0, 4),
        limitations: [
          ...(hiddenWarehouseFacts ? ["部分仓库事实因权限被隐藏。"] : []),
          "说明为确定性只读解释，不执行 Reserve、Post 或 Reverse。",
        ],
        uncertainty: hiddenWarehouseFacts
          ? "中"
          : ev.timeline.length
            ? "低"
            : "中",
      },
      capabilities,
    };
  }
  // The workspace's shipments, newest first, a page at a time (design audit
  // L4-28): with the sales delivery page frozen there was no list of them at
  // all. Reading needs shipment.read; a reader limited to some warehouses
  // sees the shipments every allocation of which is in them, as the shipment
  // page does. The counts above the list are the workspace's, not the page's.
  async function listShipments(query = {}, context) {
    const actor = await resolveProvisionedActor(
      prisma,
      context?.identity || context,
    );
    assertAuthorized({ actor, permission: "shipment.read", tenantId: actor.tenantId });
    const scope = { tenantId: actor.tenantId };
    if (!actor.allWarehouses)
      scope.lines = {
        every: {
          allocations: {
            every: { warehouseId: { in: [...(actor.readWarehouseIds || [])] } },
          },
        },
      };
    const where = { ...scope };
    const status = text(query.status);
    if (SHIPMENT_LIST_STATUSES[status]) Object.assign(where, SHIPMENT_LIST_STATUSES[status]);
    const salesOrderId = text(query.salesOrderId);
    if (salesOrderId) where.salesOrderId = salesOrderId;
    const search = text(query.search);
    if (search)
      where.OR = [
        { shipmentNumber: { contains: search, mode: "insensitive" } },
        { salesOrder: { orderNumber: { contains: search, mode: "insensitive" } } },
        { salesOrder: { customerName: { contains: search, mode: "insensitive" } } },
        { lines: { some: { sku: { contains: search, mode: "insensitive" } } } },
      ];
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize, 10) || 50));
    const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
    const [total, rows, ...counts] = await Promise.all([
      prisma.shipmentDocument.count({ where }),
      prisma.shipmentDocument.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          shipmentNumber: true,
          salesOrderId: true,
          workflowStatus: true,
          postingStatus: true,
          createdAt: true,
          postedAt: true,
          reversedAt: true,
          salesOrder: { select: { orderNumber: true, customerName: true } },
          lines: {
            select: {
              sku: true,
              requestedQuantity: true,
              unit: true,
              allocations: { select: { warehouseId: true } },
            },
            orderBy: { id: "asc" },
          },
        },
      }),
      prisma.shipmentDocument.count({ where: scope }),
      ...Object.values(SHIPMENT_LIST_STATUSES).map((filter) =>
        prisma.shipmentDocument.count({ where: { ...scope, ...filter } }),
      ),
    ]);
    return {
      dataSource: "Authoritative PostgreSQL",
      total,
      page,
      pageSize,
      counts: Object.fromEntries(
        ["all", ...Object.keys(SHIPMENT_LIST_STATUSES)].map((key, index) => [key, counts[index]]),
      ),
      shipments: rows.map((row) => {
        const lineUnits = [...new Set(row.lines.map((line) => text(line.unit)).filter(Boolean))];
        return {
          id: row.id,
          shipmentNumber: row.shipmentNumber,
          salesOrderId: row.salesOrderId,
          salesOrderNumber: row.salesOrder?.orderNumber || null,
          customerName: row.salesOrder?.customerName || null,
          workflowStatus: row.workflowStatus,
          postingStatus: row.postingStatus,
          createdAt: iso(row.createdAt),
          postedAt: iso(row.postedAt),
          reversedAt: iso(row.reversedAt),
          lineCount: row.lines.length,
          skus: row.lines.map((line) => line.sku),
          // The quantity the shipment holds, when its lines share one unit;
          // quantities in different units are not added up.
          quantity:
            lineUnits.length === 1
              ? fixed(row.lines.reduce((sum, line) => sum + units(line.requestedQuantity), 0n))
              : null,
          unit: lineUnits.length === 1 ? lineUnits[0] : null,
          warehouseIds: [
            ...new Set(row.lines.flatMap((line) => line.allocations.map((allocation) => allocation.warehouseId))),
          ].sort(),
        };
      }),
    };
  }
  async function shipmentWorkbench(id, context) {
    const actor = await resolveProvisionedActor(
      prisma,
      context?.identity || context,
    );
    assertAuthorized({ actor, permission: "shipment.read", tenantId: actor.tenantId });
    const shipment = await prisma.shipmentDocument.findFirst({
      where: { id: text(id), tenantId: actor.tenantId },
      include: {
        postedBy: true,
        reversedBy: true,
        salesOrder: true,
        lines: {
          include: {
            salesOrderLine: true,
            allocations: {
              include: { reservation: true },
              orderBy: { id: "asc" },
            },
          },
          orderBy: { id: "asc" },
        },
      },
    });
    if (!shipment) fail("SHIPMENT_NOT_FOUND", "Shipment was not found.", 404);
    const allocations = shipment.lines.flatMap((line) => line.allocations);
    if (allocations.some((row) => !canRead(actor, row.warehouseId)))
      fail("WAREHOUSE_SCOPE_DENIED", "Shipment was not found.", 404);
    const orderData = await orderWorkbench(shipment.salesOrderId, context),
      mutable = ["shipment.prepare", "shipment.post", "shipment.reverse"].some((code) => permission(actor, code)),
      operate = allocations.every((row) => canOperate(actor, row.warehouseId));
    const availableActions = {
      canCancel:
        capabilities.shipmentDraft?.enabled === true &&
        permission(actor, "shipment.prepare") &&
        operate &&
        shipment.postingStatus === "unposted" &&
        ["draft", "ready"].includes(shipment.workflowStatus),
      canPost: canPostShipment({ actor, order: shipment.salesOrder, shipment, allocations, capabilities }),
      canReverse:
        capabilities.shipmentReversal?.enabled === true &&
        permission(actor, "shipment.reverse") &&
        operate &&
        shipment.postingStatus === "posted" &&
        // Reopen an order closed for the rest before taking its shipment back.
        salesOrderCloseKind(shipment.salesOrder) !== "remainder",
      blockingReasonCodes: [],
      primaryAction: null,
    };
    if (
      !capabilities.shipmentDraft?.enabled ||
      !capabilities.shipmentPosting?.enabled ||
      !capabilities.shipmentReversal?.enabled
    )
      availableActions.blockingReasonCodes.push(
        "OUTBOUND_CAPABILITY_NOT_AVAILABLE",
      );
    if (
      shipment.salesOrder.workflowStatus === "on_hold" &&
      shipment.postingStatus === "unposted"
    )
      availableActions.blockingReasonCodes.push("SALES_ORDER_ON_HOLD");
    if (shipment.postingStatus === "posted" && salesOrderCloseKind(shipment.salesOrder) === "remainder")
      availableActions.blockingReasonCodes.push("SALES_ORDER_REMAINDER_CLOSED");
    if (!mutable)
      availableActions.blockingReasonCodes.push("PERMISSION_DENIED");
    if (!operate)
      availableActions.blockingReasonCodes.push("WAREHOUSE_SCOPE_DENIED");
    availableActions.primaryAction = availableActions.canReverse
      ? "reverse"
      : availableActions.canPost
        ? "post"
        : availableActions.canCancel
          ? "cancel"
          : null;
    const movements = orderData.movements.filter(
      (row) => row.sourceDocumentId === shipment.id,
    );
    // An invoice that holds this posted shipment: reversing it is then
    // refused (the reversal policy's own check), so the page offers the
    // invoice instead of a reversal. Display only; the rule is unchanged.
    const [invoicing, holdingInvoice] = await Promise.all([
      orderInvoicing(prisma, actor, shipment.salesOrder, [shipment]),
      shipment.postingStatus === "posted"
        ? prisma.customerInvoice.findFirst({
            where: {
              tenantId: actor.tenantId,
              shipmentId: shipment.id,
              status: { in: [...SHIPMENT_HOLDING_CUSTOMER_INVOICE_STATUSES] },
            },
            select: { id: true },
          })
        : null,
    ]);
    return {
      dataSource: "Authoritative PostgreSQL",
      shipment: shipmentModel(shipment),
      salesOrder: orderHeader(shipment.salesOrder),
      lines: shipment.lines.map((line) => ({
        id: line.id,
        salesOrderLineId: line.salesOrderLineId,
        sku: line.sku,
        itemName: line.salesOrderLine.itemName,
        requestedQuantity: q(line.requestedQuantity),
        postedQuantity: q(line.postedQuantity),
        // Null for a reader who may not read customer invoices.
        invoicedQuantity: invoicing ? invoicing.invoicedByShipmentLine(line.id) : null,
        unit: line.unit,
        version: line.version,
      })),
      invoices: invoicing ? invoicing.invoices : null,
      reversalBlockedByInvoice: Boolean(holdingInvoice),
      allocations: allocations.map((row) => ({
        id: row.id,
        reservationId: row.reservationId,
        // The item the allocation ships, so the page names it, not the reservation id.
        sku: row.reservation?.sku || null,
        warehouseId: row.warehouseId,
        location: row.location || "",
        locationKey: row.locationKey,
        quantity: q(row.quantity),
        status: row.status,
        movementLink:
          movements.find(
            (movement) =>
              movement.sourceDocumentLineId === row.id &&
              movement.movementType === "shipment_posting",
          )?.id || null,
        reversalMovementLink:
          movements.find(
            (movement) =>
              movement.sourceDocumentLineId === row.id &&
              movement.movementType === "shipment_reversal",
          )?.id || null,
      })),
      scopeCoverage: orderData.scopeCoverage,
      availableActions,
      // This shipment's own events and stock movements; the order's other
      // shipments are on their own pages.
      evidence: orderData.evidence.filter(
        (row) =>
          row.entityId === shipment.id ||
          movements.some((movement) => movement.id === row.entityId),
      ),
      smartLinks: [
        {
          id: `shipment-${shipment.id}-order`,
          label: "销售订单",
          count: 1,
          targetRouteId: "sales:order-detail",
          targetType: "sales_order",
          targetId: shipment.salesOrderId,
          filter: {},
          enabled: true,
          unavailableReason: null,
        },
        ...orderData.smartLinks,
      ],
      reconciliation: orderData.reconciliation,
      aiExplain: orderData.aiExplain,
      movements,
      capabilities,
    };
  }
  // An order's shipments and customer invoices, for its evidence chain. The
  // rules are the order page's: a shipment only when every allocation of it is
  // in the reader's warehouses, an invoice only with its shipment, and each
  // kind only with the permission its own page asks for. partial says that
  // some of the order's shipments are in other warehouses.
  async function orderDocuments(id, context) {
    const actor = await resolveProvisionedActor(
      prisma,
      context?.identity || context,
    );
    assertAuthorized({ actor, permission: "sales_order.read", tenantId: actor.tenantId });
    const seesShipments = permission(actor, "shipment.read"),
      seesInvoices = permission(actor, "finance.customer_invoice.read");
    if (!seesShipments && !seesInvoices) return { shipments: [], invoices: [], partial: false };
    const where = { tenantId: actor.tenantId, salesOrderId: text(id) };
    const all = await prisma.shipmentDocument.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true, shipmentNumber: true, workflowStatus: true, postingStatus: true,
        lines: { select: { allocations: { select: { warehouseId: true } } } },
      },
    });
    const visible = all.filter((shipment) =>
      shipment.lines.flatMap((line) => line.allocations).every((allocation) => canRead(actor, allocation.warehouseId)),
    );
    const invoices = seesInvoices && visible.length
      ? await prisma.customerInvoice.findMany({
          where: { ...where, shipmentId: { in: visible.map((row) => row.id) } },
          orderBy: [{ invoiceDate: "asc" }, { invoiceNumber: "asc" }],
          select: { id: true, invoiceNumber: true, status: true, shipmentId: true, receivableObligation: { select: OBLIGATION_STATE_SELECT } },
        })
      : [];
    return {
      // One status each, as the lists show it: a shipment cancelled, else
      // posted or reversed, else where its draft stands; an issued invoice by
      // where its payment stands.
      shipments: seesShipments
        ? visible.map((row) => ({
            id: row.id,
            number: row.shipmentNumber,
            status: row.workflowStatus === "cancelled" || row.postingStatus === "unposted" ? row.workflowStatus : row.postingStatus,
          }))
        : [],
      invoices: invoices.map((row) => ({
        id: row.id,
        number: row.invoiceNumber,
        shipmentId: row.shipmentId,
        status: (row.status === "issued" && customerInvoicePaymentStatus(row.status, obligationPaymentState(row.receivableObligation))) || row.status,
      })),
      partial: visible.length < all.length,
    };
  }
  return { orderWorkbench, shipmentWorkbench, listShipments, orderDocuments };
}
