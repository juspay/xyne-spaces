import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { guestTicketWhere, isGuestContext } from './channel-access-helper'
import type { Db } from '@/database/db';

export class ExternalStepResponsesACL extends BaseQueryACL<Prisma.ExternalStepResponseWhereInput> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ExternalStepResponseWhereInput> {
    const ctx = this.ctx
    if (isGuestContext(ctx)) {
      return {
        workflowExecution: {
          workflow: {
            ticket: await guestTicketWhere(this.prisma, ctx),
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
