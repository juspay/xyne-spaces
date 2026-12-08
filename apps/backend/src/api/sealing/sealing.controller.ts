import { api } from '@xyne/spec';
import { config } from '@/config/env';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { hasTransitCaller } from '@/middleware/decryptionMiddleware';
import { LAST_WORKSPACE_COOKIE, workspaceTokenCookieName } from '@/services/accessTokenService';
import { getEncryptionProvider } from '@/services/encryption';
import { logger } from '@/utils/logger';

/**
 * Sealing on the typed framework: the workspaces' sealing keys (provisioned by an org admin) and the
 * client's manifest of which fields it seals. The routes are `/encryption/...` and
 * `/encryption-manifest` (@xyne/spec contract/api/encryption, contract/api/encryption-manifest).
 */
/** Encryption administration on the typed framework: same answers as the Express handler it replaces. */

const prisma = DatabaseClient.getInstance();

/** POST /encryption/workspaces/backfill-provision: org owner/admin provisions every workspace of the org. */
export const backfillProvisionWorkspaces = controller(api.encryption.workspaces.backfillProvision, async (input) => {
  const user = input.user;
  if (!user) {
    throw new ContractError(401, { error: 'Unauthorized' });
  }

  const canProvisionOrganization = user.orgRole === 'OWNER' || user.orgRole === 'ADMIN';
  if (!canProvisionOrganization) {
    throw new ContractError(403, { error: 'Forbidden', message: `Organization administrator access required` });
  }

  try {
    const currentWorkspaces = await prisma.workspace.findMany({
      where: {
        id: user.workspaceId,
        users: { some: { id: user.id } },
      },
      select: {
        id: true,
        orgId: true,
      },
    });
    if (currentWorkspaces.length === 0) {
      throw new ContractError(403, { error: 'Forbidden', message: 'Workspace access not found' });
    }

    const currentWorkspace = currentWorkspaces[0];
    const workspaces = await prisma.workspace.findMany({
      where: { orgId: currentWorkspace.orgId },
      select: { id: true, orgId: true },
    });

    const results = await getEncryptionProvider().backfillEntities(workspaces.flatMap((workspace) => (
      ['WORKSPACE', 'WORKSPACE_STORAGE', 'WORKSPACE_CALLS'].map((entityType) => ({
        entityId: workspace.id,
        orgId: workspace.orgId,
        entityType,
      }))
    )));

    return {
      ok: results.every((result) => result.ok),
      results,
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('Failed to provision workspace encryption', {
      userId: user.id,
      workspaceId: user.workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    throw new ContractError(502, {
      error: 'Encryption service unavailable',
      message: 'Failed to provision workspace encryption',
    });
  }
});

/**
 * GET /encryption-manifest: the client encryption manifest for the tag (the version the
 * encryption service deployment serves), encrypted for the caller's transit public key:
 * `clientManifest` is an ENC:…|tk-… string the client decrypts with its keyring (plain JSON when
 * transit is not configured).
 *
 * The transit caller is the session's access token (transitCaller on a session login): the
 * workspace's token cookie the login read (workspace from `x-workspace-id`, else the last
 * workspace cookie).
 */
export const encryptionManifest = controller(api.encryptionManifest.get, async (input, reply) => {
  const subject = input.user?.sid;
  if (!input.user || !subject) throw new ContractError(401, { error: 'Unauthorized' });

  if (!config.enc.apiClientEncryptionEnabled) return { clientManifest: null };

  // Only one manifest family exists today.
  const tag = 'default';
  const workspaceHeader = input.headers['x-workspace-id'];
  const workspaceId = (typeof workspaceHeader === 'string' ? workspaceHeader : undefined) || input.cookies[LAST_WORKSPACE_COOKIE];
  const authToken = workspaceId ? input.cookies[workspaceTokenCookieName(workspaceId)] : undefined;
  const caller = authToken ? { authToken } : {};
  if (!hasTransitCaller(caller)) {
    throw new ContractError(400, { error: 'Client manifest requires the client transit key', code: 'TRANSIT_KEY_REQUIRED' });
  }

  try {
    const result = await getEncryptionProvider().getTransitClientManifest({ tag, ...caller });
    if (!result) throw new ContractError(404, { error: 'Not found', message: 'No client encryption manifest for this tag' });
    reply.header('Cache-Control', 'no-store');
    return { clientManifest: result.clientManifest };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('Failed to fetch client encryption manifest', {
      userId: input.user.id,
      tag,
      error: err instanceof Error ? err.message : String(err),
    });
    throw new ContractError(502, { error: 'Encryption service unavailable' });
  }
});
