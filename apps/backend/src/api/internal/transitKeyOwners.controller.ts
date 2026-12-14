import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { encS2sKey } from '@/api/internal/encS2sKey';
import { authSessionService } from '@/services/authSessionService';
import { logger } from '@/utils/logger';

/**
 * POST /internal/transit-key-owners/dead: which of the named workspace logins and auth sessions
 * are gone or expired. The encryption service deletes registered transit keys only for these,
 * so whoever reaches its delete route cannot drop the key of a login that is still live.
 */
export const internalDeadTransitKeyOwners = controller(
  api.internal.deadTransitKeyOwners,
  { checks: { encS2sKey } },
  async ({ body }, reply) => {
    reply.header('Cache-Control', 'no-store');
    const requested = { workspaceAccessIds: body.workspaceAccessIds ?? [], sessionIds: body.sessionIds ?? [] };
    const dead = await authSessionService.deadTransitKeyOwners(requested);
    const live = requested.workspaceAccessIds.length + requested.sessionIds.length - dead.workspaceAccessIds.length - dead.sessionIds.length;
    if (live > 0) {
      // A legitimate delete only names revoked logins, so live ones here are worth a look.
      logger.warn('[TRANSIT-KEYS] Delete check named live logins; their keys stay', { live });
    }
    return dead;
  },
);
