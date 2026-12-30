import { MessageType } from '@xyne/shared';
import { config } from '@/config/env';
import { redisService } from './redisService';
import { clawDelegationHeaders } from '@/auth/core/tokens/clawDelegationToken';
import { serviceAuthHeaders } from '@/auth/core/s2s/serviceAssertion';

/**
 * Clear every in-flight agent-progress signal for a conversation and broadcast
 * `done` to all subscribers, so the "agent working" pill / Stop button disappears
 * immediately and in sync across every open view of the thread.
 *
 * Keyed by agentUserId (the Redis hash field), reusing each stored payload so the
 * client computes the same key and drops the matching entry.
 */
export async function clearConversationAgentProgress(
  workspaceId: string,
  conversationId: string,
  channelId: string,
  /** Limit the clear to these agents (hash fields); every agent when omitted. */
  onlyAgentUserIds?: readonly string[],
): Promise<void> {
  const key = agentProgressKey(workspaceId, conversationId);
  const raw = await redisService.getAllHashFields(key);
  const fields = Object.keys(raw).filter(field => !onlyAgentUserIds || onlyAgentUserIds.includes(field));
  if (fields.length === 0) return;

  for (const agentUserId of fields) {
    let stored: Record<string, unknown> = {};
    try {
      stored = JSON.parse(raw[agentUserId]) as Record<string, unknown>;
    } catch {
      /* malformed field — still broadcast a best-effort done below */
    }
    // Write the session-scoped tombstone so any straggler `working` events from
    // this cancelled run are suppressed by the agentProgress endpoint and never
    // repopulate the hash (which would cause a ghost spinner on the next rehydrate).
    const storedSessionId = typeof stored.sessionId === 'string' ? stored.sessionId : null;
    if (storedSessionId) {
      await redisService.set(agentProgressDoneKey(workspaceId, storedSessionId), new Date().toISOString(), 120);
    }
    const payload = { ...stored, conversationId, channelId, agentUserId, status: 'done', timestamp: new Date().toISOString() };
    await redisService.broadcastMessageToSession(channelId, {
      messageId: `agent_progress_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      conversationId,
      senderId: agentUserId,
      senderName: String(stored.agentSlug ?? ''),
      content: JSON.stringify({ type: 'agent_progress', data: payload }),
      msgType: MessageType.SYSTEM,
      createdAt: new Date(),
    });
  }
  await redisService.deleteHashField(key, fields);
}

/** The runs currently showing a "working" pill on a conversation, one per agent. */
export async function listConversationAgentProgress(
  workspaceId: string,
  conversationId: string,
): Promise<Array<{ agentUserId: string; agentSlug: string | null; sessionId: string | null }>> {
  const raw = await redisService.getAllHashFields(agentProgressKey(workspaceId, conversationId));
  return Object.entries(raw).map(([agentUserId, value]) => {
    let stored: Record<string, unknown> = {};
    try {
      stored = JSON.parse(value) as Record<string, unknown>;
    } catch {
      /* malformed field — reported with no slug or session */
    }
    return {
      agentUserId,
      agentSlug: typeof stored.agentSlug === 'string' ? stored.agentSlug : null,
      sessionId: typeof stored.sessionId === 'string' ? stored.sessionId : null,
    };
  });
}

/** Ask xyne-claw-auth to cancel an agent's in-flight run, as `userId`. */
export function requestClawAgentCancel(params: {
  conversationId: string;
  agentSlug: string;
  userId: string;
  /** The run to cancel, when the caller knows it. */
  sessionId?: string;
}): Promise<globalThis.Response> {
  const url = `${config.xyneClaw.authUrl}/claw/api/v1/agent-chat/${encodeURIComponent(params.agentSlug)}/chat/cancel`;
  const body = JSON.stringify({
    conversationId: params.conversationId,
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
  });
  return fetch(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // The user comes from the delegation token; claw-auth ignores x-user-id.
        ...clawDelegationHeaders(params.userId, { method: 'POST', url, body }),
        ...serviceAuthHeaders('xyne-claw-auth', 'POST', url, body),
      },
      body,
    },
  );
}

/**
 * Read-side of the ephemeral "agent is working" signal.
 *
 * xyne-claw-auth writes one hash field per running agent to
 * `agent_progress:conversation:<workspaceId>:<id>` (see chatController.publishAgentProgress). This
 * module is the single reader of that hash, shared by the HTTP rehydrate
 * endpoint (old clients) and the socket snapshot (`agent_progress_sync`), so
 * the two can never disagree on what "running" means.
 */

export type AgentProgressEntry = Record<string, unknown>;

// Both ids come from the app's request, so each key is also bound to the workspace of whoever is asking.
export const agentProgressKey = (workspaceId: string, conversationId: string): string =>
  `agent_progress:conversation:${workspaceId}:${conversationId}`;

export const agentProgressDoneKey = (workspaceId: string, sessionId: string): string =>
  `agent_progress_done_session:${workspaceId}:${sessionId}`;

/**
 * Current in-flight entries for a conversation — latest state only, one per
 * running agent. Entries whose run already emitted `done` (tombstoned) and
 * malformed fields are dropped and proactively deleted from the hash.
 */
export async function readAgentProgress(workspaceId: string, conversationId: string): Promise<AgentProgressEntry[]> {
  const key = agentProgressKey(workspaceId, conversationId);
  const raw = await redisService.getAllHashFields(key);

  // Parse all entries first, separating malformed ones immediately.
  const parsed: Array<{ field: string; entry: AgentProgressEntry }> = [];
  const staleFields: string[] = [];
  for (const [field, v] of Object.entries(raw)) {
    try {
      parsed.push({ field, entry: JSON.parse(v) as AgentProgressEntry });
    } catch {
      staleFields.push(field);
    }
  }

  // Tombstone check — batch all Redis GETs in parallel (1 RTT regardless of N agents).
  // Tombstone is set BEFORE hash-delete and BEFORE the done WebSocket event is broadcast,
  // so any read that fires after a done sees an authoritative empty/filtered result.
  const tombstoneResults = await Promise.all(
    parsed.map(({ entry }) => {
      const sid = typeof entry.sessionId === 'string' ? entry.sessionId : null;
      return sid ? redisService.get(agentProgressDoneKey(workspaceId, sid)) : Promise.resolve(null);
    }),
  );

  const data: AgentProgressEntry[] = [];
  for (let i = 0; i < parsed.length; i++) {
    if (tombstoneResults[i]) {
      staleFields.push(parsed[i].field); // done — proactively clean up
    } else {
      data.push(parsed[i].entry);
    }
  }

  // Proactively delete stale fields so they don't accumulate in the hash.
  if (staleFields.length > 0) {
    await redisService.deleteHashField(key, staleFields).catch(() => { /* non-fatal */ });
  }
  return data;
}
