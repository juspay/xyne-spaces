import { api, type RouteResponse } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { EmailController } from '@/controllers/emailController';
import type { AuthenticatedUser } from '@/types/express';

/**
 * The email reply on the typed framework. The reply itself is EmailController.sendReply, which the
 * Xyne Apps reply (api/apps/email/email.controller.ts) also answers with, so the two cannot drift.
 */

const emailController = new EmailController();

/** A body that is not a JSON object: the reply had neither a body nor attachments, as before. */
export const notAnObject = () => new ContractError(400, { error: 'Body or at least one attachment is required' });

/** Sends the reply as `user`: its success body, or its refusal thrown as a ContractError. */
export async function sendReplyAnswer(conversationId: string, body: unknown, user: AuthenticatedUser | undefined): Promise<unknown> {
  const outcome = await emailController.sendReply(conversationId, body as Parameters<EmailController['sendReply']>[1], user);
  if (outcome.status !== 200) {
    throw new ContractError(outcome.status, outcome.body as ConstructorParameters<typeof ContractError>[1]);
  }
  return outcome.body;
}

export const sendEmailReply = controller(api.email.reply, { invalidRequest: notAnObject }, async ({ params, body, user }) =>
  (await sendReplyAnswer(params.conversationId, body, user)) as RouteResponse<typeof api.email.reply>,
);
