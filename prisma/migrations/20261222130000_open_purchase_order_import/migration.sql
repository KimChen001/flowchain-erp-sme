-- Open purchase orders brought in from another system (order changes and
-- history import design, HI3 and HI5). orderDate is the day the order was
-- placed there; source says how the order got here; importedNumber is its
-- number there, and keeps the same order from being imported twice. All three
-- are null on orders made in the app, which are dated by their creation.
ALTER TABLE "PurchaseOrder" ADD COLUMN "orderDate" TIMESTAMP(3);
ALTER TABLE "PurchaseOrder" ADD COLUMN "source" TEXT;
ALTER TABLE "PurchaseOrder" ADD COLUMN "importedNumber" TEXT;
CREATE UNIQUE INDEX "PurchaseOrder_tenantId_importedNumber_key" ON "PurchaseOrder"("tenantId", "importedNumber");
