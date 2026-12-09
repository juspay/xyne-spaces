-- Disable the salesforce connector: its MCP server package is no longer published.
UPDATE "mcp_servers" SET "enabled" = false, "updatedAt" = NOW() WHERE "type" = 'salesforce';
