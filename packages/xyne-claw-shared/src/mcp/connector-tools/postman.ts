/** Postman tools Claw adds to the postman connector: listings only. The MCP service runs them (xyne-claw-mcp-common connector-tools/postman.ts). */
import type { ConnectorToolInfo as McpToolInfo } from "./types.js";

export const POSTMAN_CUSTOM_TOOLS: McpToolInfo[] = [
  {
    name: "runMonitor",
    description:
      "Run an existing Postman monitor on demand. Calls the Postman API " +
      "(POST /monitors/{monitorId}/run). By default the run is dispatched asynchronously " +
      "and returns immediately (monitor runs can take several minutes and would otherwise " +
      "block on the tool-call timeout). Set `wait=true` to run synchronously and return the " +
      "full run result (only for short monitors).",
    inputSchema: {
      type: "object",
      properties: {
        monitorId: { type: "string", description: "The Postman monitor UID (e.g. 12345678-abcd-...)." },
        wait: {
          type: "boolean",
          description:
            "If true, run synchronously and wait for the result. Default false (dispatch async, return immediately).",
        },
      },
      required: ["monitorId"],
    },
  },
];
