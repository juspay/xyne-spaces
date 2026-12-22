import Bull from 'bull';
import { ActivityClassification, ActivityType, EmailType, TicketStatusV2 } from '@xyne/shared';
import { logger } from '@/utils/logger';
import { emailClassificationQueue, type EmailClassificationJobData } from '@/queues/emailClassificationQueue';
import { EmailClassificationService } from '@/services/emailClassificationService';
import { buildEmailMetadata } from '@/types/classification';
import { DatabaseClient } from '@/database/client';
import { evaluateAssignmentRule, AssignmentType } from '@/utils/assignmentEngine';
import { ticketAssignmentService, primaryUserIdOf } from '@/services/ticketAssignmentService';
import { handleTicketAssignmentChange, syncUserWorkload } from '@/utils/workloadUtils';
import { syncConversationTicketMdFromPrismaTicket } from '@/utils/ticketMd';
import { boardUsesRoleSlots, queueTicketForAutoAssign, rescoreQueuedTicket } from '@/services/assignmentDrainService';
import { activityService } from '@/services/activity/activityService';
import { emitTicketUpdated } from '@/automations/triggers/ticket-updated.trigger';
import { classifyAndAssignTicket } from '@/bypassAcl/emailFetchServices';
import { getAutomationsBotUserId } from '@/automations/steps/automations-bot';
import type { TicketLike } from '@/automations/triggers/ticket-context';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';

const emailClassificationService = new EmailClassificationService();
const prisma = DatabaseClient.getInstance();
const EMAIL_FETCH_MAX_RETRIES = 3;
const EMAIL_FETCH_RETRY_DELAY_MS = 500;

function shouldAssignTicketPerson(
  boardId: string | null,
  groupChanged: boolean,
  ticketIsUnassigned: boolean,
  effectiveGroupId: string | null,
  assignmentOnly: boolean = false,
): boolean {
  if (boardId === null) return false;
  if (assignmentOnly) {
    return ticketIsUnassigned && effectiveGroupId !== null;
  }
  // ASSIGN RULE:
  // 1. Group changed → assign to someone in the new group
  // 2. Ticket is unassigned + classification yielded a group → assign
  return boardId !== null && (
    groupChanged ||
    (ticketIsUnassigned && effectiveGroupId !== null)
  );
}

export class EmailClassificationWorker {
  private isInitialized = false;

  async start(): Promise<void> {
    if (this.isInitialized) return;

    await emailClassificationQueue.initialize();

    const queue = emailClassificationQueue.getQueue();

    queue.process('classify', 5, async (job: Bull.Job<EmailClassificationJobData>) => {
      return this.processJob(job);
    });

    queue.on('failed', (job, err) => {
      logger.error(
        `[EMAIL-CLASSIFICATION-WORKER] Job ${job.id} permanently failed — ticket ${job.data.ticketId}:`,
        err,
      );
    });

    this.isInitialized = true;
    logger.info('[EMAIL-CLASSIFICATION-WORKER] Started, ready to process jobs');
  }

  private async processJob(job: Bull.Job<EmailClassificationJobData>): Promise<void> {
    // Background job → no HTTP tenant scope. Resolve the channel's workspace and
    // open a tenant context so every Prisma write below (ticketActivity, activity,
    // workload, assignments) gets workspaceId stamped instead of leaking NULL.
    const workspaceId = await resolveWorkspaceIdFromModel(prisma, 'channel', { id: job.data.channelId }).catch(() => null);
    if (!workspaceId) {
      logger.error('[EMAIL-CLASSIFICATION-WORKER] Channel not found or has no workspaceId', {
        channelId: job.data.channelId,
        ticketId: job.data.ticketId,
      });
      throw new Error(`EmailClassificationWorker: channel ${job.data.channelId} not found or has no workspaceId`);
    }
    return classifyAndAssignTicket(this, workspaceId, job);
  }

