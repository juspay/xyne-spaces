/**
 * Read-only directory lookups for claw-auth (/api/claw-agents/service/users, /service/groups,
 * api/claw-agents/claw-agents.controller.ts). They run for the agent's bot that claw-auth names (bypassAcl/workspace/claw.ts), so every read
 * is scoped to that bot's workspace: nothing in other workspaces.
 *
 * Minimal fields only. Mention lookups return active HUMAN users (never bots,
 * apps or agents) and at most 2 rows, so a caller can tell "one match" from
 * "ambiguous".
 */

import { UserType } from '@xyne/shared';
import { db } from '@/database/client';
import { workspaceFacts } from '@/claw/workspaceFacts';

export interface DirectoryUser {
  id: string;
  email: string;
  name: string;
  spacesOrgMemberId: string | null;
  workspaceId: string | null;
  spacesOrgId: string | null;
  /** The workspace's status in Spaces: claw-auth maps a non-ACTIVE one INACTIVE. */
  workspaceStatus: string | null;
  /** The Spaces org's name: claw-auth creates the org's Claw org from it on first sight. */
  spacesOrgName: string | null;
  status: string;
}

export type UserHit = { id: string; name: string };

const LIMIT = 2;

/** A user of the bot's workspace, or null. */
export async function directoryUser(id: string): Promise<DirectoryUser | null> {
  if (!id) return null;
  const u = await db.user.findUnique({
    where: { id },
    select: { id: true, email: true, name: true, orgMemberId: true, workspaceId: true, status: true },
  });
  if (!u) return null;
  const ws = u.workspaceId ? await workspaceFacts(u.workspaceId) : undefined;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    spacesOrgMemberId: u.orgMemberId ?? null,
    workspaceId: u.workspaceId ?? null,
    spacesOrgId: ws?.spacesOrgId ?? null,
    workspaceStatus: ws?.status ?? null,
    spacesOrgName: ws?.spacesOrgName ?? null,
    status: String(u.status),
  };
}

/** A user's role in the bot's workspace, or null when they aren't in it. */
export async function directoryUserRole(id: string): Promise<string | null> {
  return (await db.user.findUnique({ where: { id }, select: { role: true } }))?.role ?? null;
}

/** Active humans whose name or display name is exactly `name` (case-insensitive). */
export async function usersByName(name: string): Promise<UserHit[]> {
  const n = name.trim();
  if (!n) return [];
  return db.user.findMany({
    where: {
      userType: UserType.USER,
      status: 'ACTIVE',
      OR: [{ name: { equals: n, mode: 'insensitive' } }, { displayName: { equals: n, mode: 'insensitive' } }],
    },
    select: { id: true, name: true },
    take: LIMIT,
  });
}

/** Active users with this email. */
export async function usersByEmail(email: string): Promise<UserHit[]> {
  const e = email.trim();
  if (!e) return [];
  return db.user.findMany({
    where: { status: 'ACTIVE', email: { equals: e, mode: 'insensitive' } },
    select: { id: true, name: true },
    take: LIMIT,
  });
}

/** Active users whose email local part is `handle` (`@first.last` → first.last@…). */
export async function usersByHandle(handle: string): Promise<UserHit[]> {
  const h = handle.trim();
  if (!h || h.includes('@')) return [];
  return db.user.findMany({
    where: { status: 'ACTIVE', email: { startsWith: `${h}@`, mode: 'insensitive' } },
    select: { id: true, name: true },
    take: LIMIT,
  });
}

/** The active user of this org member. */
export async function usersByOrgMember(orgMemberId: string): Promise<UserHit[]> {
  return db.user.findMany({ where: { status: 'ACTIVE', orgMemberId }, select: { id: true, name: true }, take: LIMIT });
}

/** Active user group by mention alias. */
export async function groupsByAlias(alias: string): Promise<Array<{ id: string; name: string; alias: string | null }>> {
  const a = alias.trim();
  if (!a) return [];
  return db.userGroup.findMany({
    where: { isActive: true, alias: { equals: a, mode: 'insensitive' } },
    select: { id: true, name: true, alias: true },
    take: LIMIT,
  });
}
