import type { ExternalSource } from '@prisma/client';
import { db } from '@/database/client';
import { decrypt, encrypt } from '@/services/encryptionService';
import { acquireLock, releaseLock } from '@/utils/distributedLock';
import { logger } from '@/utils/logger';
import { disconnectDeskSourceBySystem } from '@/integrations/core/deskSourceDisconnect';
import { isLinkedInAuthRejected, refreshLinkedInToken, type LinkedInTokenResponse } from './client';
import { LINKEDIN_TOKEN_REFRESH_SKEW_MS } from './constants';
import type { LinkedInCredentials } from './sourceRecords';

const TAG = '[LinkedInTokenService]';

const credentialsLockKey = (sourceId: string) => `lock:linkedin-token-refresh:${sourceId}`;
const CREDENTIALS_LOCK = { ttlSeconds: 30, waitTimeoutMs: 20_000 };

/** The page's LinkedIn connection is dead and the source has been marked disconnected. */
export class LinkedInConnectionLostError extends Error {
  constructor(readonly sourceId: string) {
    super('LinkedIn no longer accepts this page connection — reconnect it in desk settings');
    this.name = 'LinkedInConnectionLostError';
  }
}

export function parseLinkedInCredentials(encrypted: string): LinkedInCredentials {
  const creds = JSON.parse(decrypt(encrypted)) as LinkedInCredentials;
  if (!creds?.accessToken || !creds.organizationUrn) throw new Error('Malformed LinkedIn credentials');
  return creds;
}

export function credentialsWithTokens(
  creds: LinkedInCredentials,
  res: LinkedInTokenResponse,
  now = Date.now(),
): LinkedInCredentials {
  return {
    ...creds,
    accessToken: res.access_token,
    expiresAt: now + res.expires_in * 1000,
    refreshToken: res.refresh_token ?? creds.refreshToken,
    refreshTokenExpiresAt: res.refresh_token_expires_in
      ? now + res.refresh_token_expires_in * 1000
      : creds.refreshTokenExpiresAt,
    scope: res.scope ?? creds.scope,
  };
}

export class LinkedInTokenService {
  /**
   * A valid access token for the source, refreshing it when it is close to expiry. The refresh
   * runs under a per-source lock and re-reads the row, so a caller that queued behind another
   * refresh just uses the new token. With no usable refresh token the source is disconnected.
   */
  async getAccessToken(source: Pick<ExternalSource, 'id' | 'credentials'>, opts: { force?: boolean } = {}): Promise<string> {
    const creds = parseLinkedInCredentials(source.credentials);
    if (!opts.force && creds.expiresAt - Date.now() > LINKEDIN_TOKEN_REFRESH_SKEW_MS) return creds.accessToken;

    const lock = await acquireLock(credentialsLockKey(source.id), CREDENTIALS_LOCK);
    if (!lock) throw new Error(`Timed out waiting for LinkedIn token refresh lock (source ${source.id})`);
    try {
      const fresh = await db.externalSource.findUnique({
        where: { id: source.id },
        select: { credentials: true, isActive: true },
      });
      if (!fresh?.isActive || !fresh.credentials) throw new LinkedInConnectionLostError(source.id);
      const current = parseLinkedInCredentials(fresh.credentials);
      // Someone refreshed while we waited.
      if (current.accessToken !== creds.accessToken && current.expiresAt - Date.now() > LINKEDIN_TOKEN_REFRESH_SKEW_MS) {
        return current.accessToken;
      }

      if (!current.refreshToken || (current.refreshTokenExpiresAt ?? Infinity) <= Date.now()) {
        if (!opts.force && current.expiresAt > Date.now()) return current.accessToken;
        logger.warn(`${TAG} Access token expired with no usable refresh token — disconnecting source`, {
          sourceId: source.id,
        });
        return this.connectionLost(source.id);
      }

      let res: LinkedInTokenResponse;
      try {
        res = await refreshLinkedInToken(current.refreshToken);
      } catch (error) {
        if (isLinkedInAuthRejected(error)) {
          logger.warn(`${TAG} Refresh rejected — disconnecting source`, { sourceId: source.id });
          return this.connectionLost(source.id);
        }
        throw error;
      }

      const next = credentialsWithTokens(current, res);
      await db.externalSource.update({ where: { id: source.id }, data: { credentials: encrypt(JSON.stringify(next)) } });
      logger.info(`${TAG} Refreshed LinkedIn access token`, { sourceId: source.id, expiresInS: res.expires_in });
      return next.accessToken;
    } finally {
      await releaseLock(lock);
    }
  }

  /** Runs `fn` with an access token; on a 401 forces one refresh and retries once. */
  async withAccessToken<T>(source: Pick<ExternalSource, 'id' | 'credentials'>, fn: (token: string) => Promise<T>): Promise<T> {
    const token = await this.getAccessToken(source);
    try {
      return await fn(token);
    } catch (error) {
      if (!isLinkedInAuthRejected(error)) throw error;
      const retryToken = await this.getAccessToken(source, { force: true });
      try {
        return await fn(retryToken);
      } catch (retryError) {
        if (isLinkedInAuthRejected(retryError)) return this.connectionLost(source.id);
        throw retryError;
      }
    }
  }

  private async connectionLost(sourceId: string): Promise<never> {
    await disconnectDeskSourceBySystem(sourceId, { clearCredentials: true });
    throw new LinkedInConnectionLostError(sourceId);
  }
}

export const linkedInTokenService = new LinkedInTokenService();
