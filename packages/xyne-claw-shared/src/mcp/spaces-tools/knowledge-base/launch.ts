/**
 * The knowledge base's launch: only the call's environment (spaces-tools/servers.ts callEnvOf),
 * since the MCP service runs its tools in its own process. claw-auth issues the credentials
 * inline: the agent's Spaces token and workspace, as for the xyne-spaces tools, the agent's KB
 * scope (tools.ts kbScopeEnv) and, when the agent reads what its user can, the user's Claw token.
 */
import { BUILTIN_SERVER_CMD, type LaunchSpec } from "../../protocol.js";

export const KNOWLEDGE_BASE_SERVER_TYPE = "knowledge-base";

export function knowledgeBaseLaunch(credentials: Record<string, unknown>): LaunchSpec {
  const s = (k: string): string => (typeof credentials[k] === "string" ? (credentials[k] as string) : "");
  return {
    transport: "stdio",
    cmd: BUILTIN_SERVER_CMD,
    args: ["knowledge-base-server"],
    env: {
      XYNE_SPACES_AGENT_TOKEN: s("agentToken"),
      XYNE_SPACES_WORKSPACE_ID: s("workspaceId"),
      XYNE_KB_SCOPE: s("kbScope"),
      XYNE_SPACES_CLAW_USER_TOKEN: s("clawUserToken"),
    },
  };
}
