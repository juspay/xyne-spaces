import type { DeleteID, InsertValue, Transaction, UpdateValue } from '@rocicorp/zero';
import { OrgRole, Schema, WorkspaceRole } from '@xyne/shared';
import { BaseACL } from '../core/base-acl';
import { MutationACLError, TableSchema } from '../core/types';
import { verifyWorkspaceAdminOrOwnerFromContext } from '../core/admin-access';
import { assertGuestWriteBlocked } from '../core/guest-access';
import { zql } from '../../queries';

/**
 * Workspace Organizations ACL
 * Controls access to workspace_organizations operations
 * Only ADMIN or OWNER roles can modify workspace organization links
 */
export class WorkspaceOrganizationsACL extends BaseACL<'workspace_organizations'> {

  private async verifyRunsOrg(orgId: string, tx: Transaction<Schema>): Promise<void> {
    // The caller must run the org being linked: an active ADMIN/OWNER member of it, or its
    // creator (org.create links the new org before its membership row exists).
    const membership = await tx.run(
      zql.org_members
        .where('memberId', this.ctx.memberId)
        .where('orgId', orgId)
        .where('leftAt', 'IS', null)
        .one()
    );
    if (membership && (membership.role === OrgRole.ADMIN || membership.role === OrgRole.OWNER)) return;
    const org = await tx.run(zql.organizations.where('orgId', orgId).one());
    if (!org || org.createdBy !== this.ctx.userID) {
      throw new MutationACLError('Workspace organization link failed: only an admin or owner of the organization can link it', 'workspace_organizations');
    }
  }

  async canInsert(args: InsertValue<TableSchema<'workspace_organizations'>>, tx: Transaction<Schema>): Promise<void> {
    if (this.ctx.role === WorkspaceRole.COMMUNITY_MEMBER) {
      throw new MutationACLError('Workspace organization insert failed: community members cannot link workspaces to organizations', 'workspace_organizations');
    }
    assertGuestWriteBlocked(this.ctx, 'workspace_organizations', 'insert', 'Workspace organization');
    // Verify user has ADMIN or OWNER role (uses ctx.role, no DB query)
    verifyWorkspaceAdminOrOwnerFromContext(this.ctx, 'workspace_organizations');

    // Allow the insert: organization creation / workspace-org linking legitimately
    // inserts these rows (the caller is already gated to workspace ADMIN/OWNER above).
    // Ensure the row belongs to the caller's workspace.
    if (args.workspaceId !== this.ctx.workspaceId) {
      throw new MutationACLError('Workspace organization insert failed: workspace ID mismatch', 'workspace_organizations');
    }

    await this.verifyRunsOrg(args.orgId, tx);
  }

  async canUpdate(args: UpdateValue<TableSchema<'workspace_organizations'>>, tx: Transaction<Schema>): Promise<void> {
    if (this.ctx.role === WorkspaceRole.COMMUNITY_MEMBER) {
      throw new MutationACLError('Workspace organization update failed: community members cannot modify workspace organization links', 'workspace_organizations');
    }
    assertGuestWriteBlocked(this.ctx, 'workspace_organizations', 'update', 'Workspace organization');
    // Verify user has ADMIN or OWNER role (uses ctx.role, no DB query)
    verifyWorkspaceAdminOrOwnerFromContext(this.ctx, 'workspace_organizations');

    // The caller sends only the id, so the workspace is read from the stored row.
    const link = await tx.run(zql.workspace_organizations.where('id', args.id).one());
    if (!link || link.workspaceId !== this.ctx.workspaceId) {
      throw new MutationACLError(
        'Workspace organization update failed: link not found in this workspace',
        'workspace_organizations'
      );
    }

    // Prevent changing critical fields
    if (args.orgId !== undefined || args.workspaceId !== undefined) {
      throw new MutationACLError(
        'Workspace organization update failed: cannot change organization or workspace association',
        'workspace_organizations'
      );
    }

    // Linking a removed organization again needs the same rights as linking it the first time.
    if (args.leftAt === null) await this.verifyRunsOrg(link.orgId, tx);
  }

  async canDelete(_args: DeleteID<TableSchema<'workspace_organizations'>>, _tx: Transaction<Schema>): Promise<void> {
    if (this.ctx.role === WorkspaceRole.COMMUNITY_MEMBER) {
      throw new MutationACLError('Workspace organization delete failed: community members cannot delete workspace organization links', 'workspace_organizations');
    }
    assertGuestWriteBlocked(this.ctx, 'workspace_organizations', 'delete', 'Workspace organization');
    // Verify user has ADMIN or OWNER role (uses ctx.role, no DB query)
    verifyWorkspaceAdminOrOwnerFromContext(this.ctx, 'workspace_organizations');

    throw new MutationACLError(
      'Workspace organization delete failed: links cannot be deleted directly',
      'workspace_organizations'
    );
  }
}
