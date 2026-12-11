import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { accessibleTicketWhere, guestTicketWhere, isGuestContext } from './channel-access-helper'
import type { Db } from '@/database/db';

export class TicketDescriptionsACL extends BaseQueryACL<
  Prisma.TicketDescriptionWhereInput,
  Prisma.TicketDescriptionUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.TicketDescriptionWhereInput> {
    const ctx = this.ctx
    if (isGuestContext(ctx)) {
      return {
        workspaceId: ctx.workspaceId,
        ticket: await guestTicketWhere(this.prisma, ctx),
      }
    }

    return { ticket: await accessibleTicketWhere(this.prisma, this.ctx) }
  }

  async getMutateWhere(): Promise<Prisma.TicketDescriptionWhereInput> {
    const ctx = this.ctx
    if (isGuestContext(ctx)) {
      return {
        workspaceId: this.ctx.workspaceId,
        ticket: await guestTicketWhere(this.prisma, ctx),
      }
    }

    return { ticket: await accessibleTicketWhere(this.prisma, this.ctx) }
  }


  async canCreate(data: Prisma.TicketDescriptionUncheckedCreateInput): Promise<boolean> {
    if (data.workspaceId !== this.ctx.workspaceId) return false

    const ticket = await this.prisma.ticket.findFirst({
      where: { ...(await accessibleTicketWhere(this.prisma, this.ctx)), id: data.ticketId },
      select: { id: true },
    })
    if (ticket !== null) return true

    if (!isGuestContext(this.ctx)) return false
    const guestTicket = await this.prisma.ticket.findFirst({
      where: { id: data.ticketId, ...(await guestTicketWhere(this.prisma, this.ctx)) },
      select: { id: true },
    })
    return guestTicket !== null
  }
}
