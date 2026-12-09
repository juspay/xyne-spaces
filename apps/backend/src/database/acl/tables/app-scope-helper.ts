import { Prisma } from '@prisma/client'
import type { Db } from '@/database/db';

/**
 * Apps are owned by an ORG but live in the row of the workspace that created them, so plain
 * workspace scope hides an org's own app from its sibling workspaces. Everything that reads an
 * app — or a row hanging off one — resolves the caller's org through here instead.
 *
 * A workspace never changes org, so the mapping is memoised for the process lifetime. The lookup
 * runs on the un-extended client handed to every ACL, so it cannot recurse back through the ACL.
 */
const orgIdByWorkspace = new Map<string, string | null>()

export async function resolveOrgId(
  prisma: Db,
  workspaceId: string,
): Promise<string | null> {
  if (!workspaceId) return null
  const cached = orgIdByWorkspace.get(workspaceId)
  if (cached !== undefined) return cached

  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { orgId: true },
  })
  const orgId = workspace?.orgId ?? null
  // Only a resolved mapping is worth keeping; a miss may just be a workspace not created yet.
  if (orgId) orgIdByWorkspace.set(workspaceId, orgId)
  return orgId
}

/**
 * READ visibility for an app: anything its owning org created, plus GLOBAL (marketplace) apps,
 * which install anywhere. Falls back to workspace scope when the org cannot be resolved so an
 * unresolved lookup narrows rather than widens.
 */
export async function appVisibilityWhere(
  prisma: Db,
  workspaceId: string,
): Promise<Prisma.AppsWhereInput> {
  const orgId = await resolveOrgId(prisma, workspaceId)
  if (!orgId) return { workspaceId }
  return { OR: [{ orgId }, { scope: 'GLOBAL' }] }
}

/**
 * Whether the user holds ADMIN on the XYNE-APPS resource, directly or through a group (the same
 * grant `isAclAdmin` checks in the app-management controller). An admin manages every app of
 * their org, not only the ones they created. Runs on the un-extended client handed to every ACL.
 */
export async function isXyneAppsAdmin(prisma: Db, userId: string): Promise<boolean> {
  if (!userId) return false
  const resource = await prisma.resource.findUnique({ where: { name: 'XYNE-APPS' }, select: { id: true } })
  if (!resource) return false
  const groups = await prisma.userGroupMapping.findMany({ where: { userId }, select: { userGroupId: true } })
  const grant = await prisma.resourceAccess.findFirst({
    where: {
      resourceId: resource.id,
      accessType: 'ADMIN',
      OR: [{ userId }, ...(groups.length > 0 ? [{ groupId: { in: groups.map(g => g.userGroupId) } }] : [])],
    },
    select: { id: true },
  })
  return grant !== null
}
