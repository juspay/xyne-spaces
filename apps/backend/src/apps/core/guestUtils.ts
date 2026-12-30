import { sameEmail } from '@/utils/sameEmail';
import { Prisma } from '@prisma/client';
import { GuestEntity, UserStatus } from '@xyne/shared';
import { findOrgMembers } from '@/bypassAcl/appGuestServices';
import { db } from '@/database/client';
import { mintGuestToken } from '../../auth/core/tokens/guestToken';
import type { DbUser } from '@/database/db';

/**
 * An app's guest users: people outside the workspace, owned by the installed app that created them
 * (providerUserId `app:<installedAppId>:<uuid>`). Apps can list their guests and get tokens for
 * them, but no longer create or change them.
 */

/** The installed app acting, from its verified token: its install and its bot user. */
export interface GuestApp {
  installedAppId: string;
  botUserId: string;
  workspaceId: string;
}

/** A refusal the controller sends as `{ error, code }` with this status. */
export class GuestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export interface GuestView {
  userId: string;
  email: string;
  displayName: string;
  channelIds: string[];
  status: 'ACTIVE' | 'DEACTIVATED';
  createdAt: string;
  updatedAt: string;
}

const ownedPrefix = (app: GuestApp): string => `app:${app.installedAppId}:`;
const isActive = (user: Pick<DbUser, 'status' | 'leftAt'>): boolean => user.status === UserStatus.ACTIVE && !user.leftAt;
const normalizeEmail = (email: string): string => email.trim().toLowerCase();

function toView(user: DbUser, channelIds: string[]): GuestView {
  return {
    userId: user.id,
    email: user.email,
    displayName: user.displayName ?? user.name,
    channelIds,
    status: isActive(user) ? 'ACTIVE' : 'DEACTIVATED',
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

function findByEmail(workspaceId: string, email: string): Promise<DbUser | null> {
  return db.user.findFirst({ where: { workspaceId, email: sameEmail(email) } });
}

/** 404 also for users the app doesn't own. */
async function findOwnedGuest(app: GuestApp, email: string): Promise<DbUser> {
  const user = await findByEmail(app.workspaceId, normalizeEmail(email));
  if (!user || !user.providerUserId.startsWith(ownedPrefix(app))) {
    throw new GuestError(404, 'USER_NOT_FOUND', 'No user with that email.');
  }
  return user;
}

/** The channels the app's bot is in, optionally narrowed to `ids`. */
async function appChannelIds(app: GuestApp, ids?: string[]): Promise<Set<string>> {
  const rows = await db.channelParticipant.findMany({
    where: { userId: app.botUserId, workspaceId: app.workspaceId, ...(ids && { channelId: { in: ids } }) },
    select: { channelId: true },
  });
  return new Set(rows.map((row) => row.channelId));
}

/** Refuses any channel the app's bot isn't in. */
async function assertAppChannels(app: GuestApp, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const allowed = await appChannelIds(app, ids);
  const notAllowed = ids.filter((id) => !allowed.has(id));
  if (notAllowed.length > 0) {
    throw new GuestError(403, 'CHANNEL_NOT_ALLOWED', `${notAllowed.join(', ')} is not a channel this app is in.`);
  }
}

/** Each guest's channels, from guest_access (oldest first). */
async function guestChannels(workspaceId: string, userIds: string[]): Promise<Map<string, string[]>> {
  const rows = await db.guestAccess.findMany({
    where: { workspaceId, userId: { in: userIds }, accessibleEntityType: GuestEntity.CHANNEL },
    select: { userId: true, accessibleEntityId: true },
    orderBy: { createdAt: 'asc' },
  });
  const byUser = new Map<string, string[]>();
  for (const row of rows) byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row.accessibleEntityId]);
  return byUser;
}

export interface ListGuestsInput {
  emails?: string[];
  channelId?: string;
  status?: 'ACTIVE' | 'DEACTIVATED';
  limit: number;
  cursor?: string;
}

export async function listGuests(
  app: GuestApp,
  input: ListGuestsInput,
): Promise<{ users: GuestView[]; notFound?: string[]; nextCursor: string | null }> {
  const { workspaceId } = app;
  const emails = input.emails ? [...new Set(input.emails.map(normalizeEmail))] : undefined;
  const afterId = input.cursor ? decodeCursor(input.cursor) : undefined;

  const where: Prisma.UserWhereInput = {
    workspaceId,
    providerUserId: { startsWith: ownedPrefix(app) },
    ...(emails && { email: { in: emails, mode: 'insensitive' } }),
    ...(input.status === 'ACTIVE' && { status: UserStatus.ACTIVE, leftAt: null }),
    ...(input.status === 'DEACTIVATED' && { OR: [{ status: { not: UserStatus.ACTIVE } }, { leftAt: { not: null } }] }),
  };
  const idFilter: Prisma.StringFilter = afterId ? { gt: afterId } : {};
  if (input.channelId) {
    await assertAppChannels(app, [input.channelId]);
    const members = await db.guestAccess.findMany({
      where: { workspaceId, accessibleEntityType: GuestEntity.CHANNEL, accessibleEntityId: input.channelId },
      select: { userId: true },
    });
    idFilter.in = members.map((member) => member.userId);
  }
  if (Object.keys(idFilter).length > 0) where.id = idFilter;

  const page = await db.user.findMany({ where, orderBy: { id: 'asc' }, take: input.limit + 1 });
  const users = page.slice(0, input.limit);
  const held = users.length ? await guestChannels(workspaceId, users.map((user) => user.id)) : new Map<string, string[]>();
  // Only the app's channels: a channel a person gave the guest is not the app's to see.
  const appChannels = await appChannelIds(app);

  const result: { users: GuestView[]; notFound?: string[]; nextCursor: string | null } = {
    users: users.map((user) => toView(user, (held.get(user.id) ?? []).filter((id) => appChannels.has(id)))),
    nextCursor: page.length > input.limit ? Buffer.from(users[users.length - 1].id, 'utf8').toString('base64url') : null,
  };
  if (emails) {
    // Emails with no user at all; ones only filtered out aren't "not found".
    const owned = await db.user.findMany({
      where: { workspaceId, email: { in: emails, mode: 'insensitive' }, providerUserId: { startsWith: ownedPrefix(app) } },
      select: { email: true },
    });
    const found = new Set(owned.map((user) => normalizeEmail(user.email)));
    result.notFound = emails.filter((email) => !found.has(email));
  }
  return result;
}

function decodeCursor(cursor: string): string {
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!/^[A-Za-z0-9_-]+$/.test(decoded)) {
    throw new GuestError(400, 'CURSOR_INVALID', 'cursor is not valid.');
  }
  return decoded;
}

/** A Spaces token for one of the app's active guests. */
export async function issueGuestToken(
  app: GuestApp,
  email: string,
): Promise<{ accessToken: string; expiresAt: string; userId: string }> {
  const user = await findOwnedGuest(app, email);
  const [member] = await findOrgMembers(app, [user.orgMemberId]);
  if (!isActive(user) || !member || member.leftAt) {
    throw new GuestError(403, 'USER_DEACTIVATED', 'This user is deactivated.');
  }
  const { token, expiresAt } = mintGuestToken({
    sub: user.id,
    workspaceId: user.workspaceId,
    memberId: user.orgMemberId,
    app: app.installedAppId,
  });
  return { accessToken: token, expiresAt: expiresAt.toISOString(), userId: user.id };
}
