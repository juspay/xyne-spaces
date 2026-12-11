import { Prisma, PrismaClient } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { guestTicketWhere, isGuestContext } from './channel-access-helper'

export class ExternalStepResponsesACL extends BaseQueryACL<Prisma.ExternalStepResponseWhereInput> {
  constructor(ctx: ACLContext, prisma: PrismaClient) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ExternalStepResponseWhereInput> {
    const ctx = this.ctx
    if (isGuestContext(ctx)) {
      const guestTicket = await guestTicketWhere(this.prisma, this.ctx)

      return {
        workflowExecution: {
          workflow: {
            ticket: guestTicket,
          },
        },
      }
    }

    return {
      workflowExecution: {
        workflow: {
          ticket: {
            project: { workspaceId: this.ctx.workspaceId },
            channel: {
              OR: [
                { visibility: 'PUBLIC' },
                { participants: { some: { userId: this.ctx.userId } } },
              ],
            },
          },
        },
      },
    }
  }
}
