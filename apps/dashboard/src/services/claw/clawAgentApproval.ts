/**
 * The user's approval for the Claw agent runs a message starts. Claw starts a run only with the
 * user's device signature (packages/xyne-claw-shared/browser/device.ts): when a message reaches
 * an agent (it mentions a user of type AGENT, or it is in a DM with one), this browser signs a
 * run for the agent, conversation and message (its id, never its text: Claw's data
 * plane reads the message and writes the run's instruction), the send carries it, and Spaces hands
 * it to the agent with the event (claw/events.ts).
 *
 * Sending never asks for the passkey. Without an approved browser the message goes unsigned and
 * the agent replies that it needs the user's approval, naming the message in its `clawApproval`
 * metadata; the button on that reply approves this browser and starts it (startAfterApproval).
 */
import { ChannelScopeType } from '@xyne/shared';
import type { Zero } from '@rocicorp/zero';
import {
  currentDevice,
  messageRunSignature,
} from '../../../../../packages/xyne-claw-shared/browser/device';
import { queries } from '../../zero/queries';
import { logger, Event as LogEvent } from '../../utils/logger';
import { clawRequest } from './clawRequest';

const MENTION = /<span\b[^>]*\bdata-user-id=["']([^"']+)["'][^>]*>/g;

// A DM goes to its agent even when the message also mentions another one.
async function messageAgents(zero: Zero, { html, channelId }: AgentMessage): Promise<string[]> {
  const ids = new Set(
    [...html.matchAll(MENTION)].map(m => m[1]).filter((id): id is string => !!id),
  );
  const channel = await zero.run(queries.getChannelById({ channelId }), { type: 'complete' });
  if (channel?.scopeType === ChannelScopeType.DM) {
    const apps = await zero.run(queries.channelAppParticipants({ channelId }), {
      type: 'complete',
    });
    for (const app of apps) ids.add(app.userId);
  }
  if (!ids.size) return [];
  const installs = await zero.run(queries.getAgentInstalls({ userIds: [...ids] }), {
    type: 'complete',
  });
  return [...new Set(installs.map(i => i.appId))];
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
    const agents = await messageAgents(zero, message);
    if (!agents.length || !(await currentDevice())) return undefined;
    return await messageRunSignature(message.conversationId, message.messageId, agents);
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

/** Once this browser is approved: sign the run for the message and its conversation, and start it. */
export async function startAfterApproval(request: ClawApprovalRequest): Promise<void> {
  if (!request.messageId || !request.agent) {
    throw new Error('This request is from an older reply. Send your message again.');
  }
  const deviceSignature = await messageRunSignature(
    request.conversationId,
    request.messageId,
    request.agent,
  );
  await clawRequest('/api/v1/approval-retry', {
    method: 'POST',
    body: JSON.stringify({ token: request.retryToken, deviceSignature }),
  });
}
