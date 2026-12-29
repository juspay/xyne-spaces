import type { DeleteID, InsertValue, Transaction, UpdateValue, UpsertValue } from '@rocicorp/zero';
import { ChannelVisibility, Schema } from '@xyne/shared';
import { BaseACL } from '../core/base-acl';
import { MutationACLError, type TableSchema } from '../core/types';
import { assertWorkspaceMatch } from '../core/workspace-match';
import { zql } from '../../queries';

export class TicketStageRequestsACL extends BaseACL<'ticket_stage_requests'> {

  // Gate on the ticket's own channel (PUBLIC or participant), mirroring
  // TicketAssignmentsACL.verifyTicketAccess / TicketsACL reads.
  private async verifyTicketAccess(ticketId: string, tx: Transaction<Schema>): Promise<void> {
    const accessible = await tx.run(
      zql.tickets
        .where('id', ticketId)
        .where('workspaceId', this.ctx.workspaceId)
        .whereExists('channel', (channel) =>
          channel.where(({ or, cmp, exists }) =>
            or(
              cmp('visibility', ChannelVisibility.PUBLIC),
              exists('participants', (participants) => participants.where('userId', this.ctx.userID))
            )
          )
        )
        .one()
    );
    if (!accessible) {
      throw new MutationACLError('Ticket stage request failed: you do not have access to the ticket\'s channel', 'ticket_stage_requests');
    }
  }

  // The review comment message is inserted after this row, so a missing message is allowed; another workspace's is not.
  private async verifyCommentMessageNotForeign(messageId: string | null | undefined, tx: Transaction<Schema>): Promise<void> {
    if (!messageId) return;
    const message = await tx.run(zql.messages.where('messageId', messageId).one());
    if (message && message.workspaceId !== this.ctx.workspaceId) {
      throw new MutationACLError('Ticket stage request failed: comment message not found in this workspace', 'ticket_stage_requests');
    }
  }

  // Queries join the form by id with no workspace filter. A missing form is allowed; another workspace's is not.
  private async verifyFormNotForeign(formId: string | null | undefined, tx: Transaction<Schema>): Promise<void> {
    if (!formId) return;
    const form = await tx.run(zql.forms.where('id', formId).one());
    if (form && form.workspaceId !== this.ctx.workspaceId) {
      throw new MutationACLError('Ticket stage request failed: form not found in this workspace', 'ticket_stage_requests');
    }
  }

  // The ids come from the client: the actor is the caller, and the stage is one of this workspace.
  private async verifyActorAndStage(
    args: { updatedBy?: string | null; reviewedBy?: string | null; stageId?: string },
    tx: Transaction<Schema>,
  ): Promise<void> {
    for (const actorId of [args.updatedBy, args.reviewedBy]) {
      if (actorId != null && actorId !== this.ctx.userID) {
        throw new MutationACLError('Ticket stage request failed: you can only act as yourself', 'ticket_stage_requests');
      }
    }
    if (args.stageId === undefined) return;
    const stage = await tx.run(zql.stages.where('id', args.stageId).one());
    if (!stage || stage.workspaceId !== this.ctx.workspaceId) {
      throw new MutationACLError('Ticket stage request failed: stage not found in this workspace', 'ticket_stage_requests');
    }
  }

  async canInsert(args: InsertValue<TableSchema<'ticket_stage_requests'>>, tx: Transaction<Schema>): Promise<void> {
    await this.verifyCommentMessageNotForeign(args.reviewerCommentMessageId, tx);
    await this.verifyFormNotForeign(args.formId, tx);
    await this.verifyActorAndStage(args, tx);
    assertWorkspaceMatch(this.ctx, args.workspaceId as string, 'ticket_stage_requests');
    await this.verifyTicketAccess(args.ticketId, tx);
  }

  async canUpdate(args: UpdateValue<TableSchema<'ticket_stage_requests'>>, tx: Transaction<Schema>): Promise<void> {
    await this.verifyCommentMessageNotForeign(args.reviewerCommentMessageId, tx);
    await this.verifyFormNotForeign(args.formId, tx);
    await this.verifyActorAndStage(args, tx);
    const row = await tx.run(zql.ticket_stage_requests.where('id', args.id).one());
    if (!row) {
      throw new MutationACLError('Ticket stage request update failed: request does not exist', 'ticket_stage_requests');
    }
    assertWorkspaceMatch(this.ctx, row.workspaceId, 'ticket_stage_requests');
    await this.verifyTicketAccess(row.ticketId, tx);
    // ticketId can be repointed on update — re-verify access to the new ticket too.
    if (args.ticketId !== undefined) {
      await this.verifyTicketAccess(args.ticketId, tx);
    }
  }

  async canDelete(args: DeleteID<TableSchema<'ticket_stage_requests'>>, tx: Transaction<Schema>): Promise<void> {
    const row = await tx.run(zql.ticket_stage_requests.where('id', args.id).one());
    if (!row) {
      throw new MutationACLError('Ticket stage request delete failed: request does not exist', 'ticket_stage_requests');
    }
    assertWorkspaceMatch(this.ctx, row.workspaceId, 'ticket_stage_requests');
    await this.verifyTicketAccess(row.ticketId, tx);
  }

  async canUpsert(args: UpsertValue<TableSchema<'ticket_stage_requests'>>, tx: Transaction<Schema>): Promise<void> {
    await this.verifyCommentMessageNotForeign(args.reviewerCommentMessageId, tx);
    await this.verifyFormNotForeign(args.formId, tx);
    await this.verifyActorAndStage(args, tx);
    // On an existing row, require the stored row to belong to the caller's workspace
    // (mirrors canUpdate); on a new row, enforce the caller's workspace.
    const existing = await tx.run(zql.ticket_stage_requests.where('id', args.id).one());
    if (existing) {
      assertWorkspaceMatch(this.ctx, existing.workspaceId, 'ticket_stage_requests');
      await this.verifyTicketAccess(existing.ticketId, tx);
      // ticketId can be repointed here too — re-verify access to the new ticket, as canUpdate does.
      if (args.ticketId !== existing.ticketId) {
        await this.verifyTicketAccess(args.ticketId, tx);
      }
      return;
    }
    assertWorkspaceMatch(this.ctx, args.workspaceId as string, 'ticket_stage_requests');
    await this.verifyTicketAccess(args.ticketId, tx);
  }
}
