/**
 * Microsoft Desk Service
 * Handles OAuth, external source creation, Graph webhook subscription,
 * and email send/reply via Microsoft Graph API.
 */

import crypto from 'crypto';
import { WORKSPACE_LEVEL } from '@/integrations/core/sourceScope';
import { disconnectDeskSourceBySystem } from '@/integrations/core/deskSourceDisconnect';
import { AuthorizationCode } from 'simple-oauth2';
import { logger } from '../utils/logger';
import { CANVAS_REF_TOKEN } from '@/utils/canvasRef';
import { decrypt, encrypt } from './encryptionService';
import { redisService } from './redisService';
import { db } from '../database/client';
import { config } from '../config/env';
import { ExternalSourceRepository } from '../database/repositories/externalSourceRepository';
import { AttachmentUploadError, type OutgoingAttachment } from '../integrations/core/baseMailReplySender';
import {
  graphJsonRequest,
  concatMailText,
  graphMailField,
  mailTextLabel,
  plainContentBytes,
  storedMailFile,
  storedMailFileRef,
  workspaceIdOfSource,
  type MailText,
} from './email/unreadableMail';
import { CHANNEL_EMAIL_SOURCE_TYPES } from './channelEmailAliasService';
import { sendExternal, storedFileNonce, storedFileToken } from '@/services/encryption/egress';
import type { StoredMailFile } from '@/services/email/unreadableMail';
import { createChannelAndSourceTx } from '@/bypassAcl/transactions/microsoftDeskService';

export type PendingChannelData =
  | PendingChannelCreate
  | PendingChannelReconnect
  | PendingChannelWorkspace
  | PendingChannelDlMemberSync
  | PendingChannelEmailWorkspace;

export interface PendingChannelCreate {
  mode?: 'create';
  name: string;
  description?: string;
  visibility: string;
  projectId: string;
  userId: string;
  workspaceId: string;
  assigneeUserGroupId?: string;
  boardId?: string;
  platform?: 'electron' | 'web';
}

export interface PendingChannelReconnect {
  mode: 'reconnect';
  userId: string;
  channelId: string;
  expectedEmail: string;
  workspaceId?: string;
  platform?: 'electron' | 'web';
}

export interface PendingChannelWorkspace {
  mode: 'workspace';
  userId: string;
  workspaceId: string;
  expectedEmail?: string;
  platform?: 'electron' | 'web';
}

export interface PendingChannelDlMemberSync {
  mode: 'dl-member-sync';
  userId: string;
  workspaceId: string;
  channelId: string;
  dlEmail: string;
  startDate: string;
  endDate: string;
  platform?: 'electron' | 'web';
}

export interface PendingChannelEmailWorkspace {
  mode: 'channel-email-workspace';
  userId: string;
  workspaceId: string;
  returnPath?: string;
  platform?: 'electron' | 'web';
}

export function isReconnectChannelData(
  data: PendingChannelData,
): data is PendingChannelReconnect {
  return data.mode === 'reconnect';
}

export function isWorkspaceChannelData(
  data: PendingChannelData,
): data is PendingChannelWorkspace {
  return data.mode === 'workspace';
}

export function isDlMemberSyncChannelData(
  data: PendingChannelData,
): data is PendingChannelDlMemberSync {
  return data.mode === 'dl-member-sync';
}

export function isChannelEmailWorkspaceData(
  data: PendingChannelData,
): data is PendingChannelEmailWorkspace {
  return data.mode === 'channel-email-workspace';
}

interface MicrosoftCredentials {
  accessToken: string;
  refreshToken?: string;
  email: string;
  expiresAt?: string;
  clientState?: string;
}

interface GraphSubscriptionResponse {
  id: string;
  expirationDateTime: string;
}

const PENDING_CHANNEL_TTL = 600; // 10 minutes
const PENDING_CHANNEL_PREFIX = 'email_channel:';
const GRAPH_SUBSCRIPTION_MAX_MINUTES = 4230; // ~3 days

export const MICROSOFT_OAUTH_SCOPES = [
  'openid',
  'email',
  'offline_access',
  'Mail.Read',
  'Mail.Send',
  'Mail.ReadWrite',
  'Contacts.Read',
  'People.Read',
  'Contacts.Read.Shared',
];

function extractGraphErrorMessage(rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody) as { error?: { message?: string } };
    if (parsed?.error?.message) return parsed.error.message;
  } catch {
    /* not JSON — fall through */
  }
  return rawBody;
}

type NewEmailParams = {
  subject: string;
  content: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  fromEmailAddress?: string;
  attachments?: Array<{
    name: string;
    contentType: string;
    content: Buffer | string;
    cid?: string;
    isInline?: boolean;
  }>;
};

/** The egress proxy's canvas token (`CanvasRef`): it puts the canvas Markdown in, base64-encoded. */

export class MicrosoftDeskService {
  private oauthClient: AuthorizationCode | undefined;

  constructor() {
    const clientId = config.microsoft.clientId;
    const clientSecret = config.microsoft.clientSecret;
    const tenantId = config.microsoft.tenantId || 'common';

    if (clientId && clientSecret) {
      this.oauthClient = new AuthorizationCode({
        client: { id: clientId, secret: clientSecret },
        auth: {
          authorizeHost: 'https://login.microsoftonline.com',
          authorizePath: `/${tenantId}/oauth2/v2.0/authorize`,
          tokenHost: 'https://login.microsoftonline.com',
          tokenPath: `/${tenantId}/oauth2/v2.0/token`,
        },
        options: { authorizationMethod: 'body' },
      });
    } else {
      logger.info('Microsoft OAuth not configured for desk service');
    }
  }

  // ─── OAuth ───

  getOAuthClient() {
    return this.oauthClient;
  }

  generateState(): string {
    return crypto.randomBytes(32).toString('base64url');
  }

  async storePendingChannel(state: string, data: PendingChannelData): Promise<void> {
    await redisService.set(
      `${PENDING_CHANNEL_PREFIX}${state}`,
      JSON.stringify(data),
      PENDING_CHANNEL_TTL
    );
  }

  /** Reads a pending channel without using it up, e.g. to pick the workspace the callback runs in. */
  async peekPendingChannel(state: string): Promise<PendingChannelData | null> {
    const data = await redisService.get(`${PENDING_CHANNEL_PREFIX}${state}`);
    return data ? (JSON.parse(data) as PendingChannelData) : null;
  }

