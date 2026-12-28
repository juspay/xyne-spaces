-- Call audit: rule books and their rules, the audits of calls with what each found per rule and where,
-- the audits run from the Call Audit page, and the recordings uploaded for it.

-- CreateTable
CREATE TABLE "non_zero"."call_audit_rule_books" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdBy" TEXT NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "call_audit_rule_books_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "non_zero"."call_audit_rules" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ruleBookId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "part" TEXT NOT NULL DEFAULT 'any',
    "checkedIn" TEXT NOT NULL DEFAULT 'both',
    "voice" TEXT NOT NULL DEFAULT 'agent',
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "call_audit_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "non_zero"."call_audit_runs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "deskId" TEXT NOT NULL,
    "ruleBookId" TEXT NOT NULL,
    "callCount" INTEGER NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "call_audit_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "non_zero"."call_audit_recordings" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "deskId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "call_audit_recordings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "non_zero"."call_audits" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ruleBookId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "callId" TEXT,
    "recordingId" TEXT,
    "recordingKey" TEXT,
    "agentSide" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "workflowExecutionId" TEXT NOT NULL,
    "workflowStepName" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "call_audits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "non_zero"."call_audit_results" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "ruleName" TEXT NOT NULL,
    "ruleContent" TEXT NOT NULL,
    "rulePart" TEXT NOT NULL,
    "ruleCheckedIn" TEXT NOT NULL,
    "ruleVoice" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "result" TEXT NOT NULL DEFAULT 'unchecked',
    "probability" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "call_audit_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "non_zero"."call_audit_moments" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "resultId" TEXT NOT NULL,
    "startSeconds" DOUBLE PRECISION NOT NULL,
    "endSeconds" DOUBLE PRECISION NOT NULL,
    "speaker" TEXT,
    "quote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "call_audit_moments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "call_audit_rule_books_workspaceId_idx" ON "non_zero"."call_audit_rule_books"("workspaceId");

-- CreateIndex
CREATE INDEX "call_audit_rules_ruleBookId_position_idx" ON "non_zero"."call_audit_rules"("ruleBookId", "position");

-- CreateIndex
CREATE INDEX "call_audit_runs_workspaceId_deskId_createdAt_idx" ON "non_zero"."call_audit_runs"("workspaceId", "deskId", "createdAt");

-- CreateIndex
CREATE INDEX "call_audit_recordings_workspaceId_deskId_createdAt_idx" ON "non_zero"."call_audit_recordings"("workspaceId", "deskId", "createdAt");

-- CreateIndex
CREATE INDEX "call_audits_workspaceId_createdAt_idx" ON "non_zero"."call_audits"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "call_audits_status_idx" ON "non_zero"."call_audits"("status");

-- CreateIndex
CREATE INDEX "call_audits_recordingId_idx" ON "non_zero"."call_audits"("recordingId");

-- CreateIndex
CREATE UNIQUE INDEX "call_audits_workflowExecutionId_workflowStepName_position_key" ON "non_zero"."call_audits"("workflowExecutionId", "workflowStepName", "position");

-- CreateIndex
CREATE INDEX "call_audit_results_auditId_position_idx" ON "non_zero"."call_audit_results"("auditId", "position");

-- CreateIndex
CREATE INDEX "call_audit_moments_resultId_startSeconds_idx" ON "non_zero"."call_audit_moments"("resultId", "startSeconds");

