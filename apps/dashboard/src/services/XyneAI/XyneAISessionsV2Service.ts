/**
 * Service layer for Ask AI v2 session API calls (xyne-claw backed).
 * Proxies through the Spaces backend to xyne-claw-auth conversation APIs.
 */

import { normalizeAssistantParts, type FlowDefinition } from '@xyne/shared';
import { apiInstance } from '../clients/apiClient';
import { CLAW_API_BASE, openClawRunText, openClawTexts } from '../claw/clawRequest';
import { clawForkSignature, sealedClawCreate, withSealedClawTexts } from '../claw/clawDevice';
import { logger, Event as LogEvent } from '../../utils/logger';
import { z } from 'zod';
import {
  chatTitleText,
  checkedAnswers,
  openChatTitles,
  TransitHistory,
  TransitMessage,
  TransitReader,
} from '../../../../../packages/xyne-claw-shared/browser/transit';
import { isSealedText } from '../../../../../packages/xyne-claw-shared/browser/device';
import { hasAnyMarker } from '../../../../../packages/xyne-claw-shared/src/text-refs';
import type {
  ConversationHistory as ConversationHistoryType,
  Message,
  PendingAction,
  ToolInvocation,
  DebugArtifactBundle,
  DebugEventRecord,
  ReactArtifactManifest,
} from '../../components/Chat/XyneAISidebar/utils/XyneAITypes';
import type { AttachedContextItem } from '../../components/Chat/XyneAISidebar/components/ContextPickerPanel';
import { registerClawIcons } from '../../components/Chat/XyneAISidebar/utils/clawCitationUrl';
import { getPendingActionId, getStoredPendingActionResolution } from './XyneAIPendingActionStore';
import { getAskAIErrorInfo } from '../../utils/askAIErrorMapping';

// ============================================================================
// Claw API response types
// ============================================================================

interface ClawConversationSummary {
  /** Unique per row: the conversation id, or `<id>:<agent>` for a per-agent row. */
  rowId: string;
  conversationId: string;
  title: string;
  titleGenerated?: boolean;
  pinned?: boolean;
  messageCount: number;
  lastMessageAt: string;
  /** The agent to open and continue the conversation with. */
  agentSlug: string;
  /** Every agent that answered, in first-use order. */
  agentSlugs: string[];
  /** Null when unfiled; absent from backends older than XYNE-66809. */
  projectId?: string | null;
}

interface ClawConversationListResponse {
  success: boolean;
  data: ClawConversationSummary[];
  nextCursor?: string | null;
  agents?: AgentConversationCount[];
  projectCounts?: Record<string, number>;
}

/** An agent in the user's history and how many conversations it is in. */
export interface AgentConversationCount {
  slug: string;
  count: number;
}

export interface V2ConversationListQuery {
  /** Keep only the conversations this agent answered in. */
  agentSlug?: string | null;
  /** Title search. */
  q?: string;
  /** `nextCursor` of the previous page. */
  cursor?: string | null;
  /** Rows per page; the server defaults to 50. */
  limit?: number;
  /** A project id to list, or `'none'` for unfiled chats. Filtered server-side
   *  inside the query, so paging stays correct. */
  projectId?: string | null;
}

export interface V2ConversationPage {
  conversations: ConversationHistoryType[];
  /** Null on the last page. */
  nextCursor: string | null;
  /** Every agent in the history — the agent filter's options. */
  agents: AgentConversationCount[];
  /** Chats per project, keyed by project id. Not narrowed by `projectId`:
   *  the sidebar shows every project's total while one of them is open. */
  projectCounts: Record<string, number>;
}

interface ClawChatMessage {
  id: string;
  conversationId: string;
  agentSlug: string;
  userId: string;
  role: 'user' | 'assistant';
  content: string;
  status: string;
  createdAt: string;
  /** Tree parent — set by claw-auth's branching path. Null/undefined on
   *  legacy rows written before branching landed; we fall back to
   *  chronological order in that case. */
  parentId?: string | null;
  reasoning?: string;
  /** The assistant turn in order — thinking, text and tool calls (newer turns). */
  parts?: unknown;
  pendingActions?: PendingAction[];
  followUpSuggestions?: string[];
  /** Assistant rows: how long the run took, start to finish. */
  durationMs?: number;
  attachments?: Array<{
    id: string;
    mimeType: string;
    originalFilename: string;
    width: number | null;
    height: number | null;
    /** Allowlisted by claw-auth's serializer — currently only `reactArtifact`. */
    metadata?: { reactArtifact?: ReactArtifactManifest };
  }>;
  /** Context the user attached to this turn, persisted by claw-auth on the user
   *  message. Rendered read-only in the transcript. Absent on assistant/legacy rows. */
  attachedContext?: AttachedContextItem[];
  /** FlowUI artifact cards, re-tokenized by the Spaces proxy. */
  uiFlows?: FlowDefinition[];
}

