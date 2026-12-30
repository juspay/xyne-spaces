import { joinTextTemplate } from '@xyne/spec';
import { type UnreadableString } from '@xyne/spec';
import { config } from '@/config/env';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { externalBody, sendExternal } from '@/services/encryption/egress';
import { logger } from '@/utils/logger';
import { proactivityRunConversation } from '@/claw/ownRunConversation';
import { serviceAuthHeaders } from '@/auth/core/s2s/serviceAssertion';
import { ownRunNotes } from '@/services/clawAgentService';
import type { AgentCard, DraftContext, Snapshot } from './types';

export interface DraftRequest {
  episodeId: string;
  workspaceId: string;
  channelId: string;
  /** The thread the answer would go in. */
  conversationId: string;
  agent: AgentCard;
  snapshot: Snapshot;
  /** Labels of the asked messages to answer. */
  answer: string[];
  /** Why the episode passed, for the run's own record. */
  why: string;
  /** Handed back with the draft. */
  context: DraftContext;
  /** It was already answered in the thread: reply only with what that answer leaves out. */
  onlyAdd?: boolean;
  /** The last draft was too long to post: the same answer, shorter. */
  shorter?: boolean;
}

/**
 * What claw-auth's standard result handler forwards: the draft, never a posted message,
 * with its sources already linked in the text.
 */
export interface DraftResult {
  sessionId?: string;
  status: 'completed' | 'failed';
  /** The answer, or empty when the agent found nothing worth saying. */
  result?: string;
  error?: string;
  toolsUsed?: string[];
}

/** The draft's context rides in its callback URL: the forward carries only the result. */
export const encodeDraftContext = (context: DraftContext): string =>
  Buffer.from(JSON.stringify(context)).toString('base64url');

export function decodeDraftContext(value: unknown): DraftContext | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as DraftContext;
  } catch {
    return null;
  }
}

/**
 * The task, as a tagged run gets it: the question as the asker wrote it. claw-auth adds
 * the thread as context, and the run's skill says how to answer unprompted.
 */
const buildTask = async ({ snapshot, answer, onlyAdd, shorter, workspaceId }: DraftRequest): Promise<string | UnreadableString> => {
  // A rewrite: the thread already has an answer, so say only what it leaves out. Or the
  // first answer was too long to post as a chat reply.
  const note = onlyAdd
    ? `\n\n(This is already answered in the thread. Reply only with what that answer leaves out, without repeating any of it, or with nothing.)`
    : shorter
      ? `\n\n(Your last answer was too long to post. Give the same answer as a short chat reply: at most three sentences, no headings or sections.)`
      : '';
  const texts = snapshot.asked.filter((m) => answer.includes(m.label)).map((m) => m.text);
  if (texts.every((text) => typeof text === 'string')) return `${texts.join('\n\n')}${note}`;
  // The question is the asker's sealed text, as plain text: built as one value next to the
  // plaintext (the egress gateway opens only whole values).
  const parts = texts.flatMap((text, index) => [
    ...(index > 0 ? ['\n\n'] : []),
    typeof text === 'string' ? text : { sealed: text.content, steps: ['stripHtml' as const] },
  ]);
  const result = await composeSafe(
    { template: joinTextTemplate, inputs: { parts: note ? [...parts, note] : parts } },
    { workspaceId }
  );
  if (result.unchanged) throw new Error('proactivity task: compose returned unchanged without a current value');
  return result.value;
};

/**
 * Ask claw-auth for a draft from `agent`. It runs the agent read-only, as its own bot,
 * and calls back with the draft instead of posting it. False when it couldn't start.
 */
export async function requestDraft(request: DraftRequest): Promise<{ sessionId: string } | null> {
  const callbackUrl =
    `${config.xyneClaw.callbackUrl.replace(/\/$/, '')}/api/internal/proactivity/draft/` +
    `${encodeURIComponent(request.episodeId)}/${encodeURIComponent(request.agent.slug)}` +
    `?context=${encodeDraftContext(request.context)}`;
  try {
    const draftPath = '/claw/api/v1/proactivity/draft';
    const [task, notes] = await Promise.all([
      buildTask(request),
      ownRunNotes(
        request.workspaceId,
        request.agent.slug,
        { channel: request.channelId, thread: request.conversationId },
        undefined,
        proactivityRunConversation(request.episodeId, request.agent.slug)
      ),
    ]);
    const draftBody = externalBody({
      agentSlug: request.agent.slug,
      agentUserId: request.agent.userId,
      workspaceId: request.workspaceId,
      channelId: request.channelId,
      conversationId: request.conversationId,
      episodeId: request.episodeId,
      task,
      senderName: request.snapshot.askerName,
      channelName: request.snapshot.channelName,
      onlyAdd: request.onlyAdd === true,
      why: request.why,
      callbackUrl,
      ...notes.body,
    });
    const headers = {
      ...serviceAuthHeaders('xyne-claw-auth', 'POST', `${config.xyneClaw.authUrl}${draftPath}`, draftBody),
      ...notes.headers,
    };
    // Through the egress gateway (claw-spaces target) when it is on: a sealed task is opened only there.
    const { status, body: reply } = await sendExternal({
      operation: 'proactivity:draft',
      inCluster: true,
      direct: { url: `${config.xyneClaw.authUrl}${draftPath}`, headers },
      // As text, so what is sent is the string the headers sign.
      body: draftBody,
      rawBody: true,
      workspaceId: request.workspaceId,
      timeoutMs: 15_000,
    });
    const body = (reply && typeof reply === 'object' ? reply : null) as {
      success?: boolean;
      sessionId?: string;
      error?: string;
    } | null;
    const ok = status >= 200 && status < 300;
    if (!ok || !body?.success || !body.sessionId) {
      logger.warn('[Proactivity] draft request refused', {
        episodeId: request.episodeId,
        agent: request.agent.slug,
        status,
        error: body?.error,
      });
      return null;
    }
    return { sessionId: body.sessionId };
  } catch (error) {
    logger.warn('[Proactivity] draft request failed', {
      episodeId: request.episodeId,
      agent: request.agent.slug,
      error,
    });
    return null;
  }
}

/** One agent's run for a question, as claw-auth kept it. */
export interface StoredDraft {
  agentSlug: string;
  /** The run's own conversation, where the reader's browser opens its sealed texts. */
  conversationId: string | null;
  status: string;
  /** The task it was given: the prompt, with the conversation. */
  task: string;
  result: string | null;
  error: string | null;
  model: string | null;
  totalMs: number | null;
  toolCalls: Array<{
    toolName: string;
    args: string;
    result: string;
    isError: boolean;
    durationMs: number | null;
  }>;
  startedAt: string;
  completedAt: string | null;
}

/**
 * What each agent wrote for a question. The text lives only in the agents' runs in
 * claw-auth; the caller checks the reader may see the channel.
 */
export async function fetchDrafts(episodeId: string, channelId: string): Promise<StoredDraft[]> {
  const url = new URL(
    `${config.xyneClaw.authUrl}/claw/api/v1/proactivity/episodes/${encodeURIComponent(episodeId)}/drafts`
  );
  url.searchParams.set('channelId', channelId);
  const response = await fetch(url, {
    headers: serviceAuthHeaders('xyne-claw-auth', 'GET', url.toString()),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await response.json().catch(() => null)) as {
    success?: boolean;
    data?: StoredDraft[];
  } | null;
  if (!response.ok || !body?.success) throw new Error(`drafts lookup failed: ${response.status}`);
  return body.data ?? [];
}
