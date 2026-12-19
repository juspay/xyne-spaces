-- Xyne Colleague's prompts, edited by claw admins (one row, id "default"; a null prompt means the worker's built-in one).
-- CreateTable
CREATE TABLE "xyne_colleague_configs" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "voicePrompt" TEXT,
    "routerPrompt" TEXT,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "xyne_colleague_configs_pkey" PRIMARY KEY ("id")
);
