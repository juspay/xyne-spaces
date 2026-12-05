import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';
import { canvasAuthService } from '@/services/canvasAuthService';
import { config } from '@/config/env';
import { getEncryptionProvider, type YSweetDocKey, type YSweetSocketKey } from '@/services/encryption';
import { getPreparedYSweetDocKey } from '@/services/ysweetDocKeys';
import { logger } from '@/utils/logger';
import { getTrustedOriginalHost, type UrlRequest } from '@/utils/publicUrls';
import { YSweetHttpError, ysweetGetOrCreateDocAndToken } from '@/utils/ysweetUtils';
import type { ClientToken } from '@y-sweet/sdk';
import { DatabaseClient, readReplicaDb } from '@/database/client';
import { superpositionClient } from '@/services/superpositionClient';

/**
 * Y-Sweet (controllers/ysweetController.ts and routes/ysweet.ts before): a canvas's client token
 * for the browser (POST /api/ysweet/auth), and the y-sweet server's own calls (`ysweet-token`
 * login): access re-validation (POST /internal/ysweet/validate, legacy POST /api/ysweet/validate)
 * and a doc's storage key (POST /internal/ysweet/storage-key, api/internal-api/ysweet).
 */

/**
 * y-sweet polls this every ~10s per open connection, so it's read-heavy and
 * latency-tolerant (it's a revalidation, not a first-time access decision) —
 * route it to the read replica when available so it can't add load to the
 * primary as connection count scales, same pattern as analyticsRepository.
 */
async function getValidateDbInstance() {
  let useReadReplica = false;
  try {
    useReadReplica = await superpositionClient.getBooleanValue(
      'ysweet_use_read_replica',
      false,
      {}
    );
  } catch (error) {
    logger.error('[YSweet] Failed to read ysweet_use_read_replica flag, defaulting to primary DB:', error);
  }
  if (!useReadReplica) {
    return DatabaseClient.getInstance();
  }
  if (readReplicaDb) {
    return readReplicaDb;
  }
  logger.info('[YSweet] Read replica not available, using main database for validateAccess');
  return DatabaseClient.getInstance();
}

const TOKEN_VALID_SECONDS = 30;
const TOKEN_TYPES = ['ticket', 'none'];

const isDevelopment = config.env === 'development' || config.isTestEnv;

function transformUrl(
  originalUrl: string,
  protocol: 'https' | 'wss',
  originalHost: string
): string {
  const urlObj = new URL(originalUrl);
  const originalPath = urlObj.pathname + urlObj.search;

  let newUrl = `${protocol}://${originalHost}`;

  if (!originalPath.includes('/ysweet')) {
    newUrl += '/ysweet';
  }

  newUrl += originalPath;
  return newUrl;
}

function addYSweetPathIfNeeded(url: string): string {
  try {
    const urlObj = new URL(url);
    if (!urlObj.pathname.includes('/ysweet')) {
      urlObj.pathname = '/ysweet' + urlObj.pathname;
    }
    return urlObj.toString();
  } catch (error) {
    logger.error('[YSweet] Error adding /ysweet path:', error);
    return url;
  }
}

function processClientTokenUrls(
  clientToken: { baseUrl?: string; url?: string },
  req: UrlRequest
): void {
  if (isDevelopment) {
    logger.debug('[YSweet] Development environment detected, returning URLs without processing', {
      baseUrl: clientToken.baseUrl,
      url: clientToken.url,
    });
    return;
  }

  const originalHost = getTrustedOriginalHost(req);

  if (!originalHost) {
    logger.warn('[YSweet] No trusted x-original-host header found, adding /ysweet path only');

    if (clientToken.baseUrl) {
      clientToken.baseUrl = addYSweetPathIfNeeded(clientToken.baseUrl);
      logger.debug('[YSweet] Added /ysweet to baseUrl', {
        result: clientToken.baseUrl,
      });
    }

    if (clientToken.url) {
      clientToken.url = addYSweetPathIfNeeded(clientToken.url);
      logger.debug('[YSweet] Added /ysweet to WebSocket url', {
        result: clientToken.url,
      });
    }
    return;
  }

  logger.debug('[YSweet] Processing client token URLs for production environment', {
    originalHost,
    originalBaseUrl: clientToken.baseUrl,
    originalUrl: clientToken.url,
  });

  if (clientToken.baseUrl) {
    try {
      const newBaseUrl = transformUrl(clientToken.baseUrl, 'https', originalHost);
      logger.debug('[YSweet] Transformed baseUrl', {
        original: clientToken.baseUrl,
        transformed: newBaseUrl,
      });

      clientToken.baseUrl = newBaseUrl;
    } catch (error) {
      logger.error('[YSweet] Error processing baseUrl:', error);
    }
  }

  if (clientToken.url) {
    try {
      const newUrl = transformUrl(clientToken.url, 'wss', originalHost);
      logger.debug('[YSweet] Transformed WebSocket url', {
        original: clientToken.url,
        transformed: newUrl,
      });

      clientToken.url = newUrl;
    } catch (error) {
      logger.error('[YSweet] Error processing WebSocket url:', error);
    }
  }
}

