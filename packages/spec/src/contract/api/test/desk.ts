import { route } from '../../../core/api-route.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

// `/test/desk`: Desk fixtures for the xyne-automation Desk suite. Mounted with the rest of
// `/test` (tests, or dev auth in development), and every handler also refuses (403) outside
// those environments. Mail, Slack events and setting changes go through the product's own
// routes against the Desk mock server; these cover what has no product route. Request fields
// stay `unknown` so the handlers keep validating them themselves.

const optional = z.unknown().optional();
const success = z.literal(true);

const channelIdParams = z.object({ channelId: z.string() });
const conversationIdParams = z.object({ conversationId: z.string() });

/** A Desk ExternalSource, without its credentials. */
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

const ticketSummary = {
  id: z.string(),
  xyneId: z.string(),
  title: unreadableString(),
  priority: z.string(),
  statusV2: z.string(),
  channelId: z.string(),
  conversationId: z.string(),
};

export const desk = route('/desk', {
  /** A channel's tickets, oldest first. */
  channelTickets: {
    method: 'GET',
    path: '/channel/:channelId/tickets',
    params: channelIdParams,
    response: z.object({
      tickets: z.array(z.object({ id: z.string(), conversationId: z.string(), title: unreadableString() })),
    }),
  },
  /**
   * Stores the workspace's Slack app credentials, as an operator does by hand in production
   * (workspace owners and admins). The test values point at the Desk mock server's fake Slack.
   */
  slackWorkspace: {
    method: 'POST',
    path: '/slack-workspace',
    body: z.object({ signingSecret: optional, botOauthToken: optional }),
    response: z.object({ success, externalSource }),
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
          subject: unreadableString(),
          body: unreadableString(),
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
});
