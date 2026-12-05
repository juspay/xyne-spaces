import type { Request } from 'express';
import { api } from '@xyne/shared';
import { controller, stream } from '@/framework/api';
import { SummarizeController } from '@/controllers/summarizeController';

const summarizeController = new SummarizeController();

/** GET /summarize/email-thread/:conversationId: server-sent events, written by the summarize controller. */
export const summarizeEmailThread = controller(api.summarize.emailThread, async () =>
  stream(async (res) => summarizeController.summarizeEmailThread(res.req as Request, res)),
);
