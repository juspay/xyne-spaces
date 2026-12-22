/**
 * Google Gmail Service
 * Gmail API interactions: message fetching/parsing, watch setup, Pub/Sub config,
 * ExternalSource provisioning, and email sending with auto token refresh.
 */

import { google } from 'googleapis';
import { UnreadableString } from '@xyne/spec';
import { PubSub, type ClientConfig } from '@google-cloud/pubsub';
import { decrypt, encrypt } from './encryptionService';
import { logger } from '@/utils/logger';
import { CANVAS_REF_TOKEN } from '@/utils/canvasRef';
import {
  GmailMessageData,
  GmailAttachment,
  ParsedEmailData,
} from '../integrations/adapters/google/types';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { config as appConfig } from '@/config/env';
import type { OutgoingAttachment } from '@/integrations/core/baseMailReplySender';
import { buildGmailRaw, plainMailText, type MailText } from '@/services/email/unreadableMail';
import { answerFact } from '@/services/callAi/gatewayLlm';
import { answerItems, gmailCall, GmailApiError, type DeskGmailMailbox } from '@/services/gmail/deskGmailApi';
import type { DbExternalSource } from '@/database/db';

// ─── Constants ──────────────────────────────────────────────────────────────

const TAG = '[GoogleService]';
const SOURCE_NAME_PREFIX = 'google-';
const DEFAULT_PUBSUB_TOPIC = 'gmail-notifications';
const PUBSUB_ACK_DEADLINE_SECONDS = 600;
const PUBSUB_MESSAGE_RETENTION_SECONDS = 7 * 24 * 60 * 60;
// gRPC status codes from @google-cloud/pubsub errors.
const GRPC_ALREADY_EXISTS = 6;
const DEFAULT_BACKEND_URL = 'http://localhost:3000';
// One shared Pub/Sub subscription per env handles every Google source — body's
// emailAddress routes to the right ExternalSource at request time. Env suffix
// keeps dev/staging/prod from overwriting each other's pushConfig.
const SHARED_SUBSCRIPTION_BASE = 'gmail-google-shared';
export const SHARED_GOOGLE_WEBHOOK_PATH = '/api/external-source-sync/google/ingest';

// ─── Types ──────────────────────────────────────────────────────────────────

interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
}

interface WatchResult {
  historyId: string;
  expiration: string;
}

interface MailboxSyncStart {
  historyId: string;
  /** Null in poll mode, which sets up no watch. */
  expiration: string | null;
  /** Null in poll mode, which uses no Pub/Sub subscription. */
  subscriptionName: string | null;
}

export interface GmailMessageRef {
  id: string;
  threadId: string;
  labelIds?: string[];
}

interface ReplyParams {
  /** HTML body; may hold sealed parts (a call invite). */
  content: MailText;
  subject: MailText;
  to: string[];
  cc?: string[];
  bcc?: string[];
  threadId: string;
  latestExternalMessageId: string;
  fromEmailAddress?: string;
  /** Optional file attachments (e.g. ICS calendar invite or user-uploaded files). */
  attachments?: OutgoingAttachment[];
}

interface ReplyResult {
  threadId: string;
  messageId: string;
}

interface MimeOptions {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
  attachments?: Array<{
    name: string;
    contentType: string;
    content: Buffer | string;
    cid?: string;
    isInline?: boolean;
  }>;
}

interface NewEmailParams {
  subject: string;
  content: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  fromEmailAddress?: string;
  attachments?: MimeOptions['attachments'];
}


// ─── Service ────────────────────────────────────────────────────────────────

/** The ExternalSource row a desk mailbox is read from: its tokens are the sealed columns. */
export type GmailSourceRow = Pick<DbExternalSource, 'id' | 'workspaceId' | 'credentials' | 'accessToken' | 'refreshToken'>;

/** A desk mailbox's address, from `credentials` (which holds no token). */
export function mailboxEmailOf(encryptedCredentials: string): string {
  return (JSON.parse(decrypt(encryptedCredentials)) as { email?: string }).email ?? '';
}

export class GoogleService {
  private constructor(
    private readonly mailbox: DeskGmailMailbox,
    private readonly email: string,
  ) {}

  /** The service for a stored desk mailbox: its sealed tokens, refreshed tokens stored sealed. */
  static forSource(source: GmailSourceRow): GoogleService {
    return new GoogleService(
      { sourceId: source.id, workspaceId: source.workspaceId, accessToken: source.accessToken, refreshToken: source.refreshToken },
      mailboxEmailOf(source.credentials),
    );
  }

  /** The service for a mailbox being connected (not stored yet): its sealed tokens from the code exchange. */
  static forConnect(params: { workspaceId: string; accessToken: UnreadableString | null; refreshToken: UnreadableString | null; email: string }): GoogleService {
    return new GoogleService({ workspaceId: params.workspaceId, accessToken: params.accessToken, refreshToken: params.refreshToken }, params.email);
  }

  getUserEmail(): string {
    return this.email;
  }

  // ─── Gmail API — Messages ────────────────────────────────────────────────

  async getMessageById(_messageId: string): Promise<GmailMessageData | null> {
    // The message is read sealed (gmailMessage) with the desk pipeline on facts and sealed text.
    throw new Error('Gmail messages are read sealed; the plaintext read is gone');
  }

  async getAttachment(_messageId: string, _attachmentId: string): Promise<string | null> {
    // An attachment comes back as a sealed file (the gateway's file answer), never as bytes.
    throw new Error('Gmail attachments are read sealed; the plaintext read is gone');
  }

  async listMessagesFromHistoryWithCursor(
    startHistoryId: string,
  ): Promise<{ messageIds: string[]; historyId: string | null }> {
    const { messages, historyId } = await this.listMessageRefsFromHistory(startHistoryId);
    const ingestable = messages.filter(m => !m.labelIds?.includes('DRAFT'));
    return { messageIds: ingestable.map(m => m.id), historyId };
  }