interface ClawMessagesResponse {
  success: boolean;
  data: ClawChatMessage[];
  /** Set here, not by the server: Claw wouldn't open this chat's sealed text for this browser
   *  (not approved), so its answers still hold markers (openTransitHistory). */
  historyLocked?: boolean;
  toolInvocations?: unknown[];
  invocationsByMsgId?: Record<string, unknown[]>;
  /** Claw transit runs: the run's citation tokens per assistant message, for the check the
   *  browser runs once it has opened the answer. */
  citationTokensByMsgId?: Record<string, string[]>;
  /** De-duplicated brand-icon registry: `iconKey` → inline `data:` SVG URI.
   *  Each unique icon ships once here instead of being repeated on every
   *  citation; chips resolve it via `resolveCitationIconUrl`. */
  icons?: Record<string, string>;
  /** assistantMsgId → AgentRun.sessionId, for branching-safe debugger pairing. */
  runByMsgId?: Record<string, string>;
  /** assistantMsgId → { rating, comment } for the run that produced it. Seeds
   *  the 👍/👎 thumb state on reload (ratings persist to agent_runs.rating). */
  ratingByMsgId?: Record<string, { rating: 'up' | 'down' | null; comment: string | null }>;
}

// ============================================================================
// API functions
// ============================================================================

/**
 * One page of the user's chat history across EVERY agent — the list the AI
 * screen, the sidebar and the overlay share. Newest first, 50 rows a page
 * with every pinned chat on the first; a chat the user switched agents in is
 * one row naming every agent. Filter and search run on the server so they
 * reach chats that are not loaded yet.
 */
export async function fetchV2Conversations(
  query: V2ConversationListQuery = {},
): Promise<V2ConversationPage> {
  const params = new URLSearchParams({ allAgents: '1' });
  if (query.agentSlug) params.set('agentSlug', query.agentSlug);
  if (query.q) params.set('q', query.q);
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.limit) params.set('limit', String(query.limit));
  if (query.projectId) params.set('projectId', query.projectId);
  const response = await apiInstance.get<ClawConversationListResponse>(
    `/xyne-ai/v2/conversations?${params.toString()}`,
  );

  if (!response.data.success || !response.data.data) {
    return { conversations: [], nextCursor: null, agents: [], projectCounts: {} };
  }

  return {
    conversations: response.data.data.map(conv => ({
      // rowId is unique even when a non-chat thread lists once per agent.
      id: conv.rowId,
      sessionId: conv.conversationId,
      ...listedTitle(conv.title, conv.titleGenerated === true),
      channelId: '',
      isStarred: conv.pinned === true,
      lastUpdated: new Date(conv.lastMessageAt),
      createdAt: new Date(conv.lastMessageAt),
      messages: [],
      agentSlug: conv.agentSlug,
      agentSlugs: conv.agentSlugs,
      projectId: conv.projectId ?? null,
    })),
    nextCursor: response.data.nextCursor ?? null,
    agents: response.data.agents ?? [],
    projectCounts: response.data.projectCounts ?? {},
  };
}

/** The task of a chat started by a Spaces message: it names the message, not what it says. */
const MESSAGE_TASK = /^Reply to message \S+ in this conversation\.$/;

/** A row's title. A sealed one reads as an untitled chat until openV2Titles has opened it. */
function listedTitle(
  title: string,
  generated: boolean,
): Pick<ConversationHistoryType, 'title' | 'titleGenerated' | 'sealedTitle'> {
  const text = chatTitleText(title);
  return {
    title: MESSAGE_TASK.test(text) ? 'Conversation in Spaces' : text || 'New Chat',
    titleGenerated: generated && Boolean(text),
    ...(!text && isSealedText(title) ? { sealedTitle: { marker: title, generated } } : {}),
  };
}

/** Opens the sealed titles of these rows, in one request; true when it opened any. */
export function openV2Titles(rows: ConversationHistoryType[]): Promise<boolean> {
  return openChatTitles(
    `${CLAW_API_BASE}/api/v1/agent-chat`,
    rows.map(row => ({
      conversationId: row.sessionId,
      title: row.sealedTitle?.marker ?? '',
      agentSlugs: row.agentSlugs ?? [],
    })),
  );
}

/** `row` with its sealed title, once opened. */
export function withOpenedTitle(row: ConversationHistoryType): ConversationHistoryType {
  const { sealedTitle, ...rest } = row;
  if (!sealedTitle || !chatTitleText(sealedTitle.marker)) return row;
  return { ...rest, ...listedTitle(sealedTitle.marker, sealedTitle.generated) };
}

/** A claw history transit can open: messages carry their agent (a chat can switch agents). */
const ClawTransitHistory = TransitHistory.extend({
  success: z.literal(true),
  data: z.array(TransitMessage.extend({ agentSlug: z.string().nullish() })),
});

