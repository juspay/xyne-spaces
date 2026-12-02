/**
 * Typed routes (integrations/routes/workspace-desk.ts before): no req/res, same answers.
 *
 * Workspace shared mailbox (DL flow) — read APIs.
 *
 * - GET /status: current shared mailbox info or null
 *
 * Connect/disconnect of the shared mailbox itself live with the per-provider
 * OAuth routes (`/api/integrations/google/connect/workspace`,
 * `/api/integrations/microsoft/connect/workspace`).
 *
 * DL-desk creation goes through the regular `POST /api/channels` endpoint
 * with `type: 'EMAIL'` + `deskType: 'DL'` + `dlEmail`. The user types the DL
 * email manually; same-domain + uniqueness enforcement happens server-side at
 * channel-creation time.
 */

import { api, WorkspaceRole } from '@xyne/shared';
import { WORKSPACE_LEVEL } from '@/integrations/core/sourceScope';
import { db } from '@/database/client';
import { decrypt } from '@/services/encryptionService';
import { ChannelEmailAliasService } from '@/services/channelEmailAliasService';
import { logger } from '@/utils/logger';
import { stopGmailWatchBeforeDeactivation } from '@/services/gmailWatchStopService';
import { ContractError, controller } from '@/framework/api';

const TAG = '[WorkspaceDesk]';
const channelEmailAliasService = new ChannelEmailAliasService();

interface MailboxStatus {
  configured: boolean;
  displayName: string | null;
  sourceType: string | null;
  isActive: boolean;
}

export const getWorkspaceDeskStatus = controller(api.integrations.workspaceDesk.status, async (input) => {
    try {
      const workspaceId = input.user!.workspaceId;
      const source = await db.externalSource.findFirst({
        where: { workspaceId, ...WORKSPACE_LEVEL, sourceType: { in: ['google', 'microsoft'] } },
        orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
        select: { displayName: true, sourceType: true, isActive: true },
      });
      const body: MailboxStatus = {
        configured: !!source,
        displayName: source?.displayName ?? null,
        sourceType: source?.sourceType ?? null,
        isActive: source?.isActive ?? false,
      };
      return body;
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error(`${TAG} /status failed`, err);
      throw new ContractError(500, { error: 'Failed to load shared mailbox status' });
    }
  });

export const channelEmailStatus = controller(api.integrations.workspaceDesk.channelEmailStatus, async (input) => {
    try {
      const workspaceId = input.user!.workspaceId;
      const body = await channelEmailAliasService.getWorkspaceChannelEmailMailboxStatus(workspaceId);
      return body;
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error(`${TAG} /channel-email-status failed`, err);
      throw new ContractError(500, { error: 'Failed to load channel email mailbox status' });
    }
  });

/**
 * POST /api/integrations/workspace-desk/disconnect
 * Body: none
 * Soft-disconnects the workspace shared mailbox: clears credentials and
 * flips `isActive = false`.
 */
export const disconnectWorkspaceDesk = controller(api.integrations.workspaceDesk.disconnect, async (input) => {
    const workspaceId = input.user!.workspaceId;
    const role = input.user!.role as WorkspaceRole;

    if (role !== WorkspaceRole.OWNER && role !== WorkspaceRole.ADMIN) {
      throw new ContractError(403, { error: 'Only workspace owners and admins can disconnect the shared mailbox' });
    }

    try {
      const source = await db.externalSource.findFirst({
        where: { workspaceId, ...WORKSPACE_LEVEL, sourceType: { in: ['google', 'microsoft'] } },
        orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
        select: { id: true, sourceType: true, displayName: true, credentials: true },
      });
      if (!source) {
        throw new ContractError(404, { error: 'No shared mailbox configured for this workspace' });
      }

      // Must run BEFORE the OAuth revoke below, since stop() needs a valid token.
      await stopGmailWatchBeforeDeactivation(source, TAG);

      // Best-effort token revocation at the provider.
      try {
        if (source.sourceType === 'google') {
          const creds = JSON.parse(decrypt(source.credentials)) as {
            refreshToken?: string;
            accessToken?: string;
          };
          const tokenToRevoke = creds.refreshToken || creds.accessToken;
          if (tokenToRevoke) {
            const revokeRes = await fetch(
              `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(tokenToRevoke)}`,
              { method: 'POST' },
            );
            if (!revokeRes.ok) {
              logger.warn(`${TAG} Google revoke returned ${revokeRes.status}`, { sourceId: source.id });
            }
          }
        }
        // Microsoft delegated tokens: no provider revoke endpoint.
      } catch (err) {
        if (err instanceof ContractError) throw err;
        logger.warn(`${TAG} Best-effort token revoke failed`, err);
      }

      await db.externalSource.update({
        where: { id: source.id },
        data: { isActive: false, credentials: '' },
      });

      logger.info(`${TAG} Disconnected workspace shared mailbox`, {
        workspaceId,
        sourceId: source.id,
        sourceType: source.sourceType,
      });
      return { success: true };
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error(`${TAG} /disconnect failed`, err);
      throw new ContractError(500, { error: 'Failed to disconnect shared mailbox' });
    }
  });