  async listMessageRefsFromHistory(
    startHistoryId: string,
  ): Promise<{ messages: GmailMessageRef[]; historyId: string | null }> {
    try {
      const messages: GmailMessageRef[] = [];
      let historyId: string | null = null;
      let pageToken: string | undefined;

      do {
        const { facts, body } = await withGmailRetry(`history.list ${startHistoryId}`, () =>
          gmailCall(this.mailbox, {
            path: '/history',
            query: { startHistoryId, historyTypes: 'messageAdded', pageToken },
            answer: 'gmailHistory',
            operation: 'history.list',
          }),
        );

        for (const record of answerItems(body, 'history')) {
          for (const added of answerItems(record.raw, 'messagesAdded')) {
            const at = `${record.path}.${added.path}.message`;
            const id = answerFact(facts, `${at}.id`, 'externalId');
            if (!id) continue;
            const labels = answerItems(added.raw, 'message.labelIds')
              .map((_, index) => answerFact(facts, `${at}.labelIds[${index}]`, 'externalId'))
              .filter((label): label is string => !!label);
            messages.push({
              id,
              threadId: answerFact(facts, `${at}.threadId`, 'externalId') ?? id,
              ...(labels.length > 0 && { labelIds: labels }),
            });
          }
        }

        historyId = answerFact(facts, 'historyId', 'externalId') ?? historyId;
        pageToken = answerFact(facts, 'nextPageToken', 'pageToken');
      } while (pageToken);

      return { messages, historyId };
    } catch (error) {
      const status = getHttpStatus(error);
      logger.error(`${TAG} Failed to fetch Gmail history`, { status, startHistoryId, error: getErrorMessage(error) });
      throw Object.assign(new Error(`Failed to fetch Gmail history: ${getErrorMessage(error)}`), { status });
    }
  }

  async fetchCurrentHistoryId(): Promise<string> {
    const { facts } = await withGmailRetry('users.getProfile', () =>
      gmailCall(this.mailbox, { path: '/profile', answer: 'gmailProfile', operation: 'users.getProfile' }),
    );
    const historyId = answerFact(facts, 'historyId', 'externalId');
    if (!historyId) throw new Error('Gmail returned no historyId');
    return historyId;
  }

  /** The mailbox's own address (users.getProfile), as a fact. */
  async fetchProfileEmail(): Promise<string | null> {
    const { facts } = await gmailCall(this.mailbox, { path: '/profile', answer: 'gmailProfile', operation: 'users.getProfile' });
    return (facts.emailAddress as { emailAddress?: string | null } | undefined)?.emailAddress ?? null;
  }

  async listMessagesByDateRange(params: {
    startDate: string;
    endDate: string;
    maxMessages?: number | null;
    extraQuery?: string;
  }): Promise<Array<{ id: string; threadId: string }>> {
    const { startDate, endDate, maxMessages = 2000, extraQuery } = params;
    const afterUnix = Math.floor(Date.parse(startDate) / 1000);
    const beforeUnix = Math.floor(Date.parse(endDate) / 1000);
    if (Number.isNaN(afterUnix) || Number.isNaN(beforeUnix)) {
      throw new Error('Invalid startDate or endDate');
    }

    const baseQuery = `after:${afterUnix} before:${beforeUnix} -in:drafts`;
    const q = extraQuery ? `${baseQuery} ${extraQuery}` : baseQuery;

    const messages: Array<{ id: string; threadId: string }> = [];
    let pageToken: string | undefined;

    try {
      do {
        const maxResults = maxMessages === null ? 100 : Math.min(100, maxMessages - messages.length);
        const { facts, body } = await withGmailRetry('messages.list', () =>
          gmailCall(this.mailbox, {
            path: '/messages',
            query: { q, maxResults: String(maxResults), pageToken },
            answer: 'gmailMessageList',
            operation: 'messages.list',
          }),
        );

        for (const item of answerItems(body, 'messages')) {
          const id = answerFact(facts, `${item.path}.id`, 'externalId');
          if (id) messages.push({ id, threadId: answerFact(facts, `${item.path}.threadId`, 'externalId') ?? id });
          if (maxMessages !== null && messages.length >= maxMessages) break;
        }

        pageToken = answerFact(facts, 'nextPageToken', 'pageToken');
      } while (pageToken && (maxMessages === null || messages.length < maxMessages));

      return messages;
    } catch (error) {
      logger.error(`${TAG} Failed to list messages by date range`, { error: getErrorMessage(error) });
      throw new Error(`Failed to list messages by date range: ${getErrorMessage(error)}`);
    }
  }

  // ─── Gmail API — Watch ───────────────────────────────────────────────────

  async setupGmailWatch(): Promise<WatchResult> {
    const topicName = appConfig.google.pubsubTopic;
    if (!topicName) throw new Error('GOOGLE_PUBSUB_TOPIC env variable is not set');

    try {
      const { facts } = await gmailCall(this.mailbox, {
        method: 'POST',
        path: '/watch',
        body: { topicName, labelIds: ['INBOX', 'SENT'] },
        answer: 'gmailWatch',
        operation: 'users.watch',
      });

      const historyId = answerFact(facts, 'historyId', 'externalId');
      const expiration = answerFact(facts, 'expiration', 'externalId');
      if (!historyId || !expiration || !/^\d+$/.test(expiration)) {
        throw new Error('Missing historyId or expiration in watch response');
      }

      const expirationIso = new Date(parseInt(expiration)).toISOString();
      logger.info(`${TAG} Gmail watch setup`, { historyId, expiration: expirationIso });

      return { historyId, expiration: expirationIso };
    } catch (error) {
      logger.error(`${TAG} Failed to setup Gmail watch`, { error: getErrorMessage(error) });
      throw new Error(`Failed to setup Gmail watch: ${getErrorMessage(error)}`);
    }
  }

  async renewGmailWatch(): Promise<WatchResult> {
    return this.setupGmailWatch();
  }

