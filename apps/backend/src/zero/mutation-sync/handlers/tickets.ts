import type { Transaction } from '@rocicorp/zero';
import { Schema } from '@xyne/shared';
import { ticketMdTemplate } from '@xyne/spec';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { zql } from '../../queries';
import { unreadableTransaction } from '../../unreadableTransaction';
import { BaseMutationSyncHandler } from '../base-handler';
import { composeParentSubTicketsMd, syncTicketRelatives } from '../conversationMd';

type TicketArgs = {
  id?: string;
  ticketId?: string;
} | undefined;

type TicketPreviousValue = {
  id?: string;
  conversationId?: string;
  workspaceId?: string;
} | undefined;

export class TicketsMutationSyncHandler extends BaseMutationSyncHandler {
  async onInsert(args: unknown, tx: Transaction<Schema>): Promise<void> {
    await updateTicketMd(args, tx);
  }

  async onUpdate(args: unknown, tx: Transaction<Schema>): Promise<void> {
    await updateTicketMd(args, tx);
  }

  async onDelete(
    _args: unknown,
    tx: Transaction<Schema>,
    previousValue?: unknown
  ): Promise<void> {
    const previous = previousValue as TicketPreviousValue;
    const conversationId = previous?.conversationId;
    if (!conversationId) return;

    await tx.mutate.conversations.update({
      conversationId,
      ticket_md: null,
    });

    if (previous?.id && previous.workspaceId) {
      await composeParentSubTicketsMd(unreadableTransaction(tx, previous.workspaceId), previous.id);
    }
  }
}

/**
 * Rebuilds `conversation.ticket_md`, the ticket card snapshot, through compose: it carries the
 * ticket's description, which is sealed, so it is built by the encryption service from the sealed
 * value and stored encrypted once (ticketMdTemplate). Written only when it changed.
 */
const updateTicketMd = async (args: unknown, tx: Transaction<Schema>): Promise<void> => {
  const typedArgs = args as TicketArgs;
  const ticketId = typedArgs?.id || typedArgs?.ticketId;
  if (!ticketId) return;

  const plainTicket = await tx.run(zql.tickets.where('id', ticketId).one());
  if (!plainTicket?.conversationId || !plainTicket.workspaceId) return;
  const sealedTx = unreadableTransaction(tx, plainTicket.workspaceId);
  const ticket = await sealedTx.run(zql.tickets.where('id', ticketId).one());
  if (!ticket?.conversationId) return;

  const conversation = await sealedTx.run(
    zql.conversations.where('conversationId', ticket.conversationId).one()
  );
  if (!conversation) return;

  const result = await composeSafe(
    {
      template: ticketMdTemplate,
      inputs: {
        id: ticket.id,
        title: ticket.title,
        description: ticket.description ?? null,
        statusV2: ticket.statusV2,
        priority: ticket.priority,
        assignedTo: ticket.assignedTo ?? null,
        createdBy: ticket.createdBy,
        createdAt: ticket.createdAt,
        eta: ticket.eta ?? null,
        xyneId: ticket.xyneId,
        stageName: ticket.stageName,
        ticketType: ticket.ticketType ?? null,
        channelId: ticket.channelId,
        conversationId: ticket.conversationId,
      },
      current: conversation.ticket_md ?? null,
    },
    { workspaceId: plainTicket.workspaceId },
  );
  if (!result.unchanged) {
    await sealedTx.mutate.conversations.update({
      conversationId: ticket.conversationId,
      ticket_md: result.value,
    });
  }

  await syncTicketRelatives(sealedTx, ticket.id);
};
