-- Assistant conversations a user kept (docs/ai-assistant-v2-design.md §3.5,
-- decision V2-12). One AiConversation per user and panel thread id in a
-- workspace; one AiConversationTurn per answer, with the question, the
-- answer's events as the server sent them and the permission fingerprint it
-- was answered under. Deleting a conversation deletes its turns. Running this
-- file a second time changes nothing.

CREATE TABLE IF NOT EXISTS "AiConversation" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "threadId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "turnCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiConversation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AiConversationTurn" (
  "id" TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  "seq" INTEGER NOT NULL,
  "messageId" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "language" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "events" JSONB NOT NULL,
  "trimmed" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AiConversationTurn_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AiConversation_tenantId_userId_threadId_key" ON "AiConversation"("tenantId", "userId", "threadId");
CREATE INDEX IF NOT EXISTS "AiConversation_tenantId_userId_updatedAt_idx" ON "AiConversation"("tenantId", "userId", "updatedAt");
CREATE UNIQUE INDEX IF NOT EXISTS "AiConversationTurn_conversationId_seq_key" ON "AiConversationTurn"("conversationId", "seq");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AiConversation_tenantId_fkey') THEN
    ALTER TABLE "AiConversation"
      ADD CONSTRAINT "AiConversation_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AiConversationTurn_conversationId_fkey') THEN
    ALTER TABLE "AiConversationTurn"
      ADD CONSTRAINT "AiConversationTurn_conversationId_fkey"
      FOREIGN KEY ("conversationId") REFERENCES "AiConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
