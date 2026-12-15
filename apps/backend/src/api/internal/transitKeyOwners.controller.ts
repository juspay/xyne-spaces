import { timingSafeEqual } from 'node:crypto';
import { api } from '@xyne/spec';
import { config } from '@/config/env';
import { ContractError, controller, type CheckInput } from '@/framework/api';
import { authSessionService } from '@/services/authSessionService';
import { logger } from '@/utils/logger';

// ─── The encryption service's routes back into the backend. Only it holds ENC_S2S_KEY for ──────
// ─── them: INTERNAL_S2S_KEY and the Claw keys are not accepted here. ────────────────────────────

/** `x-s2s-key` must be ENC_S2S_KEY (compared in constant time), else 401. Unset key: nobody gets in. */
async function encS2sKey(input: CheckInput<unknown>): Promise<void> {
  const expected = config.internal.encryptionS2sKey;
  const supplied = input.headers['x-s2s-key'];
  const given = Buffer.from(typeof supplied === 'string' ? supplied : '');
  const wanted = Buffer.from(expected ?? '');
  // timingSafeEqual throws on buffers of different lengths, so compare lengths first.
  if (wanted.length === 0 || given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    throw new ContractError(401, { error: 'Invalid or missing S2S key' });
  }
}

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

/**
 * POST /internal/transit-key-owners/in-workspace: whether the named workspace login is live and
 * of the named workspace.
 */
export const internalTransitKeyOwnerInWorkspace = controller(
  api.internal.transitKeyOwnerInWorkspace,
  { checks: { encS2sKey } },
  async ({ body }, reply) => {
    reply.header('Cache-Control', 'no-store');
    const active = await authSessionService.isLiveWorkspaceLogin(body.workspaceAccessId, body.workspaceId);
    if (!active) {
      logger.warn('[TRANSIT-KEYS] Asked about a login that is not live in the named workspace', {
        workspaceAccessId: body.workspaceAccessId,
        workspaceId: body.workspaceId,
      });
    }
    return { active };
  },
);
