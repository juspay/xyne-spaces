import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';
import { canvasAuthService } from '@/services/canvasAuthService';
import { config } from '@/config/env';
import { getEncryptionProvider, type YSweetDocKey } from '@/services/encryption';
import { getPreparedYSweetDocKey } from '@/services/ysweetDocKeys';
import { logger } from '@/utils/logger';
import { getTrustedOriginalHost, type UrlRequest } from '@/utils/publicUrls';
import * as Y from 'yjs';
import { ysweetCloseSessions, ysweetGetAsUpdate, ysweetGetClientToken } from '@/utils/ysweetUtils';
import { isMigrating, provisionCanvasDek } from '@/utils/canvasContentWriter';
import type { CanvasMigratingMarker } from '@xyne/shared/crypto/canvasBlob';
import { markCanvasContentKeyed, readCanvasRowForWrite, writeCanvasRowContent } from '@/bypassAcl/ysweetServices';
import { canvasContentRev, isCanvasContentKeyed } from '@xyne/shared/zero/mutators';
import { LAST_WORKSPACE_COOKIE, workspaceTokenCookieName } from '@/services/accessTokenService';
import { DatabaseClient, readReplicaDb } from '@/database/client';
import { superpositionClient } from '@/services/superpositionClient';

/**
 * Y-Sweet (controllers/ysweetController.ts and routes/ysweet.ts before): opening a canvas for the
 * browser (POST /api/canvas/open, /api/canvas/key, the legacy POST /api/ysweet/auth), and the y-sweet server's own calls (`ysweet-token`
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

type CanvasCaller = UrlRequest & { user: AuthenticatedUser | undefined; cookies: Readonly<Record<string, string | undefined>> };

/** The session's access token, as the session login read it: Enc transit-encrypts the canvas key to it. */
function sessionToken({ headers, cookies }: CanvasCaller): string {
  const header = headers['x-workspace-id'];
  const workspaceId = (typeof header === 'string' ? header : undefined) || cookies[LAST_WORKSPACE_COOKIE];
  return (workspaceId ? cookies[workspaceTokenCookieName(workspaceId)] : undefined) ?? '';
}

/**
 * `POST /api/canvas/open` (`open`): one call per socket attempt. Get-or-create (`createCanvas`),
 * lazy migration (`migrate`), one Enc `open-key`, one Y-Sweet ticket. `canvasContentKey: null` = legacy.
 * Deprecated `/api/ysweet/auth` (`legacy`) for old bundles (removed in release 3): ticket as `token`, no key.
 */
