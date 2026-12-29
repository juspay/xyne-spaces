import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { approveConnect } from '@/services/connectApproval';
import { logger } from '@/utils/logger';

export const approve = controller(api.connectApprovals.approve, async (input) => {
  const result = await approveConnect(input.params.id, input.user!.id);
  if (result.ok) return { path: result.path };
  logger.warn('[CONNECT] approval refused', { reason: result.reason, userId: input.user!.id });
  if (result.reason === 'other_user') {
    throw new ContractError(403, { error: 'This connection was started by someone else' });
  }
  throw new ContractError(410, { error: 'This connection has expired' });
});