/** An opened card takes the action token the Spaces proxy minted on its sealed copy. */
function withFlowTokens(
  opened: ClawChatMessage,
  sealed: ClawChatMessage | undefined,
): ClawChatMessage {
  if (!opened.uiFlows) return opened;
  const uiFlows = opened.uiFlows.map((flow, i) => {
    const token = sealed?.uiFlows?.[i]?.data?.['__xyneFlowToken'];
    return token ? { ...flow, data: { ...flow.data, ['__xyneFlowToken']: token } } : flow;
  });
  return { ...opened, uiFlows };
}

/**
 * Claw transit runs (packages/xyne-claw-shared/browser/transit.ts) store answers and tool cards
 * as markers. Open them per agent (each agent's references are its own), then check each
 * answer's citations as the runtime does on plain text. History without markers is unchanged.
 */
async function openTransitHistory(
  conversationId: string,
  history: ClawMessagesResponse,
  defaultAgentSlug: string,
): Promise<ClawMessagesResponse> {
  // A rating's comment is a stored text of its own, not the chat's.
  const ratings = await openClawTexts({ ...(history.ratingByMsgId ?? {}) });
  if (
    !JSON.stringify(history).includes('⟦ref:') ||
    !ClawTransitHistory.safeParse(history).success
  ) {
    return { ...history, ratingByMsgId: ratings };
  }
  const messages = new Map(history.data.map(m => [m.id, m]));
  const invocations: Record<string, unknown[]> = { ...(history.invocationsByMsgId ?? {}) };
  let locked = false;
  for (const slug of new Set(history.data.map(m => m.agentSlug || defaultAgentSlug))) {
    const mine = history.data.filter(m => (m.agentSlug || defaultAgentSlug) === slug);
    const part = {
      messages: mine,
      invocations: Object.fromEntries(
        mine.flatMap(m => (invocations[m.id] ? [[m.id, invocations[m.id]]] : [])),
      ),
    };
    if (!JSON.stringify(part).includes('⟦ref:')) continue;
    const reader = new TransitReader(
      `${CLAW_API_BASE}/api/v1/agent-chat/${encodeURIComponent(slug)}/chat`,
      {},
    );
    try {
      const opened = await reader.openMarkers(conversationId, part);
      for (const m of opened.messages) messages.set(m.id, withFlowTokens(m, messages.get(m.id)));
      Object.assign(invocations, opened.invocations);
    } catch (err) {
      locked = true;
      logger.warn(LogEvent.FRONTEND_ERROR, {
        type: 'claw_transit_history',
        message: `[XyneAISessionsV2] transit history not opened for ${slug}`,
        context: [String(err)],
      });
    }
  }
  const opened = history.data.map(original => messages.get(original.id) ?? original);
  const answers = checkedAnswers({
    data: opened,
    invocationsByMsgId: invocations,
    citationTokensByMsgId: history.citationTokensByMsgId,
  });
  return {
    ...history,
    data: opened.map(m => {
      const content = answers.get(m.id);
      return content === undefined ? m : { ...m, content };
    }),
    ...(history.invocationsByMsgId ? { invocationsByMsgId: invocations } : {}),
    ...(history.ratingByMsgId ? { ratingByMsgId: ratings } : {}),
    ...(locked ? { historyLocked: true } : {}),
  };
}

/** An answer whose sealed text this browser may not open yet: the card approves it, then reloads. */
const HISTORY_LOCKED: NonNullable<Message['errorInfo']> = {
  code: 'CLAW_HISTORY_LOCKED',
  title: 'Approve this browser to read this chat',
  message: 'Claw opens your chat history only in browsers you approved with your passkey.',
  retryable: false,
};

/** An answer whose sealed text Claw no longer has. */
const MESSAGE_GONE: NonNullable<Message['errorInfo']> = {
  code: 'CLAW_MESSAGE_UNAVAILABLE',
  title: 'Message no longer available',
  message: "This answer's text can't be opened any more.",
  retryable: false,
};

/** The conversation's message texts this browser opened from markers, by message id (a share sends them). */
export async function fetchOpenedMessageTexts(
  conversationId: string,
  agentSlug: string,
): Promise<Record<string, string>> {
  const { data } = await apiInstance.get<ClawMessagesResponse>(
    `/xyne-ai/v2/conversations/${conversationId}/messages?agentSlug=${encodeURIComponent(agentSlug)}&scope=conversation`,
  );
  const opened = await openTransitHistory(conversationId, data, agentSlug);
  const before = new Map((data.data ?? []).map(m => [m.id, m.content]));
  return Object.fromEntries(
    (opened.data ?? []).flatMap(m =>
      typeof m.content === 'string' && m.content !== before.get(m.id) ? [[m.id, m.content]] : [],
    ),
  );
}

/**
 * Fetch messages for a specific conversation from claw.
 * Maps claw message format to the frontend Message type.
 * @param agentSlug - Optional agent slug to fetch messages for a specific agent.
 */
