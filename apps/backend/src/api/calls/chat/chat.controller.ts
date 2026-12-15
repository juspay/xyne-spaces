import { CallStatus, InvitationResponse } from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { ContractError, controller } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

// ─── In-call chat (/calls/chat/...), for accepted participants of a live call ───
// call_messages are not stored encrypted.

const ACTIVE_STATUSES: CallStatus[] = [CallStatus.ACTIVE, CallStatus.IN_PROGRESS];

/** The 500 every chat route has answered for an unexpected failure. */
function chatFailure(error: unknown, step: string): never {
  if (error instanceof ContractError) throw error;
  logger.error(`[call-chat] ${step} failed | error=${error}`);
  throw new ContractError(500, { error: 'Internal server error' });
}

/**
 * The call, when the caller is an accepted participant of it and it is live; `ended` once it is
 * not (answered with 200 `{ status: 'ended' }`). Refuses an unknown call or a non-participant.
 */
async function liveCallOf(
  externalId: string,
  user: AuthenticatedUser | undefined,
): Promise<{ ended: true } | { ended: false; callId: string; userId: string }> {
  try {
    const userId = user?.id;
    if (!userId) throw new ContractError(401, { error: 'Unauthorized' });

    const call = await repositories.calls.getPublicCallInfo(externalId);
    if (!call) throw new ContractError(404, { error: 'Call not found' });
    if (!ACTIVE_STATUSES.includes(call.status as CallStatus)) return { ended: true };

    const participant = await db.callParticipant.findFirst({
      where: { userId, callId: call.callId, response: InvitationResponse.ACCEPTED },
    });
    if (!participant) throw new ContractError(404, { error: 'Not an accepted participant of this call' });

    return { ended: false, callId: call.callId, userId };
  } catch (error) {
    return chatFailure(error, 'requireInternalCallParticipant');
  }
}

/** POST /calls/chat/:externalId/messages: 201 with the stored message. */
export const sendCallChatMessage = controller(
  api.calls.chat.send,
  { invalidRequest: () => new ContractError(400, { error: 'message is required' }) },
  async ({ params, body, derived, user }, reply) => {
    const live = await liveCallOf(params.externalId, user);
    if (live.ended) return { status: 'ended' as const };
    const { callId, userId } = live;
    try {
      // The message is sealed: decided on its facts (no facts = empty). The client trims it.
      const { message } = body;
      const facts = derived?.fields.message;
      if (!facts || facts.textIsEmpty) throw new ContractError(400, { error: 'message is required' });
      if (facts.rawLength > 4000) throw new ContractError(400, { error: 'message must be 4000 characters or fewer' });

      const participant = await db.callParticipant.findFirst({
        where: { userId, callId },
        select: { displayName: true, isExternal: true, userId: true },
      });

      // Resolve display name from user record for internal users
      let displayName = participant?.displayName ?? 'Guest';
      if (participant && !participant.isExternal && participant.userId) {
        const sender = await db.user.findUnique({
          where: { id: participant.userId },
          select: { displayName: true, name: true },
        });
        if (sender) {
          displayName = sender.displayName || sender.name || displayName;
        }
      }

      const created = await repositories.callMessages.create({
        callId,
        participantId: userId,
        message,
      });

      reply.status(201);
      return { ...created, displayName, isExternal: participant?.isExternal ?? false };
    } catch (error) {
      return chatFailure(error, 'sendMessage');
    }
  },
);

/** GET /calls/chat/:externalId/messages */
export const callChatMessages = controller(api.calls.chat.messages, async ({ params, query, user }) => {
  const live = await liveCallOf(params.externalId, user);
  if (live.ended) return { status: 'ended' as const };
  try {
    const { limit, before } = query;
    const messages = await repositories.callMessages.getByCallId(live.callId, {
      limit: limit ? Math.min(parseInt(limit, 10), 200) : 100,
      before: before || undefined,
    });
    return { messages };
  } catch (error) {
    return chatFailure(error, 'getMessages');
  }
});

/** GET /calls/chat/:externalId/participants */
export const callChatParticipants = controller(api.calls.chat.participants, async ({ params, user }) => {
  const live = await liveCallOf(params.externalId, user);
  if (live.ended) return { status: 'ended' as const };
  try {
    const participants = await repositories.calls.getCallParticipantsPublic(live.callId);
    return { participants };
  } catch (error) {
    return chatFailure(error, 'getParticipants');
  }
});
