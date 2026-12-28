-- Call audit: rule books, and the rules in each.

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
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "call_audit_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "call_audit_rule_books_workspaceId_idx" ON "non_zero"."call_audit_rule_books"("workspaceId");

-- CreateIndex
CREATE INDEX "call_audit_rules_ruleBookId_position_idx" ON "non_zero"."call_audit_rules"("ruleBookId", "position");