export async function fetchV2ConversationMessages(
  conversationId: string,
  agentSlug?: string | null,
  urlOverride?: string,
): Promise<Message[]> {
  const effectiveAgentSlug = agentSlug ?? 'ask-ai';
  // scope=conversation: every agent's turns. The user can switch agents
  // mid-chat, and every caller here (thread load, post-turn refresh) renders
  // or replaces the WHOLE thread — an agent-only read would drop the other
  // agents' turns. For a chat that never switched it returns the same rows.
  const url =
    urlOverride ??
    `/xyne-ai/v2/conversations/${conversationId}/messages?agentSlug=${encodeURIComponent(effectiveAgentSlug)}&scope=conversation`;
  const fetched = await apiInstance.get<ClawMessagesResponse>(url);
  const response = {
    ...fetched,
    data: await openTransitHistory(conversationId, fetched.data, effectiveAgentSlug),
  };

  if (!response.data.success || !response.data.data) {
    return [];
  }

  const allToolInvocations = (response.data.toolInvocations || []) as Array<{
    toolName: string;
    args: Record<string, unknown>;
    result?: string;
    status: 'running' | 'completed' | 'error';
    durationMs: number;
    toolCallId?: string;
    startedAt?: string;
    isError?: boolean;
    citations?: ToolInvocation['citations'];
    parentToolCallId?: string;
    subagentName?: string;
  }>;

  // Map tool invocations from the response onto assistant messages.
  // The claw-auth messages endpoint returns invocationsByMsgId — a
  // Record<assistantMessageId, ToolInvocation[]> that pairs tool calls
  // with the assistant response they produced (by chronological order).
  // When that mapping is absent we fall back to the old time-window heuristic.

  // Pair tool invocations with the assistant message they produced.
  // The claw-auth /messages endpoint returns invocationsByMsgId — a
  // Record<assistantMessageId, ToolInvocation[]> — when available.
  // Otherwise we fall back to time-window heuristics.
  const invocationsByMsgId =
    (response.data.invocationsByMsgId as Record<string, ToolInvocation[]> | undefined) || undefined;

  // Stash the payload's de-duplicated icon bytes before mapping messages, so
  // citation chips (which carry only `iconKey`) can resolve their brand icon.
  registerClawIcons(response.data.icons);

  const runByMsgId = response.data.runByMsgId || undefined;
  const ratingByMsgId = response.data.ratingByMsgId || undefined;

  // Backend now writes parentId on every chat_messages row (branching tree).
  // Check whether ANY row in this conversation has a non-null parentId — if
  // so, we trust the backend's tree fully. Otherwise the conversation is
  // legacy (pre-branching) and we fall back to chronological pairing so the
  // existing UI's branch-disabled gate (every message has parentId=null)
  // continues to work and old threads still render.
  const hasBackendParentId = response.data.data.some(
    m => typeof m.parentId === 'string' && m.parentId.length > 0,
  );

  const mappedMessages = response.data.data.map((msg, index, arr) => {
    const isUser = msg.role === 'user';

    // Branching: prefer the backend's parentId — chronological order does
    // NOT match tree order once a user has multiple assistant siblings.
    // Legacy fallback keeps unmigrated conversations rendering as a list.
    const parentId = hasBackendParentId
      ? (msg.parentId ?? null)
      : index > 0
        ? arr[index - 1]!.id
        : null;

    // For assistant messages, find tool invocations that were started just before this message was created
    // Tool invocations should be associated with the assistant response they helped generate
    let msgToolInvocations: ToolInvocation[] = [];
    if (!isUser) {
      if (invocationsByMsgId && msg.id in invocationsByMsgId) {
        // claw-auth already paired them for us
        msgToolInvocations = (invocationsByMsgId[msg.id] ?? []).map(inv => ({
          toolName: inv.toolName,
          args: inv.args,
          status: inv.status,
          durationMs: inv.durationMs,
          toolCallId: inv.toolCallId ?? `call-${Math.random().toString(36).slice(2)}`,
          ...(inv.result !== undefined && { result: inv.result }),
          ...(inv.isError !== undefined && { isError: inv.isError }),
          ...(inv.citations !== undefined && { citations: inv.citations }),
          ...(inv.parentToolCallId !== undefined && { parentToolCallId: inv.parentToolCallId }),
          ...(inv.subagentName !== undefined && { subagentName: inv.subagentName }),
          ...(inv.startedAt !== undefined && { startedAt: inv.startedAt }),
        }));
      } else if (allToolInvocations.length > 0) {
        const msgCreatedAt = new Date(msg.createdAt).getTime();

        // Find tool invocations that were started before this message was created
        // and after the previous user message (if any)
        const prevUserMsg = arr
          .slice(0, index)
          .reverse()
          .find(m => m.role === 'user');
        const prevUserTime = prevUserMsg ? new Date(prevUserMsg.createdAt).getTime() : 0;

        msgToolInvocations = allToolInvocations
          .filter(inv => {
            const toolStartedAt = inv.startedAt ? new Date(inv.startedAt).getTime() : 0;
            // Tool was started after the previous user message and before this assistant message
            return toolStartedAt > prevUserTime && toolStartedAt <= msgCreatedAt;
          })
          .map(inv => {
            const baseInvocation: ToolInvocation = {
              toolName: inv.toolName,
              args: inv.args,
              status: inv.status,
              durationMs: inv.durationMs,
              toolCallId: inv.toolCallId ?? `call-${Math.random().toString(36).slice(2)}`,
            };

            // Only add optional properties if they exist
            if (inv.result !== undefined) baseInvocation.result = inv.result;
            if (inv.isError !== undefined) baseInvocation.isError = inv.isError;
            if (inv.citations !== undefined) baseInvocation.citations = inv.citations;
            if (inv.parentToolCallId !== undefined)
              baseInvocation.parentToolCallId = inv.parentToolCallId;
            if (inv.subagentName !== undefined) baseInvocation.subagentName = inv.subagentName;

            return baseInvocation;
          });
      }
    }

    const pendingActions = (msg.pendingActions ?? []).map((action, actionIndex) => {
      const actionId = getPendingActionId(conversationId, msg.id, action, actionIndex);
      const resolution = action.resolution ?? getStoredPendingActionResolution(actionId);
      return { ...action, id: actionId, ...(resolution && { resolution }) };
    });

    // A turn Claw refused for want of this browser's approval is stored as failed, with the
    // reason as its text: show it as the live turn showed it, the card with the approve button.
    const approvalFailure =
      !isUser && msg.status === 'failed' ? getAskAIErrorInfo(msg.content) : undefined;
    // An answer still holding markers after openTransitHistory: locked for this browser, or gone.
    const unopened = !isUser && msg.status !== 'failed' && msg.content.includes('⟦ref:');
    const errorInfo =
      approvalFailure?.code === 'CLAW_DEVICE_REQUIRED'
        ? approvalFailure
        : unopened
          ? response.data.historyLocked
            ? HISTORY_LOCKED
            : MESSAGE_GONE
          : undefined;

    // A sealed question this browser couldn't open, or one that failed before it was sent.
    const questionLabel = !isUser
      ? undefined
      : isSealedText(msg.content)
        ? 'Encrypted message'
        : msg.status === 'failed' && !msg.content
          ? 'Message not sent'
          : undefined;

    // A card this browser couldn't open is still { screenId, sealedJson }: it has nothing to draw.
    const uiFlows = msg.uiFlows?.filter(flow => !hasAnyMarker(flow));

    const mappedMessage: Message = {
      id: msg.id,
      type: isUser ? ('user' as const) : ('bot' as const),
      content: errorInfo ? '' : (questionLabel ?? msg.content),
      ...(questionLabel ? { textUnavailable: true } : {}),
      ...(errorInfo ? { errorInfo } : {}),
      timestamp: new Date(msg.createdAt),
      isStreaming: false,
      streamingContent: '',
      sessionId: conversationId,
      parentId,
      ...(msg.agentSlug ? { agentSlug: msg.agentSlug } : {}),
      toolOutputs: [],
      toolInvocations: msgToolInvocations,
      pendingActions,
      ...(!isUser && msg.followUpSuggestions?.length
        ? { followUpSuggestions: msg.followUpSuggestions }
        : {}),
      ...(!isUser && runByMsgId?.[msg.id] ? { debugSessionId: runByMsgId[msg.id] } : {}),
      ...(!isUser && typeof msg.durationMs === 'number' ? { durationMs: msg.durationMs } : {}),
      // Seed 👍/👎 thumb state from the run's persisted rating (up→1, down→2).
      ...(!isUser && ratingByMsgId?.[msg.id]?.rating
        ? {
            feedback: (ratingByMsgId[msg.id]!.rating === 'up' ? 1 : 2) as 0 | 1 | 2,
            ratingComment: ratingByMsgId[msg.id]!.comment,
          }
        : {}),
      // Read-only context pills for a user turn (persisted per message in claw-auth).
      ...(isUser && msg.attachedContext?.length ? { attachedContext: msg.attachedContext } : {}),
      ...(!isUser && uiFlows?.length ? { uiFlows } : {}),
    };

    // Map attachments from claw format to frontend format
    if (msg.attachments && msg.attachments.length > 0) {
      mappedMessage.attachments = msg.attachments.map(att => ({
        id: att.id,
        originalFilename: att.originalFilename,
        mimeType: att.mimeType,
        width: att.width,
        height: att.height,
        // Carries the React-artifact manifest so a reloaded thread can render
        // the artifact card without re-fetching per attachment.
        ...(att.metadata?.reactArtifact
          ? { metadata: { reactArtifact: att.metadata.reactArtifact } }
          : {}),
      }));
    }

    // Map reasoning content from claw format
    if (msg.reasoning && msg.reasoning.length > 0) {
      mappedMessage.reasoning = msg.reasoning;
    }
    // The turn in order, for the step timeline (absent on older turns).
    const parts = isUser ? null : normalizeAssistantParts(msg.parts);
    if (parts) mappedMessage.parts = parts;

    return mappedMessage;
  });

  return mappedMessages;
}

