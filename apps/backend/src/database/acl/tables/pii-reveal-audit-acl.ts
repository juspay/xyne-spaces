import { Prisma } from '@prisma/client'
import { BaseQueryACL } from '../base-acl'

/**
 * The reveal log (`pii_reveal_audit`) is append-only: rows of the caller's workspace can be read
 * and added, and no row can be updated or deleted. A correction is a second row.
 */
export class PiiRevealAuditACL extends BaseQueryACL<Prisma.PiiRevealAuditWhereInput, Prisma.PiiRevealAuditUncheckedCreateInput> {
  /** Matches no row: an update or a delete changes nothing. */
  async getMutateWhere(): Promise<Prisma.PiiRevealAuditWhereInput> {
    return { workspaceId: this.ctx.workspaceId, id: { in: [] } }
  }

  async canCreate(data: Prisma.PiiRevealAuditUncheckedCreateInput): Promise<boolean> {
    return data.workspaceId === this.ctx.workspaceId
  }
}
