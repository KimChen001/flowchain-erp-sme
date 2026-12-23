-- Changes to a purchase order after it was approved (decisions OC1 to OC5,
-- docs/order-changes-history-reverse-design.md). One row per change: what it
-- was, what it became, who asked, who decided, and when it took effect.
-- Additive only: one new table. Existing orders have no revision.

-- CreateTable
CREATE TABLE "PurchaseOrderRevision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "number" INTEGER,
    "status" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "changes" JSONB NOT NULL,
    "approvalRequired" BOOLEAN NOT NULL,
    "amountBefore" DECIMAL(18,4),
    "amountAfter" DECIMAL(18,4),
    "requestedById" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "effectiveAt" TIMESTAMP(3),
    "sentById" TEXT,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "PurchaseOrderRevision_pkey" PRIMARY KEY ("id"),
    -- A revision is numbered and dated exactly when it took effect.
    CONSTRAINT "PurchaseOrderRevision_status_check" CHECK (
      ("status" = 'applied' AND "number" IS NOT NULL AND "number" > 0 AND "effectiveAt" IS NOT NULL)
      OR ("status" IN ('pending', 'rejected', 'withdrawn') AND "number" IS NULL AND "effectiveAt" IS NULL AND "sentAt" IS NULL)
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrderRevision_purchaseOrderId_number_key" ON "PurchaseOrderRevision"("purchaseOrderId", "number");

-- CreateIndex
CREATE INDEX "PurchaseOrderRevision_tenantId_status_idx" ON "PurchaseOrderRevision"("tenantId", "status");

-- CreateIndex
CREATE INDEX "PurchaseOrderRevision_purchaseOrderId_requestedAt_idx" ON "PurchaseOrderRevision"("purchaseOrderId", "requestedAt");

-- One change waits for approval per order at a time.
CREATE UNIQUE INDEX "PurchaseOrderRevision_one_pending_key" ON "PurchaseOrderRevision"("purchaseOrderId") WHERE "status" = 'pending';

-- AddForeignKey
ALTER TABLE "PurchaseOrderRevision" ADD CONSTRAINT "PurchaseOrderRevision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderRevision" ADD CONSTRAINT "PurchaseOrderRevision_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- What was asked never changes; a waiting change is decided once; the day it
-- was sent to the supplier is written once; nothing is deleted.
CREATE OR REPLACE FUNCTION flowchain_purchase_order_revision_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Purchase order revisions are history and cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF (NEW."id", NEW."tenantId", NEW."purchaseOrderId", NEW."reason", NEW."changes", NEW."approvalRequired", NEW."amountBefore", NEW."amountAfter", NEW."requestedById", NEW."requestedAt")
     IS DISTINCT FROM
     (OLD."id", OLD."tenantId", OLD."purchaseOrderId", OLD."reason", OLD."changes", OLD."approvalRequired", OLD."amountBefore", OLD."amountAfter", OLD."requestedById", OLD."requestedAt") THEN
    RAISE EXCEPTION 'What a purchase order revision asked for cannot be changed' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" <> 'pending' AND
     (NEW."status", NEW."number", NEW."decidedById", NEW."decidedAt", NEW."decisionNote", NEW."effectiveAt")
     IS DISTINCT FROM
     (OLD."status", OLD."number", OLD."decidedById", OLD."decidedAt", OLD."decisionNote", OLD."effectiveAt") THEN
    RAISE EXCEPTION 'A decided purchase order revision cannot be changed' USING ERRCODE = '23514';
  END IF;
  IF OLD."sentAt" IS NOT NULL AND (NEW."sentAt", NEW."sentById") IS DISTINCT FROM (OLD."sentAt", OLD."sentById") THEN
    RAISE EXCEPTION 'The day a purchase order revision was sent cannot be changed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "PurchaseOrderRevision_guard"
  BEFORE UPDATE OR DELETE ON "PurchaseOrderRevision"
  FOR EACH ROW EXECUTE FUNCTION flowchain_purchase_order_revision_guard();