/**
 * Delete a v2 conversation from claw. The backend proxies the call through to
 * claw-auth; both the v2 sessions cache and the per-conversation messages
 * cache should be invalidated by the caller afterwards.
 */
export async function deleteV2Conversation(
  conversationId: string,
  agentSlug?: string | null,
): Promise<void> {
  const query = `?agentSlug=${encodeURIComponent(agentSlug ?? 'ask-ai')}`;
  await apiInstance.delete(
    `/xyne-ai/v2/conversations/${encodeURIComponent(conversationId)}${query}`,
  );
}

export const MANUAL_CHAT_TITLE_MAX_CHARS = 100;

export async function updateV2Conversation(
  conversationId: string,
  patch: { title?: string; pinned?: boolean; projectId?: string | null },
  agentSlug?: string | null,
): Promise<void> {
  const query = `?agentSlug=${encodeURIComponent(agentSlug ?? 'ask-ai')}`;
  await apiInstance.patch(
    `/xyne-ai/v2/conversations/${encodeURIComponent(conversationId)}${query}`,
    patch,
  );
}

/**
 * File a chat into a project, or unfile it with `null`.
 *
 * Deliberately a named call rather than `updateV2Conversation({ projectId })`:
 * `null` is meaningful here and must reach the wire, so it must never be
 * dropped by a caller spreading an optional object.
 */
