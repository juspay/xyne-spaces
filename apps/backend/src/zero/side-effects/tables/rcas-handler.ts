import { BaseSideEffectHandler } from '../base-handler';
import { ActivityClassification, ActivityType } from '@xyne/shared';
import { joinTextTemplate } from '@xyne/spec';
import { type UnreadableString } from '@xyne/spec';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import type { SideEffectJobConfig } from '../types';
import { db } from '@/database/client';
import { activityService } from '@/services/activity/activityService';
import { notificationService } from '@/services/notificationService';
import { logger } from '@/utils/logger';
import { getFormFieldUserActors } from '@/utils/ticketActorUtils';
import { recordTicketTimelineEvent } from '@/services/ticketTimelineEventService';

async function fetchTicketActors(ticketId: string): Promise<string[]> {
  const [roleAssignments, formFieldUserActors] = await Promise.all([
    db.ticketAssignment.findMany({
      where: { ticketId },
      select: { userId: true },
    }),
    getFormFieldUserActors(ticketId),
  ]);

  return roleAssignments.map(a => a.userId).filter((id): id is string => Boolean(id)).concat(formFieldUserActors);
}

/** A timeline line naming the RCA: its title is sealed, so the line is composed. */
async function rcaLine(prefix: string, title: UnreadableString, workspaceId: string): Promise<UnreadableString> {
  const result = await composeSafe({ template: joinTextTemplate, inputs: { parts: [prefix, { sealed: title }] } }, { workspaceId });
  if (result.unchanged) throw new Error('RCA line: compose returned unchanged without a current value');
  return result.value;
}

interface RcaContext {
  rca: { ticketId: string; ownerId: string | null; title: UnreadableString };
  ticket: { id: string; createdBy: string | null; assignedTo: string | null; conversationId: string | null; channelId: string | null; workspaceId: string; xyneId: string | null };
  actorId: string;
  activityRecipients: string[];
  allActorIds: string[];
}

async function resolveRcaContext(
  rcaId: string,
  userId: string,
  useOwnerAsActor: boolean
): Promise<RcaContext | null> {
  const rca = await db.rCA.findUnique({
    where: { id: rcaId },
    select: { ticketId: true, ownerId: true, title: true },
  });

  if (!rca) {
    logger.warn(`[RcasSideEffectHandler] RCA ${rcaId} not found`);
    return null;
  }

  const ticket = await db.ticket.findUnique({
    where: { id: rca.ticketId },
    select: { id: true, createdBy: true, assignedTo: true, conversationId: true, channelId: true, workspaceId: true, xyneId: true },
  });

  if (!ticket) {
    logger.warn(`[RcasSideEffectHandler] Ticket ${rca.ticketId} not found`);
    return null;
  }

  const actorId = useOwnerAsActor ? (rca.ownerId || userId) : userId;

  const extraActors = await fetchTicketActors(rca.ticketId);

  const allActorIds = [
    ticket.createdBy,
    ticket.assignedTo,
    ...extraActors,
  ].filter((id, index, arr): id is string => Boolean(id) && arr.indexOf(id) === index);

  const activityRecipients = allActorIds.filter(id => id !== actorId);

  return { rca, ticket, actorId, activityRecipients, allActorIds };
}

