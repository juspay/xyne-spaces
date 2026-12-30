/**
 * The user's approval for the Claw agent runs a message starts. Claw starts a run only with the
 * user's device signature (packages/xyne-claw-shared/browser/device.ts): when a message reaches
 * an agent (it mentions a user of type AGENT, or it is in a DM with one), this browser signs a
 * run for the message's conversation and the message itself (its id, never its text: Claw's data
 * plane reads the message and writes the run's instruction) with the command it is, if any
 * (`/clear`, `/design …`), the send carries it, and Spaces hands
 * it to the agent with the event (claw/events.ts).
 *
 * Sending never asks for the passkey. Without an approved browser the message goes unsigned and
 * the agent replies that it needs the user's approval, naming the message in its `clawApproval`
 * metadata; the button on that reply approves this browser and starts it (startAfterApproval).
 */
import { ChannelScopeType, UserType } from '@xyne/shared';
import type { Zero } from '@rocicorp/zero';
import {
  currentDevice,
  messageRunSignature,
} from '../../../../../packages/xyne-claw-shared/browser/device';
import { messageCommand } from '../../../../../packages/xyne-claw-shared/src/task-command-names';
import { queries } from '../../zero/queries';
import { isUndecryptableMessage } from '../../utils/undecryptableMessage';
import { logger, Event as LogEvent } from '../../utils/logger';
import { ClawApiError, clawRequest } from './clawRequest';

const MENTION = /<span\b[^>]*\bdata-user-id=["']([^"']+)["'][^>]*>/g;

/** The command `html` is, its mentions aside. A command in a quote or in code is only written about. */
export function commandIn(html: string): string | undefined {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  body.querySelectorAll('blockquote, pre, code').forEach(quoted => quoted.replaceWith(' … '));
  body
    .querySelectorAll('[data-user-id], [data-mention]')
    .forEach(mention => mention.replaceWith(' '));
  body.querySelectorAll('p, div, li, br').forEach(block => block.after(' '));
  return messageCommand(body.textContent ?? '');
}

/** Whether any of `userIds` is an agent. */
async function anyAgent(zero: Zero, userIds: string[]): Promise<boolean> {
  if (userIds.length === 0) return false;
  // `complete`: from the server when not synced yet (an agent's bot user often isn't).
  const users = await Promise.all(
    userIds.map(userId => zero.run(queries.getUserById({ userId }), { type: 'complete' })),
  );
  return users.some(u => u?.userType === UserType.AGENT);
}

/** Whether `html` mentions an agent. */
async function mentionsAgent(zero: Zero, html: string): Promise<boolean> {
  const ids = [
    ...new Set([...html.matchAll(MENTION)].map(m => m[1]).filter((id): id is string => !!id)),
  ];
  return anyAgent(zero, ids);
}

/**
 * Whether `channelId` is a DM with an agent: Spaces hands every message there to the agent (a
 * DIRECT_MESSAGE event, messages-handler handleDMChannelMessage), mention or not.
 */
async function dmWithAgent(zero: Zero, channelId: string): Promise<boolean> {
  const channel = await zero.run(queries.getChannelById({ channelId }), { type: 'complete' });
  if (channel?.scopeType !== ChannelScopeType.DM) return false;
  const apps = await zero.run(queries.channelAppParticipants({ channelId }), { type: 'complete' });
  return anyAgent(
    zero,
    apps.map(p => p.userId),
  );
}

/** The message being sent, as Spaces will hand it to an agent. */
export interface AgentMessage {
  html: string;
  channelId: string;
  /** The conversation the message goes to (a thread's, or the new one a top-level post starts). */
  conversationId: string;
  /** The message's id, made here before the send: what the signature names. */
  messageId: string;
}

/**
 * The signature to send with `message`, when it reaches an agent (an @mention of one, or a DM with
 * one). Undefined otherwise, or when this browser has no approved device: it never asks for the
 * passkey here, and the agent then asks for the approval.
 */
