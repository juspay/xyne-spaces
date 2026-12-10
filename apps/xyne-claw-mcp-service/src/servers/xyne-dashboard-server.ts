/**
 * Xyne Dashboard MCP server, run as its own process (the xyne-dashboard adapter): the
 * dashboard-ai agent's toolset (xyne-claw-shared/mcp/spaces-tools/xyne-dashboard-tools.ts).
 *
 * Env: XYNE_SPACES_URL and XYNE_SPACES_TOKEN.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { callSpacesServerTool, listSpacesServerTools } from "xyne-claw-shared/mcp/spaces-tools/servers";

if (!process.env["XYNE_SPACES_URL"] || !process.env["XYNE_SPACES_TOKEN"]) {
  process.stderr.write("xyne-dashboard-server: XYNE_SPACES_URL and XYNE_SPACES_TOKEN must be set\n");
  process.exit(1);
}

const server = new Server({ name: "xyne-dashboard", version: "0.1.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: listSpacesServerTools("xyne-dashboard-server").map((t) => ({ ...t, inputSchema: t.inputSchema as { type: "object" } })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
  return callSpacesServerTool("xyne-dashboard-server", request.params.name, request.params.arguments);
});

await server.connect(new StdioServerTransport());

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await server.close();
    process.exit(0);
  });
}