  /**
   * Stop Gmail publishing this mailbox's events to the Pub/Sub topic.
   * Used during desk disconnect so push notifications halt immediately
   * instead of waiting up to 7 days for the watch to naturally expire.
   * Idempotent: a 404 from Gmail (no active watch) is treated as success.
   */
  async stopGmailWatch(): Promise<void> {
    try {
      await gmailCall(this.mailbox, { method: 'POST', path: '/stop', answer: null, operation: 'users.stop' });
      logger.info(`${TAG} Gmail watch stopped`);
    } catch (error) {
      // 404 = no active watch (already stopped, expired, or never set up).
      // Desired end state is "no watch publishing", which is already true.
      if (getHttpStatus(error) === 404) {
        logger.info(`${TAG} No active Gmail watch to stop (already inactive)`);
        return;
      }
      logger.error(`${TAG} Failed to stop Gmail watch`, { error: getErrorMessage(error) });
      throw new Error(`Failed to stop Gmail watch: ${getErrorMessage(error)}`);
    }
  }

  /** The Message-Id and References of a mailbox message, for a reply's threading headers (facts). */
  async threadingHeaders(messageId: string): Promise<{ inReplyTo?: string; references?: string }> {
    try {
      const { facts, body } = await gmailCall(this.mailbox, {
        path: `/messages/${encodeURIComponent(messageId)}`,
        query: { format: 'metadata', metadataHeaders: ['Message-Id', 'References'] },
        answer: 'gmailThreadingHeaders',
        operation: 'messages.get metadata',
      });
      let inReplyTo: string | undefined;
      let prevRefs: string[] = [];
      for (const header of answerItems(body, 'payload.headers')) {
        const name = answerFact(facts, `${header.path}.name`, 'externalId')?.toLowerCase();
        const value = facts[`${header.path}.value`] as { messageRef?: string | null; messageRefs?: string[] } | undefined;
        if (name === 'message-id' && value?.messageRef) inReplyTo = value.messageRef;
        if (name === 'references') prevRefs = value?.messageRefs ?? [];
      }
      const references = prevRefs.length ? `${prevRefs.join(' ')} ${inReplyTo ?? ''}`.trim() : inReplyTo;
      return { ...(inReplyTo && { inReplyTo }), ...(references && { references }) };
    } catch (error) {
      logger.warn(`${TAG} Could not fetch threading headers, sending without In-Reply-To`, {
        latestMessageId: messageId,
        error: getErrorMessage(error),
      });
      return {};
    }
  }

  // ─── Email Parsing ───────────────────────────────────────────────────────

  parseEmailData(messageData: GmailMessageData): ParsedEmailData {
    const headers = messageData.payload?.headers || [];

    const getHeader = (name: string): string | undefined =>
      headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value;

    const { textBody, htmlBody } = GoogleService.extractBody(messageData.payload);

    return {
      messageId: messageData.id,
      threadId: messageData.threadId,
      subject: getHeader('Subject'),
      from: getHeader('From'),
      to: parseEmailList(getHeader('To')),
      cc: parseEmailList(getHeader('Cc')),
      bcc: parseEmailList(getHeader('Bcc')),
      replyTo: parseEmailList(getHeader('Reply-To')),
      date: getHeader('Date'),
      textBody,
      htmlBody,
      body: htmlBody || textBody,
      attachments: GoogleService.extractAttachments(messageData.payload),
      rfcMessageId: getHeader('Message-ID') ?? getHeader('Message-Id'),
      inReplyTo: getHeader('In-Reply-To'),
      references: getHeader('References')?.split(/\s+/) || [],
    };
  }

  private static extractBody(payload: any): { textBody?: string; htmlBody?: string } {
    let textBody: string | undefined;
    let htmlBody: string | undefined;

    const walk = (part: any): void => {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        textBody = decodeBase64Url(part.body.data);
      } else if (part.mimeType === 'text/html' && part.body?.data) {
        htmlBody = decodeBase64Url(part.body.data);
      }
      part.parts?.forEach(walk);
    };

    // Body may live directly on the payload or nested in parts
    if (payload?.body?.data) walk(payload);
    payload?.parts?.forEach(walk);

