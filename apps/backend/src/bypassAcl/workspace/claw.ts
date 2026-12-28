import { randomUUID } from 'node:crypto';
import { isBrainScope } from '@xyne/brain-core';
import { CollectionRole, UserStatus, UserType } from '@xyne/shared';
import { db } from '@/database/client';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { inWorkspace } from '../base';
import type { AgentInstall } from '@/claw/agentApps';
import { resolveCollectionAccess } from '@/services/collectionAccess';
import { directoryUser, groupsByAlias, usersByEmail, usersByHandle, usersByName, usersByOrgMember } from '@/claw/directory';

/**
 * Installed-app rows of the active Claw agents whose bot user is among `userIds`: a recipient
 * fan-out, so it reads for the sender's workspace, not as the sender.
 */
export function findActiveAgentInstallRows(userIds: string[]) {
  return inWorkspace(
    ['InstalledApps', 'User'],
    "recipient fan-out: reads the agents for the sender's workspace, not as the sender",
    currentWorkspaceScope(),
    async () =>
      db.installedApps.findMany({
        where: { userId: { in: userIds }, user: { userType: UserType.AGENT, status: UserStatus.ACTIVE } },
        select: { id: true, appId: true, userId: true, user: { select: { workspaceId: true } } },
      })
  );
}

/** The agent install claw-auth acts for. */
export type AgentBotClaim = { appId: string; botUserId: string; workspaceId: string };

/**
 * Workspace scope as the agent's bot, once that bot is checked to be the agent's active install in
 * the claimed workspace; null when it is not. Not exported: each read below is a named op.
 */
async function asCheckedAgentBot<T>(
  claim: AgentBotClaim,
  reason: string,
  read: (install: AgentInstall) => Promise<T>,
): Promise<T | null> {
  return inWorkspace(['InstalledApps', 'User'], reason, { userId: claim.botUserId, workspaceId: claim.workspaceId }, async () => {
    // Lazy: claw/agentApps imports this file.
    const { findAgentInstall } = await import('@/claw/agentApps');
    const install = await findAgentInstall(claim.appId, claim.workspaceId);
    if (!install || install.botUserId !== claim.botUserId) return null;
    return read(install);
  });
}

/** The agent install claw-auth names, or null when that bot isn't the agent's live install there. */
export function findAgentBotInstall(claim: AgentBotClaim): Promise<AgentInstall | null> {
  return asCheckedAgentBot(claim, "claw-auth names an agent install: confirm it in the bot's workspace", async (install) => install);
}

/** A directory user, read in the agent bot's workspace; null when the bot isn't the live install. */
export function agentBotDirectoryUser(claim: AgentBotClaim, id: string) {
  return asCheckedAgentBot(claim, "claw-auth directory lookup in the agent bot's workspace", async () => ({ value: await directoryUser(id) }));
}

/** Users by exactly one of name, email, handle or org member, in the agent bot's workspace. */
export function agentBotFindUsers(claim: AgentBotClaim, by: { name: string } | { email: string } | { handle: string } | { orgMemberId: string }) {
  return asCheckedAgentBot(claim, "claw-auth directory lookup in the agent bot's workspace", async () => ({
    value: await ('name' in by ? usersByName(by.name) : 'email' in by ? usersByEmail(by.email) : 'handle' in by ? usersByHandle(by.handle) : usersByOrgMember(by.orgMemberId)),
  }));
}

/** Groups by alias, in the agent bot's workspace. */
export function agentBotGroupsByAlias(claim: AgentBotClaim, alias: string) {
  return asCheckedAgentBot(claim, "claw-auth directory lookup in the agent bot's workspace", async () => ({ value: await groupsByAlias(alias) }));
}

/** Starts the id of a permission row Claw made, so taking the grant away removes that row and never a share made by hand. */
const CLAW_SHARE_ID = 'claw-share-';

/**
 * Makes `collectionIds` (all the agent is granted) what its bot can view through Claw: shares their root collections
 * that are private and `user` was given access to (any role may share as viewer, as in the grantPermission mutator; a
 * Brain is never shared), and ends Claw's own shares of the others. Returns the roots changed, or null when the agent
 * is not in the user's workspace.
 */
export function shareCollectionsWithAgentBot(
  user: { id: string; workspaceId: string },
  appId: string,
  collectionIds: string[],
): Promise<{ shared: string[]; unshared: string[] } | null> {
  const { workspaceId } = user;
  return inWorkspace(
    ['Collection', 'CollectionPermission', 'InstalledApps', 'User'],
    'a viewer may share too, but the table ACL lets only editors write permissions: the role is checked here',
    { userId: user.id, workspaceId },
    async () => {
      const { findAgentInstall } = await import('@/claw/agentApps');
      const install = await findAgentInstall(appId, workspaceId);
      if (!install) return null;
      const picked = await db.collection.findMany({
        where: { id: { in: collectionIds }, workspaceId, deletedAt: null },
        select: { id: true, rootCollectionId: true },
      });
      const rootIds = [...new Set(picked.map((c) => c.rootCollectionId ?? c.id))];

      // A share someone raised to another role since is theirs now.
      const ended = await db.collectionPermission.findMany({
        where: { workspaceId, userId: install.botUserId, id: { startsWith: CLAW_SHARE_ID }, role: CollectionRole.VIEWER, collectionId: { notIn: rootIds } },
        select: { id: true, collectionId: true },
      });
      if (ended.length) await db.collectionPermission.deleteMany({ where: { workspaceId, id: { in: ended.map((p) => p.id) } } });

      const roots = await db.collection.findMany({
        where: { id: { in: rootIds }, workspaceId, isPrivate: true, deletedAt: null },
        include: { permissions: true },
      });
      const shared: string[] = [];
      for (const root of roots) {
        if (isBrainScope(root.scopeType) || root.permissions.some((p) => p.userId === install.botUserId)) continue;
        if (!(await resolveCollectionAccess(user.id, root)).role) continue;
        const now = new Date();
        const { count } = await db.collectionPermission.createMany({
          data: [{ id: `${CLAW_SHARE_ID}${randomUUID()}`, workspaceId, collectionId: root.id, userId: install.botUserId, role: CollectionRole.VIEWER, grantedBy: user.id, createdAt: now, updatedAt: now }],
          skipDuplicates: true,
        });
        if (count) shared.push(root.id);
      }
      return { shared, unshared: ended.map((p) => p.collectionId) };
    },
  );
}
