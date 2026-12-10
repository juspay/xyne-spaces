import type { MobilePushJobData } from '@/notification-service/types';
import { fcmPushService } from '@/services/fcmService';
import { inWorkspace } from './base';

type PushJob = Pick<MobilePushJobData, 'sessionId' | 'userId' | 'workspaceId'>;

/**
 * The job's session push tokens, read inside the recipient's workspace when the job carries it, so
 * the recipient lookup (users) is a plain, workspace-scoped read. Older jobs without it run as
 * before (fcmService then falls back to its cross-workspace lookup).
 */
export function resolveRecipientPushTokens(job: PushJob) {
  const read = () => fcmPushService.resolveSessionPushTokens(job.sessionId, job.userId);
  if (!job.workspaceId) return read();
  return inWorkspace(
    ['User'],
    'mobile push delivery: the job carries the recipient\'s workspace',
    { userId: job.userId, workspaceId: job.workspaceId },
    read,
  );
}

/** Clears the job's session push token (a dead token), in the recipient's workspace when the job carries it. */
export function clearRecipientPushToken(job: PushJob): Promise<void> {
  const clear = () => fcmPushService.clearSessionPushToken(job.sessionId, job.userId);
  if (!job.workspaceId) return clear();
  return inWorkspace(
    ['User'],
    'mobile push delivery: clear a dead token, in the recipient\'s workspace the job carries',
    { userId: job.userId, workspaceId: job.workspaceId },
    clear,
  );
}
