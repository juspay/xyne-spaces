/**
 * A stdio MCP server that answers a call with its pid once the file `until` names exists, or at once, and with `size` more
 * characters. It takes a moment to end. */
import { existsSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server({ name: "slow", version: "0.0.1" }, { capabilities: { tools: {} } });
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const { until, size = 0 } = params.arguments;
  while (until && !existsSync(until)) await new Promise((resolve) => setTimeout(resolve, 20));
  return { content: [{ type: "text", text: String(process.pid) + " ".repeat(size) }] };
});
await server.connect(new StdioServerTransport());
process.stdin.on("end", () => setTimeout(() => {}, 700));
