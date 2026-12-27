/**
 * The conversation claw-auth starts an agent's own run in, for Spaces' note for that run (`conv`,
 * events.ts mintOwnRunToken). claw-auth computes the same ids: apps/xyne-claw-auth/backend/src,
 * lib/agent-owned-run.ts agentRunConversationId and lib/conversation-kind.ts proactivityConversationId.
 * Both sides' tests pin one example of each (events.test.ts here, conversation-kind.test.ts there).
 */
import { createHash } from 'crypto';

/** A run asked for with `sessionId` at POST /webhook/automation. */
export const automationRunConversation = (sessionId: string): string =>
  `automation-${createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}`;

/** An agent's drafts for one episode (POST /proactivity/draft). */
export const proactivityRunConversation = (episodeId: string, agentSlug: string): string =>
  `proactivity_${episodeId}_${agentSlug}`;