    return { textBody, htmlBody };
  }

  private static getHeader(part: any, name: string): string | undefined {
    const h = (part.headers as Array<{ name: string; value: string }> | undefined)?.find(
      x => x.name?.toLowerCase() === name.toLowerCase(),
    );
    return h?.value;
  }

  /**
   * Walk the Gmail payload tree once and collect every attachment-like part.
   * Yields a unified shape — `attachmentId` is set when bytes need a follow-up
   * Gmail API fetch; `data` is set when bytes are already inline on the part
   * (small `cid:`-referenced images). Exactly one of the two is set.
   */
  private static extractAttachments(payload: any): GmailAttachment[] {
    const attachments: GmailAttachment[] = [];

    const walk = (part: any): void => {
      const body = part?.body;
      if (body) {
        const rawCid = GoogleService.getHeader(part, 'Content-ID');
        // Strip optional surrounding angle brackets per RFC 2392. Tolerates
        // missing brackets, repeated brackets, and stray whitespace.
        const contentId = rawCid ? rawCid.trim().replace(/^<+|>+$/g, '').trim() : undefined;
        const filename =
          part.filename && part.filename.length > 0
            ? part.filename
            : contentId
              ? `inline-${contentId}`
              : `attachment-${part.partId ?? Math.random().toString(36).slice(2, 8)}`;
        const mimeType = part.mimeType || 'application/octet-stream';

        if (body.attachmentId) {
          attachments.push({
            attachmentId: body.attachmentId,
            filename,
            mimeType,
            size: body.size || 0,
            ...(contentId && { contentId }),
          });
        } else if (body.data && contentId && mimeType.toLowerCase().startsWith('image/')) {
          // Inline `cid:` image — decode base64url right here so the caller
          // gets bytes uniformly (no extra Gmail API call needed for these).
          try {
            const base64 = String(body.data).replace(/-/g, '+').replace(/_/g, '/');
            const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
            attachments.push({
              data: Buffer.from(padded, 'base64'),
              filename,
              mimeType,
              size: body.size || 0,
              contentId,
            });
          } catch {
            /* skip malformed part */
          }
        }
      }
      part?.parts?.forEach(walk);
    };

    payload?.parts?.forEach(walk);
    return attachments;
  }

  // ─── ExternalSource + Pub/Sub provisioning ───────────────────────────────

  /**
   * A connected mailbox's watch (or poll cursor) and subscription, and what its ExternalSource row
   * stores: `credentials` with its address only, and the tokens in their sealed columns.
   */
  static async prepareExternalSourceNetwork(params: {
    emailAddress: string;
    workspaceId: string;
    accessToken: UnreadableString;
    refreshToken: UnreadableString;
    sourceName?: string;
  }): Promise<{
    sourceName: string;
    webhookUrl: string;
    subscriptionName: string | null;
    watchResult: Pick<MailboxSyncStart, 'historyId' | 'expiration'>;
    encryptedCredentials: string;
    tokenColumns: { accessToken: UnreadableString; refreshToken: UnreadableString };
  }> {
    const { emailAddress, workspaceId, accessToken, refreshToken } = params;
    const sourceName = params.sourceName || GoogleService.getSourceName(emailAddress);
    const service = GoogleService.forConnect({ workspaceId, accessToken, refreshToken, email: emailAddress });
    const { subscriptionName, ...watchResult } = await GoogleService.startMailboxSync(service);
    return {
      sourceName,
      webhookUrl: GoogleService.generateWebhookUrl(),
      subscriptionName,
      watchResult,
      encryptedCredentials: encrypt(JSON.stringify({ email: emailAddress })),
      // The tokens as the connect left them (a refresh during the watch call kept them in `service`).
      tokenColumns: { accessToken: service.mailbox.accessToken ?? accessToken, refreshToken: service.mailbox.refreshToken ?? refreshToken },
    };
  }

  /** What a newly connected mailbox needs in the configured delivery mode, plus its starting historyId. */
  private static async startMailboxSync(service: GoogleService): Promise<MailboxSyncStart> {
    if (appConfig.google.pubsubDeliveryMode === 'poll') {
      return { historyId: await service.fetchCurrentHistoryId(), expiration: null, subscriptionName: null };
    }
    const watchResult = await service.setupGmailWatch();
    return { ...watchResult, subscriptionName: await GoogleService.setupPubSubSubscription() };
  }

  /**
   * Ensure the env's shared subscription for the configured delivery mode
   * (GOOGLE_PUBSUB_DELIVERY_MODE) exists. Called on every Gmail source setup.
   */
  static async setupPubSubSubscription(): Promise<string> {
    return appConfig.google.pubsubDeliveryMode === 'pull'
      ? GoogleService.setupPullSubscription()
      : GoogleService.setupPushSubscription();
  }

  /**
   * Ensure the single shared push subscription exists for this env.
   * Idempotent: creates on first call, refreshes pushConfig only when the
   * webhookUrl/audience has drifted (e.g. BACKEND_URL changed across deploys),
   * no-ops otherwise. Source-level routing happens at request time via the
   * payload's emailAddress in GoogleFlow.getSourceNameFromDB.
   */
  static async setupPushSubscription(): Promise<string> {
    const webhookUrl = GoogleService.generateWebhookUrl();
    if (webhookUrl.includes('localhost') || webhookUrl.includes('127.0.0.1')) {
      logger.warn(`${TAG} Skipping Pub/Sub subscription setup — push endpoint is localhost and cannot be reached by Google Cloud (local dev mode)`);
      return 'local-dev-no-subscription';
    }

    const credentials = GoogleService.loadPubSubServiceAccount();
    const pubsub = new PubSub({
      projectId: appConfig.google.cloudProjectId,
      credentials,
    });

    const topicName = appConfig.google.pubsubTopic || DEFAULT_PUBSUB_TOPIC;
    const subscriptionName = GoogleService.getSharedSubscriptionName();

    const topic = pubsub.topic(topicName);
    const subscription = topic.subscription(subscriptionName);
    const [exists] = await subscription.exists();

    const pushConfig = {
      pushEndpoint: webhookUrl,
      oidcToken: {
        serviceAccountEmail: credentials.client_email,
        audience: webhookUrl,
      },
    };

    if (exists) {
      const [meta] = await subscription.getMetadata();
      const currentEndpoint = meta.pushConfig?.pushEndpoint;
      if (currentEndpoint === webhookUrl) {
        logger.info(`${TAG} Shared Pub/Sub subscription already current`, { subscriptionName });
      } else {
        await subscription.modifyPushConfig(pushConfig);
        logger.warn(`${TAG} Shared Pub/Sub subscription pushConfig drifted — refreshed`, {
          subscriptionName,
          previousEndpoint: currentEndpoint,
          newEndpoint: webhookUrl,
        });
      }
    } else {
      await topic.createSubscription(subscriptionName, {
        pushConfig,
        ackDeadlineSeconds: PUBSUB_ACK_DEADLINE_SECONDS,
      });
      logger.info(`${TAG} Shared Pub/Sub subscription created`, { subscriptionName, webhookUrl });
    }

    return subscriptionName;
  }

  /**
   * Ensure the env's shared pull subscription exists (idempotent). The
   * gmailPubSubPullWorker reads it over StreamingPull, so no public endpoint is
   * needed. Never touches the push subscription: retire that by hand once pull
   * is confirmed working. An existing subscription is left as it is.
   */
  static async setupPullSubscription(): Promise<string> {
    const pubsub = GoogleService.createPubSubClient();
    const topicName = appConfig.google.pubsubTopic || DEFAULT_PUBSUB_TOPIC;
    const subscriptionName = GoogleService.getPullSubscriptionName();
    const topic = pubsub.topic(topicName);
    const subscription = topic.subscription(subscriptionName);

    const [exists] = await subscription.exists();
    if (exists) {
      const [meta] = await subscription.getMetadata();
      if (meta.pushConfig?.pushEndpoint) {
        throw new Error(
          `Pub/Sub subscription ${subscriptionName} is a push subscription; pull mode needs a pull subscription`,
        );
      }
      logger.info(`${TAG} Shared Pub/Sub pull subscription already exists`, { subscriptionName });
      return subscriptionName;
    }

    const { pubsubDeadLetterTopic, pubsubMaxDeliveryAttempts } = appConfig.google;
    try {
      await topic.createSubscription(subscriptionName, {
        ackDeadlineSeconds: PUBSUB_ACK_DEADLINE_SECONDS,
        messageRetentionDuration: { seconds: PUBSUB_MESSAGE_RETENTION_SECONDS },
        // Back off nacked messages instead of redelivering them at once.
        retryPolicy: { minimumBackoff: { seconds: 10 }, maximumBackoff: { seconds: 600 } },
        ...(pubsubDeadLetterTopic && {
          deadLetterPolicy: {
            deadLetterTopic: pubsub.topic(pubsubDeadLetterTopic).name,
            maxDeliveryAttempts: pubsubMaxDeliveryAttempts,
          },
        }),
      });
      logger.info(`${TAG} Shared Pub/Sub pull subscription created`, {
        subscriptionName,
        topicName,
        deadLetterTopic: pubsubDeadLetterTopic || undefined,
      });
    } catch (error) {
      // Another pod created it between exists() and here.
      if ((error as { code?: number }).code !== GRPC_ALREADY_EXISTS) throw error;
      logger.info(`${TAG} Shared Pub/Sub pull subscription created concurrently`, { subscriptionName });
    }
    return subscriptionName;
  }

  /**
   * Pub/Sub client for pull mode. Uses the GOOGLE_PUBSUB_SERVICE_ACCOUNT_BASE64 key
   * when set, otherwise Application Default Credentials (Workload Identity), so a
   * stack can run without a key. grpc-js would send its channel through a
   * lower-case https_proxy/grpc_proxy (it ignores the upper-case ones);
   * 'grpc.enable_http_proxy': 0 keeps Pub/Sub on the direct private path.
   */
  static createPubSubClient(): PubSub {
    const credentials = GoogleService.loadOptionalPubSubServiceAccount();
    // gax passes 'grpc.*' keys through to the channel; ClientConfig doesn't type them.
    const options: ClientConfig & { 'grpc.enable_http_proxy': number } = {
      projectId: appConfig.google.cloudProjectId || undefined,
      ...(credentials && { credentials }),
      'grpc.enable_http_proxy': 0,
    };
    return new PubSub(options);
  }

  static generateWebhookUrl(): string {
    const baseUrl = appConfig.backendUrl || DEFAULT_BACKEND_URL;
    return `${baseUrl}${SHARED_GOOGLE_WEBHOOK_PATH}`;
  }

  static getSharedSubscriptionName(): string {
    return `${SHARED_SUBSCRIPTION_BASE}-${GoogleService.subscriptionEnvSuffix()}-push`;
  }

  static getPullSubscriptionName(): string {
    return (
      appConfig.google.pubsubPullSubscription
      || `${SHARED_SUBSCRIPTION_BASE}-${GoogleService.subscriptionEnvSuffix()}-pull`
    );
  }

  private static subscriptionEnvSuffix(): string {
    // Env classification from BACKEND_URL — keeps detection in sync with how
    // urlUtils.ts already distinguishes deployments, and avoids needing a new
    // dedicated env var:
    //   sandbox.example.org → sandbox
    //   localhost / ngrok / trycloudflare / 127.0.0.1 → dev
    //   anything else (prod domain) → prod
    const backendUrl = (appConfig.backendUrl).toLowerCase();
    let suffix: string;
    if (backendUrl.includes('sandbox')) {
      suffix = 'sandbox';
    } else if (
      backendUrl.includes('localhost')
      || backendUrl.includes('127.0.0.1')
      || backendUrl.includes('ngrok')
      || backendUrl.includes('trycloudflare')
    ) {
      suffix = 'dev';
    } else {
      suffix = 'prod';
    }
    return suffix;
  }

  /**
   * One-shot: plant a starting `lastSyncCursor` on every active Gmail source.
   *
   * Run before the cursor-resuming ingestion path ships. Without a cursor a source
   * falls back to the push's own historyId, and `history.list` returns records *after*
   * that — so the first push resolves to nothing and skips the mail that triggered it.
   *
   * `overwrite` is safe only while nothing reads the column; afterwards it would move a
   * desk past un-ingested mail. Hence false by default.
   */
  static async seedSyncCursors(opts: { dryRun?: boolean; overwrite?: boolean } = {}): Promise<{
    dryRun: boolean;
    overwrite: boolean;
    seeded: Array<{ name: string; from: string | null; to: string }>;
    skipped: Array<{ name: string; reason: string }>;
  }> {
    const dryRun = !!opts.dryRun;
    const overwrite = !!opts.overwrite;
    const repo = new ExternalSourceRepository();

    const sources = await repo.findAll({
      sourceType: ExternalSourcePlatform.GOOGLE,
      isActive: true,
    });

    const seeded: Array<{ name: string; from: string | null; to: string }> = [];
    const skipped: Array<{ name: string; reason: string }> = [];

    for (const source of sources) {
      if (source.lastSyncCursor && !overwrite) {
        skipped.push({ name: source.name, reason: 'already has a cursor' });
        continue;
      }
      if (!source.credentials) {
        skipped.push({ name: source.name, reason: 'no credentials' });
        continue;
      }

      try {
        const historyId = await GoogleService.forSource(source).fetchCurrentHistoryId();

        if (!dryRun) await repo.update(source.id, { lastSyncCursor: historyId });
        seeded.push({ name: source.name, from: source.lastSyncCursor, to: historyId });
      } catch (error) {
        // Collected, not thrown — one dead mailbox shouldn't stop the rest.
        skipped.push({ name: source.name, reason: getErrorMessage(error) });
      }
    }

    logger.info(`${TAG} seedSyncCursors finished`, {
      dryRun,
      overwrite,
      seededCount: seeded.length,
      skippedCount: skipped.length,
    });

    return { dryRun, overwrite, seeded, skipped };
  }

  /**
   * One-shot migration: ensure the env's shared subscription exists, then
   * delete every legacy per-source `gmail-google-<src>-push` subscription on
   * the Gmail topic. Safe to run repeatedly — idempotent on both halves.
   * `dryRun=true` lists what would change without touching anything.
   */
  static async migrateToSharedSubscription(opts: { dryRun?: boolean } = {}): Promise<{
    dryRun: boolean;
    sharedSubscriptionName: string;
    sharedSubscriptionCreated: boolean;
    oldSubscriptionsDeleted: string[];
    oldSubscriptionsSkipped: Array<{ name: string; reason: string }>;
  }> {
    const dryRun = !!opts.dryRun;
    const sharedName = GoogleService.getSharedSubscriptionName();

    const credentials = GoogleService.loadPubSubServiceAccount();
    const pubsub = new PubSub({
      projectId: appConfig.google.cloudProjectId,
      credentials,
    });
    const topicName = appConfig.google.pubsubTopic || DEFAULT_PUBSUB_TOPIC;
    const topic = pubsub.topic(topicName);

    // 1. Make sure the shared sub exists FIRST so events have a destination
    // throughout the cleanup window (no event-loss gap).
    let sharedSubscriptionCreated = false;
    const sharedSub = topic.subscription(sharedName);
    const [sharedExists] = await sharedSub.exists();
    if (!sharedExists) {
      if (!dryRun) {
        await GoogleService.setupPushSubscription();
        sharedSubscriptionCreated = true;
      } else {
        sharedSubscriptionCreated = true; // would-create
      }
    }

    // 2. Find every legacy per-source subscription attached to this topic.
    // `topic.getSubscriptions()` returns Subscription objects scoped to this
    // topic only — won't accidentally touch unrelated subs in the project.
    const [allOnTopic] = await topic.getSubscriptions();
    const legacy = allOnTopic.filter(s => {
      const shortName = s.name.split('/').pop() || '';
      // Match gmail-google-<anything>-push but exclude shared subs of any env.
      return /^gmail-google-.+-push$/.test(shortName)
        && !shortName.startsWith(`${SHARED_SUBSCRIPTION_BASE}-`);
    });

    logger.info(`${TAG} migration: ${legacy.length} legacy subscriptions found on topic ${topicName}`, {
      sharedName,
      sharedSubscriptionCreated,
      dryRun,
    });

    // 3. Delete each (or simulate deletion in dryRun).
    const deleted: string[] = [];
    const skipped: Array<{ name: string; reason: string }> = [];
    for (const sub of legacy) {
      const shortName = sub.name.split('/').pop() || sub.name;
      if (dryRun) {
        deleted.push(shortName);
        continue;
      }
      try {
        await sub.delete();
        deleted.push(shortName);
        logger.info(`${TAG} migration: deleted legacy subscription ${shortName}`);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        skipped.push({ name: shortName, reason });
        logger.warn(`${TAG} migration: skipped ${shortName}: ${reason}`);
      }
    }

    return {
      dryRun,
      sharedSubscriptionName: sharedName,
      sharedSubscriptionCreated,
      oldSubscriptionsDeleted: deleted,
      oldSubscriptionsSkipped: skipped,
    };
  }

  static getSourceName(emailAddress: string): string {
    const username = emailAddress.replace('@', '--').replace(/[^a-zA-Z0-9_-]/g, '-');
    return `${SOURCE_NAME_PREFIX}${username}`;
  }

  static validatePushInfrastructure(): void {
    if (appConfig.google.pubsubDeliveryMode === 'poll') return;

    if (!appConfig.google.cloudProjectId) {
      throw new Error('Google channel email mailbox requires GOOGLE_CLOUD_PROJECT_ID to be configured');
    }

    if (!appConfig.google.pubsubTopic) {
      throw new Error('Google channel email mailbox requires GOOGLE_PUBSUB_TOPIC to be configured');
    }

    // Pull mode can run on Workload Identity; push needs the key for its OIDC token.
    if (appConfig.google.pubsubDeliveryMode === 'pull') {
      GoogleService.loadOptionalPubSubServiceAccount();
    } else {
      GoogleService.loadPubSubServiceAccount();
    }
  }

  // ─── Email sender (reply) ────────────────────────────────────────────────

  /**
   * The desk mailbox's contacts (People API: connections, then "other contacts"), through the
   * egress gateway with its sealed token: emails come back as facts, names sealed (UnreadableString),
   * passed through to the browser (the contacts route marks `name` unreadable).
   */
  static async listContacts(source: GmailSourceRow): Promise<Array<{ name: UnreadableString | null; email: string }>> {
    const sourceId = source.id;
    const workspaceId = source.workspaceId;
    const mailbox: DeskGmailMailbox = { sourceId, workspaceId, accessToken: source.accessToken, refreshToken: source.refreshToken };
    const seen = new Map<string, { name: UnreadableString | null; email: string }>();
    const PAGE_SIZE = 1000;
    const MAX_CONTACTS = 10_000;

    /** One list (connections or other contacts), page by page, into `seen`; the number added. */
    const harvestList = async (
      list: 'connections' | 'otherContacts',
      answer: 'googlePeopleConnections' | 'googleOtherContacts',
      url: (pageToken?: string) => string,
    ): Promise<number> => {
      const before = seen.size;
      let pageToken: string | undefined;
      do {
        const { facts, sealed, body } = await googleApiCall(mailbox, url(pageToken), answer, `google-people.${list}`);
        const people = body[list];
        for (const [index, person] of (Array.isArray(people) ? people : []).entries()) {
          const at = `${list}[${index}]`;
          const nameEmpty = (facts[`${at}.names[0].displayName`] as { textIsEmpty?: boolean } | undefined)?.textIsEmpty;
          const name = nameEmpty === false ? (sealed[`${at}.names[0].displayName`] ?? null) : null;
          const emails = (person as { emailAddresses?: unknown[] } | null)?.emailAddresses;
          for (let e = 0; e < (Array.isArray(emails) ? emails.length : 0); e += 1) {
            const value = (facts[`${at}.emailAddresses[${e}].value`] as { emailAddress?: string | null } | undefined)?.emailAddress;
            const email = (value ?? '').trim().toLowerCase();
            if (!email || !email.includes('@')) continue;
            if (!seen.has(email)) seen.set(email, { name, email });
          }
        }
        pageToken = (facts.nextPageToken as { pageToken?: string | null } | undefined)?.pageToken ?? undefined;
      } while (pageToken && seen.size < MAX_CONTACTS);
      return seen.size - before;
    };

    let connectionsCount = 0;
    let otherCount = 0;

    try {
      connectionsCount = await harvestList('connections', 'googlePeopleConnections', pageToken =>
        `https://people.googleapis.com/v1/people/me/connections?${new URLSearchParams({
          pageSize: String(PAGE_SIZE),
          personFields: 'names,emailAddresses',
          ...(pageToken ? { pageToken } : {}),
        }).toString()}`,
      );
    } catch (err) {
      logger.warn(`${TAG} Failed to list Google connections`, getErrorMessage(err));
    }

    if (seen.size < MAX_CONTACTS) {
      try {
        otherCount = await harvestList('otherContacts', 'googleOtherContacts', pageToken =>
          `https://people.googleapis.com/v1/otherContacts?${new URLSearchParams({
            pageSize: String(PAGE_SIZE),
            readMask: 'names,emailAddresses',
            ...(pageToken ? { pageToken } : {}),
          }).toString()}`,
        );
      } catch (err) {
        logger.warn(`${TAG} Failed to list Google other contacts`, getErrorMessage(err));
      }
    }

    logger.info(`${TAG} listContacts result`, {
      sourceId,
      total: seen.size,
      myContacts: connectionsCount,
      otherContacts: otherCount,
    });

    return Array.from(seen.values());
  }

  /** A desk mailbox's sender: every message through the gateway with its sealed token (deskGmailSend). */
  static createEmailSender(source: GmailSourceRow) {
    const service = GoogleService.forSource(source);
    const email = service.getUserEmail();

    return {
      async replyToConversation(params: ReplyParams): Promise<ReplyResult> {
        const { inReplyTo, references } = await service.threadingHeaders(params.latestExternalMessageId);

        // Bcc is not written into the message (MailComposer left it out too).
        const raw = await buildGmailRaw(
          {
            from: params.fromEmailAddress || email,
            to: params.to,
            ...(params.cc?.length && { cc: params.cc }),
            subject: ensureReplyPrefix(params.subject),
            html: params.content,
            ...(inReplyTo && { inReplyTo }),
            ...(references && { references }),
            ...(params.attachments && { attachments: params.attachments }),
          },
          source.workspaceId,
        );

        const sent = await service.sendMessage(raw, params.threadId);
        const messageId = sent.id;
        const threadId = sent.threadId || params.threadId;

        logger.info(`${TAG} Gmail reply sent`, { messageId, threadId });
        return { messageId, threadId };
      },

      async sendNewEmail(params: {
        subject: MailText;
        content: MailText;
        to: string[];
        cc?: string[];
        bcc?: string[];
        fromEmailAddress?: string;
        attachments?: OutgoingAttachment[];
      }): Promise<{ messageId: string; threadId: string; fromEmail: string }> {
        const fromHeader = params.fromEmailAddress || email;
        const raw = await buildGmailRaw(
          {
            from: fromHeader,
            to: params.to,
            ...(params.cc?.length && { cc: params.cc }),
            subject: params.subject,
            html: params.content,
            ...(params.attachments && { attachments: params.attachments }),
          },
          source.workspaceId,
        );

        const sent = await service.sendMessage(raw);
        const messageId = sent.id;
        const threadId = sent.threadId || messageId;

        logger.info(`${TAG} Gmail new email sent`, { messageId, threadId });
        return { messageId, threadId, fromEmail: fromHeader };
      },
    };
  }

  /** Sends a built `raw` (sealed or plain) through the gateway with the mailbox's sealed token: its ids as facts. */
  async sendMessage(raw: string | UnreadableString, threadId?: string): Promise<{ id: string; threadId: string }> {
    const { facts } = await gmailCall(this.mailbox, {
      method: 'POST',
      path: '/messages/send',
      body: { raw, ...(threadId && { threadId }) },
      answer: 'gmailSendResult',
      operation: 'messages.send',
    });
    return { id: answerFact(facts, 'id', 'externalId') ?? '', threadId: answerFact(facts, 'threadId', 'externalId') ?? threadId ?? '' };
  }

  /**
   * A recording-recap email's MIME and a fresh token, for the egress proxy's `mail` target. A
   * recording-email source is not a desk mailbox: its token stays in its `credentials`, refreshed
   * directly (not through the desk Gmail path).
   */
  static async buildRecordingEmail(encryptedCredentials: string, params: NewEmailParams): Promise<{ accessToken: string; body: string }> {
    const credentials = JSON.parse(decrypt(encryptedCredentials)) as { refreshToken?: string; email?: string };
    const mime = await buildMimeMessage({
      from: params.fromEmailAddress || credentials.email || '',
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      subject: params.subject,
      body: params.content,
      ...(params.attachments && { attachments: params.attachments }),
    });
    const client = new google.auth.OAuth2({ clientId: appConfig.email.clientId, clientSecret: appConfig.email.clientSecret, redirectUri: appConfig.email.redirectUri });
    client.setCredentials({ refresh_token: credentials.refreshToken });
    const { token } = await client.getAccessToken();
    if (!token) throw new Error('Could not get a Gmail access token');
    return { accessToken: token, body: mime.toString('utf8') };
  }

  // ─── Private helpers ─────────────────────────────────────────────────────

  private static loadPubSubServiceAccount(): ServiceAccountCredentials {
    const credentials = GoogleService.loadOptionalPubSubServiceAccount();
    if (!credentials) {
      throw new Error('GOOGLE_PUBSUB_SERVICE_ACCOUNT_BASE64 is not set');
    }
    return credentials;
  }

  /** The key from GOOGLE_PUBSUB_SERVICE_ACCOUNT_BASE64, or undefined when unset (use ADC). */
  private static loadOptionalPubSubServiceAccount(): ServiceAccountCredentials | undefined {
    const base64Json = appConfig.google.pubsubServiceAccountBase64;
    if (!base64Json) return undefined;

    try {
      const decoded = Buffer.from(base64Json, 'base64').toString('utf8');
      const parsed = JSON.parse(decoded) as Partial<ServiceAccountCredentials>;
      if (!parsed.client_email || !parsed.private_key) {
        throw new Error('missing client_email or private_key');
      }
      return { client_email: parsed.client_email, private_key: parsed.private_key };
    } catch (error) {
      throw new Error(`Invalid GOOGLE_PUBSUB_SERVICE_ACCOUNT_BASE64: ${getErrorMessage(error)}`);
    }
  }
}

