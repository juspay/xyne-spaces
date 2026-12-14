/**
 * Xyne Spaces MCP server, run as its own process (the xyne-spaces adapter). The tools live in
 * xyne-claw-shared/mcp/spaces-tools; the MCP service also runs them
 * in-process (spaces-tools/servers.ts).
 *
 * Env: XYNE_SPACES_URL and a credential: XYNE_SPACES_TOKEN (a user's session or an app token)
 * or XYNE_SPACES_AGENT_TOKEN (the run's agent acting for its user); per-call Spaces auth may
 * also arrive in a call's `_meta`.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { callSpacesServerTool, listSpacesServerTools } from "xyne-claw-shared/mcp/spaces-tools/servers";
import { applySpacesCallAuth } from "xyne-claw-shared/mcp/spaces-call-auth";

if (!process.env["XYNE_SPACES_URL"] || (!process.env["XYNE_SPACES_TOKEN"] && !process.env["XYNE_SPACES_AGENT_TOKEN"])) {
  process.stderr.write("xyne-spaces-server: XYNE_SPACES_URL and XYNE_SPACES_TOKEN (or XYNE_SPACES_AGENT_TOKEN) must be set\n");
  process.exit(1);
}
if (process.env["DIRECT_VESPA_SEARCH"] === "true" && (process.env["VESPA_QUERY_ENDPOINT"] ?? "http://localhost:8081").includes("localhost")) {
  process.stderr.write(
    "[xyne-spaces-server] WARNING: DIRECT_VESPA_SEARCH=true but VESPA_QUERY_ENDPOINT is still localhost — " +
      "set VESPA_QUERY_ENDPOINT to the production Vespa search node in non-local environments\n",
  );
}

const server = new Server({ name: "xyne-spaces", version: "0.1.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: listSpacesServerTools("xyne-spaces-server").map((t) => ({ ...t, inputSchema: t.inputSchema as { type: "object" } })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
  applySpacesCallAuth(request.params._meta);
  return callSpacesServerTool("xyne-spaces-server", request.params.name, request.params.arguments);
});

await server.connect(new StdioServerTransport());

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await server.close();
    process.exit(0);
  });
}
