import type {
  Message,
  PendingAction,
  PendingActionResolution,
} from '../../components/Chat/XyneAISidebar/utils/XyneAITypes';

export interface PendingActionResponse {
  resolution: PendingActionResolution;
  resultText: string;
}

export function pendingActionErrorMessage(err: unknown): string {
  if (isAxiosError(err)) {
    const body = err.response?.data as { error?: unknown } | undefined;
    const proof = clawProofErrorText(body?.error);
    if (proof) return proof;
    if (typeof body?.error === 'string' && body.error.trim()) return body.error;
  }
  return err instanceof Error ? err.message : String(err);
}

function resultTextOf(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const data = (body as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return '';
  const content = (data as { content?: unknown }).content;
  return typeof content === 'string' ? content : '';
}
import { isAxiosError } from 'axios';
import { apiInstance } from '../clients/apiClient';
import { getPendingActionId, storePendingActionResolution } from './XyneAIPendingActionStore';
import { xyneAIStreamManager } from './XyneAIStreamManager';
import { clawProofErrorText, clawToolSignature } from '../claw/clawDevice';

/** The agent and chat that queued `message`'s actions. */
export function pendingActionOrigin(
  message: Message,
  fallbackAgentSlug = 'ask-ai',
): { agent: string; conversation: string | undefined } {
  let sessionId = message.sessionId;
  // The message's own agent wins: a chat can switch agents mid-conversation,
  // so the thread's latest stream may belong to a different agent than the
  // one that proposed this action (and approving runs the proposer's tool).
  let agentSlug = message.agentSlug || fallbackAgentSlug;
  for (const state of xyneAIStreamManager.getAllActiveStreams().values()) {
    if (!state.messages.some(candidate => candidate.id === message.id)) continue;
    sessionId ||= state.sessionId;
    agentSlug = message.agentSlug || state.agentSlug || agentSlug;
    break;
  }
  return { agent: agentSlug, conversation: sessionId };
}

export async function respondToPendingAction(
  message: Message,
  action: PendingAction,
  actionIndex: number,
  approved: boolean,
  fallbackAgentSlug = 'ask-ai',
): Promise<PendingActionResponse> {
  const { agent: agentSlug, conversation: sessionId } = pendingActionOrigin(
    message,
    fallbackAgentSlug,
  );
  if (!sessionId) throw new Error('Could not find sessionId for this message');

  const actionId = getPendingActionId(sessionId, message.id, action, actionIndex);
  const subagentId = action.subagentId || undefined;
  // Approving runs the tool: this browser signs exactly that call (asking for the passkey first,
  // from this click, when the browser isn't approved). Declining runs nothing, so it isn't signed.
  const deviceSignature = approved
    ? await clawToolSignature({
        server: action.serverType,
        tool: action.tool,
        params: action.params,
        conversation: sessionId,
        agent: agentSlug,
        subagent: subagentId,
      })
    : undefined;
  const response = await apiInstance.post<unknown>('/xyne-ai/v2/action', {
    sessionId,
    agentSlug,
    actionId,
    approved,
    params: action.params,
    serverType: action.serverType,
    tool: action.tool,
    signature: action.signature,
    ...(action.userId ? { userId: action.userId } : {}),
    ...(subagentId ? { subagentId } : {}),
    ...(deviceSignature ? { deviceSignature } : {}),
  });

  const resolution = approved ? 'approved' : 'declined';
  storePendingActionResolution(actionId, resolution);
  xyneAIStreamManager.resolvePendingAction(message.id, actionIndex, resolution);
  return { resolution, resultText: resultTextOf(response.data) };
}

export function resolvePendingActionLocally(
  message: Message,
  action: PendingAction,
  actionIndex: number,
  resolution: PendingActionResolution,
): void {
  let sessionId = message.sessionId;
  for (const state of xyneAIStreamManager.getAllActiveStreams().values()) {
    if (!state.messages.some(candidate => candidate.id === message.id)) continue;
    sessionId ||= state.sessionId;
    break;
  }
  if (sessionId) {
    const actionId = getPendingActionId(sessionId, message.id, action, actionIndex);
    storePendingActionResolution(actionId, resolution);
  }
  xyneAIStreamManager.resolvePendingAction(message.id, actionIndex, resolution);
}
