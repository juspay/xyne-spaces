import { UserService } from '@/services/userService';
import { channelService } from '@/services/channelService';
import { DatabaseClient, db } from '@/database/client';
import { logger } from '@/utils/logger';
import { getPasswordHash, setPasswordHash } from '@/services/orgMemberCredentialService';
import { emailHasOnlyRemovedUserRows } from './serviceLayerServices';
import { asSystem, asService } from './base';

// Built on first use: services/userService().ts imports bypassAcl modules that import this one, so a
// module-level instance would run before the UserService class is defined.
let userServiceInstance: UserService | undefined;
const userService = (): UserService => (userServiceInstance ??= new UserService());
const prisma = DatabaseClient.getInstance();

/**
 * Relocated from controllers/authV2Controller.ts's private ensureSelfDmForUser (and duplicated,
 * pre-relocation, in this file for switchWorkspaceData below). Runs post-login/post-switch, on
 * the request that is itself creating the session — no ambient tenant context exists yet, so
 * this opens one for the specific user+workspace the login/switch just resolved to.
 */
export function ensureSelfDmForUserData(userId: string, workspaceId: string): Promise<string | null> {
  return asService(
    ['Channel', 'ChannelParticipant'],
    'post-login self-DM ensure: runs on the request that is itself creating the session, no ambient tenant context exists yet',
    userId,
    workspaceId,
    async () => {
      try {
        const selfDmChannelId = await channelService.ensureSelfDmExists(userId, workspaceId);
        logger.info(`[ensureSelfDmForUser] Self-DM ensured for user ${userId}: ${selfDmChannelId}`);
        return selfDmChannelId;
      } catch (error) {
        logger.error(`[ensureSelfDmForUser] Failed to ensure self-DM for user ${userId}:`, error);
        return null;
      }
    },
  );
}

/**
 * Relocated from controllers/authV2Controller.ts's repeated post-login
 * `this.prisma.workspace.findUnique({ select: { landingChannelId } })` lookup. Same no-context
 * reasoning; the actor is inert (a workspace-only lookup, not user-specific), so this runs as
 * system rather than a service actor.
 */
export function getWorkspaceLandingChannelData(workspaceId: string): Promise<{ landingChannelId: string | null } | null> {
  return asSystem(
    ['Workspace'],
    'post-login landing-channel lookup: runs on the request that is itself creating the session, no ambient tenant context exists yet',
    async () => await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { landingChannelId: true },
    }),
  );
}

/** The `users` row a refresh re-mints a JWT for: the org member's identity in one workspace. */
export interface RefreshTargetUser {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  workspaceId: string;
  orgMemberId: string;
  status: string;
  leftAt: Date | null;
}

/**
 * `/auth/refresh-session` runs with no ambient tenant context (the only credential is the
 * `xs` cookie, already resolved to an org member by authSessionService.validateRefresh), so
 * the workspace-user lookup is keyed off that verified orgMemberId and runs as system.
 * Returns null when the member has no user in the workspace; the caller checks status/leftAt.
 */
export function getRefreshTargetUserData(orgMemberId: string, workspaceId: string): Promise<RefreshTargetUser | null> {
  return asSystem(
    ['User'],
    'refresh-session: workspace-user lookup keyed off the xs-verified orgMemberId; no ambient tenant context on a public auth route',
    async () => await prisma.user.findFirst({
      where: { orgMemberId, workspaceId },
      select: { id: true, email: true, name: true, picture: true, workspaceId: true, orgMemberId: true, status: true, leftAt: true },
    }),
  );
}

export interface SwitchWorkspaceData {
  targetUser: NonNullable<Awaited<ReturnType<UserService['findUserByEmail']>>>;
  selfDmChannelId: string | null;
  workspace: { landingChannelId: string | null } | null;
}

/**
 * Relocated from controllers/authV2Controller.ts's switchWorkspace. Switching workspaces is
 * inherently cross-tenant: everything below acts on the TARGET workspace while the ambient
 * session context is still the caller's current (old) one — the per-model ACLs' "must match
 * your current workspace" rule can never be satisfied by definition. Safe to bypass because
 * every lookup here is keyed off `currentUserEmail` (the caller's own verified session), never
 * attacker-supplied — this can only ever act on the caller's own identity in the target
 * workspace. Returns null when the target user has no access to the workspace (403 case) — the
 * caller decides how to respond, this only resolves data.
 */
export function switchWorkspaceData(
  currentUserEmail: string,
  workspaceId: string,
): Promise<SwitchWorkspaceData | null> {
  return asSystem(
    ['User', 'Channel', 'ChannelParticipant', 'Workspace'],
    'switch-workspace: acts on target workspace, keyed off caller-verified email only',
    async () => {
      const targetUser = await userService().findUserByEmail(currentUserEmail, workspaceId);
      if (!targetUser) return null;

      await userService().ensureUserPresence(targetUser.id, workspaceId);
      const selfDmChannelId = await ensureSelfDmForUserData(targetUser.id, workspaceId);

      const workspace = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { landingChannelId: true },
      });

      return { targetUser, selfDmChannelId, workspace };
    },
  );
}

/** Login/forgot/reset: the org member for an email. Runs before login, so there is no workspace or org to scope by. */
export function findOrgMemberForLogin(email: string) {
  return asSystem(['OrgMember'], 'pre-login: org-member lookup by the email being signed in with', async () =>
    await db.orgMember.findUnique({ where: { email }, include: { organization: { select: { name: true } } } }));
}
/** The mTLS service's view of a person: their org member, or null once they left the org or are inactive in every workspace. */
export async function findActiveOrgMember(email: string) {
  const member = await findOrgMemberForLogin(email);
  if (!member || member.leftAt || (await emailHasOnlyRemovedUserRows(email))) return null;
  return member;
}
/** Emails that left or were deactivated since `since` and are still not active anywhere. */
export async function findEmailsDeactivatedSince(since: Date): Promise<string[]> {
  const rows = await asSystem(['User', 'OrgMember'], 'mTLS service poll: people deactivated in any workspace, or removed from their org', async () => [
    ...(await db.user.findMany({ where: { leftAt: { gte: since } }, select: { email: true } })),
    ...(await db.orgMember.findMany({ where: { leftAt: { gte: since } }, select: { email: true } })),
  ]);
  const deactivated: string[] = [];
  for (const email of new Set(rows.map(row => row.email.toLowerCase()))) {
    if (!(await findActiveOrgMember(email))) deactivated.push(email);
  }
  return deactivated;
}
/** Login/reset: the password hash of the org member found by email, before any workspace is chosen. */
export function getLoginPasswordHash(memberId: string) {
  return asSystem(['OrgMemberCredential'], 'pre-login: password-hash lookup for the org member found by email', async () =>
    await getPasswordHash(memberId));
}
/** Reset password: store the new hash for the org member verified by the reset code, before login. */
export function setLoginPasswordHash(...args: Parameters<typeof setPasswordHash>) {
  return asSystem(['OrgMemberCredential'], 'password reset: store the new hash for the member verified by the reset code', async () =>
    await setPasswordHash(...args));
}
