-- DLP (PII tokenization): scan state, reveal grants and the reveal audit.
-- Server-only tables (schema non_zero). Enum-like columns are text.

-- CreateTable
CREATE TABLE "non_zero"."dlp_workspace_settings" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'off',
    "allowEmailDomains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "defaultCountry" TEXT NOT NULL DEFAULT 'IN',
    "redactCards" BOOLEAN NOT NULL DEFAULT true,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dlp_workspace_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dlp_workspace_settings_mode_check" CHECK ("mode" IN ('off', 'audit', 'enforce'))
);

-- CreateTable
CREATE TABLE "non_zero"."dlp_sweep_cursors" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "verifiedUpTo" TIMESTAMP(3) NOT NULL,
    "afterId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dlp_sweep_cursors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "non_zero"."dlp_field_state" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "column" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "mode" TEXT,
    "contentHash" TEXT,
    "hasTokens" BOOLEAN NOT NULL DEFAULT false,
    "found" JSONB,
    "tokenCount" INTEGER NOT NULL DEFAULT 0,
    "ruleVersion" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextRetryAt" TIMESTAMP(3),
    "scannedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dlp_field_state_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "non_zero"."pii_reveal_grants" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "userId" TEXT,
    "userGroupId" TEXT,
    "scopeType" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL,
    "channelId" TEXT,
    "piiType" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'ADMIN',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "revokeReason" TEXT,
    "expiresAt" TIMESTAMP(3),
    "activeKey" TEXT,

    CONSTRAINT "pii_reveal_grants_pkey" PRIMARY KEY ("id"),
    -- A grant is for one user or one group, never both.
    CONSTRAINT "pii_reveal_grants_subject_check" CHECK (
      ("subjectType" = 'USER' AND "userId" IS NOT NULL AND "userGroupId" IS NULL)
      OR ("subjectType" = 'GROUP' AND "userGroupId" IS NOT NULL AND "userId" IS NULL)
    )
);

-- CreateTable
CREATE TABLE "non_zero"."pii_reveal_audit" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "piiType" TEXT,
    "originScopeType" TEXT,
    "originScopeId" TEXT,
    "decision" TEXT NOT NULL,
    "basis" TEXT,
    "grantId" TEXT,
    "denyReason" TEXT,
    "detail" JSONB,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pii_reveal_audit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (one state row per scanned column of a row)
CREATE UNIQUE INDEX "dlp_field_state_entityType_entityId_column_key" ON "non_zero"."dlp_field_state"("entityType", "entityId", "column");
-- CreateIndex (status counts per workspace: GET /dlp/status)
CREATE INDEX "dlp_field_state_workspaceId_status_idx" ON "non_zero"."dlp_field_state"("workspaceId", "status");
-- CreateIndex (sweeper: failed rows due for retry, stuck rows)
CREATE INDEX "dlp_field_state_status_nextRetryAt_idx" ON "non_zero"."dlp_field_state"("status", "nextRetryAt");
-- CreateIndex (backfill --rescanBefore)
CREATE INDEX "dlp_field_state_workspaceId_scannedAt_idx" ON "non_zero"."dlp_field_state"("workspaceId", "scannedAt");

-- CreateIndex (reveal: a user's active grants)
CREATE INDEX "pii_reveal_grants_workspaceId_userId_revokedAt_idx" ON "non_zero"."pii_reveal_grants"("workspaceId", "userId", "revokedAt");
-- CreateIndex (one sweep cursor per scanned table of a workspace)
CREATE UNIQUE INDEX "dlp_sweep_cursors_workspaceId_entityType_key" ON "non_zero"."dlp_sweep_cursors"("workspaceId", "entityType");
-- CreateIndex (one settings row per workspace)
CREATE UNIQUE INDEX "dlp_workspace_settings_workspaceId_key" ON "non_zero"."dlp_workspace_settings"("workspaceId");
-- CreateIndex (two identical grants cannot both be active)
CREATE UNIQUE INDEX "pii_reveal_grants_activeKey_key" ON "non_zero"."pii_reveal_grants"("activeKey");
-- CreateIndex (reveal: active grants of the user's groups)
CREATE INDEX "pii_reveal_grants_workspaceId_userGroupId_revokedAt_idx" ON "non_zero"."pii_reveal_grants"("workspaceId", "userGroupId", "revokedAt");
-- CreateIndex (grants page, share list)
CREATE INDEX "pii_reveal_grants_workspaceId_scopeType_scopeId_idx" ON "non_zero"."pii_reveal_grants"("workspaceId", "scopeType", "scopeId");
-- CreateIndex (revocation when a user is removed from a channel)
CREATE INDEX "pii_reveal_grants_userId_channelId_revokedAt_idx" ON "non_zero"."pii_reveal_grants"("userId", "channelId", "revokedAt");

-- CreateIndex (audit list, newest first)
CREATE INDEX "pii_reveal_audit_workspaceId_createdAt_idx" ON "non_zero"."pii_reveal_audit"("workspaceId", "createdAt");
-- CreateIndex (audit list by actor)
CREATE INDEX "pii_reveal_audit_workspaceId_actorUserId_createdAt_idx" ON "non_zero"."pii_reveal_audit"("workspaceId", "actorUserId", "createdAt");
-- CreateIndex ("who saw this value")
CREATE INDEX "pii_reveal_audit_tokenId_idx" ON "non_zero"."pii_reveal_audit"("tokenId");

-- Access requests (DLP spec section 7.8): a user who can open a row but cannot see a hidden value
-- in it asks a DLP admin for access. An approval creates an ordinary reveal grant
-- (pii_reveal_grants, source = 'REQUEST'), so nothing in the reveal path changes.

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
    "channelId" TEXT,
    "ticketId" TEXT,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "grantId" TEXT,
    "pendingKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pii_access_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (one pending request per requester, place and PII type: the key is set while the
-- request is pending and emptied when it is decided, so two sent at once cannot both be pending)
CREATE UNIQUE INDEX "pii_access_requests_pendingKey_key" ON "non_zero"."pii_access_requests"("pendingKey");

-- CreateIndex (the admin list: by status, newest first)
CREATE INDEX "pii_access_requests_workspaceId_status_createdAt_idx" ON "non_zero"."pii_access_requests"("workspaceId", "status", "createdAt");

-- CreateIndex (one pending request per requester, place and PII type)
CREATE INDEX "pii_access_requests_workspaceId_requesterId_contextType_con_idx" ON "non_zero"."pii_access_requests"("workspaceId", "requesterId", "contextType", "contextId", "piiType", "status");