async function openCanvas(body: unknown, caller: CanvasCaller, mode: 'open' | 'legacy') {
  try {
    const { docId, channelId, projectId, folderId, title, createCanvas, migrate, tokenType } = (body ?? {}) as Record<string, unknown>;

    if (!docId || typeof docId !== 'string') {
      throw new ContractError(400, {
        error: 'Invalid request',
        message: 'docId is required and must be a string'
      });
    }

    const userId = caller.user?.id;
    if (!userId) {
      throw new ContractError(403, {
        error: 'Unauthorized',
        message: 'User authentication required'
      });
    }

    const authResult = await canvasAuthService.checkCanvasAccess(docId, userId);
    let canEdit = authResult.canEdit;

    // A legacy viewAccessId/editAccessId resolves to the canonical row: one row, one y-sweet doc.
    const canonicalDocId = authResult.canvas?.id ?? docId;

    if (authResult.crossWorkspace) {
      throw new ContractError(403, {
        error: 'Forbidden',
        message: 'Access denied'
      });
    }

    let created = false;
    if (!authResult.canvas) {
      // The old route always got-or-created.
      if (mode === 'open' && createCanvas !== true) {
        throw new ContractError(404, { error: 'Not found', message: 'Canvas not found' });
      }
      try {
        await canvasAuthService.createCanvasForUser(canonicalDocId, userId, {
          channelId: typeof channelId === 'string' ? channelId : undefined,
          projectId: typeof projectId === 'string' ? projectId : undefined,
          folderId: typeof folderId === 'string' ? folderId : undefined,
          title: typeof title === 'string' ? title : undefined,
        });
        canEdit = true;
        created = true;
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

    const migrating = mode === 'open' && migrate === true;
    if (migrating && !canEdit) {
      throw new ContractError(403, { error: 'Forbidden', message: 'Edit access required to migrate' });
    }
    // the key comes only after the marker is in the DB, so a crash can resume.
    const marker = migrating ? await readCanvasRowForWrite(canonicalDocId) : null;
    if (migrating && !isMigrating(marker?.content)) {
      throw new ContractError(409, { error: 'Write the migration marker first', code: 'CANVAS_NOT_MIGRATING' });
    }

    if (mode === 'legacy') {
      const row = await readCanvasRowForWrite(canonicalDocId);
      if (row && (isCanvasContentKeyed(row) || isMigrating(row.content))) {
        // an old bundle would type plaintext into the cipher doc. It stops on this code with a toast.
        throw new ContractError(409, { error: 'Reload the app to open this canvas', code: 'SOCKET_KEY_UNAVAILABLE', reason: 'CANVAS_ENCRYPTED' });
      }
    }

    const authorization = canvasAuthService.getYSweetAuthorizationLevel(canEdit);
    const canvasContentKey = mode === 'open' ? await openKey(caller, canonicalDocId, created || migrating) : null;
    // plain sockets of the doc close; every reconnect gets a ticket with the key.
    if (migrating && canvasContentKey && marker && isMigrating(marker.content)) {
      await ysweetCloseSessions([], [canonicalDocId]);
      await pinLegacySv(canonicalDocId, marker.content);
    }

    const { token, ...clientToken } = await ysweetGetClientToken(canonicalDocId, {
      authorization,
      userId,
      ...(caller.user?.sid ? { sid: caller.user.sid } : {}),
    });
    processClientTokenUrls(clientToken, caller);

    logger.info('[YSweet] Canvas opened', {
      docId: canonicalDocId,
      mode,
      keyed: Boolean(canvasContentKey),
      baseUrl: clientToken.baseUrl,
      url: clientToken.url,
    });

    return { clientToken, token: mode === 'legacy' && tokenType === 'none' ? undefined : token, canvasContentKey };
  } catch (error) {
    throw keyError(error, 'open');
  }
}

/** `POST /api/canvas/key`: the key only, for view access; no Y-Sweet call. */
async function readCanvasKey(body: unknown, caller: CanvasCaller): Promise<{ canvasContentKey: string | null }> {
  try {
    const { docId } = (body ?? {}) as Record<string, unknown>;
    const userId = caller.user?.id;
    if (!docId || typeof docId !== 'string') {
      throw new ContractError(400, { error: 'Invalid request', message: 'docId is required and must be a string' });
    }
    if (!userId) {
      throw new ContractError(403, { error: 'Unauthorized', message: 'User authentication required' });
    }
    const auth = await canvasAuthService.checkCanvasAccess(docId, userId);
    if (!auth.canvas || !auth.hasAccess) {
      throw new ContractError(403, { error: 'Forbidden', message: 'Access denied' });
    }
    return { canvasContentKey: await openKey(caller, auth.canvas.id, false) };
  } catch (error) {
    throw keyError(error, 'canvasKey');
  }
}

/** `create` only when the flag is on: a new canvas, or a lazy migration. */
async function openKey(caller: CanvasCaller, canvasId: string, wantCreate: boolean): Promise<string | null> {
  const row = await readCanvasRowForWrite(canvasId);
  if (!row) throw new Error(`Canvas ${canvasId} has no row`);
  const keyed = isCanvasContentKeyed(row);
  const create = wantCreate && config.ysweet.contentEncryption;
  // with the flag off, a canvas without a key never waits on Enc.
  if (!keyed && !create && !config.ysweet.contentEncryption) return null;
  if (create) await provisionCanvasDek(row.workspaceId);
  let wrappedKey: string | null;
  try {
    ({ wrappedKey } = await getEncryptionProvider().openCanvasContentKey({
      workspaceId: row.workspaceId,
      canvasId,
      create,
      authToken: sessionToken(caller),
    }));
  } catch (error) {
    // a legacy canvas still opens plain; a keyed canvas or a new key fails closed.
    if (keyed || create) throw error;
    logger.warn('[YSweet] open-key failed for a canvas without a key, opening it plain', { canvasId, error });
    return null;
  }
  // every plaintext guard reads this flag, set before the browser can write with the key.
  if (wrappedKey && !keyed) await markCanvasContentKeyed(canvasId);
  return wrappedKey;
}

/**
 * `legacySv` from Y-Sweet once every plain socket is closed, not the migrating tab's own
 * doc: a collaborator's last plaintext edit is then below it, passed through as plaintext.
 */
async function pinLegacySv(canvasId: string, marker: CanvasMigratingMarker): Promise<void> {
  const doc = new Y.Doc();
  const state = await ysweetGetAsUpdate(canvasId);
  if (state.length > 0) Y.applyUpdate(doc, state);
  const legacySv = Buffer.from(Y.encodeStateVector(doc)).toString('base64');
  const rev = canvasContentRev(marker);
  await writeCanvasRowContent(canvasId, { ...marker, legacySv, rev: rev + 1 }, rev);
}

function keyError(error: unknown, op: string): ContractError {
  if (error instanceof ContractError) return error;
  logger.error(`[YSweet] ${op} failed:`, error);
  // Enc 503 TRANSIT_KEY_REQUIRED: this session registered no transit key.
  if ((error as { body?: { code?: unknown } }).body?.code === 'TRANSIT_KEY_REQUIRED') {
    return new ContractError(503, { error: 'Canvas key unavailable', code: 'CANVAS_KEY_UNAVAILABLE' });
  }
  return new ContractError(500, { error: 'Failed to open canvas' });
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

/** POST /api/ysweet/auth, session login: a canvas's y-sweet client token, for old bundles. */
export const ysweetAuth = controller(api.ysweet.auth, async ({ body, user, headers, cookies, protocol }) => {
  const { clientToken, token } = await openCanvas(body, { user, headers, cookies, protocol }, 'legacy');
  return token === undefined ? { ...clientToken } : { ...clientToken, token };
});

/** POST /api/canvas/open, session login: the canvas's Y-Sweet ticket and its CanvasContentKey. */
export const canvasOpen = controller(api.canvas.open, async ({ body, user, headers, cookies, protocol }) => {
  const { clientToken, token, canvasContentKey } = await openCanvas(body, { user, headers, cookies, protocol }, 'open');
  return {
    url: clientToken.url,
    docId: clientToken.docId,
    authorization: clientToken.authorization,
    ticket: token,
    canvasContentKey,
    migrationEnabled: config.ysweet.contentEncryption,
  };
});

/** POST /api/canvas/key, session login: the canvas's CanvasContentKey only. */
export const canvasKey = controller(api.canvas.key, async ({ body, user, headers, cookies, protocol }) =>
  readCanvasKey(body, { user, headers, cookies, protocol }),
);

/** POST /api/ysweet/validate (legacy address of /internal/ysweet/validate), `ysweet-token` login. */
export const ysweetValidateLegacy = controller(api.ysweet.validate, async ({ body }) =>
  validateYSweetAccess(body),
);
