import { GoogleAuth } from 'google-auth-library';
import type { Redis } from 'ioredis';

import { config } from '@/config/env';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { redisService } from './redisService';
import { decrypt, encrypt } from './encryptionService';
import { sendLocalIosPush } from './localIosPush';
import { getNotificationFcmPayloadTruncated } from '@/services/otel';
import { Prisma } from '@prisma/client';
import { AuthSessionStatus } from './authSessionService';
import { getOrgMemberIdForUserQuery, getPushRecipientWorkspaceIdQuery } from '@/bypassAcl/notificationServices';
import { isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';
import { gatewayAnswerFacts } from '@/services/callAi/gatewayLlm';
import { currentWorkspaceId } from '@/database/tenant/context';
import { getNotificationPushSessionSource, type PushSessionFallbackReason } from '@/services/otel/notificationMetrics';

type CachedAccessToken = {
  accessToken: string;
  expiresAt: number;
};

const TOKEN_CACHE_KEY = 'fcm:v1:access_token';
const TOKEN_CACHE_FORMAT = 'enc1:';
const TOKEN_LOCK_KEY = 'fcm:v1:access_token:lock';
const RELEASE_LOCK_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end
`;

class FcmAccessTokenManager {
  private auth: GoogleAuth;
  private redis?: Redis;
  private inMemory?: CachedAccessToken;
  private refreshSkewSeconds = 600;
  private lockTtlMs = 30_000;

  constructor(opts: { redis?: Redis; serviceAccountJson?: Record<string, unknown> }) {
    // The token is shared between pods through Redis only where it can be stored encrypted;
    // elsewhere each pod keeps its own.
    this.redis = config.encryptionKey ? opts.redis : undefined;
    this.auth = new GoogleAuth({
      credentials: opts.serviceAccountJson,
      scopes: ['https://www.googleapis.com/auth/firebase.messaging'],
    });
  }

  async getAccessToken(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const cached = await this.readCache();

    if (cached && now < cached.expiresAt - this.refreshSkewSeconds) {
      return cached.accessToken;
    }

    if (this.redis) {
      return this.refreshWithLock();
    }

    const fresh = await this.mintToken();
    await this.writeCache(fresh);
    return fresh.accessToken;
  }

  async invalidate(): Promise<void> {
    this.inMemory = undefined;
    if (this.redis) {
      await this.redis.del(TOKEN_CACHE_KEY);
    }
  }

  private async refreshWithLock(): Promise<string> {
    const cached = await this.readCache();
    const now = Math.floor(Date.now() / 1000);
    if (cached && now < cached.expiresAt - this.refreshSkewSeconds) {
      return cached.accessToken;
    }

    const lockId = `${process.pid}:${Math.random()}`;
    const acquired = await this.redis!.set(TOKEN_LOCK_KEY, lockId, 'PX', this.lockTtlMs, 'NX');

    if (!acquired) {
      await sleep(200);
      const nextCached = await this.readCache();
      if (nextCached) return nextCached.accessToken;

      await sleep(500);
      const fallbackCached = await this.readCache();
      if (fallbackCached) return fallbackCached.accessToken;

      throw new Error('Failed to acquire token refresh lock in time');
    }

    try {
      const fresh = await this.mintToken();
      await this.writeCache(fresh);
      return fresh.accessToken;
    } finally {
      try {
        await this.redis!.eval(RELEASE_LOCK_SCRIPT, 1, TOKEN_LOCK_KEY, lockId);
      } catch (error) {
        logger.warn('Failed to release FCM token refresh lock safely', { error });
      }
    }
  }

  private async mintToken(): Promise<CachedAccessToken> {
    const client = await this.auth.getClient();
    const resp = await client.getAccessToken();

    if (!resp?.token) {
      throw new Error('Failed to mint FCM access token');
    }

    const expiryMs = (
      client as {
        credentials?: {
          expiry_date?: number;
        };
      }
    ).credentials?.expiry_date;
    const expiresAt =
      typeof expiryMs === 'number'
        ? Math.floor(expiryMs / 1000)
        : Math.floor(Date.now() / 1000) + 3500;

    logger.info('FCM access token minted');

    return {
      accessToken: resp.token,
      expiresAt,
    };
  }

  private async readCache(): Promise<CachedAccessToken | undefined> {
    if (!this.redis) {
      return this.inMemory;
    }

    const raw = await this.redis.get(TOKEN_CACHE_KEY);
    if (!raw) return undefined;

    try {
      if (!raw.startsWith(TOKEN_CACHE_FORMAT)) return undefined;
      return JSON.parse(decrypt(raw.slice(TOKEN_CACHE_FORMAT.length))) as CachedAccessToken;
    } catch {
      return undefined;
    }
  }

  private async writeCache(token: CachedAccessToken): Promise<void> {
    if (!this.redis) {
      this.inMemory = token;
      return;
    }

    const now = Math.floor(Date.now() / 1000);
    const ttlSeconds = Math.max(60, token.expiresAt - now + 60);
    await this.redis.set(TOKEN_CACHE_KEY, TOKEN_CACHE_FORMAT + encrypt(JSON.stringify(token)), 'EX', ttlSeconds);
  }
}

export type MobilePushRegistration = {
  fcmToken: string;
  voipToken?: string;
  platform?: string;
  deviceId?: string;
  /** auth_sessions.id (JWT `sid`) the token is registered against. */
  sessionId: string;
  appVersion?: string;
  /** Org-scoped device identity (req.user.memberId + x-device-id): fallback lookup of the auth session when `sessionId` does not resolve. */
  orgMemberId?: string;
  deviceKey?: string;
};

export type PushSessionTarget = {
  /** auth_sessions.id */
  id: string;
  token: string;
  voipToken?: string;
  platform: string;
  appVersion?: string;
};

export type FcmNotificationPayload = {
  title: string;
  message: string;
  type: string;
  notificationId?: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  actionUrl?: string;
  metadata?: Record<string, unknown>;
  // Silent prefetch-only push (used for the sender's own messages so cross-platform
  // sends warm the mobile cache). Forces the silent code path AND surfaces a
  // `prefetchOnly=1` FCM data field so clients can distinguish it from other
  // silent pushes (read/edit/delete) that mutate an existing tray.
  prefetchOnly?: boolean;
  /**
   * The text of what the notification is about, encrypted for this device's key of
   * `workspaceId`. The device shows it in place of `message` when it can open it.
   */
  encryptedPreview?: { value: string; workspaceId: string };
};

type SessionPushTarget = {
  sessionId: string;
  userId: string;
  token: string;
  platform: string;
  deviceId?: string | null;
  appVersion?: string | null;
};

class FcmPushService {
  private accessTokenManager?: FcmAccessTokenManager;
  private accessTokenManagerNew?: FcmAccessTokenManager;
  private redis?: Redis;
  private projectId?: string;
  private projectIdNew?: string;
  private sendEnabled = false;

  constructor() {
    try {
      this.redis = redisService.getClient();
    } catch {
      this.redis = undefined;
    }

    this.projectId = config.fcm.projectId || undefined;
    const serviceAccount = this.loadServiceAccount();

    if (!this.projectId) {
      logger.warn('FCM push disabled: FCM_PROJECT_ID not configured');
      return;
    }

    this.accessTokenManager = new FcmAccessTokenManager({
      redis: this.redis,
      serviceAccountJson: serviceAccount,
    });

    this.projectIdNew = config.fcm.projectIdNew || undefined;
    if (this.projectIdNew) {
      const serviceAccountNew = this.loadServiceAccountNew();
      if (serviceAccountNew) {
        this.accessTokenManagerNew = new FcmAccessTokenManager({
          redis: this.redis,
          serviceAccountJson: serviceAccountNew,
        });
      }
    }

    this.sendEnabled = true;
    logger.info('FCM push service initialized');
  }

  isSendEnabled(): boolean {
    return this.sendEnabled && !!this.projectId && !!this.accessTokenManager;
  }

  /**
   * Push tokens live on the org-level auth session (one per device sign-in), so every
   * per-user operation resolves the user's org member first. A plain read (the users ACL)
   * whenever a workspace is in context; with none, or when that read cannot see the recipient
   * (a guest sender sees only some users), the cross-workspace lookup.
   */
  private async orgMemberIdOf(userId: string): Promise<string | null> {
    if (!currentWorkspaceId()) return getOrgMemberIdForUserQuery(userId);
    const user = await db.user.findUnique({ where: { id: userId }, select: { orgMemberId: true } });
    return user?.orgMemberId ?? (await getOrgMemberIdForUserQuery(userId));
  }

  async registerToken(userId: string, payload: MobilePushRegistration): Promise<void> {
    logger.info('[FCM] registerToken step=enter', {
      userId,
      platform: payload.platform ?? null,
      deviceId: payload.deviceId ?? null,
      fcmTokenPresent: !!payload.fcmToken,
      voipTokenPresent: !!payload.voipToken,
    });

    if (!payload.fcmToken) {
      logger.warn('[FCM] registerToken step=missing_token', {
        userId,
        platform: payload.platform ?? null,
        deviceId: payload.deviceId ?? null,
      });
      return;
    }

    logger.info('[FCM] registerToken step=find_session', { userId });
    const orgMemberId = await this.orgMemberIdOf(userId);
    if (!orgMemberId) {
      logger.warn('[FCM] registerToken step=user_not_found', { userId });
      return;
    }
    const sessionSelect = { id: true, deviceKey: true, status: true, refreshTokenExpiry: true } as const;
    let sessionEntry = await db.authSession.findFirst({
      where: { id: payload.sessionId, orgMemberId },
      select: sessionSelect,
    });

    // Fallback: the device's active auth session by (orgMemberId, deviceKey) when the JWT's
    // session id does not resolve (e.g. a token minted before the session was replaced).
    if (!sessionEntry && payload.orgMemberId && payload.deviceKey) {
      sessionEntry = await db.authSession.findFirst({
        where: {
          orgMemberId: payload.orgMemberId,
          deviceKey: payload.deviceKey,
          status: AuthSessionStatus.ACTIVE,
          refreshTokenExpiry: { gt: new Date() },
        },
        select: sessionSelect,
      });
      if (sessionEntry) {
        logger.info('[FCM] registerToken step=session_resolved_by_device', {
          userId,
          deviceKey: payload.deviceKey,
        });
      }
    }

    if (!sessionEntry) {
      logger.warn('[FCM] registerToken step=session_not_found', {
        userId,
        hasDeviceKey: !!payload.deviceKey,
      });
      return;
    }

    // Pushes skip dead rows; writing here would also clear this token from the user's live sessions.
    const isSessionLive =
      sessionEntry.status === AuthSessionStatus.ACTIVE && sessionEntry.refreshTokenExpiry > new Date();
    if (!isSessionLive) {
      logger.warn('[FCM] registerToken step=session_not_live', {
        userId,
        sessionStatus: sessionEntry.status,
        refreshTokenExpiry: sessionEntry.refreshTokenExpiry.toISOString(),
      });
      return;
    }

    logger.info('[FCM] registerToken step=session_resolved', {
      userId,
      sessionDeviceKey: sessionEntry.deviceKey,
    });

    const composedToken = this.composeStoredToken(payload.platform, payload.fcmToken);
    const composedVoipToken = payload.voipToken
      ? this.composeStoredToken(payload.platform, payload.voipToken)
      : null;

    logger.info('[FCM] registerToken step=compose_tokens', {
      userId,
      platform: payload.platform ?? null,
    });

    // The auth session is already keyed by the device (deviceKey); the client's deviceId is
    // informational only and is not stored.
    const nextDeviceId = payload.deviceId ?? sessionEntry.deviceKey;

    // Merge appVersion into deviceInfo if provided
    let deviceInfoUpdate: string | undefined;
    if (payload.appVersion) {
      try {
        const existing = await db.authSession.findUnique({
          where: { id: sessionEntry.id },
          select: { deviceInfo: true },
        });
        const parsed = existing?.deviceInfo ? JSON.parse(existing.deviceInfo) : {};
        deviceInfoUpdate = JSON.stringify({ ...parsed, appVersion: payload.appVersion });
      } catch {
        // ignore, proceed without updating deviceInfo
      }
    }

    logger.info('[FCM] registerToken step=update_target_session', {
      userId,
      nextDeviceId,
    });
    await db.authSession.update({
      where: { id: sessionEntry.id },
      data: {
        fcmToken: composedToken,
        voipToken: composedVoipToken,
        ...(deviceInfoUpdate ? { deviceInfo: deviceInfoUpdate } : {}),
        updatedAt: new Date(),
      },
    });

    const duplicateConditions: Prisma.AuthSessionWhereInput[] = [{ fcmToken: composedToken }];

    if (composedVoipToken) {
      logger.info('[FCM] registerToken step=add_duplicate_condition_voip', {
        userId,
      });
      duplicateConditions.push({ voipToken: composedVoipToken });
    }

    logger.info('[FCM] registerToken step=clear_duplicates', {
      userId,
      duplicateConditionCount: duplicateConditions.length,
      nextDeviceId,
    });
    const duplicateCleanupResult = await db.authSession.updateMany({
      where: {
        orgMemberId,
        id: { not: sessionEntry.id },
        OR: duplicateConditions,
      },
      data: {
        fcmToken: null,
        voipToken: null,
      },
    });

    logger.info('[FCM] registerToken step=complete', {
      userId,
      nextDeviceId,
      duplicateConditionCount: duplicateConditions.length,
      duplicateCleanupCount: duplicateCleanupResult.count,
    });
  }

  async unregisterToken(userId: string, token: string, sessionId?: string): Promise<void> {
    if (!token) return;

    this.buildTokenCandidates(token);

    const orgMemberId = await this.orgMemberIdOf(userId);
    if (!orgMemberId) return;
    await db.authSession.updateMany({
      where: {
        orgMemberId,
        ...(sessionId ? { id: sessionId } : {}),
        OR: [
          { fcmToken: token },
          { fcmToken: { endsWith: `:${token}` } },
          { voipToken: token },
          { voipToken: { endsWith: `:${token}` } },
        ],
      },
      data: {
        fcmToken: null,
        voipToken: null,
      },
    });
  }

  async unregisterUserTokens(userId: string): Promise<void> {
    const orgMemberId = await this.orgMemberIdOf(userId);
    if (!orgMemberId) return;
    await db.authSession.updateMany({
      where: { orgMemberId },
      data: {
        fcmToken: null,
        voipToken: null,
      },
    });
  }

  async hasActiveTokens(userId: string): Promise<boolean> {
    const orgMemberId = await this.orgMemberIdOf(userId);
    if (!orgMemberId) return false;
    const activeCount = await db.authSession.count({
      where: {
        orgMemberId,
        status: AuthSessionStatus.ACTIVE,
        refreshTokenExpiry: { gt: new Date() },
        OR: [{ fcmToken: { not: null } }, { voipToken: { not: null } }],
      },
    });
    return activeCount > 0;
  }

  async sendNotification(userId: string, payload: FcmNotificationPayload): Promise<void> {
    if (!this.isSendEnabled()) {
      return;
    }

    const orgMemberId = await this.orgMemberIdOf(userId);
    if (!orgMemberId) return;
    const sessions = await db.authSession.findMany({
      where: {
        orgMemberId,
        status: AuthSessionStatus.ACTIVE,
        refreshTokenExpiry: { gt: new Date() },
        fcmToken: { not: null },
      },
      select: {
        id: true,
        fcmToken: true,
        deviceKey: true,
      },
      orderBy: { updatedAt: 'desc' },
    });

    const targets = sessions
      .map((session) => {
        const parsed = this.parseStoredToken(session.fcmToken);
        if (!parsed) {
          return null;
        }
        return {
          sessionId: session.id,
          userId,
          token: parsed.token,
          platform: parsed.platform,
          deviceId: session.deviceKey,
        } as SessionPushTarget;
      })
      .filter((target): target is SessionPushTarget => target !== null);

    if (targets.length === 0) {
      return;
    }

    const successfulSessionIds: string[] = [];

    await Promise.all(
      targets.map(async (target) => {
        const delivered = await this.sendToSession(target, payload);
        if (delivered) {
          successfulSessionIds.push(target.sessionId);
        }
      })
    );

    if (successfulSessionIds.length > 0) {
      await db.authSession.updateMany({
        where: { id: { in: successfulSessionIds } },
        data: { updatedAt: new Date() },
      });
    }
  }

  private async sendToSession(
    target: SessionPushTarget,
    payload: FcmNotificationPayload
  ): Promise<boolean> {
    try {
      await this.dispatchToFcm(target.token, payload, undefined, undefined, target.userId);
      return true;
    } catch (error) {
      const errorCode = extractFcmErrorCode(error);
      const status =
        typeof error === 'object' && error && 'status' in error
          ? (error as { status?: string }).status
          : undefined;
      const responseBody =
        typeof error === 'object' && error && 'responseBody' in error
          ? (error as { responseBody?: string }).responseBody
          : undefined;
      const message =
        error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;

      logger.warn('FCM delivery failure', {
        platform: target.platform,
        errorCode,
        status,
        responseBody,
        message,
      });

      const invalidTokenErrorCodes: Array<string | undefined> = [
        'UNREGISTERED',
        'INVALID_ARGUMENT',
        'UNSPECIFIED',
        'NOT_FOUND',
      ];

      if (invalidTokenErrorCodes.includes(errorCode)) {
        try {
          await this.clearSessionPushToken(target.sessionId);
        } catch (cleanupError) {
          logger.debug('Failed to clear session token after delivery failure', {
            cleanupError,
          });
        }
      }

      return false;
    }
  }

  private async dispatchToFcm(token: string, payload: FcmNotificationPayload, platform?: string, appVersion?: string, userId?: string): Promise<void> {
    const isSilent = payload.prefetchOnly === true || payload.type === 'THREAD_READ' || payload.type === 'CHANNEL_READ' || payload.type === 'MESSAGE_DELETED' || payload.type === 'MESSAGE_EDITED';
    if (config.env === 'development' && platform === 'ios' && process.platform === 'darwin') {
      await sendLocalIosPush(payload, this.buildDataPayload(payload, isSilent));
      return;
    }

    const useNew = platform && shouldUseNewFcmCredentials(platform, appVersion);
    const manager = useNew ? this.accessTokenManagerNew : this.accessTokenManager;
    const pid = useNew ? this.projectIdNew : this.projectId;

    if (!manager || !pid) {
      throw new Error('FCM access token manager not initialized');
    }

    const webpush = payload.actionUrl
      ? {
        fcm_options: {
          link: payload.actionUrl,
        },
      }
      : undefined;

    const apns = this.buildApnsPayload(payload, isSilent);
    const requestBody = {
      message: {
        token,
        data: this.buildDataPayload(payload, isSilent),
        android: {
          priority: isSilent ? 'normal' : 'high',
          ttl: '86400s',
        },
        ...(webpush ? { webpush } : {}),
        ...(apns ? { apns } : {}),
      },
    };

    const url = `https://fcm.googleapis.com/v1/projects/${pid}/messages:send`;

    // Through the egress gateway when there is one: FCM's answer comes back encrypted and only its
    // status and error codes are read (as facts, under the recipient's workspace keys).
    if (isEgressGatewayOn()) {
      const send = async () =>
        sendExternal({
          direct: { url, method: 'POST', headers: { Authorization: `Bearer ${await manager.getAccessToken()}` } },
          body: requestBody,
          timeoutMs: FCM_REQUEST_TIMEOUT_MS,
          operation: 'fcm-send',
        });
      let delivered = await send();
      if (delivered.status === 401 || delivered.status === 403) {
        await manager.invalidate();
        delivered = await send();
      }
      if (delivered.status >= 200 && delivered.status < 300) return;
      const workspaceId = userId ? await getPushRecipientWorkspaceIdQuery(userId) : null;
      const errorCode = workspaceId ? fcmErrorCodeOf(await gatewayAnswerFacts('fcmSendError', delivered, workspaceId)) : undefined;
      logger.error('[MobilePush] FCM send rejected', {
        status: delivered.status,
        errorCode: errorCode ?? null,
        notificationId: payload.notificationId,
        type: payload.type,
        platform: platform ?? 'unknown',
        appVersion,
        tokenSuffix: token.slice(-6),
      });
      const error = new Error(`FCM send failed: ${delivered.status}${errorCode ? ` ${errorCode}` : ''}`) as Error & { status?: number; errorCode?: string };
      error.status = delivered.status;
      if (errorCode) error.errorCode = errorCode;
      throw error;
    }

    const doRequest = async () => {
      const accessToken = await manager.getAccessToken();
      return fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(FCM_REQUEST_TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
      });
    };

    let response = await doRequest();

    if (response.status === 401 || response.status === 403) {
      await manager.invalidate();
      response = await doRequest();
    }

    if (!response.ok) {
      const errorText = await response.text();

      // Diagnostic: FCM's generic `INVALID_ARGUMENT` ("Request contains an
      // invalid argument") does NOT echo the payload size, so it is impossible
      // to tell an over-4KB rejection apart from a different payload/token
      // problem from the error alone. Log the computed `data` byte size plus a
      // per-field byte breakdown so failures are classifiable in prod. We log
      // only byte SIZES (never field values) and a short token suffix (never
      // the full token) to avoid leaking message content or credentials.
      const fcmData = requestBody.message.data;
      const dataBytes = fcmDataByteSize(fcmData);
      const fieldBytes = Object.fromEntries(
        Object.entries(fcmData).map(([k, v]) => [k, Buffer.byteLength(v, 'utf8')])
      );
      logger.error('[MobilePush] FCM send rejected — payload diagnostics', {
        status: response.status,
        fcmError: truncateString(errorText, 500),
        notificationId: payload.notificationId,
        type: payload.type,
        platform: platform ?? 'unknown',
        appVersion,
        tokenSuffix: token.slice(-6),
        dataBytes,
        totalMessageBytes: Buffer.byteLength(JSON.stringify(requestBody), 'utf8'),
        fcmDataLimitBytes: FCM_DATA_HARD_LIMIT,
        overFcmDataLimit: dataBytes > FCM_DATA_HARD_LIMIT,
        hasApns: Boolean(apns),
        hasWebpush: Boolean(webpush),
        fieldBytes,
      });

      const error = new Error(
        `FCM send failed: ${response.status} ${response.statusText} - ${errorText}`
      ) as Error & { status?: number; responseBody?: string };
      error.status = response.status;
      error.responseBody = errorText;
      throw error;
    }
  }

  private buildDataPayload(payload: FcmNotificationPayload, isSilent: boolean): Record<string, string> {
    const data: Record<string, string> = {
      type: payload.type,
      category: payload.type,
    };

    if (!isSilent) {
      data.msg_title = payload.title;
      // Bound the body so one long message cannot dominate FCM's 4KB data budget.
      data.msg_body = truncateString(payload.message, MSG_BODY_MAX_CHARS);
    }
    if (payload.notificationId) data.notificationId = payload.notificationId;
    if (payload.actionUrl) data.actionUrl = payload.actionUrl;
    if (payload.actionUrl) data.deeplink = payload.actionUrl;
    if (payload.relatedEntityType) data.relatedEntityType = payload.relatedEntityType;
    if (payload.relatedEntityId) data.relatedEntityId = payload.relatedEntityId;
    if (payload.metadata) {
      // Strip heavy, client-unused blobs (notably the full `conversation` object
      // carrying initial_message_md + attachments) before serializing. The native
      // clients deep-link and render from the slim id/string fields and `msg_body`;
      // they never read `metadata.conversation`. Keeping it blows past FCM's 4KB
      // `data` limit and makes the provider reject the whole push (INVALID_ARGUMENT).
      const slimMetadata = stripHeavyMetadata(payload.metadata);
      data.metadata = JSON.stringify(slimMetadata);
    }
    if (payload.prefetchOnly) data.prefetchOnly = '1';
    if (!isSilent && payload.encryptedPreview) {
      data.msg_body_enc = payload.encryptedPreview.value;
      data.workspaceId = payload.encryptedPreview.workspaceId;
    }
    // TODO: add image support once native clients need rich media notifications.

    // Defense-in-depth: guarantee the assembled data map fits FCM's 4KB limit,
    // progressively trimming the least-critical fields if anything still overflows.
    return enforceFcmByteBudget(data, payload);
  }

  private buildApnsPayload(payload: FcmNotificationPayload, isSilent: boolean): {
    headers: Record<string, string>;
    payload: { aps: Record<string, unknown> };
  } {
    const threadId = this.getApnsThreadId(payload);

    return {
      headers: {
        // iOS requires `apns-push-type` for APNs (iOS 13+). Without it,
        // background (silent) pushes may be dropped.
        'apns-push-type': isSilent ? 'background' : 'alert',
        // For silent/background pushes Apple expects low priority.
        ...(isSilent ? { 'apns-priority': '5' } : { 'apns-priority': '10' }),
      },
      payload: {
        aps: isSilent
          ? {
              'content-available': 1,
              ...(threadId ? { 'thread-id': threadId } : {}),
            }
          : {
              alert: {
                title: payload.title,
                body: payload.message,
              },
              sound: 'default',
              'mutable-content': 1,
              ...(threadId ? { 'thread-id': threadId } : {}),
            },
      },
    };
  }

  private getApnsThreadId(payload: FcmNotificationPayload): string | undefined {
    const metadata = payload.metadata ?? {};
    const isThreadReply = payload.type === 'THREAD_REPLY' || metadata.isThreadReply === true;
    const value = isThreadReply
      ? metadata.conversationId
      : metadata.channelId;

    return typeof value === 'string' && value.trim() ? value : undefined;
  }

  private composeStoredToken(platform: string | undefined, token: string): string {
    const normalized = this.normalizePlatformName(platform);
    return `${normalized}:${token}`;
  }

  private normalizePlatformName(platform?: string): 'ios' | 'android' | 'unknown' {
    switch ((platform ?? '').toLowerCase()) {
      case 'ios':
        return 'ios';
      case 'android':
        return 'android';
      default:
        return 'unknown';
    }
  }

  private parseStoredToken(stored?: string | null): { platform: string; token: string } | null {
    if (!stored || stored.trim().length === 0) {
      return null;
    }

    const delimiterIndex = stored.indexOf(':');
    if (delimiterIndex === -1) {
      return {
        platform: this.normalizePlatformName(undefined),
        token: stored,
      };
    }

    const platform = stored.slice(0, delimiterIndex) || this.normalizePlatformName(undefined);
    const token = stored.slice(delimiterIndex + 1);

    if (!token) {
      return null;
    }

    return { platform, token };
  }

  private buildTokenCandidates(token: string): string[] {
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      return [];
    }
    return ['ios', 'android', 'unknown'].map((platform) => `${platform}:${trimmed}`);
  }

  async clearSessionPushToken(sessionId: string, userId?: string): Promise<void> {
    try {
      if (userId === undefined) {
        await db.authSession.update({
          where: { id: sessionId },
          data: { fcmToken: null, voipToken: null },
        });
        return;
      }
      const orgMemberId = await this.orgMemberIdOf(userId);
      if (!orgMemberId) return;
      await db.authSession.updateMany({
        where: { id: sessionId, orgMemberId },
        data: { fcmToken: null, voipToken: null },
      });
    } catch (error) {
      logger.debug('Failed to clear session push token', { error });
    }
  }

  /** The push tokens stored on the user's own active session; null when the session is not theirs or has none. */
  async resolveSessionPushTokens(
    sessionId: string,
    userId: string,
  ): Promise<{ token: string; voipToken?: string; platform: string } | null> {
    if (!sessionId || !userId) return null;
    const orgMemberId = await this.orgMemberIdOf(userId);
    if (!orgMemberId) return null;
    const session = await db.authSession.findFirst({
      where: {
        id: sessionId,
        orgMemberId,
        status: AuthSessionStatus.ACTIVE,
        refreshTokenExpiry: { gt: new Date() },
      },
      select: { id: true, fcmToken: true, voipToken: true, deviceInfo: true },
    });
    if (!session) return null;
    const target = this.toPushTarget(session);
    if (!target?.token) return null;
    return { token: target.token, voipToken: target.voipToken, platform: target.platform };
  }

  /** Clear the push tokens of the device's auth session (explicit unregister). */
  async clearDevicePushToken(orgMemberId: string, deviceKey: string): Promise<void> {
    await db.authSession.updateMany({
      where: { orgMemberId, deviceKey, status: AuthSessionStatus.ACTIVE },
      data: { fcmToken: null, voipToken: null },
    });
  }

  /**
   * Get active sessions with FCM tokens for a user. Used by the notification service to queue
   * mobile push jobs.
   *
   * userId -> orgMemberId -> the member's active auth_sessions with a token (one per device,
   * independent of workspace). Every lookup is counted with the reason when it comes up empty.
   */
  async getActiveSessionsWithTokens(userId: string): Promise<PushSessionTarget[]> {
    const counter = getNotificationPushSessionSource();
    let reason: PushSessionFallbackReason;

    const orgMemberId = await this.orgMemberIdOf(userId);
    if (!orgMemberId) {
      reason = 'no_org_member';
    } else {
      const rows = await db.authSession.findMany({
        where: {
          orgMemberId,
          status: AuthSessionStatus.ACTIVE,
          refreshTokenExpiry: { gt: new Date() },
        },
        select: { id: true, platform: true, fcmToken: true, voipToken: true, deviceInfo: true },
        orderBy: { updatedAt: 'desc' },
      });

      const targets = rows
        .filter((row) => row.fcmToken)
        .map((row) => this.toPushTarget(row))
        .filter((target): target is PushSessionTarget => target !== null);
      if (targets.length > 0) {
        counter.add(1, { method: 'new', reason: 'none' });
        return targets;
      }

      if (rows.length === 0) {
        reason = 'no_auth_session';
      } else if (rows.some((row) => row.platform === 'android' || row.platform === 'ios')) {
        reason = 'no_fcm_token';
      } else {
        reason = 'no_mobile_session';
      }
    }

    counter.add(1, { method: 'new', reason });
    return [];
  }

  private toPushTarget(session: {
    id: string;
    fcmToken: string | null;
    voipToken: string | null;
    deviceInfo: string | null;
  }): PushSessionTarget | null {
    const parsedFcm = session.fcmToken ? this.parseStoredToken(session.fcmToken) : null;
    const parsedVoip = session.voipToken ? this.parseStoredToken(session.voipToken) : null;
    if (!parsedFcm) return null;

    let appVersion: string | undefined;
    if (session.deviceInfo) {
      try {
        appVersion = JSON.parse(session.deviceInfo).appVersion;
      } catch {
        // ignore malformed deviceInfo
      }
    }

    return {
      id: session.id,
      token: parsedFcm.token || '',
      voipToken: parsedVoip?.token,
      platform: parsedFcm.platform || parsedVoip?.platform || 'unknown',
      appVersion,
    };
  }
  /**
   * Direct dispatch to FCM - exposed for worker usage
   * @throws Error if FCM call fails
   */
  async dispatchToFcmDirect(token: string, payload: FcmNotificationPayload, platform: string, appVersion?: string, userId?: string): Promise<void> {
    return this.dispatchToFcm(token, payload, platform, appVersion, userId);
  }

  private loadServiceAccount(): Record<string, unknown> | undefined {
    try {
      const base64Json = config.fcm.serviceAccountBase64;
      if (base64Json) {
        const decoded = Buffer.from(base64Json, 'base64').toString('utf8');
        return JSON.parse(decoded);
      }
    } catch (error) {
      logger.error('Failed to load FCM service account', error);
    }

    return undefined;
  }

  private loadServiceAccountNew(): Record<string, unknown> | undefined {
    try {
      const base64Json = config.fcm.serviceAccountBase64New;
      if (base64Json) {
        const decoded = Buffer.from(base64Json, 'base64').toString('utf8');
        return JSON.parse(decoded);
      }
    } catch (error) {
      logger.error('Failed to load FCM service account (new)', error);
    }

    return undefined;
  }
}

