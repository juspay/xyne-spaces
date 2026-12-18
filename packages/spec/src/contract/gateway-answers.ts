import { z } from 'zod';
import { defineRequestContract } from '../core/define.js';
import { derive } from '../core/extractors.js';
import { unreadableString } from '../core/unreadable-string.js';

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
    contract: defineRequestContract({ schema: z.object({ content: unreadableString() }), sourceToDerived: { content: facts } }),
  };
}

export const GATEWAY_ANSWERS = {
  /** Google Calendar event insert / patch (`fields=id,htmlLink`). */
  googleCalendarEvent: {
    path: '/internal/gateway-answers/google-calendar-event',
    contract: defineRequestContract({
      schema: z.object({ id: unreadableString().optional(), htmlLink: unreadableString().optional() }),
      sourceToDerived: { id: { externalId: derive.externalId }, htmlLink: { httpsUrl: derive.httpsUrl } },
    }),
  },
  /** A desk app's ack of an outbound reply (`{ externalId }`): the app's id for the message. */
  appWebhookAck: {
    path: '/internal/gateway-answers/app-webhook-ack',
    contract: defineRequestContract({
      schema: z.object({ externalId: unreadableString().optional() }),
      sourceToDerived: { externalId: { externalId: derive.externalId } },
    }),
  },
  /** A Slack Web API answer (`{ ok, error }`): `ok` is a boolean, read as it is; the error code is a fact. */
  slackApiResult: {
    path: '/internal/gateway-answers/slack-api-result',
    contract: defineRequestContract({
      schema: z.object({ error: unreadableString().optional() }),
      sourceToDerived: { error: { externalId: derive.externalId } },
    }),
  },
  /** Gmail `messages.send` (`{ id, threadId }`). */
  gmailSendResult: {
    path: '/internal/gateway-answers/gmail-send-result',
    contract: defineRequestContract({
      schema: z.object({ id: unreadableString().optional(), threadId: unreadableString().optional() }),
      sourceToDerived: { id: { externalId: derive.externalId }, threadId: { externalId: derive.externalId } },
    }),
  },
  /** Microsoft Graph `createReply` (a reply draft): its ids, as the desk stores them for threading. */
  outlookDraft: {
    path: '/internal/gateway-answers/outlook-draft',
    contract: defineRequestContract({
      schema: z.object({
        id: unreadableString().optional(),
        internetMessageId: unreadableString().optional(),
        conversationId: unreadableString().optional(),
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
      schema: z.object({ uploadUrl: unreadableString().optional() }),
      sourceToDerived: { uploadUrl: { httpsUrl: derive.httpsUrl } },
    }),
  },
  /**
   * FCM `messages:send` refused (`{ error: { status, details: [{ errorCode }] } }`): the error codes,
   * which tell a dead device token (UNREGISTERED, NOT_FOUND) from the rest. The message is not read.
   */
  fcmSendError: {
    path: '/internal/gateway-answers/fcm-send-error',
    contract: defineRequestContract({
      schema: z.object({
        error: z
          .object({
            status: unreadableString().optional(),
            details: z.array(z.object({ errorCode: unreadableString().optional() })).optional(),
          })
          .optional(),
      }),
      sourceToDerived: {
        'error.status': { externalId: derive.externalId },
        'error.details[].errorCode': { externalId: derive.externalId },
      },
    }),
  },
  // ── GitHub REST (SDLC, PR validation, release): names and ids as facts; numbers and booleans are read as they are ──
  /** `GET /user`: the login (the commit author name and noreply email use it, with the numeric `id`). */
  githubUser: {
    path: '/internal/gateway-answers/github-user',
    contract: defineRequestContract({
      schema: z.object({ login: unreadableString().optional() }),
      sourceToDerived: { login: { resourceName: derive.resourceName } },
    }),
  },
  /** `GET /user/repos` (a list, sent as `{ repos }`): each repository's name and owner. */
  githubRepos: {
    path: '/internal/gateway-answers/github-repos',
    contract: defineRequestContract({
      schema: z.object({
        repos: z.array(z.object({ name: unreadableString().optional(), owner: z.object({ login: unreadableString().optional() }).optional() })),
      }),
      sourceToDerived: {
        'repos[].name': { resourceName: derive.resourceName },
        'repos[].owner.login': { resourceName: derive.resourceName },
      },
    }),
  },
  /** `GET /repos/{owner}/{repo}`: its names, default branch and visibility. */
  githubRepo: {
    path: '/internal/gateway-answers/github-repo',
    contract: defineRequestContract({
      schema: z.object({
        name: unreadableString().optional(),
        full_name: unreadableString().optional(),
        default_branch: unreadableString().optional(),
        visibility: unreadableString().optional(),
        owner: z.object({ login: unreadableString().optional() }).optional(),
      }),
      sourceToDerived: {
        name: { resourceName: derive.resourceName },
        full_name: { resourceName: derive.resourceName },
        default_branch: { resourceName: derive.resourceName },
        visibility: { externalId: derive.externalId },
        'owner.login': { resourceName: derive.resourceName },
      },
    }),
  },
  /** A pull request (`POST` / `GET /repos/{owner}/{repo}/pulls[/{n}]`): its link, state and branches. */
  githubPullRequest: {
    path: '/internal/gateway-answers/github-pull-request',
    contract: defineRequestContract({
      schema: z.object({
        html_url: unreadableString().optional(),
        state: unreadableString().optional(),
        merged_at: unreadableString().nullable().optional(),
        head: z.object({ ref: unreadableString().optional() }).optional(),
        base: z.object({ ref: unreadableString().optional() }).optional(),
      }),
      sourceToDerived: {
        html_url: { httpsUrl: derive.httpsUrl },
        state: { externalId: derive.externalId },
        merged_at: { externalId: derive.externalId },
        'head.ref': { resourceName: derive.resourceName },
        'base.ref': { resourceName: derive.resourceName },
      },
    }),
  },
  /** `GET /repos/{owner}/{repo}/git/ref/heads/{branch}`: the branch head's SHA. */
  githubBranchRef: {
    path: '/internal/gateway-answers/github-branch-ref',
    contract: defineRequestContract({
      schema: z.object({ object: z.object({ sha: unreadableString().optional() }).optional() }),
      sourceToDerived: { 'object.sha': { externalId: derive.externalId } },
    }),
  },
  /** `GET /repos/{owner}/{repo}/commits/{sha}/statuses` (a list, sent as `{ statuses }`): each context's hash. */
  githubCommitStatuses: {
    path: '/internal/gateway-answers/github-commit-statuses',
    contract: defineRequestContract({
      schema: z.object({ statuses: z.array(z.object({ context: unreadableString().optional() })) }),
      sourceToDerived: { 'statuses[].context': { textHash: derive.textHash } },
    }),
  },
  /** An external bot's streamed (SSE) reply, as one text: stored sealed, its message built by compose (botStreamText). */
  botStreamReply: {
    path: '/internal/gateway-answers/bot-stream-reply',
    contract: defineRequestContract({ schema: z.object({ content: unreadableString() }), sourceToDerived: { content: {} } }),
  },
  /** An external bot's JSON reply: its text field (the first of content, message, response, text) is stored sealed. */
  botJsonReply: {
    path: '/internal/gateway-answers/bot-json-reply',
    contract: defineRequestContract({
      schema: z.object({
        content: unreadableString().optional(),
        message: unreadableString().optional(),
        response: unreadableString().optional(),
        text: unreadableString().optional(),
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
  /** A ticket description (description generator, demerge): stored, sealed, taken out of its JSON by compose; no facts. */
  ticketDescription: aiAnswer('/internal/gateway-answers/ticket-description', {}),
  /** Duplicate ticket analysis: the verdict, without the model's reason. */
  ticketDuplicate: aiAnswer('/internal/gateway-answers/ticket-duplicate', { duplicateVerdict: derive.duplicateVerdict }),
  /** Ticket board suggestion: the chosen board's id, one of the candidates sent. */
  ticketBoard: aiAnswer('/internal/gateway-answers/ticket-board', { chosenId: derive.chosenId }),
  /** AI tag generation: the picked category and tag names; each reason is stored sealed (compose replyJsonText). */
  tags: aiAnswer('/internal/gateway-answers/tags', { tagPicks: derive.tagPicks }),
  /** A ticket title and type: the type as a fact; the title is sealed (compose replyJsonText). */
  ticketTitle: aiAnswer('/internal/gateway-answers/ticket-title', { ticketTitleReply: derive.ticketTitleReply }),
} as const;

export type GatewayAnswerName = keyof typeof GATEWAY_ANSWERS;
