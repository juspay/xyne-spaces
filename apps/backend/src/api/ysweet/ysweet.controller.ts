import { api } from '@xyne/spec';
import type { z } from 'zod';
import { ContractError, controller } from '@/framework/api';
import { unwrapForWrite } from '@/zero/unreadableTransaction';
import type { AuthenticatedUser } from '@/types/express';
import { canvasAuthService } from '@/services/canvasAuthService';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption';
import { logger } from '@/utils/logger';
import { getTrustedOriginalHost, type UrlRequest } from '@/utils/publicUrls';
import { ysweetGetClientToken } from '@/utils/ysweetUtils';
import { canvasKeyOrgId, keyEmptyCanvas, keyNewCanvas } from '@/utils/canvasContentWriter';
import { deleteCreatedCanvas } from '@/bypassAcl/ysweetServices';
import { DatabaseClient } from '@/database/client';
import { validateYSweetAccess, validateYSweetAccessForNamedUser } from '@/bypassAcl/apiRouteServices';


/**
 * Y-Sweet (controllers/ysweetController.ts and routes/ysweet.ts before): opening a canvas for the
 * browser (POST /api/canvas/open, /api/canvas/key), and the y-sweet server's own calls (`ysweet-token`
 * login): access re-validation (POST /internal/ysweet/validate, legacy POST /api/ysweet/validate).
 */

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

/** Whether a canvas is keyed. Plain queries under the caller's Canvas ACL: both callers run after checkCanvasAccess. */
async function readCanvasKeyState(canvasId: string): Promise<{ workspaceId: string; keyed: boolean } | null> {
  const db = DatabaseClient.getInstance();
  const [row, encrypted] = await Promise.all([
    db.canvas.findUnique({ where: { id: canvasId }, select: { workspaceId: true } }),
    db.canvas.count({ where: { id: canvasId, content: { path: ['_enc'], equals: 'v1' } } }),
  ]);
  if (!row) return null;
  return { workspaceId: row.workspaceId, keyed: encrypted > 0 };
}

/**
 * `POST /api/canvas/open` (`open`): one call per socket attempt. Get-or-create (`createCanvas`),
 * one Enc `open-key`, one Y-Sweet ticket. `canvasContentKey: null` = canvas encryption off.
 */
type OpenBody = Omit<z.infer<typeof api.canvas.open.body>, 'title'> & { title: string | undefined };

async function openCanvas(body: OpenBody, caller: CanvasCaller) {
  try {
    const { docId, channelId, projectId, folderId, title, createCanvas } = body;
    const userId = caller.user!.id;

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
      if (createCanvas !== true) {
        throw new ContractError(404, { error: 'Not found', message: 'Canvas not found' });
      }
      try {
        await canvasAuthService.createCanvasForUser(canonicalDocId, userId, {
          channelId,
          projectId,
          folderId,
          title,
        });
        canEdit = true;
        created = true;
        await keyNewCanvas(canonicalDocId);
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

    const authorization = canvasAuthService.getYSweetAuthorizationLevel(canEdit);
    let canvasContentKey: string | null;
    try {
      canvasContentKey = await openKey(canonicalDocId, created, canEdit);
    } catch (error) {
      // a new canvas without its key would open as plaintext.
      if (created) await deleteCreatedCanvas(canonicalDocId);
      throw error;
    }
    const { token, ...clientToken } = await ysweetGetClientToken(canonicalDocId, {
      authorization,
      userId,
      ...(caller.user?.sid ? { sid: caller.user.sid } : {}),
    });
    processClientTokenUrls(clientToken, caller);

    logger.info('[YSweet] Canvas opened', {
      docId: canonicalDocId,
      keyed: Boolean(canvasContentKey),
      baseUrl: clientToken.baseUrl,
      url: clientToken.url,
    });

    return { clientToken, token, canvasContentKey };
  } catch (error) {
    throw keyError(error, 'open');
  }
}

/** `POST /api/canvas/key`: the key only, for view access; no Y-Sweet call. */
async function readCanvasContentKey(docId: string, caller: CanvasCaller): Promise<{ canvasContentKey: string | null }> {
  try {
    const auth = await canvasAuthService.checkCanvasAccess(docId, caller.user!.id);
    if (!auth.canvas || !auth.hasAccess) {
      throw new ContractError(403, { error: 'Forbidden', message: 'Access denied' });
    }
    return { canvasContentKey: await openKey(auth.canvas.id, false, auth.canEdit) };
  } catch (error) {
    throw keyError(error, 'canvasContentKey');
  }
}

/**
 * Null with canvas encryption off; on, every canvas is keyed and a plain one fails closed. The key comes back
 * encrypted to the login of the request's access token, which the call carries as x-scope-token.
 */
async function openKey(canvasId: string, create: boolean, canEdit: boolean): Promise<string | null> {
  if (!config.ysweet.contentEncryption) return null;
  const row = await readCanvasKeyState(canvasId);
  if (!row) throw new Error(`Canvas ${canvasId} has no row`);
  // a new canvas whose key write failed (keyNewCanvas goes on) is keyed by an editor while empty; else it fails closed
  if (!row.keyed && !create && !(canEdit && (await keyEmptyCanvas(canvasId, row.workspaceId)))) {
    throw new ContractError(409, { error: 'The canvas is not encrypted', code: 'CANVAS_NOT_ENCRYPTED' });
  }
  const { wrappedKey } = await getEncryptionProvider().openCanvasContentKey({
    workspaceId: row.workspaceId,
    canvasId,
    create,
    ...(create ? { orgId: await canvasKeyOrgId(row.workspaceId) } : {}),
  });
  return wrappedKey;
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

export { validateYSweetAccess };

/** POST /api/canvas/open, session login: the canvas's Y-Sweet ticket and its CanvasContentKey. */
export const canvasOpen = controller(
  api.canvas.open,
  async ({ body, user, headers, cookies, protocol }) => {
    const { title, ...rest } = body;
    const stored = title === undefined ? undefined : (unwrapForWrite('canvases', { title }) as { title: string }).title;
    const { clientToken, token, canvasContentKey } = await openCanvas({ ...rest, title: stored }, { user, headers, cookies, protocol });
    return {
      url: clientToken.url,
      docId: clientToken.docId,
      authorization: clientToken.authorization,
      ticket: token,
      canvasContentKey,
    };
  },
);

/** POST /api/canvas/key, session login: the canvas's CanvasContentKey only. */
export const canvasContentKey = controller(api.canvas.key, async ({ body, user, headers, cookies, protocol }) =>
  readCanvasContentKey(body.docId, { user, headers, cookies, protocol }),
);

/** POST /api/ysweet/validate (legacy address of /internal/ysweet/validate), `ysweet-token` login. */
export const ysweetValidateLegacy = controller(api.ysweet.validate, async ({ body }) => {
  // Y-Sweet asks for the user it names (its signed service assertion is the auth); run in that user's workspace.
  return validateYSweetAccessForNamedUser(body);
});
