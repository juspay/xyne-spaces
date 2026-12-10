import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { accessibleTicketWhere, getAccessibleTicketIds, isGuestContext, writableTicketWhere } from './channel-access-helper'
import type { Db } from '@/database/db';

export class TicketTagsACL extends BaseQueryACL<
  Prisma.TicketTagWhereInput,
  Prisma.TicketTagUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.TicketTagWhereInput> {
    const ctx = this.ctx
    if (isGuestContext(ctx)) {
      const ticketIds = await getAccessibleTicketIds(this.prisma, this.ctx.userId, this.ctx)

      return {
        ticketId: { in: ticketIds },
      }
    }

    return {
      ticket: await accessibleTicketWhere(this.prisma, this.ctx),
    }
  }

  async getMutateWhere(): Promise<Prisma.TicketTagWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
      ticket: await writableTicketWhere(this.prisma, this.ctx),
    }
  }

  async canCreate(data: Prisma.TicketTagUncheckedCreateInput): Promise<boolean> {
    if (data.workspaceId !== this.ctx.workspaceId) return false
    const ticket = await this.prisma.ticket.findFirst({
      where: { AND: [{ id: data.ticketId }, await writableTicketWhere(this.prisma, this.ctx)] },
      select: { id: true },
    })
    return ticket !== null
  }
}
