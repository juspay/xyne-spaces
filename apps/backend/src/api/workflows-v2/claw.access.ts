import { UserType } from '@xyne/shared';
import { db } from '@/database/client';
import { type AccessCheck, ContractError } from '@/framework/api';

/**
 * Who may call the Claw workflow routes (`/workflows-v2/claw/...`): Claw as the run's user (the
 * Claw user door, a person), or a Claw agent with its own token, which acts as its bot user where
 * there is no door (client encryption off). Any other app token is refused: a bot's workflow
 * routes are /api/apps/workflows, which only run the workflows attached to its install.
 */
export function clawWorkflowCaller(): AccessCheck<void> {
  return async ({ user, app }) => {
    if (!user) throw new ContractError(401, { error: 'Authentication required' });
    if (!app) return;
    const caller = await db.user.findUnique({ where: { id: user.id }, select: { userType: true } });
    if (caller?.userType !== UserType.AGENT) throw new ContractError(403, { error: 'Only a Claw agent may call this route' });
  };
}
