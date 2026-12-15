import { BaseSideEffectHandler } from '../base-handler';
import type { FormEntityValuePreviousValue, SideEffectJobConfig } from '../types';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { emitEventToChannelApps } from '@/apps/core/eventSubscriptionUtils';
import { AppEventType, AdditionalFormFieldUpdatedPayload, BaseAppEvent } from '@/apps/types';
import { buildKanbanCountsSnapshot } from '@/services/tickets/kanbanCountsSnapshotService';
import type { KanbanCountsSnapshot } from '@/services/tickets/kanbanCountsSnapshotService';
import { websocketService } from '@/services/websocketService';
import { vespaQueue } from '@/queues/vespaQueue';
import { mailSchema, ticketSchema } from '@/vespa/src/types';
import { normalizeVespaFieldValue } from '@/zero/vespa-injection/core/form-fields';
import { createTicketCustomFieldActivity } from '@/services/ticketCustomFieldActivityService';
import { emitTicketUpdated } from '@/automations/triggers/ticket-updated.trigger';
import { FormFieldType, ActivityType, sameFormEntityValue } from '@xyne/shared';
import { stringFromFormValue } from '@xyne/shared/zero';
import { resolveFieldDefinitionById } from '@/utils/fieldDefinition';
import { formTextDigests } from '@/utils/formEntityText';
import { UnreadableString } from '@xyne/spec';
import {
  findFormEntityValue,
  findFormEntityValueKeys,
} from '@/database/repositories/formEntityValueRepository';
import { resolveFormActivityContext } from './form-entity-value-activity-context';

const getPreviousFormEntityValue = (
  previousValue: FormEntityValuePreviousValue | undefined,
): unknown => previousValue?.value;

/**
 * Side effect handler for form_entity_values table.
 * 
 * When a form field is created/updated (e.g., user enters merchant_id),
 * this handler emits ADDITIONAL_FORM_FIELD_UPDATED event to the apps that
 * are participants of the ticket's channel.
 * 
 * Apps (like Genius) can subscribe to this event and handle specific
 * field updates (e.g., trigger RCA investigation when merchant_id is set).
 */
export class FormEntityValuesSideEffectHandler extends BaseSideEffectHandler {
  async onInsert(job: SideEffectJobConfig): Promise<void> {
    await this.emitFormFieldEvent(job, 'insert');
    await this.createFormFieldActivity(job, 'insert');
    await this.broadcastTicketCountsUpdate(job, 'insert');
  }

  async onUpdate(job: SideEffectJobConfig): Promise<void> {
    await this.emitFormFieldEvent(job, 'update');
    await this.createFormFieldActivity(job, 'update');
    await this.broadcastTicketCountsUpdate(job, 'update');
  }

  async onDelete(job: SideEffectJobConfig): Promise<void> {
    await this.broadcastTicketCountsUpdate(job, 'delete');
  }

  private async broadcastTicketCountsUpdate(
    job: SideEffectJobConfig,
    operation: 'insert' | 'update' | 'delete',
  ): Promise<void> {
    const previousValue = job.previousValue as FormEntityValuePreviousValue | undefined;
    const currentFormEntityValue =
      operation === 'delete'
        ? null
        : (await findFormEntityValueKeys(db, { where: { id: job.entityId } }))[0];
    const entityType = currentFormEntityValue?.entityType ?? previousValue?.entityType;
    const ticketId = currentFormEntityValue?.entityId ?? previousValue?.entityId;
    const fieldId = currentFormEntityValue?.fieldId ?? previousValue?.fieldId;

    if (entityType !== 'TICKET' || !ticketId || !fieldId) return;

    // Confirm the target ticket belongs to the mutation's workspace before
    // enqueueing Vespa feeds / broadcasting.
    const targetTicket = await db.ticket.findUnique({
      where: { id: ticketId },
      select: { workspaceId: true },
    });
    if (!targetTicket || targetTicket.workspaceId !== this.ctx.workspaceId) {
      logger.warn('[FormEntityValuesSideEffectHandler] Skipping counts update for cross-workspace or missing ticket', {
        ticketId,
        ctxWorkspaceId: this.ctx.workspaceId,
      });
      return;
    }

    await this.queueTicketAndMailVespaFeeds(ticketId);

    const currentSnapshot = await buildKanbanCountsSnapshot(ticketId);
    if (!currentSnapshot) return;

    const previousSnapshot = this.buildPreviousCountsSnapshot(
      currentSnapshot,
      fieldId,
      operation === 'insert' ? undefined : getPreviousFormEntityValue(previousValue),
      operation,
    );

    websocketService.broadcastTicketCountsUpdate({
      operation: 'update',
      ticket: currentSnapshot,
      previousTicket: previousSnapshot,
    });
  }

