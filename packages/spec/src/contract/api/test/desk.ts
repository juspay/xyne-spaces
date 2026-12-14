import { route } from '../../../core/api-route.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

// `/test/desk`: mock Desk fixtures for the xyne-automation Desk suite. Mounted with the rest of
// `/test` (tests, or dev auth in development), and every handler also refuses (403) unless
// DESK_MOCK_ENABLED is on. Request fields stay `unknown` so the handlers keep validating them
// themselves, with the error messages the suite asserts on.

const optional = z.unknown().optional();
const success = z.literal(true);
const successAnswer = z.object({ success });

const channelIdParams = z.object({ channelId: z.string() });
const conversationIdParams = z.object({ conversationId: z.string() });
const dlEmailParams = z.object({ dlEmail: z.string() });

/** A mock Desk ExternalSource, without its (mock) credentials. */
const externalSource = z.object({
  id: z.string(),
  name: z.string(),
  sourceType: z.string(),
  displayName: z.string(),
  workspaceId: z.string(),
  channelId: z.string().nullable(),
  ownerUserId: z.string().nullable(),
  isActive: z.boolean(),
});
const externalSourceAnswer = z.object({ success, externalSource });

/** An outbound mail the mock provider captured instead of sending. */
const sentMail = z.object({
  id: z.string(),
  kind: z.enum(['reply', 'compose']),
  status: z.literal('sent'),
  channelId: z.string(),
  conversationId: z.string().optional(),
  from: z.string(),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  bcc: z.array(z.string()),
  subject: z.string(),
  body: z.string(),
  threadId: z.string(),
  messageId: z.string(),
  attachmentCount: z.number(),
  createdAt: z.string(),
});
const sentMailQuery = z.object({ channelId: optional, conversationId: optional });

const mockDl = z.object({ email: z.string(), members: z.array(z.string()) });
const mockDlAnswer = z.object({ success, dl: mockDl });
const mockDlMail = z.object({
  id: z.string(),
  dlEmail: z.string(),
  from: z.string(),
  to: z.array(z.string()),
  subject: z.string(),
  body: z.string(),
  createdAt: z.string(),
});

/** A conversation the fixture created (or found already created: `isDuplicate`). */
const createdConversation = {
  isDuplicate: z.boolean().optional(),
  conversationId: z.string().optional(),
  conversation: z.object({ conversationId: z.string() }).optional(),
  email: z.object({ id: z.string() }).optional(),
  ticket: z.object({ id: z.string(), xyneId: z.string() }).optional(),
};

const ticketSummary = {
  id: z.string(),
  xyneId: z.string(),
  title: z.string(),
  priority: z.string(),
  statusV2: z.string(),
  channelId: z.string(),
  conversationId: z.string(),
};

