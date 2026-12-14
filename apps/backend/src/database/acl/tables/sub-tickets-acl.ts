import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { accessibleTicketWhere, guestTicketWhere, isGuestContext } from './channel-access-helper'
import type { Db } from '@/database/db';

export class SubTicketsACL extends BaseQueryACL<
  Prisma.SubTicketWhereInput,
  Prisma.SubTicketUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.SubTicketWhereInput> {
    if (isGuestContext(this.ctx)) {
      const guestTicket = await guestTicketWhere(this.prisma, this.ctx)

      return {
        OR: [
          { mappedTicket: guestTicket },
          { ticketMappings: { some: { ticket: guestTicket } } },
        ],
      }
    }

    // SubTicket holds its own title/description. Reachable through either end; createSubTicket
    // writes the parent mapping in the same transaction, so every row has one.
    const accessible = await accessibleTicketWhere(this.prisma, this.ctx)

    return {
      workspaceId: this.ctx.workspaceId,
      OR: [
        { mappedTicket: accessible },
        { ticketMappings: { some: { ticket: accessible } } },
      ],
    }
  }

  async getMutateWhere(): Promise<Prisma.SubTicketWhereInput> {
    const arms: Prisma.SubTicketWhereInput[] = [
      { mappedTicketId: null },
      {
        mappedTicket: {
          channel: {
            OR: [
              {
                visibility: 'PRIVATE',
                participants: { some: { userId: this.ctx.userId } },
              },
              {
                visibility: 'PUBLIC',
                project: {
                  channels: {
                    some: {
                      visibility: 'PUBLIC',
                      participants: { some: { userId: this.ctx.userId } },
                    },
                  },
                },
              },
            ],
          },
        },
      },
    ]

    if (isGuestContext(this.ctx)) {
      const guestTicket = await guestTicketWhere(this.prisma, this.ctx)

      arms.push(
        { mappedTicket: guestTicket },
        { ticketMappings: { some: { ticket: guestTicket } } }
      )
    }

    return {
      workspaceId: this.ctx.workspaceId,
      OR: arms,
    }
  }

  async canCreate(data: Prisma.SubTicketUncheckedCreateInput): Promise<boolean> {
    return data.workspaceId === this.ctx.workspaceId
  }
}