  private async queueTicketAndMailVespaFeeds(ticketId: string): Promise<void> {
    try {
      await vespaQueue.addJob({
        schema: ticketSchema,
        jobType: 'feed',
        docId: ticketId,
        userId: this.ctx.userID,
        workspaceId: this.ctx.workspaceId,
      });

      const ticket = await db.ticket.findUnique({
        where: { id: ticketId },
        select: { conversationId: true },
      });
      if (!ticket?.conversationId) return;

      const emails = await db.email.findMany({
        where: { conversationId: ticket.conversationId },
        select: { id: true },
      });
      await Promise.all(
        emails.map(email => vespaQueue.addJob({
          schema: mailSchema,
          jobType: 'feed',
          docId: email.id,
          userId: this.ctx.userID,
          workspaceId: this.ctx.workspaceId,
        })),
      );
    } catch (error) {
      logger.error('[FormEntityValuesSideEffectHandler] Failed to queue ticket/mail Vespa feeds:', {
        ticketId,
        error: error,
      });
    }
  }

  private buildPreviousCountsSnapshot(
    currentSnapshot: KanbanCountsSnapshot,
    fieldId: string,
    previousFieldValue: unknown,
    operation: 'insert' | 'update' | 'delete',
  ): KanbanCountsSnapshot {
    const previousFormFieldValues = { ...currentSnapshot.formFieldValues };

    // A sealed text is left out, as buildKanbanCountsSnapshot leaves it out of the current one.
    if (operation === 'insert' || previousFieldValue instanceof UnreadableString) {
      delete previousFormFieldValues[fieldId];
    } else {
      previousFormFieldValues[fieldId] = previousFieldValue;
    }

    return {
      ...currentSnapshot,
      formFieldValues: previousFormFieldValues,
    };
  }

