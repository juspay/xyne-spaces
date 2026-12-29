import { UserService } from '@/services/userService';
import { channelService } from '@/services/channelService';
import { DatabaseClient, db } from '@/database/client';
import { logger } from '@/utils/logger';
import { getPasswordHash, setPasswordHash } from '@/services/orgMemberCredentialService';
import { UserStatus, UserType, type OrgRole, type WorkspaceRole } from '@xyne/shared';
import { toEnterpriseOrgRole } from '@/utils/enterpriseOrgRole';
import { escapeLike } from '@/utils/sameEmail';
import { isLegacyProviderUserId } from './transactions/legacyIdentityMigration';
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

const withOrg = { organization: { select: { orgId: true, name: true } } } as const;

/** Login/forgot/reset: the org member for an email. Runs before login, so there is no workspace or org to scope by. */
export function findOrgMemberForLogin(email: string) {
  return asSystem(['OrgMember'], 'pre-login: org-member lookup by the email being signed in with', async () =>
    await db.orgMember.findUnique({ where: { email }, include: withOrg }));
}
/** Not escaped: Prisma sends LOWER(...) IN (...) for this one, not ILIKE. */
const anyCase = (emails: string[]) => ({ in: emails, mode: 'insensitive' as const });
/** isOrgApproved null reads as approved. */
const openInvite = { acceptedAt: null, OR: [{ isOrgApproved: null }, { isOrgApproved: true }] };
/** Invites that can be accepted now. Revoking one sets its expiredAt. */
const liveInvite = () => ({ ...openInvite, expiredAt: { gt: new Date() } });

function groupByEmail<T extends { email: string }>(rows: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const email = row.email.toLowerCase();
    groups.set(email, [...(groups.get(email) ?? []), row]);
  }
  return groups;
}

type OrgMemberRow = NonNullable<Awaited<ReturnType<typeof findOrgMemberForLogin>>>;

/**
 * Who is active: not removed from the org, nor from every workspace. A removed person is active again while they
 * have a live invite newer than the removal, with the org and role of that invite. A person whose membership came
 * with an invite that ended before they joined is not active. Call inside asSystem.
 */
