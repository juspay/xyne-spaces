/**
 * Calendar Token Refresh & Credential Retrieval
 *
 * Shared utilities for both Google and Microsoft calendar sync.
 * Google: the tokens live in ExternalSource's sealed columns (accessToken, refreshToken) and are refreshed through the
 * egress gateway (googleOAuth), so the backend never holds them as text; a legacy row's tokens still in `credentials`
 * keep working, and its access token moves to the sealed column at its next refresh.
 * Microsoft: the tokens are stored in ExternalSource.credentials and refreshed directly, as before.
 * The rest of `credentials` (expiry, watch channel) stays readable.
 */

import { DatabaseClient } from '@/database/client';
import { AuthProvider } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import { logger } from '@/utils/logger';
import {
  getCalendarSourceType,
  parseCalendarCredentials,
  sealedOAuthTokenColumns,
  serializeCalendarCredentials,
  type CalendarProvider,
  type CalendarSourceCredentials,
} from '@/database/repositories/externalSourceRepository';
import { config } from '@/config/env';
import { refreshGoogleAccessToken } from '@/services/googleOAuth';
import { runWithScopeParent } from '@/services/scopeContext';

const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
const TOKEN_REFRESH_RETRY_DELAY_MS = 500;

/** A token as a calendar source holds it: sealed (Google, through the gateway) or text (Microsoft, legacy Google). */
export type CalendarToken = string | UnreadableString;

/** A Microsoft token, always text (only Google's are sealed). */
export function textToken(token: CalendarToken): string {
  if (typeof token !== 'string') throw new Error('A Microsoft calendar token is never sealed');
  return token;
}

export interface CalendarCredentials {
  refreshToken: CalendarToken;
  accessToken: CalendarToken;
  sourceId: string;
  userId: string;
  email: string;
  /** The source's workspace: a sealed token opens only inside a seal for it. */
  workspaceId: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchTokenWithRetry(url: string, initFactory: () => RequestInit): Promise<Response> {
  let lastError: unknown;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, initFactory());
      if (res.status < 500 || attempt === 1) {
        return res;
      }
      lastError = new Error(`Token endpoint returned ${res.status}`);
    } catch (err) {
      lastError = err;
      if (attempt === 1) throw err;
    }

    await sleep(TOKEN_REFRESH_RETRY_DELAY_MS);
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** A Google access token through the gateway: back sealed. */
async function refreshGoogleToken(
  refreshToken: CalendarToken,
  source: { id: string; workspaceId: string },
): Promise<{ accessToken: UnreadableString; accessTokenExpiry: Date | undefined }> {
  const refreshed = await runWithScopeParent({ kind: 'source', id: source.id }, () =>
    refreshGoogleAccessToken(refreshToken, source.workspaceId),
  );
  if (!refreshed.accessToken) throw new Error('Google token refresh returned no access token');
  return { accessToken: refreshed.accessToken, accessTokenExpiry: refreshed.accessTokenExpiry };
}

