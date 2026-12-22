/**
 * Whose a queued message is (lib/message-queue.ts), for the drain that starts it (routes/webhook.ts
 * drainNextQueued): the finishing run's principal is someone else's. It is its sender's, a twin's is its
 * owner's, and an automation the agent runs itself is the agent's.
 */
import { agentPrincipal, userPrincipal } from "../acl/identity.js";
import type { Principal } from "../acl/principal.js";
import { isAgentRunUser } from "./agent-owned-run.js";
import type { QueuedMessage } from "./message-queue.js";

export async function queuedPrincipal(next: QueuedMessage): Promise<Principal> {
  const stored = next.dispatchPayload?.["userId"];
  const owner = next.sessionContext && typeof stored === "string" ? stored : next.userId;
  if (!isAgentRunUser(owner)) return userPrincipal(owner, next.orgId);
  if (!next.orgId) throw new Error(`queued run ${next.eventId} of the agent's own names no org`);
  return agentPrincipal(next.orgId, next.agentSlug, `queued-${next.eventId}`, next.workspaceId);
}
