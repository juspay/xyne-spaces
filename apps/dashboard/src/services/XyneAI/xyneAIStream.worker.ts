import { z } from 'zod';
// The constants entry, not the @xyne/shared index: the index loads a markdown parser whose
// browser build needs `document`, which a worker doesn't have.
import { DEFAULT_CLAW_AGENT_SLUG } from '@xyne/shared/ai/constants';
import type { DesignSelectionPayload } from '../../components/AIScreen/Workspace/design/designStudioContext';
import type { PageSelectionPayload } from '../../components/AIScreen/Workspace/pageSelectionContext';
import type { ApprovedActionPayload } from '../../components/Chat/XyneAISidebar/utils/XyneAITypes';
import { CLAW_API_BASE } from '../claw/clawRequest';
import {
  checkCitations,
  ToolCard,
  TransitAnswer,
  TransitReader,
  transitHeaders,
} from '../../../../../packages/xyne-claw-shared/browser/transit';
import {
  forgetTaskIntake,
  HttpError,
  prepareChatTurn,
  runSignatureHeaders,
  TaskIntakeError,
} from '../../../../../packages/xyne-claw-shared/browser/device';
/**
 * Web Worker for XyneAI Streaming
 * Runs API calls on a separate thread to avoid blocking the main UI thread
 */

// Worker message types
export interface WorkerStartStreamMessage {
  type: 'START_STREAM';
  payload: {
    streamId: string;
    url: string;
    requestBody: {
      query: string;
      displayQuery?: string;
      channelIds: string[];
      canvasIds?: string[];
      ticketIds?: string[];
      callIds?: string[];
      attachedContext?: Array<{
        type:
          | 'channel'
          | 'ticket'
          | 'canvas'
          | 'call'
          | 'app'
          | 'activity'
          | 'collection'
          | 'folder'
          | 'file'
          | 'local-folder'
          | 'message'
          | 'user'
          | 'attachment';
        id: string;
        title: string;
        threadId?: string;
        eventName?: string;
        eventCategory?: string;
        timestamp?: string;
        metadata?: Record<string, unknown>;
        relatedData?: Record<string, unknown>;
      }>;
      conversationId: string;
      sessionId: string;
      webSearchEnabled: boolean;
      deepResearchEnabled?: boolean;
      createCanvasEnabled?: boolean;
      /** Single search + single answer pass instead of the full agentic tool
       *  loop — see xyne-claw-auth's run-stream.ts POST / instant branch. */
      instant?: boolean;
      /** cmd+K: the palette tab the `cmdk-answer` agent searches for this answer. */
      tab?: string;
      /** Per-run thinking level (composer dropdown). Absent = agent default. */
      thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high';
      speed?: 'fast';
      researchContext?: { type: string; id?: string; name: string } | null;
      canvasId?: string;
      messageAttachmentIds?: string[];
      attachments?: Array<{
        data: string;
        mimeType: string;
        filename: string;
      }>;
      sandboxMode?: 'remote' | 'local' | 'container';
      studioMode?: 'design';
      designArtifactAttachmentId?: string;
      designSelection?: DesignSelectionPayload;
      pageSelection?: PageSelectionPayload;
      openItems?: {
        container?: string;
        items: Array<{ title: string; kind: string; url?: string; active?: boolean }>;
      };
      parentMessageId?: string;
      isRegenerate?: boolean;
      // Branching: edit-user signals that the new user message is a sibling
      // of `editedUserMessageId` under `parentAssistantMessageId` (the
      // assistant parent the original lived under). claw-auth uses these to
      // clone the PI session BEFORE the original user msg so the LLM session
      // doesn't include the old turn as context.
      isEditUserMessage?: boolean;
      editedUserMessageId?: string;
      parentAssistantMessageId?: string;
      draftMode?: boolean;
      version?: 'v1' | 'v2';
      disableTools?: boolean;
      approvedAction?: ApprovedActionPayload;
      agentSlug?: string;
      /** Per-run model pin from the composer's model picker. */
      model?: string;
      /** pinProvider for `model` — which provider the pin rides. */
      modelProvider?: 'litellm' | 'spaces' | 'local-harness';
    };
  };
}

