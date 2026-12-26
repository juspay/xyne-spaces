import { sdlcAgentToolProfile, withSdlcToolsConfig, type AgentToolsConfig } from "xyne-claw-shared";
import { spacesMcpToolNames } from "xyne-claw-shared/mcp/spaces-tool-names";
import { redisService } from "../redis.js";
import { readNote, signNote } from "./session-note.js";

export const SDLC_AGENT_TOOL_PROFILE = sdlcAgentToolProfile(spacesMcpToolNames());

const SDLC_RUN_TTL_SECONDS = 86400;
const sdlcRunKey = (sessionId: string) => `sealed:sdlc-run:${sessionId}`;

/** start-run adds the SDLC tools to the config it sends claw; this lets the MCP gate admit the same run. */
export async function markSdlcRun(sessionId: string, channelId: string): Promise<void> {
  await redisService.getConnection().set(sdlcRunKey(sessionId), signNote(sdlcRunKey(sessionId), channelId), "EX", SDLC_RUN_TTL_SECONDS);
}

/** The hub a run started in, or null when it did not start in one. */
export async function sdlcRunChannelId(sessionId: string): Promise<string | null> {
  const key = sdlcRunKey(sessionId);
  return readNote<string>(key, await redisService.getConnection().get(key).catch(() => null));
}

/** The gate's view of the SDLC tools for a run: the agent's stored selection plus the SDLC profile when the run is in a hub. */
export async function withSdlcRunTools(
  config: AgentToolsConfig | undefined,
  sessionId: string,
): Promise<AgentToolsConfig | undefined> {
  if (!config) return config;
  const isSdlcRun = (await sdlcRunChannelId(sessionId)) !== null;
  return isSdlcRun ? withSdlcToolsConfig(config as Record<string, unknown>, SDLC_AGENT_TOOL_PROFILE) as AgentToolsConfig : config;
}
