import { extractPlainTextFromHtml, sanitizeMessageContent } from '@/utils/contentUtils';
import { z } from 'zod';
import { TicketStatusV2, TicketPriority, BoardType, ActivityType } from '@xyne/shared';
import { BaseActionStep } from './base-step';
import { StepCategory } from '../types/categories';
import type { AutomationContext } from '../types/context';
import { variableRef } from '../engine/variable-ref';
import { repositories } from '@/database/repositories';
import { DatabaseClient } from '@/database/client';
import { ticketStageTransitionService } from '@/services/stageTransition/ticketStageTransitionService';
import { ActivitySource } from '@/types/ticket';
import { logger } from '@/utils/logger';
import { handleTicketAssignmentChange } from '@/utils/workloadUtils';

const UpdateTicketConfigSchema = z.object({
  ticketId: variableRef(z.string().min(1)),
  title: variableRef(z.string()).optional(),
  description: variableRef(z.string()).optional(),
  priority: variableRef(z.union([z.nativeEnum(TicketPriority), z.string()])).optional(),
  status: z.nativeEnum(TicketStatusV2).optional(),
  stageName: variableRef(z.string()).optional(),
  assignedTo: variableRef(z.string()).optional(),
});

const UpdateTicketOutputSchema = z.object({
  ticketId: z.string(),
});

interface UpdateTicketOutput extends Record<string, unknown> {
  ticketId: string;
}

export class UpdateTicketStep extends BaseActionStep<typeof UpdateTicketConfigSchema, UpdateTicketOutput> {
  readonly type = 'UPDATE_TICKET';
  readonly configSchema = UpdateTicketConfigSchema;
  readonly outputSchema = UpdateTicketOutputSchema;
  readonly name = 'Update a ticket';
  readonly description = 'Updates fields on an existing ticket — title, description, priority, status, stage, or assignee.';
  readonly category = StepCategory.TICKET;
  readonly icon = 'Pencil';

  async execute(
    config: z.infer<typeof UpdateTicketConfigSchema>,
    context: AutomationContext,
  ): Promise<UpdateTicketOutput> {
    const ticketId = config.ticketId as string;
    const updatedBy = context.automation.createdById;
    const prisma = DatabaseClient.getInstance();

    if (config.assignedTo !== undefined) {
      const assigneeId = config.assignedTo as string;
      const assignee = await DatabaseClient.getInstance().user.findFirst({
        where: { id: assigneeId, workspaceId: context.automation.workspaceId },
        select: { id: true },
      });
      if (!assignee) {
        throw new Error(`UPDATE_TICKET: assignee ${assigneeId} is not a member of this workspace`);
      }
      const prev = await prisma.ticket.findUnique({ where: { id: ticketId }, select: { assignedTo: true, userGroupId: true, boardId: true } });
      await repositories.tickets.updateTicketAssignee(ticketId, assigneeId, updatedBy);

      // Same as ASSIGN_TICKET: the repository does not touch the workload counters.
      if (prev?.userGroupId) {
        await handleTicketAssignmentChange(assigneeId, prev.assignedTo, prev.userGroupId, prev.boardId, updatedBy);
      }
    }

    if (config.stageName !== undefined) {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: { stageName: true, board: { select: { boardType: true } } },
      });

      if (ticket?.board?.boardType === BoardType.NON_LINEAR) {
        const newStageName = config.stageName as string;
        const result = await ticketStageTransitionService.transitionTicket(
          ticketId,
          updatedBy,
          newStageName,
          { isAutomation: true, activitySource: ActivitySource.AUTOMATION },
        );
        if (!result.success) {
          throw new Error(result.message ?? 'Stage transition failed');
        }
        prisma.ticketActivity.create({
          data: {
            ticketId,
            updatedBy,
            workspaceId: context.automation.workspaceId,
            activityType: ActivityType.STAGE_NAME,
            value: { field: 'stageName', oldValue: ticket.stageName ?? null, newValue: newStageName, source: ActivitySource.AUTOMATION, isAutomation: true },
          },
        }).catch(err => logger.warn(`[automations] UPDATE_TICKET stage audit write failed ticketId=${ticketId}:`, err));
      } else {
        await repositories.tickets.updateTicketStage(
          ticketId,
          config.stageName as string,
          updatedBy,
          ActivitySource.AUTOMATION,
        );
      }
    }

    const fields: Parameters<typeof repositories.tickets.updateTicketFields>[1] = {};
    if (config.title !== undefined) {
      const title = extractPlainTextFromHtml(config.title as string).trim();
      if (!title) {
        throw new Error('UPDATE_TICKET: title must contain text');
      }
      fields.title = title;
    }
    if (config.description !== undefined) fields.description = sanitizeMessageContent(config.description as string);
    if (config.priority !== undefined) {
      const normalized = (config.priority as string).toUpperCase();
      if (Object.values(TicketPriority).includes(normalized as TicketPriority)) {
        fields.priority = normalized as TicketPriority;
      } else {
        logger.warn(`[automations] UPDATE_TICKET skipping priority — "${config.priority}" is not a valid TicketPriority for ticket ${ticketId}`);
      }
      // Always stamp aiPriority — prevents AI retrigger from re-classifying this ticket.
      // If enum was valid, mirrors priority. If invalid, raw value still blocks retrigger.
      fields.aiPriority = fields.priority ?? normalized;
    }
    if (config.status !== undefined) fields.statusV2 = config.status;

    if (Object.keys(fields).length > 0) {
      await repositories.tickets.updateTicketFields(ticketId, fields, updatedBy, {
        dependency: { isAutomation: true },
      });
    }

    return { ticketId };
  }
}

export const updateTicketStep = new UpdateTicketStep();
