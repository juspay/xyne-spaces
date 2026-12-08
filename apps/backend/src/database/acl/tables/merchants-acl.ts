import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class MerchantsACL extends BaseQueryACL<
  Prisma.MerchantWhereInput,
  Prisma.MerchantUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  // Shared reference catalog, readable by all authenticated users.
  async getWhereClause(): Promise<Prisma.MerchantWhereInput | null> {
    return null
  }

  async getMutateWhere(): Promise<Prisma.MerchantWhereInput> {
    return {}
  }

  async canCreate(_data: Prisma.MerchantUncheckedCreateInput): Promise<boolean> {
    return true
  }
}