  async getPendingChannel(state: string): Promise<PendingChannelData | null> {
    const key = `${PENDING_CHANNEL_PREFIX}${state}`;
    const data = await redisService.get(key);
    if (!data) return null;
    await redisService.del(key);
    return JSON.parse(data) as PendingChannelData;
  }

  async resolveEmail(accessToken: string, idToken?: string): Promise<string | null> {
    const graphResponse = await fetch(`${config.microsoftGraph.baseUrl}/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (graphResponse.ok) {
      const profile = (await graphResponse.json()) as { mail?: string; userPrincipalName?: string };
      const email = profile.mail || profile.userPrincipalName;
      if (email?.includes('@')) return email;
    }

    if (idToken) {
      try {
        const payload = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64').toString());
        const email = payload.email || payload.preferred_username;
        if (email?.includes('@')) return email;
      } catch {
        // ignore decode errors
      }
    }

    return null;
  }

  // ─── Webhook ───

  private prepareCredentials(
    credentials: { accessToken: string; refreshToken?: string; email: string; expiresAt?: string; clientState?: string },
  ): { encryptedCredentials: string; clientState: string } {
    const clientState = credentials.clientState || crypto.randomBytes(16).toString('hex');
    const signedCredentials = { ...credentials, clientState };
    return {
      encryptedCredentials: encrypt(JSON.stringify(signedCredentials)),
      clientState,
    };
  }

  private async createMailSubscription(
    accessToken: string,
    webhookUrl: string,
    resource: string,
    clientState: string,
  ): Promise<GraphSubscriptionResponse> {
    const expirationDateTime = new Date();
    expirationDateTime.setMinutes(expirationDateTime.getMinutes() + GRAPH_SUBSCRIPTION_MAX_MINUTES);

    const response = await fetch(`${config.microsoftGraph.baseUrl}/subscriptions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        changeType: 'created',
        notificationUrl: webhookUrl,
        resource,
        expirationDateTime: expirationDateTime.toISOString(),
        clientState,
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      logger.error(`Failed to create Graph subscription (${resource}): ${response.status} ${errorBody}`);
      throw new Error(`Graph subscription failed for ${resource}: ${response.status}`);
    }

    const result = (await response.json()) as GraphSubscriptionResponse;
    logger.info(`Graph subscription created for ${resource}: ${result.id}, expires: ${result.expirationDateTime}`);
    return result;
  }

  async registerGraphWebhook(accessToken: string, webhookUrl: string, clientState: string): Promise<void> {
    await this.createMailSubscription(accessToken, webhookUrl, 'me/mailFolders/inbox/messages', clientState);
    await this.createMailSubscription(accessToken, webhookUrl, 'me/mailFolders/sentitems/messages', clientState);
  }

  // ─── Channel Setup ───

  async createChannelAndSource(
    channelData: PendingChannelCreate,
    credentials: { accessToken: string; refreshToken?: string; email: string; expiresAt?: string },
    publicUrl: string,
  ): Promise<{ channelId: string }> {
    const safeEmail = credentials.email.replace('@', '--');
    const sourceName = `microsoft-${safeEmail}`;
    const { encryptedCredentials, clientState } = this.prepareCredentials(credentials);
    const webhookUrl = `${publicUrl}/api/external-source-sync/${sourceName}/ingest`;

    // If this Microsoft account is already connected, update credentials and reuse the channel
    const existing = await db.externalSource.findUnique({ where: { name: sourceName } });
    if (existing) {
      const existingChannel = existing.channelId
        ? await db.channel.findUnique({ where: { id: existing.channelId }, select: { name: true } })
        : null;
      const channelName = existingChannel?.name || 'unknown';
      const err = new Error(
        `Microsoft account ${credentials.email} is already connected to channel "${channelName}"`,
      ) as Error & { existingChannelId?: string };
      if (existing.channelId) err.existingChannelId = existing.channelId;
      throw err;
    }

    // New connection — create everything in a transaction
    const channelId = await createChannelAndSourceTx(channelData, sourceName, credentials, encryptedCredentials, this, webhookUrl, clientState);

    return { channelId };
  }

  /**
   * Workspace-shared mailbox flow. Creates a single ExternalSource scoped to
   * the workspace (channelId: null, workspaceId set) plus Graph webhook. No
   * channel or EmailChannelPreference — DL desks ride on this source.
   */
  async createWorkspaceSource(
    channelData: PendingChannelWorkspace,
    credentials: { accessToken: string; refreshToken?: string; email: string; expiresAt?: string },
    publicUrl: string,
  ): Promise<{ sourceName: string }> {
    const safeEmail = credentials.email.replace('@', '--');
    const sourceName = `microsoft-${safeEmail}`;
    const { encryptedCredentials, clientState } = this.prepareCredentials(credentials);
    const webhookUrl = `${publicUrl}/api/external-source-sync/${sourceName}/ingest`;

    const existingByName = await db.externalSource.findUnique({ where: { name: sourceName } });
    const existingForWorkspace = await db.externalSource.findFirst({
      where: { workspaceId: channelData.workspaceId, ...WORKSPACE_LEVEL, sourceType: 'microsoft' },
    });

    // Only reject if an active source with this name exists on a different workspace.
    if (existingByName?.isActive && existingByName.workspaceId !== channelData.workspaceId) {
      const err = new Error(
        `Microsoft account ${credentials.email} is already connected`,
      ) as Error & { code?: string };
      err.code = 'GMAIL_ALREADY_CONNECTED';
      throw err;
    }

    // Only reject if an active source already exists for this workspace.
    if (existingForWorkspace?.isActive) {
      const err = new Error(
        'Workspace already has a shared desk email configured',
      ) as Error & { code?: string };
      err.code = 'WORKSPACE_MAILBOX_EXISTS';
      throw err;
    }

    if (existingForWorkspace) {
      // Reactivate existing source (was soft-disconnected)
      await db.externalSource.update({
        where: { id: existingForWorkspace.id },
        data: {
          name: sourceName,
          displayName: credentials.email,
          credentials: encryptedCredentials,
          isActive: true,
        },
      });
    } else {
      await db.externalSource.create({
        data: {
          name: sourceName,
          sourceType: 'microsoft',
          displayName: credentials.email,
          channelId: null,
          workspaceId: channelData.workspaceId,
          credentials: encryptedCredentials,
          isActive: true,
        },
      });
    }

    await this.registerGraphWebhook(credentials.accessToken, webhookUrl, clientState);

    return { sourceName };
  }

