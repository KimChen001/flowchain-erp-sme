-- Finished sales orders imported from the system used before (design: order
-- changes and history import, 3.2 to 3.5). Every column is empty on an order
-- entered in FlowChain.
ALTER TABLE "SalesOrder" ADD COLUMN "orderDate" TIMESTAMP(3);
ALTER TABLE "SalesOrder" ADD COLUMN "source" TEXT;
ALTER TABLE "SalesOrder" ADD COLUMN "importedNumber" TEXT;
ALTER TABLE "SalesOrder" ADD COLUMN "importBatchId" TEXT;
CREATE UNIQUE INDEX "SalesOrder_tenantId_importedNumber_key" ON "SalesOrder"("tenantId", "importedNumber");
CREATE INDEX "SalesOrder_importBatchId_idx" ON "SalesOrder"("importBatchId");
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "DataImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The day an imported line left; it has no shipment document.
ALTER TABLE "SalesOrderLine" ADD COLUMN "importedShippedOn" TIMESTAMP(3);
CREATE INDEX "SalesOrderLine_importedShippedOn_idx" ON "SalesOrderLine"("importedShippedOn");
