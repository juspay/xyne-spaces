import { EncryptedFieldQueryError } from '@xyne/shared';
import { api } from '@xyne/spec';
import type { IncomingHttpHeaders } from 'node:http';
import { ContractError, controller } from '@/framework/api';
import { redisService } from '@/services/redisService';
import { websocketService } from '@/services/websocketService';
import { logger } from '@/utils/logger';
import { legacyRequireAdmin } from '@/framework/dashboardAccess';
import { LAST_WORKSPACE_COOKIE, workspaceTokenCookieName } from '@/auth/core/sessions/accessTokenService';
import type { TransitCaller } from '@/services/encryption/types';
import { handleMutate, handleMutateFallback, handleQueries, handleQueriesFallback } from '@/zero/server';

/** Zero's push and query endpoints and its fallback switch (zeroController before). */

function failure(error: unknown, logMessage: string): ContractError {
  logger.error(logMessage, error);
  return new ContractError(500, { error: 'Internal server error', message: 'Internal server error' });
}

/** GET /zero/fallback-config */
export const getFallbackConfig = controller(api.zero.fallbackConfig, async () => {
  try {
    return await redisService.getZeroFallbackConfig();
  } catch (error) {
    throw failure(error, 'Failed to get zero fallback config');
  }
});

/** POST /zero/fallback-config: stored, and pushed to every connected client. */
export const setFallbackConfig = controller(api.zero.fallbackConfigSet, { checks: { admin: legacyRequireAdmin() } }, async (input) => {
  try {
    const { fallbackEnabled, allowMutations, pollIntervalMs } = input.body;
    const config = { fallbackEnabled, allowMutations, pollIntervalMs: pollIntervalMs as number };
    await redisService.setZeroFallbackConfig(config);
    websocketService.broadcastZeroFallbackConfig(config);
    return { success: true as const, ...config };
  } catch (error) {
    throw failure(error, 'Failed to set zero fallback config');
  }
});

// ─── Push and query ─────────────────────────────────────────────────────────

/** What the Zero endpoints read of the request. */
type ZeroRequestInput = {
  protocol: string;
  headers: Readonly<IncomingHttpHeaders>;
  cookies: Readonly<Record<string, string | undefined>>;
  route: { path: string };
  query: Record<string, unknown>;
  body: unknown;
  /** Whom the request's client-encrypted mutations are for: the access token the login verified. */
  transitCaller: TransitCaller;
};

/**
 * The request as a Web API Request for the Zero server handlers: its URL (zero-cache's query
 * string included), its headers, and the session token from the workspace cookie as the
 * `authorization` bearer token Zero reads.
 */
function webRequestFor(input: ZeroRequestInput): Request {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query)) {
    for (const item of Array.isArray(value) ? value : [value]) search.append(key, String(item));
  }
  const queryString = search.toString();
  const url = `${input.protocol}://${String(input.headers.host)}${input.route.path}${queryString ? `?${queryString}` : ''}`;
  const headers = new Headers();

  Object.entries(input.headers).forEach(([key, value]) => {
    if (typeof value === 'string') {
      headers.set(key, value);
    } else if (Array.isArray(value)) {
      headers.set(key, value.join(', '));
    }
  });

  // Add token from workspace-specific cookie to Authorization header for Zero
  const workspaceId = input.cookies[LAST_WORKSPACE_COOKIE];
  const token = workspaceId ? input.cookies[workspaceTokenCookieName(workspaceId)] : undefined;
  if (token) {
    headers.set('authorization', `Bearer ${token}`);
  }

  return new Request(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(input.body),
  });
}

/** A push or query failure: 429 when rate limited, 400 for a query on an encrypted field, else 500. */
function zeroFailure(error: unknown, rateLimitMessage: string): ContractError {
  if (error instanceof Error && error.message === 'Rate limit exceeded') {
    return new ContractError(429, { error: 'Rate limit exceeded', message: rateLimitMessage });
  }
  if (error instanceof EncryptedFieldQueryError) {
    return new ContractError(400, { error: 'Bad request', message: error.message });
  }
  return internalError(error);
}

function internalError(error: unknown): ContractError {
  return new ContractError(500, { error: 'Internal server error', message: error instanceof Error ? error.message : 'Unknown error' });
}

/** Zero's answers are its own (objects or tuples). */
type ZeroAnswer = Record<string, unknown> | unknown[];

// No rate limit on push and query: zero/server.ts counts these itself (services/zeroRateLimiter.ts).

/** POST /zero/push: zero-cache's mutation push. */
export const zeroPush = controller(api.zero.push, { rateLimit: 'none' }, async (input) => {
  try {
    return (await handleMutate(webRequestFor(input), input.transitCaller)) as ZeroAnswer;
  } catch (error) {
    throw zeroFailure(error, 'You have exceeded the maximum number of allowed mutations. Please try again later.');
  }
});

/** POST /zero/query: zero-cache's query transform. */
export const zeroQuery = controller(api.zero.query, { rateLimit: 'none' }, async (input) => {
  try {
    return (await handleQueries(webRequestFor(input))) as ZeroAnswer;
  } catch (error) {
    throw zeroFailure(error, 'You have exceeded the maximum number of allowed queries. Please try again later.');
  }
});

/** POST /zero/push-fallback: a mutation run directly in fallback mode, unless fallback disallows mutations. */
export const zeroPushFallback = controller(api.zero.pushFallback, async (input) => {
  try {
    const fallbackConfig = await redisService.getZeroFallbackConfig();
    if (fallbackConfig.fallbackEnabled && !fallbackConfig.allowMutations) {
      throw new ContractError(403, {
        success: false,
        error: 'mutations_disabled',
        message: 'Mutations are disabled while fallback mode is active',
      });
    }
    return (await handleMutateFallback(webRequestFor(input), input.transitCaller)) as ZeroAnswer;
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Fallback push error', error);
    throw internalError(error);
  }
});

/** The most queries one fallback request may carry. The apps send one, and a few when a notification opens a chat. */
const MAX_FALLBACK_QUERIES = 20;

/** POST /zero/query-fallback: queries answered directly in fallback mode. */
export const zeroQueryFallback = controller(api.zero.queryFallback, async (input) => {
  try {
    const { queries } = (input.body ?? {}) as { queries?: unknown };
    if (Array.isArray(queries) && queries.length > MAX_FALLBACK_QUERIES) {
      throw new ContractError(400, { error: 'too_many_queries', message: `At most ${MAX_FALLBACK_QUERIES} queries per request` });
    }
    return (await handleQueriesFallback(webRequestFor(input))) as ZeroAnswer;
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Fallback query error', error);
    throw internalError(error);
  }
});
