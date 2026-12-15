-- Requests for a generated sandbox environment. Approval of a request is the
-- only thing that writes its live row in sandbox_repo_configs; the deploy files
-- generated at approval are kept on the request.

-- CreateTable
CREATE TABLE "sandbox_repo_config_requests" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "fields" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "requested_by_user_id" TEXT NOT NULL,
    "reviewed_by_user_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "proxy_port" INTEGER,
    "files" JSONB,
    "files_fingerprint" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sandbox_repo_config_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sandbox_repo_config_requests_proxy_port_key" ON "sandbox_repo_config_requests"("proxy_port");
CREATE INDEX "sandbox_repo_config_requests_status_idx" ON "sandbox_repo_config_requests"("status");
CREATE INDEX "sandbox_repo_config_requests_key_idx" ON "sandbox_repo_config_requests"("key");
CREATE INDEX "sandbox_repo_config_requests_requested_by_user_id_idx" ON "sandbox_repo_config_requests"("requested_by_user_id");

-- The live row an approval writes points back at its request.
ALTER TABLE "sandbox_repo_configs" ADD COLUMN "approvedRequestId" TEXT;
ALTER TABLE "sandbox_repo_configs" ADD COLUMN "filesFingerprint" TEXT;
CREATE UNIQUE INDEX "sandbox_repo_configs_approvedRequestId_key" ON "sandbox_repo_configs"("approvedRequestId");
