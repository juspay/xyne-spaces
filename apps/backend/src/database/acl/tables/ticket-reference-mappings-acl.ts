import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { accessibleTicketWhere, getAccessibleTicketIds, isGuestContext, writableTicketWhere } from './channel-access-helper'
import type { Db } from '@/database/db';

export class TicketReferenceMappingsACL extends BaseQueryACL<
  Prisma.TicketReferenceMappingWhereInput,
  Prisma.TicketReferenceMappingUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.TicketReferenceMappingWhereInput> {
    const ctx = this.ctx
    if (isGuestContext(ctx)) {
      const ticketIds = await getAccessibleTicketIds(this.prisma, this.ctx.userId, this.ctx)

      return {
        OR: [
          { sourceTicketId: { in: ticketIds } },
          { targetTicketId: { in: ticketIds } },
        ],
      }
    }

    return {
      sourceTicket: await accessibleTicketWhere(this.prisma, this.ctx),
    }
  }

  async getMutateWhere(): Promise<Prisma.TicketReferenceMappingWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
      sourceTicket: await writableTicketWhere(this.prisma, this.ctx),
    }
  }

  async canCreate(data: Prisma.TicketReferenceMappingUncheckedCreateInput): Promise<boolean> {
    if (data.workspaceId !== this.ctx.workspaceId) return false
    const ticket = await this.prisma.ticket.findFirst({
      where: { AND: [{ id: data.sourceTicketId }, await writableTicketWhere(this.prisma, this.ctx)] },
      select: { id: true },
    })
    return ticket !== null
  }
}
