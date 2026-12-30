-- Notes people write on a record (a purchase request, an RFQ, a purchase order
-- or a sales order) for their colleagues. New table only; no existing row is
-- read or changed. Running this file a second time changes nothing.

CREATE TABLE IF NOT EXISTS "RecordNote" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "recordType" TEXT NOT NULL,
  "recordId" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "removedAt" TIMESTAMP(3),
  CONSTRAINT "RecordNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "RecordNote_tenantId_recordType_recordId_createdAt_idx" ON "RecordNote"("tenantId", "recordType", "recordId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RecordNote_tenantId_fkey') THEN
    ALTER TABLE "RecordNote"
      ADD CONSTRAINT "RecordNote_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RecordNote_authorId_fkey') THEN
    ALTER TABLE "RecordNote"
      ADD CONSTRAINT "RecordNote_authorId_fkey"
      FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
