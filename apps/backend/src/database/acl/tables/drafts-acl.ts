import { Prisma } from '@prisma/client'
import { BaseQueryACL } from '../base-acl'

/**
 * ACL for chat-message drafts. A draft is private to the person writing it, so a
 * user only ever sees THEIR OWN drafts (DraftMessage.userId).
 */
export class DraftMessagesACL extends BaseQueryACL<Prisma.DraftMessageWhereInput> {
  async getWhereClause(): Promise<Prisma.DraftMessageWhereInput> {
    // Fail closed: a missing userId must never collapse to an unscoped (match-all)
    // filter — that would expose every user's private drafts.
    if (!this.ctx.userId) throw new Error('DraftMessagesACL: userId is required')
    return { userId: this.ctx.userId }
  }

  /** Same scope as reads: without this the base default lets any workspace member
   *  update or delete a draft they cannot see. */
  async getMutateWhere(): Promise<Prisma.DraftMessageWhereInput> {
    if (!this.ctx.userId) throw new Error('DraftMessagesACL: userId is required')
    return { workspaceId: this.ctx.workspaceId, userId: this.ctx.userId }
  }
}

/**
 * ACL for scheduled messages: the creator's own (ScheduledMessage.createdBy), plus every scheduled
 * message in a channel the caller is ADMIN of. A channel admin manages the channel's scheduled
 * sends; the controller's checkMutatePermission adds the finer rule (only the creator may edit
 * while they are still a channel admin). ScheduledMessage has no Channel relation, so the admin
 * channels are a separate lookup.
 */
export class ScheduledMessagesACL extends BaseQueryACL<Prisma.ScheduledMessageWhereInput> {
  async getWhereClause(): Promise<Prisma.ScheduledMessageWhereInput> {
    if (!this.ctx.userId) throw new Error('ScheduledMessagesACL: userId is required')
    return this.ownOrAdministeredChannels()
  }

  async getMutateWhere(): Promise<Prisma.ScheduledMessageWhereInput> {
    if (!this.ctx.userId) throw new Error('ScheduledMessagesACL: userId is required')
    return { workspaceId: this.ctx.workspaceId, ...(await this.ownOrAdministeredChannels()) }
  }

  private async ownOrAdministeredChannels(): Promise<Prisma.ScheduledMessageWhereInput> {
    const adminOf = await this.prisma.channelParticipant.findMany({
      where: { userId: this.ctx.userId, role: 'ADMIN' },
      select: { channelId: true },
    })
    if (adminOf.length === 0) return { createdBy: this.ctx.userId }
    return {
      OR: [{ createdBy: this.ctx.userId }, { channelId: { in: adminOf.map((p) => p.channelId) } }],
    }
  }
}

/**
 * ACL for Desk email-reply drafts. Scoped to the owner (EmailDraft.userId).
 * EmailDraft.userId is nullable — auto-generated drafts with no owner are
 * excluded, which is the correct behaviour for a personal "my drafts" view.
 */
export class EmailDraftsACL extends BaseQueryACL<Prisma.EmailDraftWhereInput> {
  async getWhereClause(): Promise<Prisma.EmailDraftWhereInput> {
    // EmailDraft.userId is nullable; guarding here also stops a null/empty ctx
    // userId from producing an unscoped filter.
    if (!this.ctx.userId) throw new Error('EmailDraftsACL: userId is required')
    return { userId: this.ctx.userId }
  }
}
