/**
 * The user's approval for the Claw agent runs a message starts. Claw starts a run only with the
 * user's device signature (packages/xyne-claw-shared/browser/device.ts): when a message mentions
 * an agent (a user of type AGENT), this browser signs a run in the message's conversation, the
 * send carries it, and Spaces hands it to the agent with the mention (claw/events.ts).
 *
 * Sending never asks for the passkey. Without an approved browser the message goes unsigned and
 * the agent replies that a passkey is required, naming the mention in its `clawApproval`
 * metadata; the button on that reply approves this browser and starts it (startAfterApproval).
 */
import { UserType } from '@xyne/shared';
import type { Zero } from '@rocicorp/zero';
import { runSignature } from '../../../../../packages/xyne-claw-shared/browser/device';
import { queries } from '../../zero/queries';
import { logger, Event as LogEvent } from '../../utils/logger';
import { clawRequest } from './clawRequest';

const MENTION = /<span\b[^>]*\bdata-user-id=["']([^"']+)["'][^>]*>/g;

/** Whether `html` mentions an agent. */
async function mentionsAgent(zero: Zero, html: string): Promise<boolean> {
  const ids = [
    ...new Set([...html.matchAll(MENTION)].map(m => m[1]).filter((id): id is string => !!id)),
  ];
  if (ids.length === 0) return false;
  // `complete`: from the server when not synced yet (an agent's bot user often isn't).
  const users = await Promise.all(
    ids.map(userId => zero.run(queries.getUserById({ userId }), { type: 'complete' })),
  );
  return users.some(u => u?.userType === UserType.AGENT);
}

/**
 * The signature to send with a message in `conversationId`, when it mentions an agent. Undefined
 * otherwise, or when this browser isn't approved: the agent then asks for the passkey.
 */
export async function agentRunApproval(
  zero: Zero,
  html: string,
  conversationId: string,
): Promise<string | undefined> {
  try {
    if (!(await mentionsAgent(zero, html))) return undefined;
    return await runSignature(conversationId);
  } catch (err) {
    logger.warn(LogEvent.FRONTEND_ERROR, {
      type: 'claw_device',
      message: '[claw-device] no run approval for the agent mention',
      context: [String(err)],
    });
    return undefined;
  }
}

/** On an agent's "passkey required" reply (claw-auth routes/webhook.ts): the mention it holds. */
export interface ClawApprovalRequest {
  retryToken: string;
  /** The Spaces user who sent the mention: only they see the button. */
  userId: string;
  conversationId: string;
}

/** The request on a message's metadata, when it is for `viewerId`. */
export function clawApprovalFor(
  metadata: Record<string, unknown> | null | undefined,
  viewerId: string | undefined,
): ClawApprovalRequest | undefined {
  const raw = metadata?.['clawApproval'] as Partial<ClawApprovalRequest> | undefined;
  if (!raw || typeof raw !== 'object' || !viewerId || raw.userId !== viewerId) return undefined;
  return typeof raw.retryToken === 'string' && typeof raw.conversationId === 'string'
    ? { retryToken: raw.retryToken, userId: raw.userId, conversationId: raw.conversationId }
    : undefined;
}

/** Once this browser is approved: sign a run in the mention's conversation and start it. */
export async function startAfterApproval(request: ClawApprovalRequest): Promise<void> {
  const deviceSignature = await runSignature(request.conversationId);
  await clawRequest('/api/v1/approval-retry', {
    method: 'POST',
    body: JSON.stringify({ token: request.retryToken, deviceSignature }),
  });
}

/**
 * The /ai counterpart. Answering a question card continues the task in a run the SERVER
 * starts, which carries no signature of this browser's, so the data plane refuses it and
 * claw-auth parks it against the assistant row (lib/xyne-ai-continuation.ts).
 *
 * Sign a run for this conversation and resume the parked continuation onto the same row.
 * The signature is made HERE, at the click: it lives two minutes, so it cannot be prepared
 * when the card is answered and used later.
 */
export async function resumeContinuation(
  assistantMessageId: string,
  conversationId: string,
): Promise<void> {
  const deviceSignature = await runSignature(conversationId);
  await clawRequest('/api/v1/approval-retry/ai-continuation', {
    method: 'POST',
    body: JSON.stringify({ assistantMessageId, deviceSignature }),
  });
}
