import type { Prisma } from '@prisma/client';
import { isPublicReader, publicRows } from '@/claw/publicOnly';
import { ACLFactory } from '@/database/acl';
import { readReplicaDb } from '@/database/client';
import { isWorkspaceScopedModel } from '@/database/tenant/acl-extension';
import { ContractError } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';

// ─── Reads for the Claw read routes (/<area>/claw/...) ──
// The Spaces MCP tools' and claw-auth's reads. Every row comes from the read replica through the
// caller's ACL for its model, then the caller's workspace: the agent's bot on an `app` call, the
// person on a Claw user call (/internal/claw/user/...). A public-only caller (claw/publicOnly.ts) gets
// only the public rows of the tables listed there.

/** The read replica and the caller's read scope (503 without a replica, then 401 without a user and workspace). */
export function clawReader(user: AuthenticatedUser | undefined) {
  const db = readReplicaDb;
  if (!db) throw new ContractError(503, { error: 'Read replica not available' });
  const userId = user?.id;
  const workspaceId = user?.workspaceId;
  if (!userId || !workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
  // memberId and orgRole: the org-membership ACLs fail closed without them.
  const ctx = { userId, workspaceId, memberId: user?.memberId, orgRole: user?.orgRole, role: user?.role };

  // Each model's ACL condition, worked out once per request (applyToWhere ANDs it onto any `where`),
  // so a read per channel or per conversation doesn't repeat the ACL's own queries.
  const aclWheres = new Map<string, Promise<object>>();

  /** `where` narrowed to the rows of `model` the caller may read, in their workspace. */
  const scope = async <W extends object>(model: Uncapitalize<Prisma.ModelName>, where: W): Promise<W> => {
    const publicWhere = isPublicReader(user) ? publicRows(model) : {};
    if (!publicWhere) throw new ContractError(403, { error: 'Forbidden: public content only' });
    let acl = aclWheres.get(model);
    if (!acl) {
      acl = ACLFactory.getACL(model, ctx, db).applyToWhere({});
      aclWheres.set(model, acl);
    }
    const parts = [where, publicWhere, await acl, ...(isWorkspaceScopedModel(model) ? [{ workspaceId }] : [])].filter((part) => Object.keys(part).length > 0);
    return (parts.length === 0 ? {} : parts.length === 1 ? parts[0] : { AND: parts }) as W;
  };

  /** Name and email of the users with these ids that the caller can see. */
  const users = async (ids: string[]): Promise<Array<{ id: string; name: string; email: string }>> => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    return db.user.findMany({ where: await scope('user', { id: { in: unique } }), select: { id: true, name: true, email: true } });
  };

  return { db, scope, users };
}

export type ClawReader = ReturnType<typeof clawReader>;

/** `read` for each item, at most 10 at a time: one read per channel or ticket must not take the replica's whole pool. */
export async function readEach<T, R>(items: readonly T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += 10) out.push(...(await Promise.all(items.slice(i, i + 10).map(read))));
  return out;
}
