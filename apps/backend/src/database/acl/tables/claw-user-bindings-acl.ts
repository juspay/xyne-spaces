import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

/**
 * A Claw user binding (auth/core/tokens/claw/passkeyVouch.ts) belongs to one person (org member), not to a
 * workspace: the person sees and binds only their own. A binding is never moved, so no
 * updates or deletes.
 */
export class ClawUserBindingsACL extends BaseQueryACL<
  Prisma.ClawUserBindingWhereInput,
  Prisma.ClawUserBindingUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ClawUserBindingWhereInput> {
    return { orgMemberId: this.ctx.memberId ?? '' }
  }

  async getMutateWhere(): Promise<Prisma.ClawUserBindingWhereInput> {
    return { orgMemberId: '' }
  }

  async canCreate(data: Prisma.ClawUserBindingUncheckedCreateInput): Promise<boolean> {
    return !!this.ctx.memberId && data.orgMemberId === this.ctx.memberId
  }
}
