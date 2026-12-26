/**
 * How claw-auth reaches MCP servers itself: through the data plane, never the MCP service. Only
 * with credentials claw-auth issued (`inline`); a stored connection is listed and called by the
 * data plane, which opens it.
 */
import { z } from "zod";
import { ToolResultError } from "xyne-claw-shared/mcp/shape";
import type { DispatchRequest } from "xyne-claw-shared/mcp/protocol";
import { CONFIG } from "../config.js";
import { closeMcpSessions, connectionActor, dispatchIssued } from "../lib/data-plane.js";
import { errMsg } from "../lib/errors.js";
import { createLogger } from "../logger.js";
import type { McpCallResult, McpToolInfo } from "./types.js";

const log = createLogger("mcp-executor");

export interface McpExecutor {
  /** The server's tools, for `userId` (`agentOrgId`: the agent's org, for a run it owns). */
  listTools(userId: string, dispatch: DispatchRequest, agentOrgId?: string): Promise<McpToolInfo[]>;
  /** One tool call for `userId` (`agentOrgId` as for listTools); throws ToolResultError when the tool failed it. */
  callTool(userId: string, dispatch: DispatchRequest, agentOrgId?: string): Promise<McpCallResult>;
  /** Best effort. */
  evict(scopedKeys: string[]): Promise<void>;
  /** Closes a server type's sessions, or all of them. → how many. */
  restart(serverType?: string): Promise<number>;
}

const ToolList = z.object({
  tools: z.array(z.object({ name: z.string(), description: z.string().catch(""), inputSchema: z.record(z.string(), z.unknown()).catch({}) })),
});
const CallResult = z.looseObject({ content: z.string(), isError: z.boolean().optional() });

/** True when the data plane is configured. */
export function mcpServiceConfigured(): boolean {
  return CONFIG.clawDataPlaneUrl !== "";
}

const executor: McpExecutor = {
  listTools: async (userId, dispatch, agentOrgId) => (await dispatchIssued(await connectionActor(userId, agentOrgId), { ...dispatch, action: "list" }, ToolList)).tools,
  callTool: async (userId, dispatch, agentOrgId) => {
    const { isError, ...result } = await dispatchIssued(await connectionActor(userId, agentOrgId), { ...dispatch, action: "call" }, CallResult);
    if (isError) throw new ToolResultError(result.content || `${dispatch.tool} failed`);
    return result as unknown as McpCallResult;
  },
  evict: async (scopedKeys) => {
    await closeMcpSessions({ scopedKeys }).catch((err: unknown) => log.warn(`[mcp-executor] evict failed: ${errMsg(err)}`));
  },
  restart: (serverType) => closeMcpSessions({ serverType: serverType ?? "*" }),
};

export function mcpExecutor(): McpExecutor {
  return executor;
}