// ─── Module-private helpers ─────────────────────────────────────────────────

function parseEmailList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map(entry => {
      const match = entry.match(/<(.+?)>/) || entry.match(/([^\s<>]+@[^\s<>]+)/);
      return match ? match[1].trim() : entry.trim();
    })
    .filter(e => e.includes('@'));
}

function decodeBase64Url(data: string): string {
  try {
    const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    return Buffer.from(padded, 'base64').toString('utf-8');
  } catch {
    logger.error(`${TAG} Failed to decode base64url data`);
    return '';
  }
}

/**
 * The subject with a `Re: ` prefix unless it has one. A sealed subject (a stored `emails.subject`)
 * gets `Re: ` before it with its own reply / forward prefixes stripped, where the mail is built;
 * a subject made of parts is sent as its caller built it.
 */
function ensureReplyPrefix(subject: MailText): MailText {
  if (subject instanceof UnreadableString) return ['Re: ', { sealed: subject, steps: ['stripReplyPrefix'] }];
  const plain = plainMailText(subject);
  if (plain === null) return subject;
  return plain.toLowerCase().startsWith('re:') ? plain : `Re: ${plain}`;
}

async function buildMimeMessage(opts: MimeOptions): Promise<Buffer> {
  const MailComposer = (await import('nodemailer/lib/mail-composer')).default;
  const mimeFuncs = await import('nodemailer/lib/mime-funcs');
  return new MailComposer({
    from: opts.from,
    to: opts.to,
    ...(opts.cc?.length && { cc: opts.cc }),
    ...(opts.bcc?.length && { bcc: opts.bcc }),
    subject: opts.subject,
    html: opts.body,
    ...(opts.inReplyTo && { inReplyTo: opts.inReplyTo }),
    ...(opts.references && { references: opts.references }),
    ...(opts.attachments?.length && {
      attachments: opts.attachments.map(a =>
        // Hand-built part: the egress proxy puts the canvas text in base64, never raw 8bit.
        typeof a.content === 'string' && CANVAS_REF_TOKEN.test(a.content)
          ? {
              raw:
                `Content-Type: ${a.contentType}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n` +
                `Content-Disposition: ${mimeFuncs.buildHeaderValue({ value: 'attachment', params: { filename: a.name } })}\r\n\r\n${a.content}`,
            }
          : {
              ...(a.cid ? {} : { filename: a.name }),
              content: a.content,
              contentType: a.contentType,
              ...(a.cid && {
                cid: a.cid,
                contentDisposition: 'inline',
                headers: { 'X-Attachment-Id': a.cid },
              }),
            },
      ),
    }),
  } as never).compile().build() as unknown as Promise<Buffer>;
}

