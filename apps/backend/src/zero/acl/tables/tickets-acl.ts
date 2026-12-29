import type { DeleteID, InsertValue, Transaction, UpdateValue, UpsertValue } from '@rocicorp/zero';
import {
    MutationACLError,
    type QueryContext,
  type TableSchema,
} from '../core/types';
import { Schema, UserStatus } from '@xyne/shared'
import { BaseACL } from '../core/base-acl';
import { zql } from '../../queries';
import { hasGuestTicketAccess } from '../core/guest-access';
import { getUserGroupInWorkspaceOrThrow } from './user-groups-acl';
import type { AnyTransaction } from '../../unreadableTransaction';

/**
 * The workspace/guest/participant write gate TicketACl.canUpdate applies,
 * exported so code paths that write outside a zero mutation (e.g. the lazy
 * flow SKIPPED stage repair) can authorize BEFORE writing with the exact same
 * checks instead of a copy.
 */
export async function assertTicketUpdateAccess(
    ctx: QueryContext,
    tx: AnyTransaction,
    ticket: { workspaceId: string; channelId: string; projectId: string },
): Promise<void> {
    if (ticket.workspaceId !== ctx.workspaceId) {
        throw new MutationACLError('Ticket not found in this workspace', 'tickets');
    }
    if (ctx.role === 'GUEST') {
        const hasAccess = await hasGuestTicketAccess(ctx, tx, ticket);
        if (!hasAccess) {
            throw new MutationACLError('Ticket update failed: guest does not have access to this ticket', 'tickets');
        }
        return;
    }
    const isParticipant = await tx
        .run(
        zql.channels
        .where('projectId', ticket.projectId)
        .whereExists('participants', (participants) => {
            return participants.where('userId', ctx.userID)
        })
        .one());

    if (!isParticipant) {
        throw new MutationACLError('Ticket update failed: you must be a project participant to update tickets', 'tickets');
    }
}

export class TicketACl extends BaseACL<'tickets'> {

    private async verifyGuestScope(
        tx: Transaction<Schema>,
        ticket: { workspaceId: string; channelId: string; projectId: string },
    ): Promise<void> {
        if (this.ctx.role !== 'GUEST') return;
        const hasAccess = await hasGuestTicketAccess(this.ctx, tx, ticket);
        if (!hasAccess) {
            throw new MutationACLError('Ticket update failed: guest does not have access to this ticket', 'tickets');
        }
    }

    private async verifyBoardInWorkspace(boardId: string, tx: Transaction<Schema>): Promise<void> {
        const board = await tx.run(zql.boards.where('id', boardId).one());
        if (!board || board.workspaceId !== this.ctx.workspaceId) {
            throw new MutationACLError('Ticket board not found in this workspace', 'tickets');
        }
    }

    async canInsert(args: InsertValue<TableSchema<'tickets'>>, tx: Transaction<Schema>): Promise<void> {
        if (args.workspaceId !== this.ctx.workspaceId) {
            throw new MutationACLError('Ticket not found in this workspace', 'tickets');
        }
        if (args.boardId) {
            await this.verifyBoardInWorkspace(args.boardId, tx);
        }

        const channel = await tx.run(zql.channels.where('id', args.channelId).one());
        if (channel?.isArchived) {
            throw new MutationACLError('Ticket insert failed: cannot create tickets in archived channel', 'tickets');
        }

        await this.verifyGuestScope(tx, {
            workspaceId: args.workspaceId,
            channelId: args.channelId,
            projectId: args.projectId,
        });
        if (this.ctx.role === 'GUEST') return;

        const isParticipant = await tx
            .run(
            zql.channels
            .where('projectId', args.projectId)
            .whereExists('participants', (participants) => {
                return participants.where('userId', this.ctx.userID)
            })
            .one());

        if (!isParticipant) {
            throw new MutationACLError('Ticket insert failed: you must be a project participant to create tickets', 'tickets');
        }

    }

    async canUpdate(args: UpdateValue<TableSchema<'tickets'>>, tx: Transaction<Schema>): Promise<void> {
        const ticket = await tx.run(zql.tickets.where('id', args.id).one());
        if (!ticket) {
            throw new MutationACLError('Ticket update failed: ticket does not exist', 'tickets');
        }
        await assertTicketUpdateAccess(this.ctx, tx, ticket);

        if (ticket.isArchived && args.isArchived === false) {
            throw new MutationACLError('Ticket update failed: cannot unarchive ticket - archival is permanent', 'tickets');
        }

        if (ticket.isArchived) {
            throw new MutationACLError('Ticket update failed: cannot update archived ticket', 'tickets');
        }
        if (args.userGroupId && args.userGroupId !== ticket.userGroupId) {
            await getUserGroupInWorkspaceOrThrow(args.userGroupId, this.ctx.workspaceId, tx);
        }
        if (args.boardId && args.boardId !== ticket.boardId) {
            await this.verifyBoardInWorkspace(args.boardId, tx);
        }

        // The assignee must be an active (non-left) user of this workspace.
        if (args.assignedTo) {
            const assignee = await tx.run(
                zql.users
                    .where('id', args.assignedTo as string)
                    .where('workspaceId', this.ctx.workspaceId)
                    .where('status', UserStatus.ACTIVE)
                    .where('leftAt', 'IS', null)
                    .one()
            );
            if (!assignee) {
                throw new MutationACLError('Ticket update failed: assignee must be an active user in this workspace', 'tickets');
            }
        }
    }

    async canDelete(_args: DeleteID<TableSchema<'tickets'>>, _tx: Transaction<Schema>): Promise<void> {
        throw new MutationACLError('Ticket delete failed: tickets cannot be deleted, use status changes instead', 'tickets');
    }

    async canUpsert(_args: UpsertValue<TableSchema<'tickets'>>, _tx: Transaction<Schema>): Promise<void> {
        throw new MutationACLError('Ticket upsert failed: use insert or update operations separately', 'tickets');
    }
}