  private async emitFormFieldEvent(job: SideEffectJobConfig, operation: 'insert' | 'update'): Promise<void> {
    const { entityId } = job;
    const previousValue = job.previousValue as FormEntityValuePreviousValue | undefined;

    try {
      // Get the form entity value
      const formEntityValue = await findFormEntityValue(db, { where: { id: entityId } });

      if (!formEntityValue) {
        logger.warn('[FormEntityValuesSideEffectHandler] Form entity value not found:', entityId);
        return;
      }

      // Only process TICKET entity types
      if (formEntityValue.entityType !== 'TICKET') {
        return;
      }

      // fieldId is globalField.id for new-style fields, formFields.id for legacy fields
      const [globalField, legacyFormField] = await Promise.all([
        db.globalField.findUnique({ where: { id: formEntityValue.fieldId }, select: { fieldName: true } }),
        db.formFields.findUnique({ where: { id: formEntityValue.fieldId }, select: { fieldName: true } }),
      ]);

      const ticketId = formEntityValue.entityId;
      const fieldName = globalField?.fieldName ?? legacyFormField?.fieldName;
      const fieldValue = formEntityValue.value;

      if (!ticketId || !fieldName) {
        logger.warn('[FormEntityValuesSideEffectHandler] Missing ticketId or fieldName');
        return;
      }

      // Get ticket and board info
      const ticket = await db.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          boardId: true,
          channelId: true,
          projectId: true,
          conversationId: true,
          workspaceId: true,
          createdBy: true,
        },
      });

      if (!ticket) {
        logger.warn('[FormEntityValuesSideEffectHandler] Ticket not found:', ticketId);
        return;
      }

      // Confirm the target ticket belongs to the acting workspace before
      // emitting app / automation events.
      if (ticket.workspaceId !== this.ctx.workspaceId) {
        logger.warn('[FormEntityValuesSideEffectHandler] Skipping event for cross-workspace ticket', {
          ticketId,
          ctxWorkspaceId: this.ctx.workspaceId,
        });
        return;
      }

      // Get board name
      const board = await db.board.findUnique({
        where: { id: ticket.boardId },
        select: { name: true },
      });

      // Get channel ID from conversation
      let channelId = '';
      if (ticket.conversationId) {
        const conversation = await db.conversation.findUnique({
          where: { conversationId: ticket.conversationId },
          select: { channelId: true },
        });
        channelId = conversation?.channelId || '';
      }

      const prevFormValue = operation === 'update' && previousValue
        ? getPreviousFormEntityValue(previousValue)
        : null;
      // A STRING field's text is sealed: the events say which field changed, without its text.
      const isText = fieldValue instanceof UnreadableString || prevFormValue instanceof UnreadableString;

      // Build and emit the event
      const payload: AdditionalFormFieldUpdatedPayload = {
        ticketId,
        conversationId: ticket.conversationId || '',
        channelId,
        boardId: ticket.boardId,
        boardName: board?.name || '',
        fieldName,
        ...(!isText && {
          fieldValue: normalizeVespaFieldValue(fieldValue as any) || '',
          previousValue: operation === 'update' && previousValue
            ? normalizeVespaFieldValue(prevFormValue as any) || ''
            : undefined,
        }),
        updatedBy: this.ctx.userID,
        workspaceId: ticket.workspaceId,
      };

      const event: BaseAppEvent = {
        eventType: AppEventType.ADDITIONAL_FORM_FIELD_UPDATED,
        payload,
        timestamp: new Date().toISOString(),
      };

      logger.info(`[FormEntityValuesSideEffectHandler] Emitting ADDITIONAL_FORM_FIELD_UPDATED for field "${fieldName}" on ticket ${ticketId}`);
      
      // Fire and forget - don't block the side effect processing
      void emitEventToChannelApps(channelId, event);

      // Also emit TICKET_UPDATED so automation engine can match formFieldIds conditions

      // Skip emit if value didn't actually change (no-op re-save); texts compare on their digests.
      if (operation === 'update') {
        if (isText) {
          const [before, after] = await formTextDigests(
            [prevFormValue instanceof UnreadableString ? prevFormValue : null, fieldValue instanceof UnreadableString ? fieldValue : null],
            ticket.workspaceId,
          );
          if (before === after) return;
        } else if (sameFormEntityValue(prevFormValue, fieldValue)) {
          return;
        }
      }
      const toTicketChangeValue = (v: unknown): string | number | null => {
        if (typeof v === 'string' || typeof v === 'number') return v;
        if (v === null || v === undefined) return null;
        return String(v);
      };
      const changeEntry = isText
        ? {}
        : { previousValue: toTicketChangeValue(prevFormValue), newValue: toTicketChangeValue(fieldValue) };
      void emitTicketUpdated({
        ticket,
        changes: {},
        formFieldChanges: {
          [formEntityValue.fieldId]: changeEntry,
          [fieldName]: changeEntry,
          [fieldName.toLowerCase()]: changeEntry,
        },
        performedById: this.ctx.userID,
      });

    } catch (error) {
      logger.error('[FormEntityValuesSideEffectHandler] Failed to emit form field event:', {
        entityId,
        operation,
        error: error,
      });
    }
  }

  private async createFormFieldActivity(
    job: SideEffectJobConfig,
    operation: 'insert' | 'update',
  ): Promise<void> {
    const previousValue = job.previousValue as FormEntityValuePreviousValue | undefined;

    try {
      const formEntityValue = await findFormEntityValue(db, { where: { id: job.entityId } });

      if (!formEntityValue || formEntityValue.entityType !== 'TICKET') {
        return;
      }

      const ticket = await db.ticket.findUnique({
        where: { id: formEntityValue.entityId },
        select: { boardId: true, metadata: true },
      });

      if (!ticket) {
        return;
      }
      const activityContext = resolveFormActivityContext(ticket, formEntityValue.contextId);
      if (!activityContext.allowed) {
        return;
      }

      const fieldDefinition = await resolveFieldDefinitionById(db, formEntityValue.fieldId);

      if (!fieldDefinition?.fieldName) {
        return;
      }

      const currentValue = formEntityValue.value;
      const previousRawValue = operation === 'update'
        ? getPreviousFormEntityValue(previousValue)
        : null;
      if (fieldDefinition.fieldType === FormFieldType.DOC) {
        await this.createFileFieldActivity(
          formEntityValue.entityId,
          fieldDefinition.fieldName,
          stringFromFormValue(previousRawValue),
          stringFromFormValue(currentValue),
          activityContext.name,
        );
        return;
      }

      await createTicketCustomFieldActivity({
        ticketId: formEntityValue.entityId,
        fieldName: fieldDefinition.fieldName,
        fieldType: fieldDefinition.fieldType,
        oldValue: previousRawValue,
        newValue: currentValue,
        updatedBy: this.ctx.userID,
        contextName: activityContext.name,
      });
    } catch (error) {
      logger.error('[FormEntityValuesSideEffectHandler] Failed to create form field activity:', {
        entityId: job.entityId,
        operation,
        error: error,
      });
    }
  }

  private async createFileFieldActivity(
    ticketId: string,
    fieldName: string,
    previousAttachmentId: string | null,
    nextAttachmentId: string | null,
    contextName?: string,
  ): Promise<void> {
    if ((previousAttachmentId ?? null) === (nextAttachmentId ?? null)) return;

    const [previousAttachment, nextAttachment] = await Promise.all([
      previousAttachmentId
        ? db.messageAttachment.findUnique({ where: { id: previousAttachmentId } })
        : null,
      nextAttachmentId
        ? db.messageAttachment.findUnique({ where: { id: nextAttachmentId } })
        : null,
    ]);

    const action = previousAttachmentId && nextAttachmentId
      ? 'updated'
      : nextAttachmentId
        ? 'added'
        : 'removed';
    await db.ticketActivity.create({
      data: {
        ticketId,
        updatedBy: this.ctx.userID,
        workspaceId: this.ctx.workspaceId,
        activityType: ActivityType.METADATA,
        value: {
          field: 'stageFormFile',
          fieldName,
          action,
          ...(contextName ? { contextName } : {}),
          ...(previousAttachmentId ? { oldValue: previousAttachmentId } : {}),
          ...(nextAttachmentId ? { newValue: nextAttachmentId } : {}),
          ...(previousAttachment?.originalFilename
            ? { oldFilename: previousAttachment.originalFilename }
            : {}),
          ...(nextAttachment?.originalFilename
            ? { newFilename: nextAttachment.originalFilename }
            : {}),
        },
      },
    });

    if (previousAttachmentId && previousAttachmentId !== nextAttachmentId) {
      await db.messageAttachment.delete({ where: { id: previousAttachmentId } });
    }
  }
}
