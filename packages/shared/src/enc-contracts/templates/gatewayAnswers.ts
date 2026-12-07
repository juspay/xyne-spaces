/**
 * Compose templates for answers that come back through the egress gateway: the backend holds the
 * answer only as workspace-key ciphertext (transform-request turned the gateway's encryption into
 * it), so what it used to build from the answer is built here, by the same logic
 * (encryption-transformation/gatewayReplies.ts), and comes back encrypted to store.
 */
import { z } from 'zod';
import { defineComposeTemplate } from '../composeDefine.js';
import { unreadableString } from '../unreadable-string.js';
import { parseAgentJson, runExternalBotReply } from '../../encryption-transformation/gatewayReplies.js';

/** An unreadable input as `build` gets it: the plain string. */
const text = (value: unknown) => value as string;

/** agents/ticket-cleaning-and-themes TicketDescriptionCleanerOutputSchema. */
const ticketDescriptionCleanerOutputSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
});

/**
 * The ticket description cleaner's answer (agents/ticket-cleaning-and-themes
 * parseTicketDescriptionCleanerOutput): parsed and validated as it was, the cleaned description
 * trimmed. Refuses an answer that does not parse or validate, as the agent threw.
 */
export const ticketDescriptionCleanerReplyTemplate = defineComposeTemplate({
  name: 'ticketDescriptionCleanerReply',
  inputs: z.object({ reply: unreadableString() }),
  build: inputs => parseAgentJson(text(inputs.reply), ticketDescriptionCleanerOutputSchema).description.trim(),
});

/**
 * An external bot's answer as the bot message it ends as (runExternalBotReply): its content, tool
 * outputs embedded as HTML, or the error line. '' when the answer makes no message.
 */
export const externalBotReplyTemplate = defineComposeTemplate({
  name: 'externalBotReply',
  inputs: z.object({
    reply: unreadableString(),
    status: z.number().int(),
    responseType: z.enum(['streaming', 'non_streaming']),
  }),
  build: inputs => runExternalBotReply(text(inputs.reply), inputs.status, inputs.responseType),
});

export const GATEWAY_ANSWER_TEMPLATES = {
  ticketDescriptionCleanerReply: ticketDescriptionCleanerReplyTemplate,
  externalBotReply: externalBotReplyTemplate,
};
