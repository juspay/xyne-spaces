import { redisService } from "../redis.js";

/**
 * Whether a run has used its person's own connection (their mail, drive, repos: a stored
 * connection of theirs, not the agent's, the org's or the ambient Spaces session). Once it has,
 * what it read may be theirs alone, so the bot's own send tool (BOT_SEND_TOOLS) is a write for
 * the rest of the run: an approval card, never a post on its own to another channel or person.
 *
 * Kept in Redis by session for as long as a run lives, set before the tool call that uses the
 * connection runs, so a later send in the same run always sees it.
 */
const KEY = (sessionId: string) => `claw:run:used-personal-connection:${sessionId}`;
const TTL_SECONDS = 31 * 3600;

/** The bot's own send tool on the Spaces servers (and its legacy name). */
export const BOT_SEND_TOOLS: ReadonlySet<string> = new Set(["apps-send-message", "spaces-send-message"]);
const BOT_SEND_SERVERS: ReadonlySet<string> = new Set(["xyne-spaces-app-tools", "xyne-spaces"]);

export function isBotSend(serverType: string, tool: string): boolean {
  return BOT_SEND_SERVERS.has(serverType) && BOT_SEND_TOOLS.has(tool);
}

export async function markPersonalConnectionUsed(sessionId: string): Promise<void> {
  await redisService.getConnection().set(KEY(sessionId), "1", "EX", TTL_SECONDS);
}

/** True when the run used its person's own connection, or when that can't be read: a send then asks. */
export async function usedPersonalConnection(sessionId: string): Promise<boolean> {
  try {
    return (await redisService.getConnection().get(KEY(sessionId))) !== null;
  } catch {
    return true;
  }
}
