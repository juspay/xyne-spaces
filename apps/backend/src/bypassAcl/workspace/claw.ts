import { UserStatus, UserType } from '@xyne/shared';
import { db } from '@/database/client';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { inWorkspace } from '../base';
import type { AgentInstall } from '@/claw/agentApps';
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

export function findAppIdOfBotUser(botUserId: string, workspaceId: string): Promise<string | null> {
  return inWorkspace(
    ['InstalledApps'],
    "agent activity: reads which app a thread reply's bot sender belongs to",
    { userId: botUserId, workspaceId },
    async () => {
      const row = await db.installedApps.findFirst({ where: { userId: botUserId }, select: { appId: true } });
      return row?.appId ?? null;
    },
  );
}
