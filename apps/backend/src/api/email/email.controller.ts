import { api, type RouteResponse } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { EmailController } from '@/controllers/emailController';

/**
 * The email reply on the typed framework. The reply itself is EmailController.sendReply, which the
 * Xyne Apps mount (apps/routes/email.ts) also answers with, so the two cannot drift.
 */

const emailController = new EmailController();

/** A body that is not a JSON object: the reply had neither a body nor attachments, as before. */
const notAnObject = () => new ContractError(400, { error: 'Body or at least one attachment is required' });

export const sendEmailReply = controller(api.email.reply, { invalidRequest: notAnObject }, async ({ params, body, user }) => {
  const outcome = await emailController.sendReply(params.conversationId, body as Parameters<EmailController['sendReply']>[1], user);
  if (outcome.status !== 200) {
    throw new ContractError(outcome.status, outcome.body as ConstructorParameters<typeof ContractError>[1]);
  }
  return outcome.body as RouteResponse<typeof api.email.reply>;
});