async function resolveMembers(members: OrgMemberRow[]) {
  const email = anyCase(members.map(member => member.email));
  // Invites first: if one is accepted between the two reads, the person must not look inactive.
  const invites = await db.invitation.findMany({
    where: { email, ...openInvite },
    select: { email: true, role: true, invitedAt: true, expiredAt: true, organization: withOrg.organization, workspace: { select: withOrg } },
    orderBy: { invitedAt: 'desc' },
  });
  // A bot or app row can have a person's email. It must not keep them active.
  const users = await db.user.findMany({
    where: { email, userType: UserType.USER },
    select: { email: true, name: true, displayName: true, providerUserId: true, status: true, leftAt: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const usersByEmail = groupByEmail(users);
  const invitesByEmail = groupByEmail(invites);

  return members.map(member => {
    const rows = usersByEmail.get(member.email.toLowerCase()) ?? [];
    const activeRow = rows.find(row => row.status === UserStatus.ACTIVE && !row.leftAt);
    const nameRow = activeRow ?? rows[0];
    const person = { ...member, name: nameRow?.displayName || nameRow?.name || undefined, users: rows, isReinvited: false };
    const removedEverywhere = rows.length > 0 && !activeRow;
    const ownInvites = invitesByEmail.get(member.email.toLowerCase()) ?? [];
    const live = ownInvites.filter(({ expiredAt }) => expiredAt && expiredAt > new Date());
    if (!member.leftAt && !removedEverywhere) {
      // Approving an invite creates the membership, so its joinedAt is within the invite's time.
      const inviteEnded = rows.length === 0 && live.length === 0 &&
        ownInvites.some(({ invitedAt, expiredAt }) => expiredAt && invitedAt <= member.joinedAt && member.joinedAt <= expiredAt);
      return { ...person, isActive: !inviteEnded };
    }

    // The Slack import creates rows as INACTIVE, without leftAt. Not updatedAt: signing in changes it.
    const removals = removedEverywhere ? rows.map(row => row.leftAt ?? row.createdAt) : [];
    const removedAt = Math.max(...[...removals, ...(member.leftAt ? [member.leftAt] : [])].map(Number));
    const invite = live.find(({ invitedAt }) => Number(invitedAt) > removedAt);
    const organization = invite?.organization ?? invite?.workspace?.organization;
    if (!invite || !organization) return { ...person, isActive: false };
    const role: string = toEnterpriseOrgRole(invite.role as WorkspaceRole);
    return { ...person, orgId: organization.orgId, organization, role, isActive: true, isReinvited: true };
  });
}

/**
 * The mTLS service's view of a person: their org membership, active or not (see resolveMembers), or null.
 * In any letter case: some members are stored with capitals, and "not active" revokes their certificates.
 */
export async function findOrgMemberForMtls(email: string) {
  const members = await asSystem(['OrgMember', 'User', 'Invitation'], 'mTLS service: is this org member active in any workspace, or invited again', async () =>
    await resolveMembers(await db.orgMember.findMany({ where: { email: anyCase([email]) }, include: withOrg, orderBy: { joinedAt: 'asc' } })));
  const active = members.filter(member => member.isActive);
  const candidates = active.length > 0 ? active : members;
  return candidates.find(member => member.email === email) ?? candidates[0] ?? null;
}

export async function findActiveOrgMember(email: string) {
  const member = await findOrgMemberForMtls(email);
  return member?.isActive ? member : null;
}

/**
 * What login decides (migrateLegacyIdentity, then the provider-mismatch check), without its write. Google's `sub` is
 * the same for every client. Microsoft's is per app, so Microsoft works only if mTLS uses the Spaces client id.
 */
export function checkLoginIdentity(
  users: { providerUserId: string }[],
  providerUserId: string,
  emailVerified: boolean,
): 'ok' | 'email_not_verified' | 'provider_mismatch' {
  if (!emailVerified) return 'email_not_verified';
  const known = users.some(user => user.providerUserId === providerUserId) || users.every(user => isLegacyProviderUserId(user.providerUserId));
  return known ? 'ok' : 'provider_mismatch';
}

/** People who left or were deactivated since `since` and are still not active anywhere. No memberId: only user rows. */
export function findDeactivatedSince(since: Date): Promise<{ email: string; memberId?: string }[]> {
  return asSystem(['User', 'OrgMember', 'Invitation'], 'mTLS service poll: people deactivated in any workspace, or removed from their org', async () => {
    const rows = [
      ...(await db.user.findMany({ where: { leftAt: { gte: since } }, select: { email: true } })),
      ...(await db.orgMember.findMany({ where: { leftAt: { gte: since } }, select: { email: true } })),
      // A person who was active only through an invite stops being active when it ends, and no leftAt says so.
      ...(await db.invitation.findMany({ where: { acceptedAt: null, expiredAt: { gte: since, lte: new Date() } }, select: { email: true } })),
    ];
    const emails = [...new Set(rows.map(row => row.email.toLowerCase()))];
    const members = groupByEmail(await resolveMembers(await db.orgMember.findMany({ where: { email: anyCase(emails) }, include: withOrg })));
    return emails.flatMap(email => {
      const own = members.get(email) ?? [];
      if (own.some(member => member.isActive)) return [];
      return own.length > 0 ? own.map(({ memberId }) => ({ email, memberId })) : [{ email }];
    });
  });
}

/** One page of an org's people for the mTLS admin page, by email. Those who left are included, bots are not. */
export function listOrgMembers({ orgId, search, role, memberId, page, limit }: {
  orgId: string; search?: string; role?: OrgRole[]; memberId?: string; page: number; limit: number;
}) {
  return asSystem(['OrgMember', 'User', 'Invitation'], 'mTLS service admin page: the people of one org, no user context on a service route', async () => {
    // The invites of one person are enough when only that person is asked for.
    const own = memberId ? await db.orgMember.findMany({ where: { memberId }, select: { email: true } }) : undefined;
    // Their row still has the org and role from before the removal, so these people are matched by the invite's.
    const invited = await db.invitation.findMany({ where: { ...liveInvite(), email: own && anyCase(own.map(member => member.email)) }, select: { email: true }, distinct: ['email'] });
    const reinvited = (await resolveMembers(await db.orgMember.findMany({
      where: { email: anyCase(invited.map(invite => invite.email)) },
      include: withOrg,
    }))).filter(member => member.isReinvited);
    const contains = search ? { contains: escapeLike(search), mode: 'insensitive' as const } : undefined;

    const where = {
      AND: [
        {
          OR: [
            { orgId, role: { in: role }, memberId: { notIn: reinvited.map(member => member.memberId) } },
            { memberId: { in: reinvited.filter(m => m.orgId === orgId && (!role || role.includes(m.role as OrgRole))).map(m => m.memberId) } },
          ],
        },
        // Placeholders of the Slack import (slackUserResolver): nobody can sign in as one.
        { NOT: { email: { endsWith: '@migrated.invalid' } } },
        // A person can also own app and bot rows. A bot has no USER row.
        { OR: [{ users: { none: {} } }, { users: { some: { userType: UserType.USER } } }] },
        ...(memberId ? [{ memberId }] : []),
        ...(contains
          ? [{ OR: [{ email: contains }, { users: { some: { userType: UserType.USER, OR: [{ name: contains }, { displayName: contains }] } } }] }]
          : []),
      ],
    };
    const [total, members] = await Promise.all([
      db.orgMember.count({ where }),
      db.orgMember.findMany({ where, include: withOrg, orderBy: { email: 'asc' }, skip: (page - 1) * limit, take: limit }),
    ]);
    return { total, members: await resolveMembers(members) };
  });
}
/** Login/reset: the password hash of the org member found by email, before any workspace is chosen. */
export function getLoginPasswordHash(memberId: string) {
  return asSystem(['OrgMemberCredential'], 'pre-login: password-hash lookup for the org member found by email', async () =>
    await getPasswordHash(memberId));
}
/** Reset password and login: store the hash for the org member verified by the reset code or the password, before a workspace is chosen. */
export function setLoginPasswordHash(...args: Parameters<typeof setPasswordHash>) {
  return asSystem(['OrgMemberCredential'], 'password reset or login: store the hash for the member verified by the reset code or the password', async () =>
    await setPasswordHash(...args));
}
