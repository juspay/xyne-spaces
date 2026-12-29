import { Prisma } from '@prisma/client'
import { BaseQueryACL } from '../base-acl'
import { denyGuestWhere, isGuestContext } from './channel-access-helper'

export class WorkflowTemplatesACL extends BaseQueryACL<
  Prisma.WorkflowTemplateWhereInput,
  Prisma.WorkflowTemplateUncheckedCreateInput
> {
  async getWhereClause(): Promise<Prisma.WorkflowTemplateWhereInput> {
    if (isGuestContext(this.ctx)) return denyGuestWhere('id')
    return { workspaceId: this.ctx.workspaceId }
  }

  async getMutateWhere(): Promise<Prisma.WorkflowTemplateWhereInput> {
    return this.getWhereClause()
  }

  async canCreate(data: Prisma.WorkflowTemplateUncheckedCreateInput): Promise<boolean> {
    return !isGuestContext(this.ctx) && data.workspaceId === this.ctx.workspaceId
  }
}
