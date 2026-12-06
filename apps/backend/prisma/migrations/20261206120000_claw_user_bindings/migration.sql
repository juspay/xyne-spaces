-- CreateTable
CREATE TABLE "non_zero"."claw_user_bindings" (
    "clawUserId" TEXT NOT NULL,
    "orgMemberId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "spacesUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claw_user_bindings_pkey" PRIMARY KEY ("clawUserId")
);

-- CreateIndex
CREATE INDEX "claw_user_bindings_orgMemberId_idx" ON "non_zero"."claw_user_bindings"("orgMemberId");