  async classifyAndAssign(job: Bull.Job<EmailClassificationJobData>, workspaceId: string): Promise<void> {
    const { ticketId, channelId, emailId, sourceChannelId } = job.data;
    const groupId = job.data.groupId
      ? (await prisma.userGroup.findFirst({
          where: { id: job.data.groupId, workspaceId },
          select: { id: true },
        }))?.id ?? null
      : null;
    if (job.data.groupId && !groupId) {
      logger.warn(
        `[EMAIL-CLASSIFICATION-WORKER] Group ${job.data.groupId} on job ${job.id} is not in workspace ${workspaceId} — ignoring it`,
      );
    }
    const systemActorId = await getAutomationsBotUserId(workspaceId);
    // If explicit flags provided (retrigger path), respect them; otherwise run both (normal ingestion path)
    const runClassification = job.data.runClassification ?? true;
    const runPriority = job.data.runPriority ?? true;
    // Assignment does not depend on classification: new tickets are auto-assigned even when
    // classification fails or is off (the sweep passes explicit flags anyway).
    const runAssignment = job.data.runAssignment ?? true;

    logger.info(`[EMAIL-CLASSIFICATION-WORKER] Processing job ${job.id} — ticket ${ticketId} runClassification=${runClassification} runPriority=${runPriority} runAssignment=${runAssignment}`);

    if (!runClassification && !runPriority && !runAssignment) {
      logger.info(`[EMAIL-CLASSIFICATION-WORKER] Nothing to run for ticket ${ticketId}, skipping`);
      return;
    }

    // The ticket is read before anything is classified or stored: the job's channel and email must be the ticket's own.
    const jobTicket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      select: { channelId: true, conversationId: true },
    });
    if (!jobTicket) {
      logger.warn(`[EMAIL-CLASSIFICATION-WORKER] Ticket ${ticketId} not found, skipping job ${job.id}`);
      return;
    }
    if (jobTicket.channelId !== channelId) {
      logger.warn(
        `[EMAIL-CLASSIFICATION-WORKER] Ticket ${ticketId} is in channel ${jobTicket.channelId}, not the job's channel ${channelId}; skipping job ${job.id}`,
      );
      return;
    }

    const fetchEmailRecord = () => prisma.email.findUnique({
      where: { id: emailId },
      select: { subject: true, body: true, from: true, to: true, cc: true, bcc: true, replyTo: true, createdAt: true, type: true, conversationId: true },
    });
    let emailRecord = await fetchEmailRecord();
    for (let retry = 0; !emailRecord && retry < EMAIL_FETCH_MAX_RETRIES; retry++) {
      await new Promise(resolve => setTimeout(resolve, EMAIL_FETCH_RETRY_DELAY_MS));
      emailRecord = await fetchEmailRecord();
    }
    if (!emailRecord) {
      logger.warn(`[EMAIL-CLASSIFICATION-WORKER] Email ${emailId} not found, skipping classification for ticket ${ticketId}`);
      return;
    }
    if (emailRecord.conversationId !== jobTicket.conversationId) {
      logger.warn(
        `[EMAIL-CLASSIFICATION-WORKER] Email ${emailId} is not in the conversation of ticket ${ticketId}; skipping job ${job.id}`,
      );
      return;
    }

    let classificationData: {
      result: { category: string; subCategory: string | null; rawOutput: Record<string, unknown>; priority?: any };
      config: any;
    } | null = null;

    try {
      if (runClassification || runPriority) {
        classificationData = await emailClassificationService.classify(channelId, emailRecord.subject, emailRecord.body, {
          emailId,
          emailMetadata: buildEmailMetadata(emailRecord),
          evaluate: true,
        });
      }
    } catch (error) {
      logger.error(
        `[EMAIL-CLASSIFICATION-WORKER] Classification failed for ticket ${ticketId}:`,
        error instanceof Error ? error.message : error,
      );
      // Continue with fallback — classification failure shouldn't leave ticket unassigned
    }

    let resolvedGroupId: string | null = null;
    let effectiveGroupId: string | null = groupId ?? null;

    if (classificationData) {
      const { result, config } = classificationData;

      if (runClassification) {
        resolvedGroupId = await emailClassificationService.resolveUserGroup(result, config);
        // Fall back to the channel-default group when the AI category has no
        // mapping row — same guarantee as the classification-failure path:
        // an unmapped category must not leave the ticket unassigned.
        effectiveGroupId = resolvedGroupId ?? groupId ?? null;
        if (!resolvedGroupId && groupId) {
          logger.warn(
            `[EMAIL-CLASSIFICATION-WORKER] No mapping for AI category "${result.category}" on ticket ${ticketId}, falling back to channel default group ${groupId}`,
          );
        }

        // Only store if classification actually produced data. Store the true
        // AI resolution (null when unmapped) — the default-group fallback is
        // an assignment concern, not part of the classification result.
        if (result && Object.keys(result.rawOutput ?? {}).length > 0) {
          await emailClassificationService.storeOnTicket(ticketId, result, resolvedGroupId, {
            config,
            actorId: systemActorId,
          });
        }
      }
    }

    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      select: {
        id: true,
        workspaceId: true,
        userGroupId: true,
        assignedTo: true,
        boardId: true,
        projectId: true,
        channelId: true,
        conversationId: true,
        priority: true,
        statusV2: true,
        isArchived: true,
      },
    });
    if (!ticket) {
      logger.warn(`[EMAIL-CLASSIFICATION-WORKER] Ticket ${ticketId} not found, skipping assignment.`);
      return;
    }

    const assignmentOnly = runAssignment && !runClassification;

    // An assignment-only run is a retry queued by a sweep, and sits in that sweep's
    // stagger window before it runs. The ticket may have been resolved, cancelled or
    // archived in between; assigning it then would resurrect it in someone's queue.
    if (
      assignmentOnly &&
      (ticket.isArchived ||
        ticket.statusV2 === TicketStatusV2.COMPLETED ||
        ticket.statusV2 === TicketStatusV2.CANCELLED)
    ) {
      logger.info(
        `[EMAIL-CLASSIFICATION-WORKER] Ticket ${ticketId} is ${ticket.isArchived ? 'archived' : ticket.statusV2} since the sweep selected it; skipping assignment`,
      );
      return;
    }
    if (assignmentOnly && ticket.userGroupId) {
      effectiveGroupId = ticket.userGroupId;
    }

    // runAssignment=false means the caller set the group and assignee itself (an app
    // passing an assignee to appDeskInbound) — classify, but leave both alone.
    const groupChanged = runAssignment && effectiveGroupId !== null && effectiveGroupId !== ticket.userGroupId;
    const ticketIsUnassigned = !ticket.assignedTo;

    // The sweep selected this ticket because nobody owned it, then it sat in the stagger
    // window. If someone has taken it since, there is nothing left to assign.
    if (assignmentOnly && !ticketIsUnassigned) {
      logger.info(
        `[EMAIL-CLASSIFICATION-WORKER] Ticket ${ticketId} was claimed by ${ticket.assignedTo} since the sweep selected it; skipping assignment`,
      );
      return;
    }

    const priorityAboveThreshold =
      runPriority &&
      classificationData?.result?.priority &&
      classificationData.result.priority.confidence >= (classificationData.config.priorityClassificationThreshold ?? 0.5);

    const shouldAssignPerson = runAssignment && shouldAssignTicketPerson(
      ticket.boardId,
      groupChanged,
      ticketIsUnassigned,
      effectiveGroupId,
      assignmentOnly,
    );

    const updatePayload: Record<string, unknown> = {
      updatedAt: new Date(),
    };

    // Track meaningful updates separately from the automatic updatedAt bump
    let hasMeaningfulUpdates = false;

    if (groupChanged) {
      updatePayload.userGroupId = effectiveGroupId;
      hasMeaningfulUpdates = true;
    }
    if (priorityAboveThreshold) {
      updatePayload.priority = classificationData!.result.priority!.priority;
      updatePayload.aiPriority = classificationData!.result.priority!.priority;
      hasMeaningfulUpdates = true;
    }

    let newAssignedTo: string | undefined;
    let assignmentSucceeded = false;
    let queueForAutoAssign = false;

    if (shouldAssignPerson && emailRecord.type !== EmailType.COMPOSE) {
      try {
        const boardRow = await prisma.board.findUnique({
          where: { id: ticket.boardId! },
          select: { metadata: true },
        });
        const usesRoleSlots = boardUsesRoleSlots(boardRow?.metadata);

        // Channels desks assign by rule alone, as their own auto-assignment does.
        if (!sourceChannelId && usesRoleSlots) {
          const fullRoles = await ticketAssignmentService.assignFullRolesToTicket({
            ticketId,
            userGroupId: effectiveGroupId!,
            boardId: ticket.boardId!,
            createdBy: systemActorId,
            projectId: ticket.projectId ?? undefined,
            channelId: ticket.channelId ?? undefined,
          });
          const primaryUserId = primaryUserIdOf(fullRoles);
          if (primaryUserId) {
            newAssignedTo = primaryUserId;
            assignmentSucceeded = true;
            logger.info(
              `[EMAIL-CLASSIFICATION-WORKER] Full-role assigned ticket ${ticketId}: primary=${primaryUserId}`,
            );
          } else {
            logger.warn(
              `[EMAIL-CLASSIFICATION-WORKER] No primary assignee for ticket ${ticketId} (group ${effectiveGroupId}, board ${ticket.boardId}) — ticket left unassigned; see [Assignment] evaluateRoleSlots results for the reason`,
            );
          }
        } else if (!usesRoleSlots) {
          if (!ticket.assignedTo) {
            queueForAutoAssign = true;
          } else if (
            !ticket.isArchived &&
            (ticket.statusV2 === TicketStatusV2.TODO || ticket.statusV2 === TicketStatusV2.STARTED)
          ) {
            queueForAutoAssign = true;
            updatePayload.assignedTo = null;
            hasMeaningfulUpdates = true;
          }
        } else {
          const assignmentResult = await evaluateAssignmentRule(
            effectiveGroupId!,
            ticket.boardId!,
            AssignmentType.TICKET_ASSIGNEE,
            undefined,
            ticket.projectId ?? undefined,
            ticket.channelId ?? undefined,
            sourceChannelId,
          );
          if (assignmentResult.assignedUserId) {
            newAssignedTo = assignmentResult.assignedUserId;
            assignmentSucceeded = true;
            logger.info(
              `[EMAIL-CLASSIFICATION-WORKER] Assigned ticket ${ticketId} to user ${newAssignedTo}`,
            );
          } else {
            logger.warn(
              `[EMAIL-CLASSIFICATION-WORKER] No eligible user for ticket ${ticketId}: ${assignmentResult.reason}`,
            );
          }
        }

        if (newAssignedTo) {
          updatePayload.assignedTo = newAssignedTo;
          hasMeaningfulUpdates = true;
        }
      } catch (error) {
        logger.error(
          `[EMAIL-CLASSIFICATION-WORKER] Assignment engine failed for ticket ${ticketId}:`,
          error instanceof Error ? error.message : error,
        );
      }
    }

    if (hasMeaningfulUpdates) {
      let updatedTicket;
      if (assignmentOnly) {
        const { count } = await prisma.ticket.updateMany({
          where: { id: ticketId, assignedTo: null },
          data: updatePayload,
        });
        if (count === 0) {
          logger.info(
            `[EMAIL-CLASSIFICATION-WORKER] Ticket ${ticketId} was claimed by someone else while this retry was queued; leaving it as is`,
          );
          return;
        }
        updatedTicket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
      } else {
        updatedTicket = await prisma.ticket.update({
          where: { id: ticketId },
          data: updatePayload,
        });
      }

      try {
        await syncConversationTicketMdFromPrismaTicket(prisma, updatedTicket);
      } catch (error) {
        logger.warn(
          `[EMAIL-CLASSIFICATION-WORKER] ticketMd sync failed for ticket ${ticketId}:`,
          error,
        );
      }

      if (priorityAboveThreshold && !updatedTicket.assignedTo) {
        await rescoreQueuedTicket(ticketId);
      }

      if (newAssignedTo && assignmentSucceeded) {
        void emitTicketUpdated({
          ticket: updatedTicket as TicketLike,
          changes: { assignedTo: { previousValue: ticket.assignedTo ?? null, newValue: newAssignedTo } },
          performedById: systemActorId,
        });
        try {
          await syncUserWorkload(
            newAssignedTo,
            effectiveGroupId!,
            ticket.boardId!,
            systemActorId,
          );
          logger.info(
            `[EMAIL-CLASSIFICATION-WORKER] Synced workload for user ${newAssignedTo}`,
          );
        } catch (error) {
          logger.error(
            `[EMAIL-CLASSIFICATION-WORKER] Workload sync failed for user ${newAssignedTo}:`,
            error,
          );
        }
      } else if (queueForAutoAssign && ticket.assignedTo) {
        void emitTicketUpdated({
          ticket: updatedTicket as TicketLike,
          changes: { assignedTo: { previousValue: ticket.assignedTo, newValue: null } },
          performedById: systemActorId,
        });
        if (ticket.userGroupId) {
          await handleTicketAssignmentChange(null, ticket.assignedTo, ticket.userGroupId, ticket.boardId!, systemActorId);
        }
      }
    }

    // Activity logging

    const assignReason = assignmentOnly
      ? 'Auto-assign retry'
      : resolvedGroupId
        ? 'AI classification'
        : 'Default channel group';

    if (newAssignedTo && assignmentSucceeded) {
      try {
        // 1. Ticket activity row (appears in the ticket's activity log)
        await prisma.ticketActivity.create({
          data: {
            ticketId,
            workspaceId: ticket.workspaceId,
            updatedBy: systemActorId,
            activityType: ActivityType.ASSIGNED_TO,
            value: {
              field: 'assignedTo',
              oldValue: ticket.assignedTo ?? null,
              newValue: newAssignedTo,
              reason: assignReason,
              aiClassified: !!resolvedGroupId,
            },
          },
        });
        logger.info(`[EMAIL-CLASSIFICATION-WORKER] Created ticket activity for auto-assignment on ${ticketId}`);
      } catch (error) {
        logger.error(
          `[EMAIL-CLASSIFICATION-WORKER] Failed to create ticket activity for ${ticketId}:`,
          error,
        );
      }

      try {
        // 2. In-app notification activity (appears in the user's activity feed)
        await activityService.createActivity({
          userId: newAssignedTo,
          workspaceId: ticket.workspaceId,
          actorAction: 'ticket_assigned',
          actionSource: 'ticket',
          actionSourceId: ticketId,
          ticketId,
          conversationId: ticket.conversationId ?? undefined,
          channelId: ticket.channelId ?? undefined,
          actorId: systemActorId,
          classification: ActivityClassification.ACTIONABLE,
        });
        logger.info(`[EMAIL-CLASSIFICATION-WORKER] Created in-app activity for user ${newAssignedTo} on ${ticketId}`);
      } catch (error) {
        logger.error(
          `[EMAIL-CLASSIFICATION-WORKER] Failed to create in-app activity for ${ticketId}:`,
          error,
        );
      }
    }

    if (queueForAutoAssign && ticket.assignedTo) {
      try {
        await prisma.ticketActivity.create({
          data: {
            ticketId,
            workspaceId: ticket.workspaceId,
            updatedBy: systemActorId,
            activityType: ActivityType.ASSIGNED_TO,
            value: { field: 'assignedTo', oldValue: ticket.assignedTo, newValue: null },
          },
        });
      } catch (error) {
        logger.error(
          `[EMAIL-CLASSIFICATION-WORKER] Failed to create unassignment activity for ${ticketId}:`,
          error,
        );
      }
    }

    if (priorityAboveThreshold) {
      try {
        await prisma.ticketActivity.create({
          data: {
            ticketId,
            workspaceId: ticket.workspaceId,
            updatedBy: systemActorId,
            activityType: ActivityType.PRIORITY,
            value: {
              field: 'priority',
              oldValue: ticket.priority ?? null,
              newValue: classificationData!.result.priority!.priority,
              reason: 'AI priority classification',
            },
          },
        });
        logger.info(`[EMAIL-CLASSIFICATION-WORKER] Created ticket activity for AI priority change on ${ticketId}`);
      } catch (error) {
        logger.error(
          `[EMAIL-CLASSIFICATION-WORKER] Failed to create priority activity for ${ticketId}:`,
          error,
        );
      }

      logger.info(
        `[EMAIL-CLASSIFICATION-WORKER] Set priority to ${classificationData!.result.priority!.priority} for ticket ${ticketId}`,
      );
    }

    if (groupChanged) {
      logger.info(
        resolvedGroupId
          ? `[EMAIL-CLASSIFICATION-WORKER] Mapped ticket ${ticketId} to AI-resolved group ${effectiveGroupId}`
          : `[EMAIL-CLASSIFICATION-WORKER] Fell back to default group ${effectiveGroupId} for ticket ${ticketId}`,
      );
    }

    if (queueForAutoAssign) {
      await queueTicketForAutoAssign({
        ticketId,
        userGroupId: effectiveGroupId!,
        source: assignReason,
        sourceChannelId,
      });
    }
  }

  async shutdown(): Promise<void> {
    await emailClassificationQueue.close();
    this.isInitialized = false;
    logger.info('[EMAIL-CLASSIFICATION-WORKER] Shut down');
  }
}

export const emailClassificationWorker = new EmailClassificationWorker();