export async function agentRunApproval(
  zero: Zero,
  message: AgentMessage,
): Promise<string | undefined> {
  try {
    const reachesAgent =
      (await mentionsAgent(zero, message.html)) || (await dmWithAgent(zero, message.channelId));
    if (!reachesAgent || !(await currentDevice())) return undefined;
    return await messageRunSignature(
      message.conversationId,
      message.messageId,
      undefined,
      commandIn(message.html),
    );
  } catch (err) {
    logger.warn(LogEvent.FRONTEND_ERROR, {
      type: 'claw_device',
      message: '[claw-device] no run approval for the agent mention',
      context: [String(err)],
    });
    return undefined;
  }
}

/** On an agent's "approval required" reply (claw-auth routes/webhook.ts): the message it holds. */
export interface ClawApprovalRequest {
  retryToken: string;
  /** The Spaces user who sent the message: only they see the button. */
  userId: string;
  conversationId: string;
  /** The message the run answers: what the button signs. Older replies don't name it. */
  messageId?: string;
  /** The agent the run is for (its Spaces app id): the button signs it too. */
  agent?: string;
  /** The user already has a passkey: the button only approves this run. */
  passkey: boolean;
}

/** The request on a message's metadata, when it is for `viewerId`. */
export function clawApprovalFor(
  metadata: Record<string, unknown> | null | undefined,
  viewerId: string | undefined,
): ClawApprovalRequest | undefined {
  const raw = metadata?.['clawApproval'] as Partial<ClawApprovalRequest> | undefined;
  if (!raw || typeof raw !== 'object' || !viewerId || raw.userId !== viewerId) return undefined;
  return typeof raw.retryToken === 'string' && typeof raw.conversationId === 'string'
    ? {
        retryToken: raw.retryToken,
        userId: raw.userId,
        conversationId: raw.conversationId,
        ...(typeof raw.messageId === 'string' && { messageId: raw.messageId }),
        ...(typeof raw.agent === 'string' && { agent: raw.agent }),
        passkey: raw.passkey === true,
      }
    : undefined;
}

/** Why the message wasn't started although this browser is approved, in words for the sender. */
export class NotStarted extends Error {
  /** Pressing the button again may work. */
  readonly canRetry: boolean;

  constructor(message: string, canRetry = false) {
    super(message);
    this.canRetry = canRetry;
  }
}

/** claw-auth's answers to the button (routes/approval-retry.ts). */
const REFUSALS: Partial<Record<string, NotStarted>> = {
  'not-found': new NotStarted('This request was already used. Send your message again.'),
  'agent-not-found': new NotStarted('This agent is no longer available here.'),
  'queue-full': new NotStarted(
    'Too many messages are waiting for this agent. Try again in a moment.',
    true,
  ),
  'command-failed': new NotStarted(
    "The command didn't go through. Try again, or send it again.",
    true,
  ),
  'command-used': new NotStarted('This command was already used. Send it again.'),
};

/**
 * Once this browser is approved: sign the run for the message and its conversation (or the command
 * the message is), and start it.
 */
export async function startAfterApproval(zero: Zero, request: ClawApprovalRequest): Promise<void> {
  if (!request.messageId || !request.agent) {
    throw new NotStarted('This request is from an older reply. Send your message again.');
  }
  const [message] = await zero.run(queries.messagesByIds({ messageIds: [request.messageId] }), {
    type: 'complete',
  });
  // The reply names the message; only the sender's own, in this conversation, is signed for.
  if (message?.conversationId !== request.conversationId || message.senderId !== request.userId) {
    throw new NotStarted('Your message is no longer there. Send it again.');
  }
  if (isUndecryptableMessage(message.content)) {
    throw new NotStarted('Your message could not be opened yet. Try again in a moment.', true);
  }
  // The button goes straight to claw-auth, not through Spaces, so it names the agent itself.
  const deviceSignature = await messageRunSignature(
    request.conversationId,
    request.messageId,
    request.agent,
    commandIn(message.content),
  );
  await clawRequest('/api/v1/approval-retry', {
    method: 'POST',
    body: JSON.stringify({ token: request.retryToken, deviceSignature }),
  }).catch((err: unknown) => {
    const why = err instanceof ClawApiError ? REFUSALS[err.message] : undefined;
    throw why ?? err;
  });
}