  async createChannelEmailWorkspaceSource(
    channelData: PendingChannelEmailWorkspace,
    credentials: { accessToken: string; refreshToken?: string; email: string; expiresAt?: string },
    publicUrl: string,
  ): Promise<{ sourceName: string }> {
    const safeEmail = credentials.email.replace('@', '--');
    const sourceName = `microsoft-channel-email-${safeEmail}`;
    const { encryptedCredentials, clientState } = this.prepareCredentials(credentials);
    const webhookUrl = `${publicUrl}/api/external-source-sync/${sourceName}/ingest`;
    const existingByName = await db.externalSource.findUnique({ where: { name: sourceName } });

    if (existingByName?.isActive && existingByName.workspaceId !== channelData.workspaceId) {
      const err = new Error(
        'This mailbox is already connected to another workspace',
      ) as Error & { code?: string };
      err.code = 'CHANNEL_EMAIL_MAILBOX_CONNECTED_ELSEWHERE';
      throw err;
    }

    const existingForWorkspace = await db.externalSource.findFirst({
      where: {
        workspaceId: channelData.workspaceId,
        sourceType: { in: [...CHANNEL_EMAIL_SOURCE_TYPES] },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (existingForWorkspace?.isActive && existingForWorkspace.sourceType !== 'microsoft-channel-email') {
      const err = new Error(
        'Workspace already has a separate channel-email mailbox configured',
      ) as Error & { code?: string };
      err.code = 'CHANNEL_EMAIL_MAILBOX_EXISTS';
      throw err;
    }

    if (existingForWorkspace) {
      await db.externalSource.update({
        where: { id: existingForWorkspace.id },
        data: {
          name: sourceName,
          sourceType: 'microsoft-channel-email',
          displayName: credentials.email,
          credentials: encryptedCredentials,
          isActive: true,
        },
      });
    } else {
      await db.externalSource.create({
        data: {
          name: sourceName,
          sourceType: 'microsoft-channel-email',
          displayName: credentials.email,
          channelId: null,
          workspaceId: channelData.workspaceId,
          credentials: encryptedCredentials,
          isActive: true,
        },
      });
    }

    await this.registerGraphWebhook(credentials.accessToken, webhookUrl, clientState);

    return { sourceName };
  }

  // ─── Email Send/Reply ───

  /**
   * Get a valid access token, refreshing if expired (5-min buffer).
   * Used by webhook preprocessing, email sending, and manual reload.
   *
   * `refreshScope` controls the scope sent on the refresh grant:
   *   undefined → desk default (MICROSOFT_OAUTH_SCOPES)
   *   string    → a custom, narrower scope list
   *   null      → omit the parameter so the refresh inherits the token's
   *               originally granted scopes (required for sources whose grant
   *               does not include the full desk scope set, e.g. contacts-only)
   */
  static async getValidAccessToken(
    encryptedCredentials: string,
    sourceId: string,
    refreshScope?: string | null
  ): Promise<string> {
    const credentials = JSON.parse(decrypt(encryptedCredentials)) as MicrosoftCredentials;
    const externalSourceRepo = new ExternalSourceRepository();

    // Check if token is still valid (with 5 min buffer)
    if (credentials.expiresAt) {
      const expiresAt = new Date(credentials.expiresAt);
      const now = new Date();
      now.setMinutes(now.getMinutes() + 5);
      if (expiresAt > now) return credentials.accessToken;
    }

    if (!credentials.refreshToken) {
      logger.warn('Microsoft token expired and no refresh token available');
      return credentials.accessToken;
    }

    logger.info('Microsoft access token expired, refreshing...');

    const clientId = config.microsoft.clientId;
    const clientSecret = config.microsoft.clientSecret;
    const tenantId = config.microsoft.tenantId || 'common';

    if (!clientId || !clientSecret) {
      throw new Error('MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET required for token refresh');
    }

    const response = await fetch(
      `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: credentials.refreshToken,
          grant_type: 'refresh_token',
          ...(refreshScope === undefined
            ? { scope: MICROSOFT_OAUTH_SCOPES.join(' ') }
            : refreshScope
              ? { scope: refreshScope }
              : {}),
        }),
      }
    );

    if (!response.ok) {
      const errorBody = await response.text();
      logger.error(`Token refresh failed: ${response.status} ${errorBody}`);
      // invalid_grant means the refresh token itself is dead (revoked, password change, expired).
      // Only desk mailboxes refresh with the default scope; other callers pass their own.
      if (refreshScope === undefined && response.status === 400 && /invalid_grant/.test(errorBody)) {
        await disconnectDeskSourceBySystem(sourceId, { clearCredentials: false }).catch((error) =>
          logger.error('Failed to mark Microsoft source disconnected', { sourceId, error }),
        );
      }
      throw new Error(`Token refresh failed: ${response.status}`);
    }

    const tokenData = (await response.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };

    credentials.accessToken = tokenData.access_token;
    if (tokenData.refresh_token) credentials.refreshToken = tokenData.refresh_token;
    credentials.expiresAt = new Date(Date.now() + tokenData.expires_in * 1000).toISOString();

    // Persist updated tokens to DB
    try {
      await externalSourceRepo.update(sourceId, {
        credentials: encrypt(JSON.stringify(credentials)),
      });
      logger.info('Microsoft tokens refreshed and persisted');
    } catch (error) {
      logger.warn('Failed to persist refreshed tokens:', error);
    }

    return credentials.accessToken;
  }

  static async listContacts(
    encryptedCredentials: string,
    sourceId: string,
    refreshScope?: string | null,
  ): Promise<Array<{ name: string | null; email: string }>> {
    const accessToken = await MicrosoftDeskService.getValidAccessToken(
      encryptedCredentials,
      sourceId,
      refreshScope,
    );
    const seen = new Map<string, { name: string | null; email: string }>();

    const upsert = (name: string | null, rawEmail: string | null | undefined): void => {
      const email = (rawEmail || '').trim().toLowerCase();
      if (!email || !email.includes('@')) return;
      if (!seen.has(email)) seen.set(email, { name, email });
    };

    const PAGE_SIZE = 999;
    const MAX_CONTACTS = 10_000;

    let myContactsCount = 0;
    let peopleCount = 0;

    try {
      let url: string | null =
        `${config.microsoftGraph.baseUrl}/me/contacts?$top=${PAGE_SIZE}&$select=displayName,emailAddresses`;
      while (url) {
        const res: Response = await fetch(url, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!res.ok) {
          logger.warn(`Microsoft /me/contacts non-OK ${res.status}`);
          break;
        }
        const json = (await res.json()) as {
          value?: Array<{
            displayName?: string | null;
            emailAddresses?: Array<{ name?: string | null; address?: string | null }> | null;
          }>;
          '@odata.nextLink'?: string;
        };
        const before = seen.size;
        for (const c of json.value ?? []) {
          const name = c.displayName ?? null;
          for (const ea of c.emailAddresses ?? []) {
            upsert(name || ea.name || null, ea.address);
          }
        }
        myContactsCount += seen.size - before;
        url = json['@odata.nextLink'] ?? null;
        if (seen.size >= MAX_CONTACTS) break;
      }
    } catch (err) {
      logger.warn('Microsoft /me/contacts fetch threw', err);
    }

    // Relevant People (auto-aggregated frequent contacts) — also paginates.
    if (seen.size < MAX_CONTACTS) {
      try {
        let url: string | null =
          `${config.microsoftGraph.baseUrl}/me/people?$top=${PAGE_SIZE}&$select=displayName,scoredEmailAddresses`;
        while (url) {
          const res: Response = await fetch(url, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (!res.ok) {
            logger.warn(`Microsoft /me/people non-OK ${res.status}`);
            break;
          }
          const json = (await res.json()) as {
            value?: Array<{
              displayName?: string | null;
              scoredEmailAddresses?: Array<{ address?: string | null }> | null;
            }>;
            '@odata.nextLink'?: string;
          };
          const before = seen.size;
          for (const p of json.value ?? []) {
            const name = p.displayName ?? null;
            for (const ea of p.scoredEmailAddresses ?? []) {
              upsert(name, ea.address);
            }
          }
          peopleCount += seen.size - before;
          url = json['@odata.nextLink'] ?? null;
          if (seen.size >= MAX_CONTACTS) break;
        }
      } catch (err) {
        logger.warn('Microsoft /me/people fetch threw', err);
      }
    }

    logger.info(`[MicrosoftDeskService] listContacts result`, {
      sourceId,
      total: seen.size,
      myContacts: myContactsCount,
      relevantPeople: peopleCount,
    });

    return Array.from(seen.values());
  }

  private static async deleteDraft(accessToken: string, draftId: string): Promise<void> {
    try {
      const res = await fetch(`${config.microsoftGraph.baseUrl}/me/messages/${draftId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok && res.status !== 404) {
        logger.warn(`Microsoft draft cleanup non-OK (${res.status}) for draft ${draftId}`);
      }
    } catch (err) {
      logger.warn(`Microsoft draft cleanup threw for draft ${draftId}: ${err instanceof Error ? err.message : err}`);
    }
  }

  /**
   * Microsoft Graph caps inline `fileAttachment` POSTs (the JSON-with-base64
   * variant) at ~3 MB. Larger attachments must use upload sessions, which
   * stream chunked PUTs to a one-time URL. Outlook accepts up to 150 MB via
   * upload sessions.
   * Docs: https://learn.microsoft.com/graph/api/attachment-createuploadsession
   */
  private static readonly MICROSOFT_GRAPH_INLINE_ATTACHMENT_LIMIT_BYTES = 3 * 1024 * 1024;

  /**
   * Upload session chunk size. Must be a multiple of 320 KiB per Graph spec.
   * 4 MiB is the Microsoft-recommended sweet spot — large enough to amortize
   * round-trip overhead, small enough to keep retries cheap.
   */
  private static readonly UPLOAD_SESSION_CHUNK_BYTES = 4 * 1024 * 1024;

  /**
   * Hard upper bound for outlook message attachments via upload session
   * (per Microsoft docs). Beyond this, Graph rejects createUploadSession
   * outright — we fail fast with a clear message.
   */
  private static readonly MICROSOFT_GRAPH_UPLOAD_SESSION_LIMIT_BYTES = 150 * 1024 * 1024;

  private static async attachFileToDraft(
    accessToken: string,
    draftId: string,
    att: OutgoingAttachment,
    workspaceId: string | undefined,
  ): Promise<void> {
    const stored = storedMailFile(att.content);
    if (stored) {
      // A stored (encrypted) file: its bytes go out only through the egress gateway, whose seal
      // opens them; the backend never reads them.
      if (stored.size > MicrosoftDeskService.MICROSOFT_GRAPH_UPLOAD_SESSION_LIMIT_BYTES) {
        throw new Error('Attachment exceeds the Microsoft Graph upload limit.');
      }
      if (!workspaceId) throw new Error('A stored attachment needs its workspace');
      if (stored.size <= MicrosoftDeskService.MICROSOFT_GRAPH_INLINE_ATTACHMENT_LIMIT_BYTES) {
        await MicrosoftDeskService.attachFileInline(accessToken, draftId, att, null, workspaceId);
      } else {
        await MicrosoftDeskService.attachStoredFileViaUploadSession(accessToken, draftId, att, stored, workspaceId);
      }
      return;
    }
    const buffer = plainContentBytes(att.content);
    if (!buffer) {
      // A text with sealed parts (an invite's ICS): small, and its bytes exist only past the
      // gateway, so it is always one inline POST with its base64 built there.
      await MicrosoftDeskService.attachFileInline(accessToken, draftId, att, null, workspaceId);
      return;
    }

    if (buffer.length > MicrosoftDeskService.MICROSOFT_GRAPH_UPLOAD_SESSION_LIMIT_BYTES) {
      const sizeMb = (buffer.length / (1024 * 1024)).toFixed(1);
      const limitMb =
        MicrosoftDeskService.MICROSOFT_GRAPH_UPLOAD_SESSION_LIMIT_BYTES / (1024 * 1024);
      throw new Error(
        `Attachment is ${sizeMb}MB which exceeds the ${limitMb}MB Microsoft Graph upload limit.`,
      );
    }

    if (buffer.length <= MicrosoftDeskService.MICROSOFT_GRAPH_INLINE_ATTACHMENT_LIMIT_BYTES) {
      await MicrosoftDeskService.attachFileInline(accessToken, draftId, att, buffer, workspaceId);
      return;
    }

    await MicrosoftDeskService.attachFileViaUploadSession(accessToken, draftId, att, buffer, workspaceId);
  }

  /** Attaches every file to the draft; when any fails, deletes the draft and throws AttachmentUploadError. */
  private static async attachFilesToDraft(
    accessToken: string,
    draftId: string,
    attachments: OutgoingAttachment[],
    workspaceId: string | undefined,
  ): Promise<void> {
    const settled = await Promise.allSettled(
      attachments.map(att => MicrosoftDeskService.attachFileToDraft(accessToken, draftId, att, workspaceId)),
    );
    const failedAttachments: Array<{ name: string; reason: string }> = [];
    settled.forEach((r, i) => {
      if (r.status === 'rejected') {
        const att = attachments[i];
        failedAttachments.push({
          name: att ? mailTextLabel(att.name, `attachment-${i}`) : `attachment-${i}`,
          reason: r.reason instanceof Error ? r.reason.message : String(r.reason),
        });
      }
    });
    if (failedAttachments.length > 0) {
      await MicrosoftDeskService.deleteDraft(accessToken, draftId);
      throw new AttachmentUploadError(failedAttachments);
    }
  }

  /**
   * Sends a new mail as draft, attach, send. Stored (encrypted) files need this path: the
   * encryption service opens them only for a message's attachments, never for `/me/sendMail`.
   */
  private static async sendNewMailViaDraft(
    accessToken: string,
    message: Record<string, unknown>,
    attachments: OutgoingAttachment[],
    workspaceId: string | undefined,
  ): Promise<void> {
    const draftResponse = await graphJsonRequest({
      url: `${config.microsoftGraph.baseUrl}/me/messages`,
      method: 'POST',
      accessToken,
      body: message,
      workspaceId,
      operation: 'graph.messages.create',
      answer: 'outlookDraft',
    });
    if (!draftResponse.ok) {
      const errorBody = await draftResponse.text();
      logger.error(`Microsoft draft create (new) failed: ${draftResponse.status} ${errorBody}`);
      throw new Error(`Failed to create email draft: ${draftResponse.status}`);
    }
    const draft = (await draftResponse.json()) as { id: string };

    await MicrosoftDeskService.attachFilesToDraft(accessToken, draft.id, attachments, workspaceId);

    const sendResponse = await fetch(`${config.microsoftGraph.baseUrl}/me/messages/${draft.id}/send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!sendResponse.ok) {
      const errorBody = await sendResponse.text();
      logger.error(`Microsoft send draft (new) failed: ${sendResponse.status} ${errorBody}`);
      await MicrosoftDeskService.deleteDraft(accessToken, draft.id);
      throw new Error(`Failed to send email: ${sendResponse.status}`);
    }
  }

  /** Inline attach for files ≤ 3 MB (single base64 POST). `buffer` is null for a text with sealed parts. */
  private static async attachFileInline(
    accessToken: string,
    draftId: string,
    att: OutgoingAttachment,
    buffer: Buffer | null,
    workspaceId: string | undefined,
  ): Promise<void> {
    const label = mailTextLabel(att.name);
    const stored = storedMailFile(att.content);
    const storedFiles = stored ? { nonce: storedFileNonce(), refs: [await storedMailFileRef(stored)] } : undefined;
    const contentBytes = storedFiles
      ? storedFileToken(storedFiles.nonce, 0)
      : (buffer?.toString('base64') ??
        (typeof att.content === 'object' && !Buffer.isBuffer(att.content) && 'text' in att.content
          ? await graphMailField(att.content.text, workspaceId, 'base64')
          : ''));
    const res = await graphJsonRequest({
      ...(storedFiles && { storedFiles }),
      url: `${config.microsoftGraph.baseUrl}/me/messages/${draftId}/attachments`,
      method: 'POST',
      accessToken,
      body: {
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: await graphMailField(att.name, workspaceId),
        contentType: att.contentType,
        contentBytes,
        ...(att.isInline && { isInline: true }),
        ...(att.cid && { contentId: att.cid }),
      },
      workspaceId,
      operation: 'graph.attachments.add',
    });
    if (!res.ok) {
      const errBody = await res.text();
      logger.error(`Microsoft attachment add failed (${res.status}) for ${label}: ${errBody}`);
      throw new Error(`${res.status}: ${extractGraphErrorMessage(errBody)}`);
    }
  }

  /**
   * Chunked upload for files > 3 MB. Microsoft Graph upload session protocol:
   *   1. POST /messages/{id}/attachments/createUploadSession  → { uploadUrl }
   *   2. PUT chunks to uploadUrl with `Content-Range: bytes a-b/total`
   *      until all bytes uploaded. Final PUT returns the attachment.
   * The uploadUrl is pre-authenticated — chunk PUTs do NOT include our
   * Bearer token (sending it would be a protocol error).
   */
  private static async attachFileViaUploadSession(
    accessToken: string,
    draftId: string,
    att: OutgoingAttachment,
    buffer: Buffer,
    workspaceId: string | undefined,
  ): Promise<void> {
    const totalSize = buffer.length;
    const label = mailTextLabel(att.name);

    // 1. Create upload session.
    const sessionRes = await graphJsonRequest({
      url: `${config.microsoftGraph.baseUrl}/me/messages/${draftId}/attachments/createUploadSession`,
      method: 'POST',
      accessToken,
      body: {
        AttachmentItem: {
          attachmentType: 'file',
          name: await graphMailField(att.name, workspaceId),
          size: totalSize,
          contentType: att.contentType,
          ...(att.isInline && { isInline: true }),
          ...(att.cid && { contentId: att.cid }),
        },
      },
      workspaceId,
      operation: 'graph.attachments.createUploadSession',
      answer: 'outlookUploadSession',
    });
    if (!sessionRes.ok) {
      const errBody = await sessionRes.text();
      logger.error(
        `Microsoft createUploadSession failed (${sessionRes.status}) for ${label}: ${errBody}`,
      );
      throw new Error(`${sessionRes.status}: ${extractGraphErrorMessage(errBody)}`);
    }
    const session = (await sessionRes.json()) as { uploadUrl?: string };
    const uploadUrl = session.uploadUrl;
    if (!uploadUrl) {
      throw new Error(
        `Microsoft createUploadSession returned no uploadUrl for ${label}.`,
      );
    }

    // 2. Stream chunks. Content-Range is inclusive on both ends, total is N.
    const chunkSize = MicrosoftDeskService.UPLOAD_SESSION_CHUNK_BYTES;
    for (let offset = 0; offset < totalSize; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, totalSize);
      const chunk = buffer.subarray(offset, end);
      const contentRange = `bytes ${offset}-${end - 1}/${totalSize}`;

      const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Length': String(chunk.length),
          'Content-Range': contentRange,
        },
        body: chunk,
      });

      // Graph returns 202 for intermediate chunks and 200/201 for the final
      // chunk (with the attachment payload). Anything else is fatal.
      if (putRes.status !== 202 && putRes.status !== 200 && putRes.status !== 201) {
        const errBody = await putRes.text();
        logger.error(
          `Microsoft upload session chunk failed (${putRes.status}) for ${label} range ${contentRange}: ${errBody}`,
        );
        throw new Error(
          `${putRes.status}: ${extractGraphErrorMessage(errBody)}`,
        );
      }
    }
  }

  /**
   * The upload session of attachFileViaUploadSession for a stored (encrypted) file: each chunk is a
   * plaintext range the egress gateway's seal opens from the stored file and sends decoded, so the
   * backend sends only the stored chunks holding it, never the bytes.
   */
  private static async attachStoredFileViaUploadSession(
    accessToken: string,
    draftId: string,
    att: OutgoingAttachment,
    stored: StoredMailFile,
    workspaceId: string,
  ): Promise<void> {
    const totalSize = stored.size;
    const sessionRes = await graphJsonRequest({
      url: `${config.microsoftGraph.baseUrl}/me/messages/${draftId}/attachments/createUploadSession`,
      method: 'POST',
      accessToken,
      body: {
        AttachmentItem: {
          attachmentType: 'file',
          name: await graphMailField(att.name, workspaceId),
          size: totalSize,
          contentType: att.contentType,
          ...(att.isInline && { isInline: true }),
          ...(att.cid && { contentId: att.cid }),
        },
      },
      workspaceId,
      operation: 'graph.attachments.createUploadSession',
      answer: 'outlookUploadSession',
    });
    if (!sessionRes.ok) {
      logger.error(`Microsoft createUploadSession failed (${sessionRes.status})`);
      throw new Error(`${sessionRes.status}: ${extractGraphErrorMessage(await sessionRes.text())}`);
    }
    const uploadUrl = ((await sessionRes.json()) as { uploadUrl?: string }).uploadUrl;
    if (!uploadUrl) throw new Error('Microsoft createUploadSession returned no uploadUrl.');

    const chunkSize = MicrosoftDeskService.UPLOAD_SESSION_CHUNK_BYTES;
    for (let offset = 0; offset < totalSize; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, totalSize);
      const contentRange = `bytes ${offset}-${end - 1}/${totalSize}`;
      const nonce = storedFileNonce();
      // The uploadUrl is pre-authenticated: no Authorization header (as for plain chunks).
      const putRes = await sendExternal({
        direct: {
          url: uploadUrl,
          method: 'PUT',
          headers: { 'Content-Range': contentRange, 'Content-Type': 'application/octet-stream' },
        },
        body: null,
        base64Body: storedFileToken(nonce, 0),
        storedFiles: { nonce, refs: [await storedMailFileRef(stored, { start: offset, end })] },
        workspaceId,
        operation: 'graph.attachments.uploadChunk',
      });
      if (putRes.status !== 202 && putRes.status !== 200 && putRes.status !== 201) {
        logger.error(`Microsoft upload session chunk failed (${putRes.status}) range ${contentRange}`);
        throw new Error(`Upload session chunk failed (${putRes.status})`);
      }
    }
  }

  static createEmailSender(encryptedCredentials: string, sourceId: string) {
    const formatRecipients = (emails: string[]) =>
      emails.map(email => ({ emailAddress: { address: email } }));

    const newMailPayload = (params: NewEmailParams): Record<string, unknown> => ({
      message: {
        subject: params.subject,
        body: { contentType: 'html', content: params.content },
        toRecipients: formatRecipients(params.to),
        ...(params.cc?.length && { ccRecipients: formatRecipients(params.cc) }),
        ...(params.bcc?.length && { bccRecipients: formatRecipients(params.bcc) }),
        ...(params.fromEmailAddress && {
          from: { emailAddress: { address: params.fromEmailAddress } },
        }),
        ...(params.attachments?.length && {
          attachments: params.attachments.map(a => ({
            '@odata.type': '#microsoft.graph.fileAttachment',
            name: a.name,
            contentType: a.contentType,
            contentBytes: Buffer.isBuffer(a.content)
              ? a.content.toString('base64')
              : CANVAS_REF_TOKEN.test(a.content)
                ? a.content
                : Buffer.from(a.content).toString('base64'),
            ...(a.isInline && { isInline: true }),
            ...(a.cid && { contentId: a.cid }),
          })),
        }),
      },
      saveToSentItems: true,
    });

    const getAccessToken = async (): Promise<string> => {
      return MicrosoftDeskService.getValidAccessToken(encryptedCredentials, sourceId);
    };

    return {
      /**
       * Reply to a conversation — handles Graph message ID lookup internally.
       *
       * `fromEmailAddress` triggers a send-as flow: an address the auth'd user
       * has Send-As / Send-on-Behalf permission for (a shared mailbox or DL
       * configured in Exchange Admin Center). Graph honors the override on
       * the message body's `from` field; when omitted the user's primary
       * mailbox sends as-is.
       */
      async replyToConversation(params: {
        /** HTML body; may hold sealed parts (a call invite). */
        content: MailText;
        subject: MailText;
        to: string[];
        cc?: string[];
        bcc?: string[];
        latestExternalMessageId: string;
        threadId: string;
        fromEmailAddress?: string;
        /** Optional inline attachments (e.g. an ICS calendar invite or user-uploaded files). */
        attachments?: OutgoingAttachment[];
      }): Promise<{ threadId: string; messageId: string }> {
        const {
          content,
          subject,
          to,
          cc,
          bcc,
          latestExternalMessageId,
          threadId,
          fromEmailAddress,
          attachments,
        } = params;
        const accessToken = await getAccessToken();
        // The keys a sealed body or attachment name is built under.
        const workspaceId = await workspaceIdOfSource(sourceId);
        const fromOverride = fromEmailAddress
          ? { from: { emailAddress: { address: fromEmailAddress } } }
          : {};

        let graphMessageId: string | null = null;

        // 1. Primary: lookup by internetMessageId.
        const searchResponse = await fetch(
          `${config.microsoftGraph.baseUrl}/me/messages?$filter=internetMessageId eq '${encodeURIComponent(latestExternalMessageId.replace(/'/g, "''"))}'&$select=id`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (searchResponse.ok) {
          const result = (await searchResponse.json()) as { value: Array<{ id: string }> };
          graphMessageId = result.value?.[0]?.id || null;
        }

        // 2. Fallback: look up any message in the conversation.
        if (!graphMessageId && threadId) {
          const conversationResponse = await fetch(
            `${config.microsoftGraph.baseUrl}/me/messages?$filter=conversationId eq '${encodeURIComponent(threadId.replace(/'/g, "''"))}'&$orderby=receivedDateTime desc&$top=1&$select=id`,
            { headers: { Authorization: `Bearer ${accessToken}` } }
          );
          if (conversationResponse.ok) {
            const result = (await conversationResponse.json()) as { value: Array<{ id: string }> };
            graphMessageId = result.value?.[0]?.id || null;
            if (graphMessageId) {
              logger.info(
                `Microsoft reply: resolved parent via conversationId fallback (latest internetMessageId not findable — likely the +-bug)`,
              );
            }
          }
        }

        if (!graphMessageId) {
          logger.warn(
            `Microsoft reply: could not resolve parent Graph message by internetMessageId or conversationId; sending as new email. latestExternalMessageId=${latestExternalMessageId} threadId=${threadId}`,
          );
        }

        if (graphMessageId) {
          // 1. Create a reply draft — draft.internetMessageId is stable
          //    from this point through send and into Sent Items.
          //    NB: `from` is intentionally NOT set in the createReply body —
          //    Graph silently ignores it there. The reliable path is a
          //    follow-up PATCH on the draft (step 1b below).
          const createReplyResponse = await graphJsonRequest({
            url: `${config.microsoftGraph.baseUrl}/me/messages/${graphMessageId}/createReply`,
            method: 'POST',
            accessToken,
            body: {
              message: {
                toRecipients: formatRecipients(to),
                ...(cc && cc.length > 0 && { ccRecipients: formatRecipients(cc) }),
                ...(bcc && bcc.length > 0 && { bccRecipients: formatRecipients(bcc) }),
              },
              comment: await graphMailField(content, workspaceId),
            },
            workspaceId,
            operation: 'graph.messages.createReply',
            answer: 'outlookDraft',
          });

          if (!createReplyResponse.ok) {
            const errorBody = await createReplyResponse.text();
            logger.error(`Microsoft createReply failed: ${createReplyResponse.status} ${errorBody}`);
            throw new Error(`Failed to create reply draft: ${createReplyResponse.status}`);
          }

          const draft = (await createReplyResponse.json()) as {
            id: string;
            internetMessageId: string;
            conversationId: string;
          };

          // 1b. Patch the draft's `from` to the send-as alias / DL when one
          //     was requested. Graph rejects with 403 if the auth'd user
          //     lacks Send-As permission on that mailbox / DL — surfaces
          //     here before send so the user gets a clear "permission
          //     missing" error instead of a silently-from-my-mailbox mail.
          if (fromEmailAddress) {
            const patchResponse = await fetch(
              `${config.microsoftGraph.baseUrl}/me/messages/${draft.id}`,
              {
                method: 'PATCH',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  from: { emailAddress: { address: fromEmailAddress } },
                }),
              },
            );

            if (!patchResponse.ok) {
              const errorBody = await patchResponse.text();
              await MicrosoftDeskService.deleteDraft(accessToken, draft.id);
              logger.error(
                `Microsoft draft PATCH from-override failed: ${patchResponse.status} ${errorBody}`,
                { fromEmailAddress },
              );
              throw new Error(
                `Cannot send as ${fromEmailAddress}: the connected mailbox lacks Send-As permission on this address. Grant Send-As in Exchange Admin Center, then try again. (Graph: ${patchResponse.status})`,
              );
            }
          }