export async function moveV2ConversationToProject(
  conversationId: string,
  projectId: string | null,
  agentSlug?: string | null,
): Promise<void> {
  await updateV2Conversation(conversationId, { projectId }, agentSlug);
}

// --- Chat projects ---------------------------------------------------------

export interface ChatProject {
  id: string;
  name: string;
  icon: string | null;
  instructions: string;
  instructionsEnabled: boolean;
  spacesProjectId: string | null;
  defaultAgentSlug: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  /** Chats the caller has in this project. Absent on the update response. */
  chatCount?: number;
  /** Only on a single-project fetch. */
  conversationIds?: string[];
}

export interface ChatProjectInput {
  name?: string;
  icon?: string | null;
  instructions?: string;
  instructionsEnabled?: boolean;
  spacesProjectId?: string | null;
  defaultAgentSlug?: string | null;
}

interface ChatProjectResponse<T> {
  success: boolean;
  data: T;
}

const CHAT_PROJECTS_URL = '/xyne-ai/v2/chat-projects';

export async function fetchV2ChatProjects(): Promise<ChatProject[]> {
  const response = await apiInstance.get<ChatProjectResponse<ChatProject[]>>(CHAT_PROJECTS_URL);
  return response.data.success ? openClawTexts(response.data.data ?? []) : [];
}

export async function fetchV2ChatProject(projectId: string): Promise<ChatProject> {
  const response = await apiInstance.get<ChatProjectResponse<ChatProject>>(
    `${CHAT_PROJECTS_URL}/${encodeURIComponent(projectId)}`,
  );
  return openClawTexts(response.data.data);
}

export async function createV2ChatProject(input: ChatProjectInput): Promise<ChatProject> {
  const response = await apiInstance.post<ChatProjectResponse<ChatProject>>(
    CHAT_PROJECTS_URL,
    await sealedClawCreate(input, { instructions: ['project-instructions', {}] }),
  );
  return response.data.data;
}

export async function updateV2ChatProject(
  projectId: string,
  input: ChatProjectInput,
): Promise<ChatProject> {
  const response = await apiInstance.patch<ChatProjectResponse<ChatProject>>(
    `${CHAT_PROJECTS_URL}/${encodeURIComponent(projectId)}`,
    await withSealedClawTexts(input, { instructions: ['project-instructions', { projectId }] }),
  );
  return response.data.data;
}

export async function deleteV2ChatProject(projectId: string): Promise<void> {
  await apiInstance.delete(`${CHAT_PROJECTS_URL}/${encodeURIComponent(projectId)}`);
}

export async function reorderV2ChatProjects(projectIds: string[]): Promise<number> {
  const response = await apiInstance.put<ChatProjectResponse<{ reordered: number }>>(
    `${CHAT_PROJECTS_URL}/reorder`,
    { projectIds },
  );
  return response.data.data?.reordered ?? 0;
}

export interface ConversationNote {
  request: string;
  reply: string;
}

/** The rows a save made: user then assistant per turn, the first hung under `parentId`. */
export interface SavedConversationNotes {
  conversationId: string;
  parentId: string | null;
  messageIds: string[];
}

