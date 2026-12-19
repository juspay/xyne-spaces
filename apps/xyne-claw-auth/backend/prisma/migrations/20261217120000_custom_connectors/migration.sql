-- Custom HTTP connectors move to their own table, one org each (built-ins are defined by code and
-- keep only their registry row). Schema only: there are no custom connectors to copy.

-- DropForeignKey
ALTER TABLE "mcp_connector_edit_requests" DROP CONSTRAINT "mcp_connector_edit_requests_mcpServerId_fkey";

-- AlterTable
ALTER TABLE "mcp_servers" DROP COLUMN "connectorMeta",
DROP COLUMN "credentialForm",
DROP COLUMN "credentialSchema",
DROP COLUMN "healthcheckSpec",
DROP COLUMN "httpConfigTemplate",
DROP COLUMN "launchConfigTemplate",
DROP COLUMN "writeToolPolicy";

-- DropTable
DROP TABLE "mcp_connector_edit_requests";

-- CreateTable
CREATE TABLE "custom_connectors" (
    "mcpServerId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "httpConfigTemplate" JSONB NOT NULL,
    "credentialForm" JSONB,
    "healthcheckSpec" JSONB,
    "writeToolPolicy" JSONB,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reviewedByUserId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "custom_connectors_pkey" PRIMARY KEY ("mcpServerId")
);

-- CreateIndex
CREATE INDEX "custom_connectors_orgId_status_idx" ON "custom_connectors"("orgId", "status");

-- AddForeignKey
ALTER TABLE "custom_connectors" ADD CONSTRAINT "custom_connectors_mcpServerId_fkey" FOREIGN KEY ("mcpServerId") REFERENCES "mcp_servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_connectors" ADD CONSTRAINT "custom_connectors_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

