import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { hasResourceAdminAccess } from '../admin-access'
import { getGuestAccessibleFormIds, isGuestContext } from './channel-access-helper'
import type { Db } from '@/database/db';

export class FormFieldsACL extends BaseQueryACL<
  Prisma.FormFieldsWhereInput,
  Prisma.FormFieldsUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.FormFieldsWhereInput> {
    const ctx = this.ctx
    if (isGuestContext(ctx)) {
      const formIds = await getGuestAccessibleFormIds(this.prisma, ctx.workspaceId, this.ctx.userId)

      return { workspaceId: ctx.workspaceId, formId: { in: formIds } }
    }

      return { workspaceId: this.ctx.workspaceId }
  }

  async getMutateWhere(): Promise<Prisma.FormFieldsWhereInput> {
    return { workspaceId: this.ctx.workspaceId }
  }

  async canCreate(data: Prisma.FormFieldsUncheckedCreateInput): Promise<boolean> {
    if (await hasResourceAdminAccess(this.prisma, this.ctx.userId, 'FORMS')) {
      return true
    }
    const form = await this.prisma.form.findFirst({
      where: { id: data.formId, workspaceId: this.ctx.workspaceId },
      select: { id: true },
    })
    return form !== null
  }
}
