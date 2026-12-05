import type { Request } from 'express';
import { api } from '@xyne/shared';
import { db } from '@/database/client';
import { ContractError, controller, stream } from '@/framework/api';
import { SummarizeController } from '@/controllers/summarizeController';

const summarizeController = new SummarizeController();

/** GET /summarize/email-thread/:conversationId: server-sent events, written by the summarize controller. */
export const summarizeEmailThread = controller(api.summarize.emailThread, async ({ params, user }) => {
  const conversation = await db.conversation.findUnique({
    where: { conversationId: params.conversationId },
    select: { channelId: true },
  });
  if (!conversation) throw new ContractError(404, { error: 'Conversation not found' });
  const member = user?.id
    ? await db.channelParticipant.findUnique({
        where: { channelId_userId: { channelId: conversation.channelId, userId: user.id } },
        select: { userId: true },
      })
    : null;
  if (!member) throw new ContractError(403, { error: 'Forbidden: You do not have access to this conversation' });
  return stream(async (res) => summarizeController.summarizeEmailThread(res.req as Request, res));
});
