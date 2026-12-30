import { OrgRole, WorkspaceRole } from '@xyne/shared';

/** The org role that accepting an invite with this workspace role gives. */
export function toEnterpriseOrgRole(role: WorkspaceRole): OrgRole {
  if (role === WorkspaceRole.OWNER) return OrgRole.OWNER;
  if (role === WorkspaceRole.ADMIN) return OrgRole.ADMIN;
  if (role === WorkspaceRole.GUEST) return OrgRole.GUEST;
  return OrgRole.MEMBER;
}