async function refreshMicrosoftToken(
  refreshToken: string
): Promise<{ accessToken: string; accessTokenExpiry: Date }> {
  const clientId = config.microsoft.clientId;
  const clientSecret = config.microsoft.clientSecret;
  const tenantId = config.microsoft.tenantId || 'common';

  if (!clientId || !clientSecret) {
    throw new Error('MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET are required');
  }

  const res = await fetchTokenWithRetry(
    `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`,
    () => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
        scope: 'openid email profile User.Read Calendars.Read offline_access',
      }),
      signal: AbortSignal.timeout(15_000),
    })
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Microsoft token refresh failed: ${res.status} ${text}`);
  }

  const tokens = (await res.json()) as { access_token: string; expires_in: number };
  return {
    accessToken: tokens.access_token,
    accessTokenExpiry: new Date(Date.now() + tokens.expires_in * 1000),
  };
}

function toCalendarProvider(provider: AuthProvider): CalendarProvider {
  if (provider === AuthProvider.GOOGLE) return 'GOOGLE';
  if (provider === AuthProvider.MICROSOFT) return 'MICROSOFT';
  throw new Error(`Unsupported calendar provider: ${provider}`);
}

function tokenLogTag(provider: AuthProvider): string {
  return provider === AuthProvider.GOOGLE
    ? '[CALENDAR_SYNC][GOOGLE][TOKEN]'
    : '[CALENDAR_SYNC][MICROSOFT][TOKEN]';
}

async function readStoredCalendarSource(
  provider: AuthProvider,
  params: { ownerUserId?: string; sourceId?: string }
) {
  const sourceType = getCalendarSourceType(toCalendarProvider(provider));
  const db = DatabaseClient.getInstance();

  if (params.sourceId) {
    return db.externalSource.findFirst({
      where: { id: params.sourceId, sourceType },
    });
  }

  if (!params.ownerUserId) return null;

  return db.externalSource.findFirst({
    where: { sourceType, ownerUserId: params.ownerUserId },
    orderBy: { updatedAt: 'desc' },
  });
}

/** A token kept as text in `credentials` (Microsoft, legacy Google); a sealed one goes to its column instead. */
function asText(token: CalendarToken | undefined): string | undefined {
  return typeof token === 'string' ? token : undefined;
}

function buildCredentials(
  tokens: { refreshToken: CalendarToken; accessToken?: CalendarToken; accessTokenExpiry?: Date },
  existingCreds: CalendarSourceCredentials | null
): CalendarSourceCredentials {
  return {
    refreshToken: asText(tokens.refreshToken),
    accessToken: tokens.accessToken === undefined ? existingCreds?.accessToken : asText(tokens.accessToken),
    accessTokenExpiry: tokens.accessTokenExpiry?.toISOString() ?? existingCreds?.accessTokenExpiry,
    resourceId: existingCreds?.resourceId,
    channelToken: existingCreds?.channelToken,
    clientState: existingCreds?.clientState,
    expiration: existingCreds?.expiration,
  };
}

function calendarSourceName(ownerUserId: string, provider: AuthProvider): string {
  const suffix = provider === AuthProvider.GOOGLE ? 'google' : 'microsoft';
  return `calendar-${suffix}-${ownerUserId}`;
}

async function persistCalendarCredentials(
  sourceId: string | null,
  params: {
    provider: AuthProvider;
    email: string;
    refreshToken: CalendarToken;
    accessToken?: CalendarToken;
    accessTokenExpiry?: Date;
    ownerUserId: string;
  }
): Promise<string> {
  const db = DatabaseClient.getInstance();
  const sourceType = getCalendarSourceType(toCalendarProvider(params.provider));

  if (sourceId) {
    const existing = await db.externalSource.findUnique({ where: { id: sourceId } });
    const existingCreds = existing ? parseCalendarCredentials(existing.credentials) : null;
    const credentials = buildCredentials(params, existingCreds);

    await db.externalSource.update({
      where: { id: sourceId },
      data: {
        name: calendarSourceName(params.ownerUserId, params.provider),
        displayName: params.email,
        credentials: serializeCalendarCredentials(credentials),
        ...sealedOAuthTokenColumns(params),
        ownerUserId: params.ownerUserId,
      },
    });
    return sourceId;
  }

  const owner = await db.user.findUniqueOrThrow({
    where: { id: params.ownerUserId },
    select: { workspaceId: true },
  });

  const created = await db.externalSource.create({
    data: {
      name: calendarSourceName(params.ownerUserId, params.provider),
      sourceType,
      displayName: params.email,
      credentials: serializeCalendarCredentials(buildCredentials(params, null)),
      ...sealedOAuthTokenColumns(params),
      ownerUserId: params.ownerUserId,
      isActive: true,
      workspaceId: owner.workspaceId,
    },
  });

  return created.id;
}

export async function persistCalendarOAuthCredentials(params: {
  provider: AuthProvider;
  email: string;
  refreshToken?: CalendarToken | null;
  accessToken?: CalendarToken | null;
  accessTokenExpiry?: Date;
  ownerUserId?: string;
}): Promise<string | null> {
  if (!params.ownerUserId) return null;

  const source = await readStoredCalendarSource(params.provider, {
    ownerUserId: params.ownerUserId,
  });
  const existingCreds = source ? parseCalendarCredentials(source.credentials) : null;
  const refreshToken = params.refreshToken ?? source?.refreshToken ?? existingCreds?.refreshToken;

  if (!refreshToken) return null;

  return persistCalendarCredentials(source?.id ?? null, {
    provider: params.provider,
    email: params.email,
    refreshToken,
    accessToken: params.accessToken ?? source?.accessToken ?? existingCreds?.accessToken,
    accessTokenExpiry: params.accessTokenExpiry,
    ownerUserId: params.ownerUserId,
  });
}

export async function getCalendarCredentialsBySourceId(
  sourceId: string,
  provider: AuthProvider
): Promise<CalendarCredentials | null> {
  const source = await readStoredCalendarSource(provider, { sourceId });

  if (source) {
    const creds = parseCalendarCredentials(source.credentials);
    // The sealed column first; a legacy row's token still in `credentials` otherwise.
    const refreshToken: CalendarToken | undefined = source.refreshToken ?? creds?.refreshToken;
    if (refreshToken) {
      const resolvedUserId = source.ownerUserId;

      if (!resolvedUserId) return null;

      let accessToken: CalendarToken | undefined = source.accessToken ?? creds?.accessToken;
      const isExpired =
        !accessToken ||
        !creds?.accessTokenExpiry ||
        new Date(creds.accessTokenExpiry).getTime() - Date.now() < TOKEN_REFRESH_BUFFER_MS;

      if (isExpired) {
        logger.info(`${tokenLogTag(provider)} Refreshing access token`, {
          sourceId: source.id,
          userId: resolvedUserId,
        });
        let refreshed: { accessToken: CalendarToken; accessTokenExpiry: Date | undefined };
        if (provider === AuthProvider.GOOGLE) {
          refreshed = await refreshGoogleToken(refreshToken, source);
        } else {
          if (typeof refreshToken !== 'string') throw new Error('Microsoft calendar refresh token is not text');
          refreshed = await refreshMicrosoftToken(refreshToken);
        }
        accessToken = refreshed.accessToken;
        await persistCalendarCredentials(source.id, {
          provider,
          email: source.displayName,
          refreshToken,
          accessToken,
          accessTokenExpiry: refreshed.accessTokenExpiry,
          ownerUserId: resolvedUserId,
        });
        logger.info(`${tokenLogTag(provider)} Access token refreshed`, {
          sourceId: source.id,
          userId: resolvedUserId,
          accessTokenExpiry: refreshed.accessTokenExpiry,
        });
      }

      if (!accessToken) return null;

      return {
        refreshToken,
        accessToken,
        sourceId: source.id,
        userId: resolvedUserId,
        email: source.displayName,
        workspaceId: source.workspaceId,
      };
    }
  }

  return null;
}
