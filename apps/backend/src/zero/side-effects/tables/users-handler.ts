import { BaseSideEffectHandler } from '../base-handler';
import type { SideEffectJobConfig } from '../types';
import { revokeGrantsAfterZeroRemoval } from '@/services/dlp/grantRevocation';

/**
 * A user who left the workspace, was made inactive, or became a guest or a community member (the collector queues only
 * those updates): every reveal grant of theirs is revoked (DLP). Adding them back restores none.
 */
export class UsersSideEffectHandler extends BaseSideEffectHandler {
  async onUpdate(job: SideEffectJobConfig): Promise<void> {
    await revokeGrantsAfterZeroRemoval({ kind: 'WORKSPACE', workspaceId: this.ctx.workspaceId, userId: job.entityId });
  }
}
