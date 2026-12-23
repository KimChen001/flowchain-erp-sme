-- Purchase order history: the file each imported order came in with, so a
-- whole file can be taken out again.

-- AlterTable
ALTER TABLE "PurchaseOrder" ADD COLUMN     "importBatchId" TEXT;

-- CreateTable
CREATE TABLE "DataImportBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "importType" TEXT NOT NULL,
    "fileName" TEXT,
    "fileSha256" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'active',
    "activeKey" TEXT,
    "orders" INTEGER NOT NULL DEFAULT 0,
    "lines" INTEGER NOT NULL DEFAULT 0,
    "receipts" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),
    "removedById" TEXT,
    "removedByName" TEXT,

    CONSTRAINT "DataImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DataImportBatch_activeKey_key" ON "DataImportBatch"("activeKey");

-- CreateIndex
CREATE INDEX "DataImportBatch_tenantId_importType_createdAt_idx" ON "DataImportBatch"("tenantId", "importType", "createdAt");

-- CreateIndex
CREATE INDEX "PurchaseOrder_importBatchId_idx" ON "PurchaseOrder"("importBatchId");

-- AddForeignKey
ALTER TABLE "DataImportBatch" ADD CONSTRAINT "DataImportBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "DataImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

