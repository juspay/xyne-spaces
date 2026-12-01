import { ActivityClassification, type DependencyDate } from '@xyne/shared';
import {
  applyBlockerProgress,
  detectRiskFlips,
  recordNotices,
  type DependencyNotice,
  type DependencyNoticeKind,
} from '@/bypassAcl/transactions/dependencyEffects';
import { activityService } from '@/services/activity/activityService';
import { logger } from '@/utils/logger';

/** Activity-feed actions. The dashboard renders each in components/Activity. */
export const DEPENDENCY_ACTIVITY_ACTION: Record<DependencyNoticeKind | 'blocking' | 'nudge', string> = {
  blocking: 'ticket_dependency_blocking',
  nudge: 'ticket_dependency_nudge',
  unblocked: 'ticket_dependency_unblocked',
  review: 'ticket_dependency_review',
  at_risk: 'ticket_dependency_at_risk',
  recovered: 'ticket_dependency_recovered',
};

async function deliver(notices: readonly DependencyNotice[], actorId: string | null): Promise<void> {
  const delivered = await recordNotices(notices);
  for (const { notice, ticketId, channelId, recipients, botId } of delivered) {
    await Promise.all(
      recipients
        .filter((userId) => userId !== actorId)
        .map((userId) =>
          activityService
            .createActivity({
              userId,
              actorAction: DEPENDENCY_ACTIVITY_ACTION[notice.kind],
              actionSource: 'ticket',
              actionSourceId: ticketId,
              ticketId,
              channelId,
              actorId: actorId ?? botId,
              classification: ActivityClassification.FYI,
            })
            .catch((error: unknown) => {
              logger.error('[Dependencies] Failed to create a dependency activity', { ticketId, error });
            }),
        ),
    );
  }
}

/**
 * Runs after a ticket entered a new stage, committed. Never throws: a notification or a
 * satisfaction stamp that fails must not turn a successful stage move into an error. The stamps
 * are conditional, so re-running after a failure is safe.
 */
export async function onTicketStageEntered(
  ticketId: string,
  actorId: string | null,
  previous: { stageName?: string | null; eta?: DependencyDate | null } = {},
): Promise<void> {
  try {
    const unblocked = await applyBlockerProgress(ticketId);
    const risk = await detectRiskFlips(
      ticketId,
      { stageName: previous.stageName, eta: previous.eta },
      new Set(unblocked.filter((n) => n.kind === 'unblocked').map((n) => n.dependentTicketId)),
    );
    await deliver([...unblocked, ...risk], actorId);
  } catch (error) {
    logger.error('[Dependencies] Stage-entered effects failed', { ticketId, error });
  }
}

/** Runs after a ticket's own due date changed. Never throws. */
export async function onTicketEtaChanged(
  ticketId: string,
  actorId: string | null,
  previousEta: DependencyDate | null,
): Promise<void> {
  try {
    await deliver(await detectRiskFlips(ticketId, { eta: previousEta }, new Set()), actorId);
  } catch (error) {
    logger.error('[Dependencies] ETA effects failed', { ticketId, error });
  }
}

/** Runs after a ticket was archived: its dependents need review. Never throws. */
export async function onTicketArchived(
  ticketId: string,
  actorId: string | null,
): Promise<void> {
  try {
    await deliver(await applyBlockerProgress(ticketId, { archived: true }), actorId);
  } catch (error) {
    logger.error('[Dependencies] Archive effects failed', { ticketId, error });
  }
}
