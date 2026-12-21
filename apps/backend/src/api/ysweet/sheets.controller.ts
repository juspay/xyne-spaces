import { api } from '@xyne/spec';
import { validate as isUuid } from 'uuid';
import { DocType } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { unwrapForWrite } from '@/zero/unreadableTransaction';
import { canvasAuthService } from '@/services/canvasAuthService';
import { getEncryptionProvider } from '@/services/encryption';
import { DatabaseClient } from '@/database/client';
import { logger } from '@/utils/logger';
import { ysweetGetClientToken } from '@/utils/ysweetUtils';
import { canvasKeyOrgId } from '@/utils/canvasContentWriter';
import { deleteCreatedCanvas } from '@/bypassAcl/ysweetServices';
import { createYSweetDocKey } from '@/services/ysweetDocKeys';
import { docTypeMismatch, keyError, processClientTokenUrls, sessionToken } from './ysweet.controller';

/**
 * POST /api/sheets/open, session login: get-or-create a sheet, its content key and a Y-Sweet ticket
 * for its doc (the sheet id, as for a canvas). A sheet always has a key: no flag, no plaintext fallback.
 */
export const sheetsOpen = controller(api.sheets.open, async ({ body, user, headers, cookies, protocol }) => {
  const caller = { user, headers, cookies, protocol };
  try {
    const { sheetId, create, channelId, projectId, folderId } = body;
    if (!isUuid(sheetId)) throw new ContractError(400, { error: 'Bad request', message: 'sheetId must be a uuid' });
    const userId = user!.id;

    const auth = await canvasAuthService.checkCanvasAccess(sheetId, userId);
    if (auth.crossWorkspace) throw new ContractError(403, { error: 'Forbidden', message: 'Access denied' });

    let canEdit = auth.canEdit;
    let created = false;
    if (!auth.canvas) {
      if (create !== true) throw new ContractError(404, { error: 'Not found', message: 'Sheet not found' });
      const title = body.title === undefined ? undefined : (unwrapForWrite('canvases', { title: body.title }) as { title: string }).title;
      try {
        await canvasAuthService.createCanvasForUser(sheetId, userId, { channelId, projectId, folderId, title, docType: DocType.Sheet });
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (message.includes('permission to create canvas')) throw new ContractError(403, { error: 'Forbidden', message });
        throw error;
      }
      canEdit = true;
      created = true;
    } else if (!auth.hasAccess) {
      throw new ContractError(403, { error: 'Forbidden', message: 'Access denied' });
    } else if (auth.canvas.docType !== DocType.Sheet) {
      throw docTypeMismatch();
    }

    // A share id passes the access check, so use the row's own id from here.
    const id = auth.canvas?.id ?? sheetId;

    let sheetContentKey: string | null;
    try {
      const row = await DatabaseClient.getInstance().canvas.findUnique({ where: { id }, select: { workspaceId: true } });
      if (!row) throw new Error(`Sheet ${id} has no row`);
      // Enc gets or creates, so an older sheet without a key gets one here.
      ({ wrappedKey: sheetContentKey } = await getEncryptionProvider().openCanvasContentKey({
        workspaceId: row.workspaceId,
        canvasId: id,
        create: true,
        orgId: await canvasKeyOrgId(row.workspaceId),
        authToken: sessionToken(caller),
      }));
      if (!sheetContentKey) throw new Error(`No content key for sheet ${id}`);
      // Recorded now, so the first ticket skips the lookup meant for unrecorded canvas docs.
      if (created) await createYSweetDocKey(id, row.workspaceId);
    } catch (error) {
      if (created) await deleteCreatedCanvas(id);
      throw error;
    }

    const { token, ...clientToken } = await ysweetGetClientToken(id, {
      authorization: canvasAuthService.getYSweetAuthorizationLevel(canEdit),
      userId,
      ...(user?.sid ? { sid: user.sid } : {}),
    });
    processClientTokenUrls(clientToken, caller);
    logger.info('[YSweet] Sheet opened', { sheetId: id, created });

    return { url: clientToken.url, docId: clientToken.docId, authorization: clientToken.authorization, ticket: token, sheetContentKey };
  } catch (error) {
    throw keyError(error, 'sheets/open');
  }
});