          if (attachments?.length) {
            await MicrosoftDeskService.attachFilesToDraft(accessToken, draft.id, attachments, workspaceId);
          }

          // 2. Send the draft.
          const sendResponse = await fetch(
            `${config.microsoftGraph.baseUrl}/me/messages/${draft.id}/send`,
            {
              method: 'POST',
              headers: { Authorization: `Bearer ${accessToken}` },
            }
          );

          if (!sendResponse.ok) {
            const errorBody = await sendResponse.text();
            logger.error(`Microsoft send draft failed: ${sendResponse.status} ${errorBody}`);
            throw new Error(`Failed to send reply: ${sendResponse.status}`);
          }

          // 3. Post-send verification. Even with the PATCH succeeding, some
          //    Send-As edge cases (DL nesting, recently-granted permissions
          //    not yet propagated) cause Graph to silently fall back to the
          //    user's primary mailbox at send time. Query the sent item's
          //    actual `from` and warn loudly so the user knows the
          //    recipient saw the wrong address — without raising the cost
          //    of every successful send.
          if (fromEmailAddress) {
            try {
              const sentLookup = await fetch(
                `${config.microsoftGraph.baseUrl}/me/messages/${draft.id}?$select=from`,
                { headers: { Authorization: `Bearer ${accessToken}` } },
              );
              if (sentLookup.ok) {
                const sentBody = (await sentLookup.json()) as {
                  from?: { emailAddress?: { address?: string } };
                };
                const actual = sentBody.from?.emailAddress?.address?.toLowerCase();
                const requested = fromEmailAddress.toLowerCase();
                if (actual && actual !== requested) {
                  logger.warn(
                    `Microsoft reply: send-as override silently dropped by Graph. requested=${requested} actual=${actual} — user likely lacks Send-As permission on the alias/DL`,
                    { draftId: draft.id, internetMessageId: draft.internetMessageId },
                  );
                }
              }
            } catch (verifyErr) {
              logger.warn(
                'Microsoft reply: send-as post-send verification failed',
                verifyErr,
              );
            }
          }