/**
 * Saves turns Buddy answered on screen into a direct chat (`chat-…`) as
 * finished messages, so they show in the history. No run: the agent never
 * sees them. `parentId` is the reply the user is on, so the notes follow it.
 * Rejects with a 409 while a reply in that chat is still running.
 */
export async function saveV2ConversationNotes(
  conversationId: string,
  turns: readonly ConversationNote[],
  agentSlug?: string | null,
  parentId?: string,
): Promise<SavedConversationNotes> {
  const query = `?agentSlug=${encodeURIComponent(agentSlug ?? 'ask-ai')}`;
  const { data } = await apiInstance.post<SavedConversationNotes>(
    `/xyne-ai/v2/conversations/${encodeURIComponent(conversationId)}/notes${query}`,
    { turns, ...(parentId ? { parentId } : {}) },
  );
  return data;
}

/**
 * Persist a 👍/👎 (+ optional comment) for the AgentRun that produced an
 * assistant message. `messageId` is the assistant ChatMessage id — known the
 * instant a turn completes, so the control never has to wait on a /messages
 * refetch. The backend proxies to claw-auth's
 * POST /runs/by-message/:chatMessageId/rate → agent_runs.rating, so the signal
 * shows in the claw metrics SentimentPanel and survives reload.
 */
export async function rateV2Message(
  messageId: string,
  rating: 'up' | 'down',
  comment?: string | null,
): Promise<void> {
  await apiInstance.post(`/xyne-ai/v2/messages/${encodeURIComponent(messageId)}/rate`, {
    rating,
    ...(typeof comment === 'string' ? { comment } : {}),
  });
}

// ============================================================================
// Debug trace payload types (xyne-claw v1 event stream, post-materialization)
//
// The shapes below mirror xyne-claw's `debug/materialize.ts` (`toV1Events`).
// Nothing between claw and here filters keys, so these are descriptive, not
// enforcing: every payload also keeps its index signature so an unmodelled
// field still survives to the renderer instead of being a type error.
// ============================================================================

/**
 * A payload the trace writer interned into the run's blob log instead of
 * inlining. Arrives either in the field itself or in a SIBLING `<field>Ref` —
 * on the live stream, and at capture level "metadata", the ref is all there is.
 * `preview` (~200 chars) exists so a collapsed row renders without a fetch;
 * a consumer that only accepts `typeof value === 'string'` renders a blank
 * panel for every ref, which is the bug this type exists to prevent.
 */
export interface DebugBlobRef {
  /** sha256 of the serialized content, first 16 hex chars. */
  hash: string;
  /** Stored bytes (post-truncation). */
  bytes: number;
  /** Present only when the value exceeded the blob cap. */
  originalBytes?: number;
  /** Present only when truncated — the writer never truncates silently. */
  truncated?: true;
  /** First ~200 chars of the payload. */
  preview?: string;
}

export function isDebugBlobRef(value: unknown): value is DebugBlobRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { hash?: unknown }).hash === 'string' &&
    typeof (value as { bytes?: unknown }).bytes === 'number'
  );
}

/** A value that may arrive inline or interned. */
export type MaybeBlobRef<T> = T | DebugBlobRef;

/** One entry of the `<available_skills>` block the agent actually saw. */
export interface DebugAvailableSkill {
  name: string;
  description?: string;
  location?: string;
}

/** A tool as offered to the model, with its full JSON schema. */
export interface DebugToolDefinition {
  name: string;
  description?: string;
  parameters?: unknown;
}

/** `cacheRead` is the prompt-cache HIT count: zero reads on a repeat turn is
 *  the tell for a cache miss, so the raw numbers are kept, not a boolean. */
export interface DebugResponseUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  [key: string]: unknown;
}

/**
 * The `data` payload of a trace event. Modelled around `session_prompt`, onto
 * which the materializer folds its turn's `llm_request`/`llm_response`.
 *
 * Three encodings live here and every consumer has to handle all three:
 *  1. blob refs — `<field>` may instead be a `<field>Ref` sibling;
 *  2. back-references — the system prompt and tool catalog are identical on
 *     every call, so they ship ONCE and later events carry
 *     `<field>UnchangedFromSeq: <seq>`, resolved against that seq's event in
 *     the same run. Without this, turn 2+ shows nothing where turn 1 shows it;
 *  3. transcript cursor — `messagesTo` is a count into the RUN's
 *     `snapshot.messages`, not an embedded copy (older traces still embed
 *     `messages`; accept both).
 */
export interface DebugEventData {
  /** The TRUE prompt pi sent, including the `<available_skills>` XML block —
   *  not the persona prompt, which is what this field used to carry. */
  systemPrompt?: MaybeBlobRef<string>;
  systemPromptRef?: DebugBlobRef;
  systemPromptUnchangedFromSeq?: number;

  tools?: MaybeBlobRef<DebugToolDefinition[]>;
  toolsRef?: DebugBlobRef;
  toolsUnchangedFromSeq?: number;

