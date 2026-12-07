import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class LookupValuesACL extends BaseQueryACL<
  Prisma.LookupValueWhereInput,
  Prisma.LookupValueUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  // Shared reference data for form-field dropdowns.
  async getWhereClause(): Promise<Prisma.LookupValueWhereInput | null> {
    return null
  }

  async getMutateWhere(): Promise<Prisma.LookupValueWhereInput> {
    return {}
  }

  async canCreate(_data: Prisma.LookupValueUncheckedCreateInput): Promise<boolean> {
    return true
  }
}
