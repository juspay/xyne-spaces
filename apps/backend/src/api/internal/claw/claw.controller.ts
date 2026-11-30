import { api } from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';

// ─── Internal routes for the Claw services only (/internal/claw/..., XYNE_CLAW_S2S_KEY) ──

const userIdRequired = () => new ContractError(400, { error: 'userId is required' });

/**
 * POST /internal/claw/user-profile { userId }: the Spaces profile xyne-claw-auth creates its own
 * user row from, the first time that user reaches it. claw-auth has no access to the Spaces DB,
 * so it asks here.
 */
export const clawUserProfile = controller(api.internal.claw.userProfile, { invalidRequest: userIdRequired }, async ({ body }) => {
  const userId = body.userId?.trim();
  if (!userId) throw userIdRequired();
  try {
    const user = await DatabaseClient.getInstance().user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        orgMemberId: true,
        workspaceId: true,
        workspace: { select: { orgId: true } },
      },
    });
    if (!user) throw new ContractError(404, { error: 'User not found' });
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      spacesOrgMemberId: user.orgMemberId || null,
      workspaceId: user.workspaceId || null,
      spacesOrgId: user.workspace?.orgId ?? null,
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[claw-internal] user-profile failed', err);
    throw new ContractError(500, { error: 'Internal error' });
  }
});
