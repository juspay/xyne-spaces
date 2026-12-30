import { transaction } from '../base';
import { TicketRepository } from '@/database/repositories/ticketRepository';
import { pushVespaJobForTicket } from '@/apps/core/ticketutils';
import { FormFieldChanges } from '@/automations/triggers/ticket-updated.trigger';
import { logger } from '@/utils/logger';
import { assertFormFieldType, TicketPriority, FormEntityType } from '@xyne/shared';
import { composeTicketMd } from '@/utils/ticketMd';
import { generateTicketId } from '@/bypassAcl/transactions/ticketIdService';
import { createFormEntityValues } from '@/database/repositories/formEntityValueRepository';
import { resolveFieldDefinitionsByIds } from '@/utils/fieldDefinition';
import type { Db } from '@/database/db';

export function createTicketWithConversationTx(prisma: Db, projectId: string, ticketRepository: TicketRepository, title: string, description: string, userId: string, assignedTo: string | undefined, userGroupId: string | undefined, finalConversationId: string, channelId: string, workspaceId: string, boardId: string, priority: TicketPriority | undefined, stageName: string | undefined, eta: Date | undefined, ticketType: string | undefined, formFieldChanges: FormFieldChanges | undefined, customFieldValues: { formId: string; contextId: string; fieldValues: { fieldId: string; fieldValue: string; fieldName?: string | undefined; value?: any; textHash?: string; }[]; } | undefined) {
  return transaction(['Board', 'Conversation', 'FormEntityValues', 'Project', 'Stage', 'StageTransition', 'Ticket', 'TicketActivity', 'TicketDescription', 'TicketStageEta', 'TicketTag'], 'createTicketWithConversation: ticket creation with sequence allocation, conversation link, and custom fields must commit atomically; tx is not ACL-wrapped', prisma, async (tx) => {
    // Generate xyneId using project-scoped format
    const xyneId = await generateTicketId(tx, projectId);
    // Create ticket using repository
    const createdTicket = await ticketRepository.createTicket({
      title,
      description,
      createdBy: userId,
      updatedBy: userId,
      assignedTo,
      userGroupId,
      conversationId: finalConversationId,
      channelId,
      projectId,
      workspaceId,
      boardId,
      priority: priority || TicketPriority.LOW,
      xyneId,
      stageName,
      eta,
      ticketType,
      formFieldChanges,
    }, tx);

    pushVespaJobForTicket(createdTicket.id, userId, workspaceId || undefined).catch(error => {
      logger.error(`[CREATE-TICKET] Error pushing Vespa job for ticket ${createdTicket.id}:`, error);
    });

     const ticketMd = await composeTicketMd(createdTicket);

     // Update conversation with ticketId and ticket_md
     await tx.conversation.update({
       where: { conversationId: finalConversationId },
       data: { ticketId: createdTicket.id, ticket_md: ticketMd },
     });

    if (customFieldValues && customFieldValues.fieldValues.length > 0) {
      const definitions = await resolveFieldDefinitionsByIds(
        tx,
        customFieldValues.fieldValues.map(fieldValue => fieldValue.fieldId),
      );
      await createFormEntityValues(
        tx,
        customFieldValues.fieldValues.map(fieldValue => ({
          formId: customFieldValues.formId,
          entityId: createdTicket.id,
          entityType: FormEntityType.TICKET,
          fieldId: fieldValue.fieldId,
          contextId: customFieldValues.contextId,
          fieldType: assertFormFieldType(definitions.get(fieldValue.fieldId)?.fieldType, fieldValue.fieldId),
          value: fieldValue.value,
          textHash: fieldValue.textHash,
          workspaceId,
        })),
      );
    }

    return createdTicket;
  });
}