export class RcasSideEffectHandler extends BaseSideEffectHandler {
  async onInsert(job: SideEffectJobConfig): Promise<void> {
    const { entityId: rcaId } = job;

    const ctx = await resolveRcaContext(rcaId, this.ctx.userID, true);
    if (!ctx) return;

    const { rca, ticket, actorId, activityRecipients, allActorIds } = ctx;

    // Create ticket activities for timeline
    try {
      await recordTicketTimelineEvent({
        activity: {
          ticketId: rca.ticketId,
          workspaceId: ticket.workspaceId,
          updatedBy: actorId,
          activityType: ActivityType.RCA_CREATED,
          // The title is sealed: the activity keeps the id only.
          value: { rcaId },
        },
      });
    } catch (error) {
      logger.error(`[RcasSideEffectHandler] Failed to create ticket activity for RCA creation:`, error);
    }

    // Create system message in conversation
    if (ticket.conversationId) {
      try {
        await recordTicketTimelineEvent({
          message: {
            conversationId: ticket.conversationId,
            workspaceId: ticket.workspaceId,
            senderId: actorId,
            content: await rcaLine('RCA created: ', rca.title, ticket.workspaceId),
            activityType: ActivityType.RCA_CREATED,
          },
        });
      } catch (error) {
        logger.error(`[RcasSideEffectHandler] Failed to create system message for RCA creation:`, error);
      }
    }

    // Create activities for global activity feed
    if (activityRecipients.length > 0) {
      try {
        await Promise.all(
          activityRecipients.map(userId =>
            activityService.createActivity({
              userId,
              actorAction: 'ticket_rca_created',
              actionSource: 'ticket',
              actionSourceId: rca.ticketId,
              ticketId: rca.ticketId,
              channelId: ticket.channelId || undefined,
              actorId,
              classification: ActivityClassification.FYI,
            })
          )
        );
        logger.info(`[RcasSideEffectHandler] Created activities for RCA creation for ticket ${rca.ticketId}`);
      } catch (error) {
        logger.error(`[RcasSideEffectHandler] Failed to create activities for RCA creation:`, error);
      }
    }

    // Send notifications to all actors
    if (allActorIds.length > 0) {
      try {
        await notificationService.sendTicketRcaCreatedNotification(
          rca.ticketId,
          allActorIds,
          actorId,
        );
        logger.info(`[RcasSideEffectHandler] Sent RCA created notification for ticket ${rca.ticketId}`);
      } catch (error) {
        logger.error(`[RcasSideEffectHandler] Failed to send RCA created notification:`, error);
      }
    }
  }

  async onUpdate(job: SideEffectJobConfig): Promise<void> {
    const { entityId: rcaId } = job;

    const ctx = await resolveRcaContext(rcaId, this.ctx.userID, false);
    if (!ctx) return;

    const { rca, ticket, actorId, activityRecipients, allActorIds } = ctx;

    // Create ticket activities for timeline
    try {
      await recordTicketTimelineEvent({
        activity: {
          ticketId: rca.ticketId,
          workspaceId: ticket.workspaceId,
          updatedBy: actorId,
          activityType: ActivityType.RCA_UPDATED,
          // The title is sealed: the activity keeps the id only.
          value: { rcaId },
        },
      });
    } catch (error) {
      logger.error(`[RcasSideEffectHandler] Failed to create ticket activity for RCA update:`, error);
    }

    // Create system message in conversation
    if (ticket.conversationId) {
      try {
        await recordTicketTimelineEvent({
          message: {
            conversationId: ticket.conversationId,
            workspaceId: ticket.workspaceId,
            senderId: actorId,
            content: await rcaLine('RCA updated: ', rca.title, ticket.workspaceId),
            activityType: ActivityType.RCA_UPDATED,
          },
        });
      } catch (error) {
        logger.error(`[RcasSideEffectHandler] Failed to create system message for RCA update:`, error);
      }
    }

    // Create activities for global activity feed
    if (activityRecipients.length > 0) {
      try {
        await Promise.all(
          activityRecipients.map(userId =>
            activityService.createActivity({
              userId,
              actorAction: 'ticket_rca_updated',
              actionSource: 'ticket',
              actionSourceId: rca.ticketId,
              ticketId: rca.ticketId,
              channelId: ticket.channelId || undefined,
              actorId,
              classification: ActivityClassification.FYI,
            })
          )
        );
        logger.info(`[RcasSideEffectHandler] Created activities for RCA update for ticket ${rca.ticketId}`);
      } catch (error) {
        logger.error(`[RcasSideEffectHandler] Failed to create activities for RCA update:`, error);
      }
    }

    // Send notifications to all actors
    if (allActorIds.length > 0) {
      try {
        await notificationService.sendTicketRcaUpdatedNotification(
          rca.ticketId,
          allActorIds,
          actorId,
        );
        logger.info(`[RcasSideEffectHandler] Sent RCA updated notification for ticket ${rca.ticketId}`);
      } catch (error) {
        logger.error(`[RcasSideEffectHandler] Failed to send RCA updated notification:`, error);
      }
    }
  }
}
