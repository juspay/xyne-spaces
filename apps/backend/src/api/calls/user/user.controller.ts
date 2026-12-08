import { CalendarVisibility } from '@xyne/shared';
import { api } from '@xyne/spec';
import { repositories } from '@/database/repositories';
import { withWorkspaceScope } from '@/database/tenant/context';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';

// ─── Another user's calendar (/calls/user/...) ─────────────────────────────────

/**
 * GET /calls/user/:userId/scheduled: another user's calls between `from` and `to`. A private
 * calendar answers only busy slots; a public one the calls with their titles.
 */
export const otherUserScheduledCalls = controller(
  api.calls.user.scheduled,
  { invalidRequest: () => new ContractError(400, { success: false, error: '`from` and `to` must be valid ISO dates' }) },
  async ({ params, query, user }) => {
    const { userId } = params;
    const { from, to } = query;
    try {
      if (!from || !to) {
        throw new ContractError(400, { success: false, error: '`from` and `to` query params are required' });
      }

      const fromDate = new Date(from);
      const toDate = new Date(to);
      if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) {
        throw new ContractError(400, { success: false, error: '`from` and `to` must be valid ISO dates' });
      }

      const targetUser = await repositories.users.findById(userId);
      if (!targetUser) throw new ContractError(404, { success: false, error: 'User not found' });
      if (targetUser.workspaceId !== user!.workspaceId) throw new ContractError(403, { success: false, error: 'Forbidden' });

      // Widen this ONE read to workspace scope: the per-user Call ACL would keep only the
      // calls the requester is also on, which is not the set this endpoint exists to show.
      // Workspace membership is checked above; the projection below still governs disclosure.
      const calls = await withWorkspaceScope(() => repositories.calls.getCalendarCallsForUser(userId, fromDate, toDate));

      if (targetUser.calendarVisibility === CalendarVisibility.PRIVATE) {
        const busySlots = calls.map((c) => ({ startsAt: c.startsAt, endsAt: c.endsAt }));
        return { success: true as const, calendarVisibility: CalendarVisibility.PRIVATE, calls: busySlots };
      }

      // PUBLIC calendar: the owner's calendar setting alone decides disclosure, so every
      // call shows its title. Participants are fetched per call, when one is opened.
      // Allowlist projection — nothing beyond these fields leaves.
      const safeCalls = calls.map((c) => ({
        id: c.id,
        title: c.title,
        startsAt: c.startsAt,
        endsAt: c.endsAt,
        isRecurring: c.isRecurring,
        status: c.status,
      }));
      return { success: true as const, calendarVisibility: CalendarVisibility.PUBLIC, calls: safeCalls };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Failed to fetch other user scheduled calls:', error);
      throw new ContractError(500, { success: false, error: 'Failed to fetch scheduled calls' });
    }
  },
);

/** GET /calls/user/:userId/scheduled/:callId/participants: who is on a call of another user's calendar. */
export const otherUserCallParticipants = controller(api.calls.user.scheduledParticipants, async ({ params, user }) => {
  const { userId, callId } = params;
  try {
    const targetUser = await repositories.users.findById(userId);
    if (!targetUser) throw new ContractError(404, { success: false, error: 'User not found' });
    if (targetUser.workspaceId !== user!.workspaceId) throw new ContractError(403, { success: false, error: 'Forbidden' });

    // A private calendar shows only busy slots, so it never discloses who is on a call.
    if (targetUser.calendarVisibility === CalendarVisibility.PRIVATE) {
      throw new ContractError(403, { success: false, error: 'Calendar is private' });
    }

    // Workspace scope, as for GET /calls/user/:userId/scheduled; the query itself only matches
    // a call that is on the target user's calendar.
    const participantIds = await withWorkspaceScope(() => repositories.calls.getCalendarCallParticipantIds(callId, userId));
    if (!participantIds) throw new ContractError(404, { success: false, error: 'Call not found' });

    return { success: true as const, participantIds };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Failed to fetch other user call participants:', error);
    throw new ContractError(500, { success: false, error: 'Failed to fetch call participants' });
  }
});
