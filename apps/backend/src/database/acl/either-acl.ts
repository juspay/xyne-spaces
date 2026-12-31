import { BaseQueryACL, type ACLContext } from './base-acl'
import type { Db } from '@/database/db'

/**
 * One table's rule for a run that acts within someone else's reach (app-principal.ts
 * onBehalfOfContext): a row is allowed when either rule allows it. Used for an automation step
 * run by the automations app: what the app may do itself (its own DM, its own messages), or what
 * the automation's author could do. Never more than the two together.
 *
 * `null` from either side means "no opinion: workspace scope", the widest a rule can be inside the
 * workspace, so it wins the OR; so does `{}` (a table that opts out of scoping).
 */
export class EitherACL extends BaseQueryACL {
  constructor(
    ctx: ACLContext,
    prisma: Db,
    private readonly first: BaseQueryACL,
    private readonly second: BaseQueryACL,
  ) {
    super(ctx, prisma)
  }

  override async getWhereClause(queryWhere?: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return either(
      (await this.first.getWhereClause(queryWhere)) as Record<string, unknown> | null,
      (await this.second.getWhereClause(queryWhere)) as Record<string, unknown> | null,
    )
  }

  override async getMutateWhere(queryWhere?: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return either(
      (await this.first.getMutateWhere(queryWhere)) as Record<string, unknown> | null,
      (await this.second.getMutateWhere(queryWhere)) as Record<string, unknown> | null,
    )
  }

  override async canCreate(data: Record<string, unknown>): Promise<boolean> {
    return (await this.first.canCreate(data)) || this.second.canCreate(data)
  }

  /** Hidden only when hidden from both. */
  override hiddenFields(): string[] {
    const second = new Set(this.second.hiddenFields())
    return this.first.hiddenFields().filter((f) => second.has(f))
  }

  /** True when neither side overrides canCreate (the extension counts such inserts as unchecked). */
  get createUnchecked(): boolean {
    return (
      this.first.canCreate === BaseQueryACL.prototype.canCreate &&
      this.second.canCreate === BaseQueryACL.prototype.canCreate
    )
  }
}

function either(
  a: Record<string, unknown> | null,
  b: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (a === null || b === null) return null
  if (Object.keys(a).length === 0 || Object.keys(b).length === 0) return {}
  return { OR: [a, b] }
}
