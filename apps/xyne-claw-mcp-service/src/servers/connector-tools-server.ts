#!/usr/bin/env node
/**
 * Claw's own tools for a connector (listings in xyne-claw-shared/mcp/connector-tools,
 * handlers in xyne-claw-mcp-common/connector-tools): the
 * Bitbucket PR helpers, GitHub uploads and insights, Grafana queries, Postman
 * monitor runs and Slack channel lookup. One process per connection, started
 * with that connection's credentials, like the connector's upstream server.
 *
 * Env:
 *   CONNECTOR_TYPE         the connector type (bitbucket, github, grafana[-…], postman, slack)
 *   CONNECTOR_CREDENTIALS  the connection's credentials, JSON
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { errMsg } from "xyne-claw-shared/mcp/errors";
import {
  CONNECTOR_CREDENTIALS_ENV,
  CONNECTOR_TYPE_ENV,
  connectorToolsFor,
  isConnectorTool,
} from "xyne-claw-shared/mcp/connector-tools/index";
import { runConnectorTool } from "xyne-claw-mcp-common/connector-tools/index";
import { hideValues } from "../hide-values.js";

const serverType = process.env[CONNECTOR_TYPE_ENV] ?? "";
const credentials = (() => {
  try {
    const parsed = JSON.parse(process.env[CONNECTOR_CREDENTIALS_ENV] ?? "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
})();

const server = new Server({ name: `${serverType}-tools`, version: "1.0.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: connectorToolsFor(serverType).map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema: inputSchema as { type: "object" },
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
  const tool = request.params.name;
  if (!isConnectorTool(serverType, tool)) {
    return { content: [{ type: "text", text: `Unknown tool: ${tool}` }], isError: true };
  }
  try {
    const result = await runConnectorTool(serverType, tool, credentials, request.params.arguments ?? {}, hideValues(credentials));
    return {
      content: [{ type: "text", text: result.content }],
      ...(result.citations?.length ? { _meta: { citations: result.citations } } : {}),
    };
  } catch (err) {
    return { content: [{ type: "text", text: errMsg(err) }], isError: true };
  }
});

await server.connect(new StdioServerTransport());
