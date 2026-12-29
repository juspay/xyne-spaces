/**
 * A run the agent itself owns: no person is in it. Spaces automations fire on events nobody
 * triggered, so their runs are the agent's (routes/webhook.ts handleAutomationWebhook).
 *
 * Its user is "agent", the vault's agent scope (claw-encryption credentials.rs AGENT_OWNER):
 * the data plane starts it without a person's approval, on Spaces' note that one of its events did
 * (devices.rs check_own_run; `spacesAgent` in the session, the queues and a retry), and it can
 * reach only what the agent owns: its own provider credentials or the platform key, and Spaces
 * as the agent's bot. Never a person's keys or history.
 */
import { createHash } from "node:crypto";

export const AGENT_RUN_USER = "agent";

export function isAgentRunUser(userId: string | undefined | null): boolean {
  return userId === AGENT_RUN_USER;
}

/** The run's own conversation, one per automation step: never a person's thread or its history. */
export function agentRunConversationId(sessionId: string): string {
  return `automation-${createHash("sha256").update(sessionId).digest("hex").slice(0, 32)}`;
}

/** A conversation the agent holds with a caller across turns (lib/agent-conversation.ts): one stable id per key, so its history resumes. */
export function agentConversationId(conversationKey: string): string {
  return `agent-${createHash("sha256").update(conversationKey).digest("hex").slice(0, 32)}`;
}