  toolNames?: MaybeBlobRef<string[]>;
  toolNamesRef?: DebugBlobRef;
  toolNamesUnchangedFromSeq?: number;

  availableSkills?: MaybeBlobRef<DebugAvailableSkill[]>;
  availableSkillsRef?: DebugBlobRef;
  availableSkillsUnchangedFromSeq?: number;

  /** Mid-run tool-palette diff. A `tool_palette_change` event spells the same
   *  diff `added`/`removed`; a folded `session_prompt` uses these. Read both. */
  paletteAdded?: string[];
  paletteRemoved?: string[];
  added?: string[];
  removed?: string[];

  /** Transcript range for this model call — slice `snapshot.messages`. */
  messagesFrom?: number;
  messagesTo?: number;
  /** Older traces embedded the prefix instead of a cursor. */
  messages?: MaybeBlobRef<unknown[]>;
  messagesRef?: DebugBlobRef;

  model?: string;
  provider?: string;
  temperature?: number;
  maxTokens?: number;
  thinkingLevel?: string;
  fastMode?: boolean;

  responseUsage?: DebugResponseUsage;
  responseStopReason?: string;
  ttftMs?: number;

  /** Tool rows. `result` may be interned, in which case `resultRef.preview`
   *  carries the same content — anything that filters one must filter both. */
  result?: MaybeBlobRef<unknown>;
  resultRef?: DebugBlobRef;
  args?: MaybeBlobRef<unknown>;
  argsRef?: DebugBlobRef;

  /** Unmodelled fields reach the renderer untouched — the trace format grows
   *  faster than this file does. */
  [key: string]: unknown;
}

/** A trace event with its payload typed. Structurally a `DebugEventRecord`,
 *  so it stays assignable wherever the looser shape is expected. */
export interface DebugTraceEvent extends Omit<DebugEventRecord, 'data'> {
  /** Kinds now include `llm_request`, `llm_response`, `message_append`
   *  (bookkeeping — hide), `tool_palette_change`, `skill_loaded`,
   *  `subagent_start`/`subagent_end`, `provider_fallback`, `delegation` and
   *  `tool_invocation_update` (patches an existing tool row by toolCallId). */
  data: DebugEventData;
}

/**
 * The bundle as it actually arrives, with the fields the base type predates.
 * Extends rather than edits `DebugArtifactBundle` so existing consumers keep
 * working while new ones can read the pagination and warning surface.
 */
export interface DebugTraceBundle extends DebugArtifactBundle {
  /** Runs in the whole conversation vs. this page — claw caps the page and
   *  claw-auth restates both after its per-user ACL ("showing N of M").
   *  `warnings` comes from the base type. */
  totalRuns?: number;
  truncated?: boolean;
}

/**
 * Fetch the debug trace for a conversation.
 *
 * `before`/`limit` page the run list: claw caps a page (default 25) and reports
 * `totalRuns`/`truncated`, so a long thread's older runs are reachable only by
 * passing the last run's id back as `before`.
 */
export async function fetchV2DebugArtifacts(
  conversationId: string,
  agentSlug?: string | null,
  paging?: { limit?: number; before?: string },
): Promise<DebugTraceBundle> {
  const params = new URLSearchParams();
  if (agentSlug) params.set('agentSlug', agentSlug);
  if (paging?.limit !== undefined) params.set('limit', String(paging.limit));
  if (paging?.before) params.set('before', paging.before);
  const query = params.toString() ? `?${params.toString()}` : '';
  const response = await apiInstance.get<{ success: boolean; data: DebugTraceBundle }>(
    `/xyne-ai/v2/conversations/${encodeURIComponent(conversationId)}/debug${query}`,
  );
  if (!response.data.success) throw new Error('Failed to fetch debug artifacts');
  return agentSlug
    ? openClawRunText(agentSlug, conversationId, response.data.data)
    : response.data.data;
}

/** URL for a desk auto-draft's transcript, proxied by Spaces as the desk
 *  persona after checking channel membership. Same body shape as the v2
 *  messages endpoint. */
export function deskAutoDraftMessagesUrl(conversationId: string, channelId: string): string {
  return `/email/${encodeURIComponent(conversationId)}/autodraft-transcript?channelId=${encodeURIComponent(channelId)}`;
}

/** Fork a desk auto-draft into a conversation owned by the current user, so
 *  their first message continues the run privately instead of writing into the
 *  persona's chat. This browser's device signs the fork: Claw copies the draft's
 *  history only with it. Returns the new conversation id. */
export async function forkDeskAutoDraft(
  conversationId: string,
  channelId: string,
): Promise<{ conversationId: string; agentSlug: string }> {
  const deviceSignature = await clawForkSignature(conversationId);
  const response = await apiInstance.post<{ conversationId: string; agentSlug: string }>(
    `/email/${encodeURIComponent(conversationId)}/autodraft-continue`,
    { channelId, deviceSignature },
  );
  return response.data;
}
