import { Prisma, PrismaClient } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { guestTicketWhere, isGuestContext } from './channel-access-helper'

export class PullRequestsACL extends BaseQueryACL<
  Prisma.PullRequestsWhereInput,
  Prisma.PullRequestsUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: PrismaClient) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.PullRequestsWhereInput | null> {
    if (isGuestContext(this.ctx)) {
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
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.PullRequestsWhereInput> {
    return { workspaceId: this.ctx.workspaceId }
  }

}
