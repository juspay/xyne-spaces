/**
 * Xyne Spaces App Tools MCP server, run as its own process: agent-level tools on the agent's
 * app token (bot credentials), not the user's. The tools live in
 * xyne-claw-shared/mcp/spaces-tools/app-tools.ts; the MCP service also runs them
 * in-process (spaces-tools/servers.ts).
 *
 * Env: XYNE_SPACES_APP_TOKEN, XYNE_SPACES_URL, XYNE_SPACES_WORKSPACE_ID, XYNE_USER_ID.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { callSpacesServerTool, listSpacesServerTools } from "xyne-claw-shared/mcp/spaces-tools/servers";


const server = new Server({ name: "xyne-spaces-app-tools", version: "0.1.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: listSpacesServerTools("xyne-spaces-app-tools-server").map((t) => ({ ...t, inputSchema: t.inputSchema as { type: "object" } })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
  return callSpacesServerTool("xyne-spaces-app-tools-server", request.params.name, request.params.arguments);
});

await server.connect(new StdioServerTransport());

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await server.close();
    process.exit(0);
  });
}
