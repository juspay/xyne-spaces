-- DLP access requests (DLP spec section 7.8): a user who can open a row but cannot see a hidden
-- value in it asks a DLP admin for access. An approval creates an ordinary reveal grant
-- (pii_reveal_grants, source = 'REQUEST'), so nothing in the reveal path changes.
-- The enum-like columns are text, as in the other DLP tables (the repository has no DB enums).

-- CreateTable
CREATE TABLE "non_zero"."pii_access_requests" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "piiType" TEXT NOT NULL,
    "contextType" TEXT NOT NULL,
    "contextId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "grantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pii_access_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (the admin list: by status, newest first)
CREATE INDEX "pii_access_requests_workspaceId_status_createdAt_idx" ON "non_zero"."pii_access_requests"("workspaceId", "status", "createdAt");

-- CreateIndex (one pending request per requester, place and PII type)
CREATE INDEX "pii_access_requests_workspaceId_requesterId_contextType_con_idx" ON "non_zero"."pii_access_requests"("workspaceId", "requesterId", "contextType", "contextId", "piiType", "status");