          logger.info(`Microsoft reply sent: ${draft.internetMessageId}`);
          return { threadId: draft.conversationId, messageId: draft.internetMessageId };
        }

        // Fallback: send as a new message. sendMail doesn't return the sent
        // message, so we look it up from Sent Items after sending to get the
        // real internetMessageId/conversationId for dedup.
        const sendMailPayload = {
          message: {
            subject: await graphMailField(concatMailText('Re: ', subject), workspaceId),
            body: { contentType: 'html', content: await graphMailField(content, workspaceId) },
            toRecipients: formatRecipients(to),
            ...(cc && cc.length > 0 && { ccRecipients: formatRecipients(cc) }),
            ...(bcc && bcc.length > 0 && { bccRecipients: formatRecipients(bcc) }),
            ...fromOverride,
          },
          saveToSentItems: true,
        };

        const sendMailResponse = await graphJsonRequest({
          url: `${config.microsoftGraph.baseUrl}/me/sendMail`,
          method: 'POST',
          accessToken,
          body: sendMailPayload,
          workspaceId,
          operation: 'graph.sendMail',
        });

        if (!sendMailResponse.ok) {
          const errorBody = await sendMailResponse.text();
          logger.error(`Microsoft sendMail failed: ${sendMailResponse.status} ${errorBody}`);
          throw new Error(`Failed to send email: ${sendMailResponse.status}`);
        }

        const sentItemsResponse = await fetch(
          `${config.microsoftGraph.baseUrl}/me/mailFolders/sentitems/messages?$top=1&$orderby=sentDateTime desc&$select=internetMessageId,conversationId,from`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );

        if (sentItemsResponse.ok) {
          const result = (await sentItemsResponse.json()) as {
            value: Array<{
              internetMessageId: string;
              conversationId: string;
              from?: { emailAddress?: { address?: string } };
            }>;
          };
          const sent = result.value?.[0];
          if (sent?.internetMessageId && sent?.conversationId) {
            const actualFrom = sent.from?.emailAddress?.address;
            if (
              fromEmailAddress &&
              actualFrom &&
              actualFrom.toLowerCase() !== fromEmailAddress.toLowerCase()
            ) {
              logger.warn(
                `Microsoft reply (sendMail fallback): send-as override silently dropped. requested=${fromEmailAddress.toLowerCase()} actual=${actualFrom.toLowerCase()} — user likely lacks Send-As permission`,
                { internetMessageId: sent.internetMessageId },
              );
            }
            logger.info(`Microsoft email sent successfully: ${sent.internetMessageId}`);
            return { threadId: sent.conversationId, messageId: sent.internetMessageId };
          }
        }

        logger.warn('Microsoft email sent but unable to resolve internetMessageId from sent items');
        throw new Error('Sent email but could not resolve message ID');
      },

      async sendNewEmail(params: {
        subject: MailText;
        content: MailText;
        to: string[];
        cc?: string[];
        bcc?: string[];
        fromEmailAddress?: string;
        attachments?: OutgoingAttachment[];
      }): Promise<{ threadId: string; messageId: string; fromEmail: string }> {
        const accessToken = await getAccessToken();
        const workspaceId = await workspaceIdOfSource(sourceId);
        const message: Record<string, unknown> = {
          subject: await graphMailField(params.subject, workspaceId),
          body: { contentType: 'html', content: await graphMailField(params.content, workspaceId) },
          toRecipients: formatRecipients(params.to),
          ...(params.cc?.length && { ccRecipients: formatRecipients(params.cc) }),
          ...(params.bcc?.length && { bccRecipients: formatRecipients(params.bcc) }),
          ...(params.fromEmailAddress && {
            from: { emailAddress: { address: params.fromEmailAddress } },
          }),
        };

        const outgoing = params.attachments ?? [];
        if (outgoing.some(a => storedMailFile(a.content))) {
          await MicrosoftDeskService.sendNewMailViaDraft(accessToken, message, outgoing, workspaceId);
        } else {
          // Sealed names and text contents are built (as boxes) before the payload.
          const attachments = await Promise.all(
            outgoing.map(async a => ({
              '@odata.type': '#microsoft.graph.fileAttachment',
              name: await graphMailField(a.name, workspaceId),
              contentType: a.contentType,
              contentBytes:
                plainContentBytes(a.content)?.toString('base64') ??
                (typeof a.content === 'object' && !Buffer.isBuffer(a.content) && 'text' in a.content
                  ? await graphMailField(a.content.text, workspaceId, 'base64')
                  : ''),
              ...(a.isInline && { isInline: true }),
              ...(a.cid && { contentId: a.cid }),
            })),
          );

          const sendMailResponse = await graphJsonRequest({
            url: `${config.microsoftGraph.baseUrl}/me/sendMail`,
            method: 'POST',
            accessToken,
            body: {
              message: { ...message, ...(attachments.length && { attachments }) },
              saveToSentItems: true,
            },
            workspaceId,
            operation: 'graph.sendMail',
          });

          if (!sendMailResponse.ok) {
            const errorBody = await sendMailResponse.text();
            logger.error(`Microsoft sendMail (new) failed: ${sendMailResponse.status} ${errorBody}`);
            throw new Error(`Failed to send email: ${sendMailResponse.status}`);
          }
        }

        const sentItemsResponse = await fetch(
          `${config.microsoftGraph.baseUrl}/me/mailFolders/sentitems/messages?$top=1&$orderby=sentDateTime desc&$select=internetMessageId,conversationId,from`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );

        if (!sentItemsResponse.ok) {
          throw new Error('Sent email but could not look up sent item for IDs');
        }

        const sentResult = (await sentItemsResponse.json()) as {
          value: Array<{
            internetMessageId: string;
            conversationId: string;
            from?: { emailAddress?: { address?: string } };
          }>;
        };
        const sent = sentResult.value?.[0];

        if (!sent?.internetMessageId || !sent?.conversationId) {
          throw new Error('Sent email but could not resolve message ID from sent items');
        }

        const fromEmail =
          sent.from?.emailAddress?.address ||
          (await microsoftDeskService.resolveEmail(accessToken).catch(() => null)) ||
          '';

        if (
          params.fromEmailAddress &&
          fromEmail &&
          fromEmail.toLowerCase() !== params.fromEmailAddress.toLowerCase()
        ) {
          logger.warn(
            `Microsoft new email: send-as override silently dropped by Graph. requested=${params.fromEmailAddress.toLowerCase()} actual=${fromEmail.toLowerCase()} — user likely lacks Send-As permission on the alias/DL`,
            { internetMessageId: sent.internetMessageId },
          );
        }

        logger.info(`Microsoft new email sent: ${sent.internetMessageId}`);
        return {
          threadId: sent.conversationId,
          messageId: sent.internetMessageId,
          fromEmail,
        };
      },

      /** The sendMail body and a valid token, for the egress transit proxy's Graph mail target. */
      async buildNewEmail(params: NewEmailParams): Promise<{ accessToken: string; body: string }> {
        return { accessToken: await getAccessToken(), body: JSON.stringify(newMailPayload(params)) };
      },
    };
  }
}

export const microsoftDeskService = new MicrosoftDeskService();

