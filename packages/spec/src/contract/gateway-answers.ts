import { z } from 'zod';
import { defineRequestContract } from '../core/define.js';
import { derive } from '../core/extractors.js';
import { unreadable } from '../core/unreadable.js';

/**
 * What the backend may learn from an egress gateway answer. The gateway encrypts every string of
 * an answer for the backend's lane (GEK); the backend never opens it. It has the encryption
 * service turn the answer into facts (transformRequest on the egress lane, apps manifest rule
 * `POST <path>`), with the narrow answer extractors only (externalId, httpsUrl, ...), so no free
 * text comes back. Numbers and booleans in an answer are never encrypted and need no fact.
 *
 * One entry per gateway caller that reads its answer: `path` names the manifest rule, `contract`
 * lists the answer fields and the facts wanted from each.
 */
/** An AI answer's contract: the model's reply `content`, and the facts parsed from it. */
function aiAnswer<D extends Record<string, unknown>>(path: string, facts: D) {
  return {
    path,
    contract: defineRequestContract({ schema: z.object({ content: unreadable.text() }), sourceToDerived: { content: facts } }),
  };
}

export const GATEWAY_ANSWERS = {
  /** Google Calendar event insert / patch (`fields=id,htmlLink`). */
  googleCalendarEvent: {
    path: '/internal/gateway-answers/google-calendar-event',
    contract: defineRequestContract({
      schema: z.object({ id: unreadable.text().optional(), htmlLink: unreadable.text().optional() }),
      sourceToDerived: { id: { externalId: derive.externalId }, htmlLink: { httpsUrl: derive.httpsUrl } },
    }),
  },
  /** A desk app's ack of an outbound reply (`{ externalId }`): the app's id for the message. */
  appWebhookAck: {
    path: '/internal/gateway-answers/app-webhook-ack',
    contract: defineRequestContract({
      schema: z.object({ externalId: unreadable.text().optional() }),
      sourceToDerived: { externalId: { externalId: derive.externalId } },
    }),
  },
  /** A Slack Web API answer (`{ ok, error }`): `ok` is a boolean, read as it is; the error code is a fact. */
  slackApiResult: {
    path: '/internal/gateway-answers/slack-api-result',
    contract: defineRequestContract({
      schema: z.object({ error: unreadable.text().optional() }),
      sourceToDerived: { error: { externalId: derive.externalId } },
    }),
  },
  /** Gmail `messages.send` (`{ id, threadId }`). */
  gmailSendResult: {
    path: '/internal/gateway-answers/gmail-send-result',
    contract: defineRequestContract({
      schema: z.object({ id: unreadable.text().optional(), threadId: unreadable.text().optional() }),
      sourceToDerived: { id: { externalId: derive.externalId }, threadId: { externalId: derive.externalId } },
    }),
  },
  /** Microsoft Graph `createReply` (a reply draft): its ids, as the desk stores them for threading. */
  outlookDraft: {
    path: '/internal/gateway-answers/outlook-draft',
    contract: defineRequestContract({
      schema: z.object({
        id: unreadable.text().optional(),
        internetMessageId: unreadable.text().optional(),
        conversationId: unreadable.text().optional(),
      }),
      sourceToDerived: {
        id: { messageRef: derive.messageRef },
        internetMessageId: { messageRef: derive.messageRef },
        conversationId: { messageRef: derive.messageRef },
      },
    }),
  },
  /** Microsoft Graph `createUploadSession` (`{ uploadUrl }`): the pre-authenticated link the chunks go to. */
  outlookUploadSession: {
    path: '/internal/gateway-answers/outlook-upload-session',
    contract: defineRequestContract({
      schema: z.object({ uploadUrl: unreadable.text().optional() }),
      sourceToDerived: { uploadUrl: { httpsUrl: derive.httpsUrl } },
    }),
  },
  /** An external bot's streamed (SSE) reply, as one text: stored sealed, its message built by compose (botStreamText). */
  botStreamReply: {
    path: '/internal/gateway-answers/bot-stream-reply',
    contract: defineRequestContract({ schema: z.object({ content: unreadable.text() }), sourceToDerived: { content: {} } }),
  },
  /** An external bot's JSON reply: its text field (the first of content, message, response, text) is stored sealed. */
  botJsonReply: {
    path: '/internal/gateway-answers/bot-json-reply',
    contract: defineRequestContract({
      schema: z.object({
        content: unreadable.text().optional(),
        message: unreadable.text().optional(),
        response: unreadable.text().optional(),
        text: unreadable.text().optional(),
      }),
      sourceToDerived: { content: {}, message: {}, response: {}, text: {} },
    }),
  },
  // ── AI answers: the model's reply (`content`), read as bounded facts parsed from its JSON ──
  /** An LLM decision (llmDecision): per question, probability / level / option. */
  llmDecision: aiAnswer('/internal/gateway-answers/llm-decision', { decisionAnswers: derive.decisionAnswers }),
  /** A summary template selection (Call AI): the chosen template's id. */
  summaryTemplate: aiAnswer('/internal/gateway-answers/summary-template', { templateChoice: derive.templateChoice }),
  /** Message classification: thread type names and the message ids each cites. */
  threadTypes: aiAnswer('/internal/gateway-answers/thread-types', { threadTypeCitations: derive.threadTypeCitations }),
  /** A summariser reply (thread / recap): stored, sealed, built into its JSON by compose; no facts. */
  summary: aiAnswer('/internal/gateway-answers/summary', {}),
  /** Duplicate ticket analysis: the verdict, without the model's reason. */
  ticketDuplicate: aiAnswer('/internal/gateway-answers/ticket-duplicate', { duplicateVerdict: derive.duplicateVerdict }),
} as const;

export type GatewayAnswerName = keyof typeof GATEWAY_ANSWERS;