async function getClientToken(
  body: unknown,
  user: AuthenticatedUser | undefined,
  req: UrlRequest
): Promise<Record<string, unknown>> {
  try {
    const { docId, channelId, projectId, folderId, title, tokenType } = body as Record<string, unknown>;

    if (!docId || typeof docId !== 'string') {
      throw new ContractError(400, {
        error: 'Invalid request',
        message: 'docId is required and must be a string'
      });
    }

    // No legacy reusable token: a leaked one would open the doc's HTTP routes for its lifetime.
    if (!TOKEN_TYPES.includes(tokenType as string)) {
      throw new ContractError(400, {
        error: 'Invalid request',
        message: "tokenType must be 'ticket' or 'none'"
      });
    }

    const userId = user?.id;
    if (!userId) {
      throw new ContractError(403, {
        error: 'Unauthorized',
        message: 'User authentication required'
      });
    }

    let authResult;
    let canEdit = false;

    try {
      authResult = await canvasAuthService.checkCanvasAccess(docId, userId);
      canEdit = authResult.canEdit;
    } catch (error) {
      logger.error('[YSweet] Error checking canvas access:', error);
      throw error;
    }

    // Backward-compat: if the client sent a legacy viewAccessId/editAccessId
    // as `docId`, `checkCanvasAccess` transparently resolved it to the
    // canonical row. Use the canonical id for both canvas creation and the
    // y-sweet doc key so we don't fork a duplicate row or a duplicate
    // y-sweet document under the legacy string.
    const canonicalDocId = authResult.canvas?.id ?? docId;

    if (authResult.crossWorkspace) {
      throw new ContractError(403, {
        error: 'Forbidden',
        message: 'Access denied'
      });
    }

    if (!authResult.canvas) {
      try {
        await canvasAuthService.createCanvasForUser(canonicalDocId, userId, {
          channelId: typeof channelId === 'string' ? channelId : undefined,
          projectId: typeof projectId === 'string' ? projectId : undefined,
          folderId: typeof folderId === 'string' ? folderId : undefined,
          title: typeof title === 'string' ? title : undefined,
        });
        canEdit = true;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : '';
        if (errorMessage.includes('permission to create canvas')) {
          throw new ContractError(403, {
            error: 'Forbidden',
            message: errorMessage
          });
        }
        throw error;
      }
    } else if (!authResult.hasAccess) {
      logger.warn(`[YSweet] Access denied for user ${userId} to canvas ${canonicalDocId}`, {
        canEdit: authResult.canEdit,
        canView: authResult.canView,
        hasAccess: authResult.hasAccess,
      });
      throw new ContractError(403, {
        error: 'Forbidden',
        message: 'Access denied'
      });
    }

    logger.debug(`[YSweet] Generating token for canvas ${canonicalDocId}`, {
      userId,
      canEdit,
      hasAccess: authResult.hasAccess,
    });

    const authorization = canvasAuthService.getYSweetAuthorizationLevel(canEdit);

    logger.debug('[YSweet] Using ENV URL for y-sweet', {
      ysweetUrl: config.ysweet.url,
    });

    const sid = user?.sid;
    const transitOn = config.enc.clientEncryptionEnabled || config.enc.apiClientEncryptionEnabled;
    let socketKey: YSweetSocketKey | undefined;
    if (tokenType === 'ticket' && transitOn && sid) {
      try {
        // Legacy (token without wsa): remove once every access token carries it.
        socketKey = await getEncryptionProvider().mintYSweetSocketKey(
          { sessionId: sid, workspaceAccessId: user?.wsa },
          canonicalDocId,
        );
      } catch (error) {
        // A plain ticket still works when y-sweet is plain. An encrypted y-sweet answers 409, sent
        // on as 503 SOCKET_KEY_UNAVAILABLE. Mint 503: socket encryption not configured.
        const status = (error as { status?: number }).status;
        logger[status === 503 ? 'debug' : 'warn']('[YSweet] Socket key mint failed, issuing a plain ticket', {
          docId: canonicalDocId,
          status,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const clientToken: ClientToken & { wsEncrypted?: boolean; nonce?: string; keyVersion?: number } =
      await ysweetGetOrCreateDocAndToken(canonicalDocId, {
        authorization,
        userId,
        validForSeconds: TOKEN_VALID_SECONDS,
        ticket: tokenType === 'ticket',
        ...(socketKey ? { wsKey: socketKey.wrappedKey } : {}),
      });
    // Only the socket needs a token. Every other caller reads docId and authorization.
    if (tokenType === 'none') delete clientToken.token;
    // y-sweet without a socket grant key ignores wsKey: the client then opens a plain socket.
    if (socketKey && clientToken.wsEncrypted) {
      clientToken.nonce = socketKey.nonce;
      clientToken.keyVersion = socketKey.keyVersion;
    }
    delete clientToken.wsEncrypted;

    logger.debug('[YSweet] Received client token from y-sweet', {
      baseUrl: clientToken.baseUrl,
      url: clientToken.url,
      docId: clientToken.docId,
    });

    processClientTokenUrls(clientToken, req);

    logger.info('[YSweet] Returning processed client token', {
      docId: canonicalDocId,
      baseUrl: clientToken.baseUrl,
      url: clientToken.url,
    });

    return { ...clientToken };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error in getClientToken:', error);
    // y-sweet encrypts sockets and the mint failed: retrying gets the same answer.
    if (error instanceof YSweetHttpError && error.status === 409) {
      throw new ContractError(503, { error: 'Socket key unavailable', code: 'SOCKET_KEY_UNAVAILABLE' });
    }
    throw new ContractError(500, {
      error: 'Failed to get client token'
    });
  }
}

/**
 * Called by the y-sweet server (not the browser) to re-validate that a
 * userId still has access to a docId before serving/mutating content or
 * upgrading a WebSocket connection. No session cookie is available here.
 * 200 `{ allowed: true }`, 403 `{ allowed: false }`.
 */
export async function validateYSweetAccess(body: unknown): Promise<{ allowed: boolean }> {
  try {
    const { docId, userId, authorization } = body as Record<string, unknown>;

    if (
      !docId ||
      typeof docId !== 'string' ||
      !userId ||
      typeof userId !== 'string' ||
      (authorization !== 'full' && authorization !== 'read-only')
    ) {
      throw new ContractError(400, {
        error: 'Invalid request',
        message: "docId, userId are required strings and authorization must be 'full' or 'read-only'",
      });
    }

    const authResult = await canvasAuthService.checkCanvasAccess(docId, userId, await getValidateDbInstance());

    // The connection was issued at `authorization` level (full = edit,
    // read-only = view). If the user's edit access was revoked since, a
    // still-open full-access connection must be denied even though they
    // may still have view access — checking `hasAccess` alone would let
    // an editor downgraded to viewer keep writing.
    const stillAllowed =
      authorization === 'full' ? authResult.canEdit : authResult.hasAccess;

    if (!authResult.canvas || !stillAllowed) {
      logger.warn('[YSweet] validateAccess denied', {
        userId,
        docId,
        authorization,
        canEdit: authResult.canEdit,
        canView: authResult.canView,
        hasAccess: authResult.hasAccess,
      });
      // `{ allowed: false }` has no `error`: the 403 the reply cannot set, so the refusal carries it as it is.
      throw new ContractError(403, { allowed: false } as unknown as ContractError['body']);
    }

    return { allowed: true };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error in validateAccess:', error);
    throw new ContractError(500, { error: 'Failed to validate access' });
  }
}

/**
 * Called by the y-sweet server (not the browser) for the per-doc key it encrypts a doc with.
 * y-sweet never talks to the encryption service itself. The key, sealed to y-sweet's public key
 * (`grant`) with its `wrappedKey`, is the one fetched when the doc was opened
 * (`services/ysweetDocKeys`); a doc nobody opened gets 403. Keys must never be logged.
 */
export async function getYSweetStorageKey(body: unknown): Promise<YSweetDocKey> {
  try {
    const { docId } = body as Record<string, unknown>;

    if (!docId || typeof docId !== 'string') {
      throw new ContractError(400, {
        error: 'Invalid request',
        message: 'docId is required and must be a string',
      });
    }

    const docKey = await getPreparedYSweetDocKey(docId);
    if (!docKey) {
      logger.warn('[YSweet] getStorageKey for a doc that was not opened', { docId });
      throw new ContractError(403, { error: 'Forbidden', message: 'Doc was not opened' });
    }
    return docKey;
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error in getStorageKey:', error);
    throw new ContractError(500, { error: 'Failed to get storage key' });
  }
}

/** POST /api/ysweet/auth, session login: a canvas's y-sweet client token. */
export const ysweetAuth = controller(api.ysweet.auth, async ({ body, user, headers, protocol }) =>
  getClientToken(body, user, { headers, protocol }),
);

/** POST /api/ysweet/validate (legacy address of /internal/ysweet/validate), `ysweet-token` login. */
export const ysweetValidateLegacy = controller(api.ysweet.validate, async ({ body }) =>
  validateYSweetAccess(body),
);
