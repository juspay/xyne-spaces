import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class WorkflowStepsACL extends BaseQueryACL<Prisma.WorkflowStepWhereInput> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.WorkflowStepWhereInput> {
    return {
      workflowExecution: {
        workflow: {
          workspaceId: this.ctx.workspaceId,
        },
      },
    }
  }
}