// FCM/APNs hard ceiling for the `data` payload. We trim proactively at
// FCM_DATA_BYTE_BUDGET (below); this is the provider's actual reject point
// and is used only to classify rejections in diagnostics.
const FCM_REQUEST_TIMEOUT_MS = 10_000;
const FCM_DATA_HARD_LIMIT = 4096;
const FCM_DATA_BYTE_BUDGET = 3800;
const MSG_BODY_MAX_CHARS = 500;
const HEAVY_METADATA_KEYS = ['conversation'];

function truncateString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1))}\u2026`;
}

function stripHeavyMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (HEAVY_METADATA_KEYS.includes(key) || value === undefined) continue;
    slim[key] = value;
  }
  return slim;
}

function fcmDataByteSize(data: Record<string, string>): number {
  let total = 0;
  for (const [key, value] of Object.entries(data)) {
    total += Buffer.byteLength(key, 'utf8') + Buffer.byteLength(value, 'utf8');
  }
  return total;
}

function enforceFcmByteBudget(
  data: Record<string, string>,
  payload: FcmNotificationPayload
): Record<string, string> {
  if (fcmDataByteSize(data) <= FCM_DATA_BYTE_BUDGET) {
    return data;
  }

  const trimmed: string[] = [];

  // 1. Drop metadata entirely — the client can refetch via notificationId/deeplink.
  if (data.metadata !== undefined) {
    delete data.metadata;
    trimmed.push('metadata');
  }

  // 2. Drop the encrypted preview: the device shows `msg_body` without it.
  if (fcmDataByteSize(data) > FCM_DATA_BYTE_BUDGET && data.msg_body_enc !== undefined) {
    delete data.msg_body_enc;
    delete data.workspaceId;
    trimmed.push('msg_body_enc');
  }

  // 3. Shorten the body further if still over budget.
  if (fcmDataByteSize(data) > FCM_DATA_BYTE_BUDGET && data.msg_body !== undefined) {
    data.msg_body = truncateString(data.msg_body, 120);
    trimmed.push('msg_body_shortened');
  }

  // 4. Last resort — drop the body; title + deeplink still render a useful push.
  if (fcmDataByteSize(data) > FCM_DATA_BYTE_BUDGET && data.msg_body !== undefined) {
    delete data.msg_body;
    trimmed.push('msg_body');
  }

  try {
    getNotificationFcmPayloadTruncated().add(1, { type: payload.type });
  } catch (err) {
    // metrics are best-effort; never let them break delivery, but surface the
    // failure at debug level so observability gaps are diagnosable in prod.
    logger.debug('Failed to emit notification_fcm_payload_truncated metric', {
      type: payload.type,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  logger.warn('FCM payload exceeded 4KB budget; trimmed before send', {
    type: payload.type,
    notificationId: payload.notificationId,
    trimmed,
    finalBytes: fcmDataByteSize(data),
  });

  return data;
}

function extractFcmErrorCode(error: unknown): string | undefined {
  if (!error) return undefined;

  if (typeof error === 'object') {
    // Through the egress gateway: the code, read as a fact (fcmErrorCodeOf).
    const { errorCode } = error as { errorCode?: unknown };
    if (typeof errorCode === 'string') return errorCode;
    const withBody = error as { responseBody?: string };
    if (withBody.responseBody) {
      try {
        const parsed = JSON.parse(withBody.responseBody);
        const details = parsed?.error?.details;
        if (Array.isArray(details)) {
          for (const detail of details) {
            if (detail?.errorCode) {
              return detail.errorCode as string;
            }
          }
        }
        return parsed?.error?.status;
      } catch {
        return undefined;
      }
    }
  }

  return undefined;
}

/**
 * The FCM error code from the `fcmSendError` answer's facts: the first `error.details[i].errorCode`
 * (UNREGISTERED, …), else `error.status` (NOT_FOUND, …), as the direct path reads the answer.
 */
export function fcmErrorCodeOf(facts: Record<string, { externalId?: string | null }>): string | undefined {
  const detail = Object.keys(facts)
    .filter((key) => /^error\.details\[\d+\]\.errorCode$/.test(key))
    .sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]))
    .map((key) => facts[key]?.externalId)
    .find((code): code is string => typeof code === 'string');
  return detail ?? facts['error.status']?.externalId ?? undefined;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldUseNewFcmCredentials(platform: string, appVersion: string | undefined): boolean {
  if (!appVersion) return false;
  const target = platform === 'ios' ? '1.0.44' : platform === 'android' ? '1.0.37' : '';
  if (!target) return false;
  try {
    const [major, minor, patch] = appVersion.split('.').map(Number);
    const [tMajor, tMinor, tPatch] = target.split('.').map(Number);
    if (major > tMajor) return true;
    if (major < tMajor) return false;
    if (minor > tMinor) return true;
    if (minor < tMinor) return false;
    return patch >= tPatch;
  } catch {
    return false;
  }
}

export const fcmPushService = new FcmPushService();