export interface WorkerAbortStreamMessage {
  type: 'ABORT_STREAM';
  payload: {
    streamId: string;
  };
}

export type WorkerIncomingMessage = WorkerStartStreamMessage | WorkerAbortStreamMessage;

// Worker response types
export interface WorkerStreamChunkMessage {
  type: 'STREAM_CHUNK';
  payload: {
    streamId: string;
    data: Record<string, unknown>;
  };
}

export interface WorkerStreamCompleteMessage {
  type: 'STREAM_COMPLETE';
  payload: {
    streamId: string;
  };
}

export interface WorkerStreamErrorMessage {
  type: 'STREAM_ERROR';
  payload: {
    streamId: string;
    error: string;
  };
}

export interface WorkerLogErrorMessage {
  type: 'WORKER_LOG_ERROR';
  payload: {
    message: string;
    error: {
      name: string;
      message: string;
      stack?: string;
    };
  };
}

/**
 * The backend answered 401: the workspace JWT cookie has expired. The worker cannot
 * refresh it (window.fetch's refresh wrapper does not reach workers), so the manager
 * calls /auth/refresh-session and re-sends START_STREAM.
 */
export interface WorkerStreamUnauthorizedMessage {
  type: 'STREAM_UNAUTHORIZED';
  payload: {
    streamId: string;
    /** The 401 body's `code` (backend AuthFailureCode), so the manager can skip a useless refresh. */
    code?: string;
  };
}

export type WorkerOutgoingMessage =
  | WorkerStreamChunkMessage
  | WorkerStreamCompleteMessage
  | WorkerStreamErrorMessage
  | WorkerStreamUnauthorizedMessage
  | WorkerLogErrorMessage;

// Track active streams
const activeStreams = new Map<string, AbortController>();

const reportWorkerError = (message: string, value: unknown): void => {
  const error = value instanceof Error ? value : new Error(String(value));
  const serializedError: WorkerLogErrorMessage['payload']['error'] = {
    name: error.name,
    message: error.message,
  };
  if (error.stack) serializedError.stack = error.stack;

  const logMessage: WorkerLogErrorMessage = {
    type: 'WORKER_LOG_ERROR',
    payload: {
      message,
      error: serializedError,
    },
  };
  self.postMessage(logMessage);
};

/** The Claw transit events the worker reads (Spaces' /xyne-ai stream). */
const TransitMeta = z.object({
  type: z.literal('transit_meta'),
  agentSlug: z.string(),
  conversationId: z.string(),
});
const SealedDelta = z.object({
  type: z.enum(['delta', 'reasoning_delta']),
  content: z.string().optional(),
  reasoningDelta: z.string().optional(),
  partId: z.string().optional(),
});
const ToolCardEvent = z.object({ type: z.literal('tool_invocation'), toolInvocation: ToolCard });
const Complete = TransitAnswer.extend({ type: z.literal('complete') });

/**
 * One event of a Claw transit run, readable: an `ENC:s1` delta decrypted, markers in tool cards
 * and the final answer opened, the answer's citations checked against this turn's cards and the
 * run's tokens. On a failure the event goes on as it came.
 */
async function openTransitEvent(
  reader: TransitReader,
  conversationId: string,
  cards: Array<{ result?: unknown }>,
  data: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  try {
    const delta = SealedDelta.safeParse(data).data;
    if (delta) {
      const field = delta.type === 'delta' ? 'content' : 'reasoningDelta';
      const sealed = delta[field];
      if (!sealed?.startsWith('ENC:s1|')) return data;
      return {
        ...data,
        [field]: await reader.text(
          sealed,
          delta.partId,
          delta.type === 'delta' ? 'text' : 'reasoning',
        ),
      };
    }
    if (!JSON.stringify(data).includes('⟦ref:')) return data;
    const opened = await reader.openMarkers(conversationId, data);
    const card = ToolCardEvent.safeParse(opened).data;
    if (card) cards.push(card.toolInvocation);
    const done = Complete.safeParse(opened).data;
    return done
      ? { ...opened, content: checkCitations(done.content, cards, done.citationTokens) }
      : opened;
  } catch (err) {
    reportWorkerError('[XyneAIWorker] transit event not opened', err);
    return data;
  }
}

