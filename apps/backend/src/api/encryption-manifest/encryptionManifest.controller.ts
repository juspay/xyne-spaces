import { api } from '@xyne/shared';
import { config } from '@/config/env';
import { ContractError, controller } from '@/framework/api';
import { getEncryptionProvider } from '@/services/encryption';
import { hasTransitCaller } from '@/middleware/decryptionMiddleware';
import { LAST_WORKSPACE_COOKIE, workspaceTokenCookieName } from '@/services/accessTokenService';
import { logger } from '@/utils/logger';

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
