-- Standing instructions (docs/ai-onboarding-and-automation-design.md §4,
-- decisions A1-A6): one AutomationRule per instruction, one AutomationRun per
-- rule and period. New tables only; no existing row is read or changed.
-- Running this file a second time changes nothing.

CREATE TABLE IF NOT EXISTS "AutomationRule" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "template" TEXT NOT NULL,
  "parameters" JSONB NOT NULL DEFAULT '{}',
  "trigger" JSONB NOT NULL,
  "limits" JSONB NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'on',
  "pauseReason" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "sourceText" TEXT,
  "switchedOnAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AutomationRule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AutomationRun" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "ruleId" TEXT NOT NULL,
  "ruleVersion" INTEGER NOT NULL,
  "periodKey" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'running',
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "counts" JSONB NOT NULL DEFAULT '{}',
  "documents" JSONB NOT NULL DEFAULT '[]',
  "leftOut" JSONB NOT NULL DEFAULT '[]',
  "limitsHit" JSONB NOT NULL DEFAULT '[]',
  "limitations" JSONB NOT NULL DEFAULT '[]',
  "errorCode" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "AutomationRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AutomationRule_tenantId_state_idx" ON "AutomationRule"("tenantId", "state");
CREATE INDEX IF NOT EXISTS "AutomationRule_ownerId_idx" ON "AutomationRule"("ownerId");
CREATE UNIQUE INDEX IF NOT EXISTS "AutomationRun_tenantId_ruleId_periodKey_key" ON "AutomationRun"("tenantId", "ruleId", "periodKey");
CREATE INDEX IF NOT EXISTS "AutomationRun_ruleId_startedAt_idx" ON "AutomationRun"("ruleId", "startedAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AutomationRule_tenantId_fkey') THEN
    ALTER TABLE "AutomationRule"
      ADD CONSTRAINT "AutomationRule_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AutomationRule_ownerId_fkey') THEN
    ALTER TABLE "AutomationRule"
      ADD CONSTRAINT "AutomationRule_ownerId_fkey"
      FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AutomationRun_tenantId_fkey') THEN
    ALTER TABLE "AutomationRun"
      ADD CONSTRAINT "AutomationRun_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AutomationRun_ruleId_fkey') THEN
    ALTER TABLE "AutomationRun"
      ADD CONSTRAINT "AutomationRun_ruleId_fkey"
      FOREIGN KEY ("ruleId") REFERENCES "AutomationRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