/** A Google API GET (People) for the mailbox: deskGmailApi's call at a full URL. */
async function googleApiCall(mailbox: DeskGmailMailbox, url: string, answer: 'googlePeopleConnections' | 'googleOtherContacts', operation: string) {
  return gmailCall(mailbox, { path: '', url, answer, operation });
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'Unknown error';
}

export function getHttpStatus(error: unknown): number | undefined {
  return (error as { status?: number } | null | undefined)?.status;
}

/**
 * Gmail rejects bursts with "Too many concurrent requests for user." — a
 * transient signal Google asks callers to back off on, not a real failure.
 * Without this a single burst costs a held cursor or a dropped attachment.
 */
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const GMAIL_MAX_ATTEMPTS = 4;

export function isRetryableGmailError(error: unknown): boolean {
  const status = getHttpStatus(error);
  if (status !== undefined && RETRYABLE_STATUSES.has(status)) return true;
  // Some Gmail paths report the per-user concurrency cap / API quota as 403: read from Google's
  // error status and reasons (facts of the answer), never its message.
  return (
    status === 403 &&
    error instanceof GmailApiError &&
    (error.googleStatus === 'RESOURCE_EXHAUSTED' || error.reasons.some(reason => /rateLimit|quotaExceeded|concurrent/i.test(reason)))
  );
}

async function withGmailRetry<T>(label: string, call: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      if (attempt >= GMAIL_MAX_ATTEMPTS || !isRetryableGmailError(error)) throw error;
      const delayMs = 500 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250);
      logger.warn(
        `${TAG} ${label} throttled — retry ${attempt}/${GMAIL_MAX_ATTEMPTS - 1} in ${delayMs}ms: ${getErrorMessage(error)}`,
      );
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
}
