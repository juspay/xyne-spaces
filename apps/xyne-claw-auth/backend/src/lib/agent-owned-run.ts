/**
 * A run the agent itself owns: no person is in it. Spaces automations fire on events nobody
 * triggered, so their runs are the agent's (routes/webhook.ts handleAutomationWebhook).
 *
 * Its user is "agent", the vault's agent scope (claw-encryption credentials.rs AGENT_OWNER):
 * the data plane starts it without a person's approval (devices.rs check_run_start), and it can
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

/** What a run's session (session-context.ts) says about who started it. */
export interface RunOwnership {
  senderId?: string | undefined;
  isAutomation?: boolean | undefined;
  resolveMentions?: boolean | undefined;
  externalResultCallback?: unknown;
  isExperiment?: boolean | undefined;
  triggerSource?: string | undefined;
}

/**
 * Whether a run uses Spaces with the agent's own access: an automation, a schedule, an experiment's
 * turn, an answer nobody asked for, or a request from outside Spaces. Any other run is a person's.
 */
export function usesAgentAccess(run: RunOwnership): boolean {
  return (
    isAgentRunUser(run.senderId) ||
    run.isAutomation === true ||
    run.resolveMentions === true ||
    !!run.externalResultCallback ||
    run.isExperiment === true ||
    !["spaces", "chat", undefined].includes(run.triggerSource)
  );
}
