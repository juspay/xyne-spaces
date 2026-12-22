import type { APIRequestContext } from '@playwright/test';
import { config } from '@/config';

export interface MockDeskMailFixture {
  alias: string;
  subject: string;
  body: string;
  from: string;
  to: string;
  cc?: string[];
  bcc?: string[];
  replyTo?: string[];
  attachments?: MockDeskAttachmentFixture[];
  threadId: string;
  messageId: string;
  channelAlias?: string;
  conversationId?: string;
  // Set for mails sent through the Desk composer UI: the visible text typed.
  // The composer decorates the stored HTML, so ingestion compares text only.
  composedText?: string;
  ticketId?: string;
  xyneId?: string;
  // Set for Slack messages: the author, a user on the Desk mock server's fake Slack.
  slackUser?: { id: string; name: string; email: string };
}

interface MockDeskAttachmentFixture {
  filename: string;
  mimetype: string;
  size: number;
}

/** A mail the Desk mock server (fake Gmail API) received from the backend. */
export interface SentMail {
  threadId?: unknown;
  from?: unknown;
  to?: unknown;
  cc?: unknown;
  bcc?: unknown;
  subject?: unknown;
  body?: unknown;
  kind?: unknown;
  status?: unknown;
  attachmentCount?: unknown;
}

export interface DeskTicketDetails {
  ticket?: {
    id?: string;
    xyneId?: string;
    title?: string;
    description?: string;
    priority?: string;
    statusV2?: string;
    channelId?: string;
    isArchived?: boolean;
    mergedIntoTicketId?: string | null;
  };
  emails?: Array<{
    id?: string;
    subject?: string;
    body?: string;
    from?: string;
    to?: string[];
    cc?: string[];
    bcc?: string[];
    replyTo?: string[];
    externalThreadId?: string | null;
    externalMessageId?: string | null;
  }>;
  attachments?: Array<{
    entityId?: string;
    originalFilename?: string;
    mimetype?: string;
    size?: number;
  }>;
}

export interface DeskChannelTicket {
  title?: string;
  conversationId?: string;
}

export interface MockDlMail {
  dlEmail?: unknown;
  subject?: unknown;
}

export interface ConnectedDeskSourceStatus {
  email?: string | null;
  isConnected?: boolean;
  hasSource?: boolean;
  sourceType?: string | null;
  connectedLabel?: string | null;
}

export type PubSubMessage = Record<string, unknown>;

export interface PubSubBatch {
  messageIds: string[];
  failedAtIndex?: number;
}

/** What the Desk mock server puts in a mailbox's inbox (POST /__mock/gmail/deliver). */
export interface DeliveredMail {
  id: string;
  threadId: string;
  from: string;
  to: string[];
  cc?: string[];
  replyTo?: string[];
  subject: string;
  body: string;
  attachments?: MockDeskAttachmentFixture[];
}

/** A mailbox on the Desk mock server: its history position and how often the backend read it. */
export interface MockMailboxStatus {
  historyId: string;
  historyReads: number;
  readUpTo: string;
  failures: Record<string, number>;
}

export const DEFAULT_DESK_API_USER_ALIAS = 'admin-1';
export const DESK_UI_TIMEOUT_MS = config.timeout * 2;
// The backend's Gmail poller reads each mailbox every 2 seconds (backend-worker), then
// ingests new mail one message at a time. The timeouts are ceilings for a slow CI host;
// a mail normally lands within a few seconds, and the suite checks for it 4 times a second.
export const DESK_INGEST_BASE_TIMEOUT_MS = 60_000;
export const DESK_INGEST_PER_MESSAGE_TIMEOUT_MS = 6_000;
export const DESK_INGEST_POLL_INTERVAL_MS = 250;
// The workspace's test Slack app (stored by /api/test/desk/slack-workspace): Slack desk channels
// copy these, the backend calls the Desk mock server's fake Slack with the bot token, and the
// suite signs its Slack events with the signing secret, as Slack does. Not real credentials.
export const MOCK_SLACK_SIGNING_SECRET = 'desk-mock-slack-signing-secret';
export const MOCK_SLACK_BOT_TOKEN = 'xoxb-desk-mock';

export const mockDeskMails = new Map<string, MockDeskMailFixture>();
export const deskChannelDlEmails = new Map<string, string>();
// The mailbox that receives a Desk channel's mail on the Desk mock server: the channel's
// own Gmail for a personal desk, the workspace's shared mailbox for a DL desk.
export const deskChannelInboxes = new Map<string, string>();
export const slackChannelIds = new Map<string, string>();
export const mockDlEmails = new Map<string, string>();
export const mockPubSubBatches = new Map<string, PubSubBatch>();
export const mockPubSubMessages = new Map<string, PubSubMessage[]>();
export const apiContextsByUserAlias = new Map<string, APIRequestContext>();

async function disposeDeskApiContexts(): Promise<void> {
  const contexts = [...apiContextsByUserAlias.values()];
  apiContextsByUserAlias.clear();

  await Promise.allSettled(contexts.map((apiContext) => apiContext.dispose()));
}

export async function resetDeskScenarioState(): Promise<void> {
  mockDeskMails.clear();
  deskChannelDlEmails.clear();
  deskChannelInboxes.clear();
  slackChannelIds.clear();
  mockDlEmails.clear();
  mockPubSubBatches.clear();
  mockPubSubMessages.clear();
  await disposeDeskApiContexts();
}
