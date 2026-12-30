import { BaseSideEffectHandler } from '../base-handler';
import type { SideEffectJobConfig } from '../types';
import { revokeGrantsAfterZeroRemoval } from '@/services/dlp/grantRevocation';

/** A deleted group: the reveal grants given to it are revoked (DLP). */
export class UserGroupsSideEffectHandler extends BaseSideEffectHandler {
  async onDelete(job: SideEffectJobConfig): Promise<void> {
    await revokeGrantsAfterZeroRemoval({ kind: 'GROUP_DELETED', workspaceId: this.ctx.workspaceId, userGroupId: job.entityId });
  }
}
