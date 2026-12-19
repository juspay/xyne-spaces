import { MessageDirection } from '@xyne/shared';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import type { PostprocessContext } from '@/integrations/core/types';
import { backdateConversationToMessage } from '@/integrations/core/backdateConversation';
import { createTicketCustomFieldActivity } from '@/services/ticketCustomFieldActivityService';
import { logger } from '@/utils/logger';
import { xDeskAccounts } from './deskAccounts';
import { MetaPostprocessor } from '../shared/metaPostprocessor';

const TAG = '[XPostprocessor]';

/**
 * Shared social behaviour (custom fields, reopen on a new inbound message), plus what X needs for
 * later messages of a ticket:
 * - the custom fields (e.g. X Post Link) always describe the newest message, and each change is
 *   logged in the ticket's activity, the only place the earlier links are kept;
 * - a backdate: X messages that arrive out of order (a gap repair that had to retry, a manual
 *   fetch) can append a message older than its ticket, which then moves back to that real first
 *   message.
 */
export class XPostprocessor extends MetaPostprocessor {
  constructor() {
    super(TAG);
  }

  async process(context: PostprocessContext): Promise<void> {
    const { metadata, emailData, ticketCustomFields } = context.normalizedData;
    if (context.isNew || !ticketCustomFields?.length) {
      await super.process(context);
    } else if (await this.hasNewerMessage(context)) {
      await super.process({ ...context, normalizedData: { ...context.normalizedData, ticketCustomFields: [] } });
    } else {
      const before = await this.ticketFields(context.conversationId);
      await super.process(context);
      if (before) await this.logFieldChanges(context.conversationId, before, ticketCustomFields);
    }

    // A message that created its ticket already dated it; desk replies are never older than their
    // ticket; content updates keep their original time.
    if (context.isNew || metadata.isReply || emailData?.updateExisting || !(metadata.timestamp instanceof Date)) return;
    try {
      await backdateConversationToMessage(context.conversationId, metadata.timestamp);
    } catch (error) {
      logger.warn(`${TAG} Backdate failed`, { conversationId: context.conversationId, error: String(error) });
    }
  }

  /**
   * Whether the ticket's thread already has a newer customer message, received by any account of
   * the desk (X rows carry the event's own time).
   */
  private async hasNewerMessage({ sourceId, normalizedData }: PostprocessContext): Promise<boolean> {
    try {
      const source = await db.externalSource.findUnique({ where: { id: sourceId }, select: { channelId: true } });
      const accounts = await xDeskAccounts(source?.channelId ?? null);
      const newer = await db.externalMessage.findFirst({
        where: {
          externalSourceId: { in: accounts.map((a) => a.id) },
          externalThreadId: normalizedData.externalThreadId,
          direction: MessageDirection.INCOMING,
          createdAt: { gt: normalizedData.metadata.timestamp },
        },
        select: { id: true },
      });
      return !!newer;
    } catch (error) {
      logger.warn(`${TAG} Could not check for a newer message`, { sourceId, error: String(error) });
      return false;
    }
  }

  private async ticketFields(conversationId: string) {
    try {
      const ticket = await db.ticket.findFirst({ where: { conversationId }, select: { id: true, createdBy: true } });
      if (!ticket) return undefined;
      return { ticket, values: await repositories.forms.getFormEntityValuesByEntityId(ticket.id, 'TICKET') };
    } catch (error) {
      logger.warn(`${TAG} Could not read ticket fields`, { conversationId, error: String(error) });
      return undefined;
    }
  }

  private async logFieldChanges(
    conversationId: string,
    { ticket, values: before }: NonNullable<Awaited<ReturnType<XPostprocessor['ticketFields']>>>,
    written: NonNullable<PostprocessContext['normalizedData']['ticketCustomFields']>,
  ): Promise<void> {
    try {
      const fieldTypes = new Map(written.map((field) => [field.fieldName, field.fieldType]));
      const after = await repositories.forms.getFormEntityValuesByEntityId(ticket.id, 'TICKET');
      for (const [fieldName, newValue] of Object.entries(after)) {
        const oldValue: unknown = before[fieldName];
        // A first value is not a change; unchanged values are skipped by the service.
        const fieldType = fieldTypes.get(fieldName);
        if (!fieldName.startsWith('X ') || oldValue === undefined || !fieldType) continue;
        // The customer is not a workspace user: attributed to the ticket's creator.
        await createTicketCustomFieldActivity({ ticketId: ticket.id, fieldName, fieldType, oldValue, newValue, updatedBy: ticket.createdBy });
      }
    } catch (error) {
      logger.warn(`${TAG} Could not log field changes`, { conversationId, error: String(error) });
    }
  }
}
