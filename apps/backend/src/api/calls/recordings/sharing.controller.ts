import { api, type RouteBody } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import {
  recordingSharingService,
  RecordingSharingError,
  type RecordingSharingCommand,
} from '@/services/recordingSharingService';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

// ─── Sharing a call or recording (/calls/recordings/:callId/sharing, /calls/:callId/sharing) ──
// Grant or revoke access, link a ticket, or set the visibility. Refusals answer `{ success: false, message }`.

const invalidRequest = (issues: { message: string }[]) =>
  new ContractError(400, { success: false, message: issues[0]?.message ?? 'Invalid sharing request' });

async function manageSharing(callId: string, user: AuthenticatedUser, command: RouteBody<typeof api.calls.call.sharing>) {
  try {
    logger.info('[RecordingSharingController] Recording sharing action received', {
      callId,
      userId: user.id,
      workspaceId: user.workspaceId,
      action: command.action,
      targetCount: command.action === 'grant' || command.action === 'revoke' ? command.targets.length : undefined,
    });

    const result = await recordingSharingService.execute(
      callId,
      { userId: user.id, workspaceId: user.workspaceId },
      command as RecordingSharingCommand,
    );
    return { success: true as const, ...result };
  } catch (error) {
    if (error instanceof RecordingSharingError) {
      throw new ContractError(error.status, { success: false, message: error.message });
    }
    logger.error('[RecordingSharingController] Failed to manage recording sharing', { callId, action: command.action, error });
    throw new ContractError(500, { success: false, message: 'Failed to update recording sharing' });
  }
}

/** POST /calls/recordings/:callId/sharing */
export const manageRecordingSharing = controller(api.calls.recordings.sharing, { invalidRequest }, ({ params, body, user }) =>
  manageSharing(params.callId, user!, body));

/** POST /calls/:callId/sharing */
export const manageCallSharing = controller(api.calls.call.sharing, { invalidRequest }, ({ params, body, user }) =>
  manageSharing(params.callId, user!, body));