/**
 * This browser has no approved Claw device (passkey cancelled, or no passkeys here). The tag at
 * the start is what the turn card looks for (askAIErrorMapping: CLAW_DEVICE_REQUIRED) to offer
 * approving the browser and sending again.
 */
const CLAW_DEVICE_REQUIRED = "claw-device-required: This browser isn't approved to use Claw yet.";

/** cmd+K's answer agent (Spaces' CMDK_ANSWER_AGENT_SLUG). */
const CMDK_ANSWER_AGENT = 'cmdk-answer';

/**
 * Execute a streaming request
 */
async function executeStream(
  streamId: string,
  url: string,
  requestBody: WorkerStartStreamMessage['payload']['requestBody'],
): Promise<void> {
  const abortController = new AbortController();
  activeStreams.set(streamId, abortController);

  try {
    // Claw transit: this browser's key asks for a reply only it can read, and its device signs
    // the run (Claw's conversation id is the session id). Events are opened below, in order.
    const transitKeyHeader: Record<string, string> = await transitHeaders().catch(() => ({}));
    // A new chat has no session yet: name it here (as Spaces would, clawAgentService), so the
    // signature below is for the conversation the run actually starts in.
    const sessionId = requestBody.sessionId?.trim() || `chat-${crypto.randomUUID()}`;
    // Required: a browser without an approved device can't start a run. The turn then fails
    // with the card that approves it (ClawDeviceApproval). It signs the query exactly as sent:
    // Spaces and claw-auth pass it on unchanged as the run's task.
    // The agent the run is for: the one this chat names, or the default the Spaces API gives a
    // chat that names none (the same constant).
    // What is attached is signed too: the data plane scopes the run's Spaces calls to it.
    // A turn is sealed for the data plane when claw-auth names an intake key (prepareChatTurn),
    // except cmd+K's answer agent: Spaces searches with its query.
    const agentSlug = requestBody.agentSlug || DEFAULT_CLAW_AGENT_SLUG;
    const transitKey = transitKeyHeader['x-claw-transit-key'];
    const turn = await (
      agentSlug === CMDK_ANSWER_AGENT
        ? runSignatureHeaders(
            sessionId,
            agentSlug,
            requestBody.query,
            transitKey,
            requestBody.attachedContext,
          ).then(headers => ({
            headers,
            sealedTask: undefined,
            command: undefined,
            title: undefined,
          }))
        : prepareChatTurn({
            clawApiBase: CLAW_API_BASE,
            slug: agentSlug,
            conversationId: sessionId,
            text: requestBody.query,
            transitKey,
            attached: requestBody.attachedContext,
            // A studio turn is the /design command, whatever its text says.
            command: requestBody.studioMode ? '/design' : undefined,
            // A draft's thread is in no chat list.
            title: requestBody.draftMode ? false : undefined,
            localProvider:
              requestBody.modelProvider === 'local-harness' ? requestBody.model : undefined,
          })
    ).catch((err: unknown) => {
      throw err instanceof HttpError ? new Error(CLAW_DEVICE_REQUIRED) : err;
    });
    // eslint-disable-next-line local-rules/no-fetch-use-axios
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...transitKeyHeader,
        ...turn.headers,
      },
      credentials: 'include',
      // eslint-disable-next-line @typescript-eslint/naming-convention
      body: JSON.stringify({
        // A sealed turn sends its box, its command in the open, and no text.
        ...(turn.sealedTask
          ? {
              sealedTask: turn.sealedTask,
              ...(turn.command && { command: turn.command }),
              ...(turn.title && { title: true }),
            }
          : {
              query: requestBody.query,
              ...(requestBody.displayQuery && { display_query: requestBody.displayQuery }),
            }),
        /* eslint-disable @typescript-eslint/naming-convention */
        channel_ids: requestBody.channelIds,
        ...(requestBody.canvasIds &&
          requestBody.canvasIds.length > 0 && { canvas_ids: requestBody.canvasIds }),
        ...(requestBody.ticketIds &&
          requestBody.ticketIds.length > 0 && { ticket_ids: requestBody.ticketIds }),
        ...(requestBody.callIds &&
          requestBody.callIds.length > 0 && { call_ids: requestBody.callIds }),
        ...(requestBody.attachedContext &&
          requestBody.attachedContext.length > 0 && {
            attached_context: requestBody.attachedContext,
          }),
        conversation_id: requestBody.conversationId,
        session_id: sessionId,
        web_search_enabled: requestBody.webSearchEnabled,
        deep_research_enabled: requestBody.deepResearchEnabled ?? false,
        create_canvas_enabled: requestBody.createCanvasEnabled ?? false,
        instant: requestBody.instant ?? false,
        ...(requestBody.tab && { tab: requestBody.tab }),
        ...(requestBody.thinkingLevel ? { thinkingLevel: requestBody.thinkingLevel } : {}),
        ...(requestBody.speed ? { speed: requestBody.speed } : {}),
        ...(requestBody.approvedAction ? { approvedAction: requestBody.approvedAction } : {}),
        research_context: requestBody.researchContext ?? null,
        ...(requestBody.canvasId && {
          canvas_id: requestBody.canvasId,
        }),
        ...(requestBody.messageAttachmentIds &&
          requestBody.messageAttachmentIds.length > 0 && {
            message_attachment_ids: requestBody.messageAttachmentIds,
          }),
        ...(requestBody.attachments &&
          requestBody.attachments.length > 0 && {
            attachments: requestBody.attachments.map(a => ({
              data: a.data,
              mime_type: a.mimeType,
              filename: a.filename,
            })),
          }),
        ...(requestBody.sandboxMode &&
          requestBody.sandboxMode !== 'remote' && { sandboxMode: requestBody.sandboxMode }),
        ...(requestBody.studioMode && { studioMode: requestBody.studioMode }),
        ...(requestBody.designArtifactAttachmentId && {
          designArtifactAttachmentId: requestBody.designArtifactAttachmentId,
        }),
        ...(requestBody.designSelection && { designSelection: requestBody.designSelection }),
        ...(requestBody.pageSelection && { pageSelection: requestBody.pageSelection }),
        ...(requestBody.openItems && { openItems: requestBody.openItems }),
        ...(requestBody.parentMessageId && {
          parent_message_id: requestBody.parentMessageId,
        }),
        ...(requestBody.isRegenerate && { is_regenerate: requestBody.isRegenerate }),
        ...(requestBody.isEditUserMessage && {
          is_edit_user_message: requestBody.isEditUserMessage,
        }),
        ...(requestBody.editedUserMessageId && {
          edited_user_message_id: requestBody.editedUserMessageId,
        }),
        ...(requestBody.parentAssistantMessageId && {
          parent_assistant_message_id: requestBody.parentAssistantMessageId,
        }),
        ...(requestBody.draftMode && { draft_mode: true }),
        ...(requestBody.version && { version: requestBody.version }),
        ...(requestBody.disableTools && { disable_tools: true }),
        ...(requestBody.agentSlug && { agentSlug: requestBody.agentSlug }),
        ...(requestBody.model && { model: requestBody.model }),
        ...(requestBody.model &&
          requestBody.modelProvider && { modelProvider: requestBody.modelProvider }),
        /* eslint-enable @typescript-eslint/naming-convention */
      }),
      signal: abortController.signal,
    });

    if (response.status === 401) {
      const unauthorized: WorkerStreamUnauthorizedMessage = {
        type: 'STREAM_UNAUTHORIZED',
        payload: { streamId },
      };
      try {
        const body: unknown = await response.json();
        const code = (body as { code?: unknown } | null)?.code;
        if (typeof code === 'string') unauthorized.payload.code = code;
      } catch {
        // Non-JSON 401 body: no code, the manager treats it as refreshable.
      }
      self.postMessage(unauthorized);
      return;
    }

    if (!response.ok) {
      forgetTaskIntake();
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    if (!reader) {
      throw new Error('No response body');
    }

    let buffer = '';
    let transit: { reader: TransitReader; conversationId: string } | undefined;
    const transitCards: Array<{ result?: unknown }> = [];

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition, no-constant-condition
    while (true) {
      if (abortController.signal.aborted) {
        void reader.cancel();
        return;
      }

      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value, { stream: true });
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.startsWith('data: ')) {
          try {
            const parsed: unknown = JSON.parse(line.slice(6));
            if (typeof parsed !== 'object' || parsed === null) continue;

            let data = parsed as Record<string, unknown>;

            // Ignore heartbeat pings sent to keep the connection alive
            if (data['type'] === 'ping') continue;
            // The turn failed, maybe on a changed intake key: the next one asks claw-auth for it again.
            if (data['status'] === 'failed' || data['errorCode']) forgetTaskIntake();

            if (data['type'] === 'transit_meta') {
              const meta = TransitMeta.safeParse(data).data;
              if (meta) {
                const base = `${CLAW_API_BASE}/api/v1/agent-chat/${encodeURIComponent(meta.agentSlug)}/chat`;
                transit = {
                  reader: new TransitReader(base, {}),
                  conversationId: meta.conversationId,
                };
              }
              continue;
            }
            if (transit)
              data = await openTransitEvent(
                transit.reader,
                transit.conversationId,
                transitCards,
                data,
              );

            // Send chunk to main thread
            const message: WorkerStreamChunkMessage = {
              type: 'STREAM_CHUNK',
              payload: {
                streamId,
                data,
              },
            };
            self.postMessage(message);
          } catch (err) {
            reportWorkerError('[XyneAIWorker] Failed to parse SSE event', err);
          }
        }
      }
    }

    // Stream completed successfully
    const completeMessage: WorkerStreamCompleteMessage = {
      type: 'STREAM_COMPLETE',
      payload: { streamId },
    };
    self.postMessage(completeMessage);
  } catch (err) {
    // The session expired before the turn could be sealed: the manager refreshes it and sends again.
    if (err instanceof TaskIntakeError && err.status === 401) {
      const unauthorized: WorkerStreamUnauthorizedMessage = {
        type: 'STREAM_UNAUTHORIZED',
        payload: { streamId },
      };
      self.postMessage(unauthorized);
      return;
    }
    if (err instanceof Error && err.name === 'AbortError') {
      // Stream was aborted - don't send error
      return;
    }

    const errorMessage: WorkerStreamErrorMessage = {
      type: 'STREAM_ERROR',
      payload: {
        streamId,
        error: err instanceof Error ? err.message : 'Unknown error',
      },
    };
    self.postMessage(errorMessage);
  } finally {
    activeStreams.delete(streamId);
  }
}

/**
 * Abort a stream
 */
function abortStream(streamId: string): void {
  const abortController = activeStreams.get(streamId);
  if (abortController) {
    abortController.abort();
    activeStreams.delete(streamId);
  }
}

/**
 * Message handler
 */
self.addEventListener('message', (event: MessageEvent<WorkerIncomingMessage>) => {
  const { type, payload } = event.data;

  switch (type) {
    case 'START_STREAM':
      void executeStream(payload.streamId, payload.url, payload.requestBody);
      break;

    case 'ABORT_STREAM':
      abortStream(payload.streamId);
      break;

    default:
      reportWorkerError(
        '[XyneAIWorker] Unknown message type',
        new Error(`Unknown message type: ${String(type)}`),
      );
  }
});

// Export empty object to make this a module
export {};
