import type { Query } from '@rocicorp/zero';
import type { Schema, Context } from '../../schema';
import { OrgRole } from '../../schema';
import { BaseQueryACL } from '../core/base-acl';
import { denyGuestSelect, isGuestContext } from '../core/guest-acl-utils';

export class WorkspaceOrganizationsACL extends BaseQueryACL<'workspace_organizations'> {
  constructor(ctx: Context) {
    super(ctx, 'workspace_organizations');
  }

  canSelect<TReturn>(query: Query<'workspace_organizations', Schema, TReturn>): Query<'workspace_organizations', Schema, TReturn> {
    if (isGuestContext(this.ctx)) {
      return denyGuestSelect(query, 'id');
    }

    // An org admin sees the links of their own org, not every org's: the row's org must be one the
    // caller is a member of (same rule as the Prisma ACL's `{ orgId }`).
    if (this.ctx.orgRole === OrgRole.ADMIN || this.ctx.orgRole === OrgRole.OWNER) {
      const memberId = this.ctx.memberId;
      return query.whereExists('organization', (org) => org.whereExists('members', (m) => m.where('memberId', memberId)));
    }
    return query.where('workspaceId', '=', this.ctx.workspaceId);
  }
}
