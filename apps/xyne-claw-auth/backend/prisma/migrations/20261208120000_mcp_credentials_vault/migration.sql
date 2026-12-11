-- MCP connector credentials sealed by the vault (lib/mcp-credential-vault.ts): the vault's
-- ciphertext carries its own nonce and tag, so iv and authTag are null on resealed rows.
ALTER TABLE "global_mcp_credentials" ALTER COLUMN "iv" DROP NOT NULL, ALTER COLUMN "authTag" DROP NOT NULL;
ALTER TABLE "user_mcp_connections" ALTER COLUMN "iv" DROP NOT NULL, ALTER COLUMN "authTag" DROP NOT NULL;
ALTER TABLE "agent_mcp_connections" ALTER COLUMN "iv" DROP NOT NULL, ALTER COLUMN "authTag" DROP NOT NULL;
ALTER TABLE "subagent_mcp_connections" ALTER COLUMN "iv" DROP NOT NULL, ALTER COLUMN "authTag" DROP NOT NULL;