export const desk = route('/desk', {
  /** Configures the workspace's mock shared mailbox (workspace owners and admins). */
  workspaceMailbox: {
    method: 'POST',
    path: '/workspace-mailbox',
    body: z.object({ email: optional, sourceType: optional }),
    response: externalSourceAnswer,
  },
  /** Attaches a mock personal mailbox (or Slack desk) source to a Desk channel. */
  channelSource: {
    method: 'POST',
    path: '/channel-source',
    body: z.object({ channelId: optional, email: optional, sourceType: optional }),
    response: externalSourceAnswer,
  },
  /** Disconnects a channel's mock source, as the dashboard's disconnect does. */
  channelSourceDisconnect: {
    method: 'POST',
    path: '/channel-source/:channelId/disconnect',
    params: channelIdParams,
    response: successAnswer,
  },
  /** Sets a channel's Desk auto-merge preference (workspace owners and admins). */
  autoMerge: {
    method: 'PATCH',
    path: '/channel/:channelId/auto-merge',
    params: channelIdParams,
    body: z.object({ enabled: optional }),
    response: z.object({ success, channelId: z.string(), emailMergeMode: z.string() }),
  },
  /** A channel's tickets, oldest first. */
  channelTickets: {
    method: 'GET',
    path: '/channel/:channelId/tickets',
    params: channelIdParams,
    response: z.object({
      tickets: z.array(z.object({ id: z.string(), conversationId: z.string(), title: z.string() })),
    }),
  },
  /** Configures the workspace's mock Slack install (workspace owners and admins). */
  slackWorkspace: {
    method: 'POST',
    path: '/slack-workspace',
    response: externalSourceAnswer,
  },
  /** Delivers a mock incoming email: a new ticket, or a reply on the ticket of its thread. */
  incomingEmail: {
    method: 'POST',
    path: '/incoming-email',
    body: z.object({
      channelId: optional,
      subject: optional,
      body: optional,
      from: optional,
      to: optional,
      cc: optional,
      bcc: optional,
      replyTo: optional,
      attachments: optional,
      threadId: optional,
      messageId: optional,
      receivedAt: optional,
    }),
    response: z.object({
      success,
      mode: z.enum(['reply', 'new']),
      emailId: z.string().optional(),
      externalThreadId: z.string().optional(),
      externalMessageId: z.string().optional(),
      ...createdConversation,
    }),
  },
  /** Delivers a mock Slack desk message as a new ticket. */
  slackEvent: {
    method: 'POST',
    path: '/slack-event',
    body: z.object({
      channelId: optional,
      from: optional,
      subject: optional,
      body: optional,
      to: optional,
      threadId: optional,
      messageId: optional,
    }),
    response: z.object({ success, ...createdConversation }),
  },
  /**
   * Publishes a Pub/Sub-shaped Gmail batch through the real ingestion pipeline (no Google calls).
   * `failAtMessageId` fails that delivery at that message: 503 `{ success: false, retryable: true }`.
   */
  bulkGmail: {
    method: 'POST',
    path: '/pubsub/bulk-gmail',
    body: z.object({ channelId: optional, historyId: optional, messages: optional, failAtMessageId: optional }),
    response: z.object({
      success,
      published: z.number(),
      processed: z.number(),
      created: z.number(),
      duplicates: z.number(),
      skipped: z.number(),
      results: z.array(z.object({ action: z.enum(['created', 'updated', 'duplicate', 'skipped']) })),
    }),
  },
  /** A Desk ticket with its emails and their attachments. */
  ticket: {
    method: 'GET',
    path: '/ticket/:conversationId',
    params: conversationIdParams,
    response: z.object({
      success,
      ticket: z.object({
        ...ticketSummary,
        description: unreadableString(),
        isArchived: z.boolean(),
        mergedIntoTicketId: z.string().nullable(),
      }),
      emails: z.array(
        z.object({
          id: z.string(),
          subject: z.string(),
          body: z.string(),
          from: z.string(),
          to: z.array(z.string()),
          cc: z.array(z.string()),
          bcc: z.array(z.string()),
          replyTo: z.array(z.string()),
          externalThreadId: z.string(),
          externalMessageId: z.string(),
        }),
      ),
      attachments: z.array(
        z.object({
          id: z.string(),
          entityId: z.string(),
          originalFilename: unreadableString(),
          mimetype: z.string(),
          size: z.number(),
        }),
      ),
    }),
  },
  /** Sets a Desk ticket's priority and/or status. */
  updateTicket: {
    method: 'PATCH',
    path: '/ticket/:conversationId',
    params: conversationIdParams,
    body: z.object({ priority: optional, status: optional }),
    response: z.object({ success, ticket: z.object(ticketSummary) }),
  },
  /** The mails the mock provider captured, by channel or conversation (workspace owners and admins). */
  sentMails: {
    method: 'GET',
    path: '/sent-mails',
    query: sentMailQuery,
    response: z.object({ sentMails: z.array(sentMail) }),
  },
  /** Forgets the captured mails of a channel or conversation (workspace owners and admins). */
  resetSentMails: {
    method: 'DELETE',
    path: '/sent-mails',
    query: sentMailQuery,
    response: successAnswer,
  },
  /** Forgets every mock DL, mock inbox and the incoming-email rate limit (workspace owners and admins). */
  resetMockDl: {
    method: 'POST',
    path: '/mock-dl/reset',
    response: successAnswer,
  },
  /** Creates a mock distribution list (workspace owners and admins). */
  createMockDl: {
    method: 'POST',
    path: '/mock-dl',
    body: z.object({ email: optional }),
    response: mockDlAnswer,
  },
  /** Adds a member to a mock DL (workspace owners and admins). */
  addMockDlMember: {
    method: 'POST',
    path: '/mock-dl/:dlEmail/members',
    params: dlEmailParams,
    body: z.object({ memberEmail: optional }),
    response: mockDlAnswer,
  },
  /** Removes a member from a mock DL (workspace owners and admins). */
  removeMockDlMember: {
    method: 'DELETE',
    path: '/mock-dl/:dlEmail/members/:memberEmail',
    params: z.object({ dlEmail: z.string(), memberEmail: z.string() }),
    response: mockDlAnswer,
  },
  /** Sends a mail to a mock DL: one copy lands in each member's mock inbox (workspace owners and admins). */
  sendToMockDl: {
    method: 'POST',
    path: '/mock-dl/:dlEmail/send',
    params: dlEmailParams,
    body: z.object({ from: optional, subject: optional, body: optional }),
    response: z.object({ success, mail: mockDlMail }),
  },
  /** A mock inbox's mails (workspace owners and admins). */
  mockInbox: {
    method: 'GET',
    path: '/mock-inbox/:email',
    params: z.object({ email: z.string() }),
    response: z.object({ inbox: z.array(mockDlMail) }),
  },
});
