import { api } from '@xyne/spec';
import { SERVICE_ASSERTION_HEADER, verifyServiceAssertion } from '@/auth/core/s2s/serviceAssertion';
import { ContractError, controller, type CheckInput } from '@/framework/api';
import { authSessionService } from '@/auth/core/sessions/authSessionService';
import { logger } from '@/utils/logger';

// ─── The encryption service's routes back into the backend: only its signed service assertion ──
// ─── (auth/core/s2s/serviceAssertion.ts, ENCRYPTION_SERVICE_PUBLIC_KEYS) is accepted, for this exact body. ────

/** The encryption service's service assertion for this route and body (`bh`), else 401 (503 when Redis is down). */
async function encryptionService(input: CheckInput<unknown>): Promise<void> {
  const result = await verifyServiceAssertion(input.headers[SERVICE_ASSERTION_HEADER], input.route.method, input.route.path, ['xyne-encryption'], {
    body: input.rawBody ?? Buffer.alloc(0),
  });
  if (!result.ok) {
    throw new ContractError(result.status, { error: result.status === 503 ? 'Service unavailable' : 'Unauthorized' });
  }
}

/** The JSON body's bytes are kept for the `bh` check; the bodies are a few ids. */
const signedBody = { keepRawBody: { jsonLimit: '1mb', urlencodedLimit: '1kb' } };

/**
 * POST /internal/transit-key-owners/dead: which of the named workspace logins are gone or expired. The
 * encryption service uses a registered transit key only while its login is live, and deletes keys only for
 * these, so whoever reaches its delete route cannot drop the key of a login that is still live. With
 * `workspaceId`, logins whose row is of another workspace are not answered.
 */
export const internalDeadTransitKeyOwners = controller(
  api.internal.deadTransitKeyOwners,
  { ...signedBody, checks: { encryptionService } },
  async ({ body }, reply) => {
    reply.header('Cache-Control', 'no-store');
    return authSessionService.deadTransitKeyOwners({ workspaceAccessIds: body.workspaceAccessIds }, body.workspaceId);
  },
);

/**
 * POST /internal/transit-key-owners/in-workspace: whether the named workspace login is live and
 * of the named workspace.
 */
export const internalTransitKeyOwnerInWorkspace = controller(
  api.internal.transitKeyOwnerInWorkspace,
  { ...signedBody, checks: { encryptionService } },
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
