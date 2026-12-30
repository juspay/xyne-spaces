/**
 * Saved artifact apps, by id.
 *
 *   guard({ who: ["user"], params: { id: artifactApp.view } })
 *   → view(p, "app-1", req)   may this person open this app?
 *
 * An app is its owner's, while they are in its workspace. Publishing it lets the others there open it
 * too; only the owner changes it.
 */
import type { Request } from "express";
import { prisma } from "../../db.js";
import { getWorkspaceIdForUser, requestWorkspaceHint } from "../../lib/spaces-db.js";
import { isPerson, isPersonInOrg, type Principal } from "../principal.js";

/** Is `app` this person's, and are they still in its workspace? Which workspace they have open doesn't matter. */
export async function ownedBy(app: { ownerUserId: string; workspaceId: string }, userId: string, ids: readonly string[] = [userId]): Promise<boolean> {
  return ids.includes(app.ownerUserId) && (await getWorkspaceIdForUser(userId, "artifact-apps", app.workspaceId)) === app.workspaceId;
}

/** Is this their own app? */
export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p)) return false;
  const app = await prisma.artifactApp.findUnique({ where: { id }, select: { ownerUserId: true, workspaceId: true } });
  return !!app && ownedBy(app, p.userId, [...p.ids]);
}

/** May `p` open this app? Its owner, or anyone acting in the workspace it's published to. */
export async function view(p: Principal, id: string, req: Request): Promise<boolean> {
  if (!isPerson(p)) return false;
  const app = await prisma.artifactApp.findUnique({ where: { id }, select: { ownerUserId: true, workspaceId: true, visibility: true } });
  if (!app) return false;
  if (await ownedBy(app, p.userId, [...p.ids])) return true;
  // Someone else's app: only if it's published, and only in its workspace.
  if (app.visibility !== "WORKSPACE") return false;
  // A run's workspace was recorded when it started. A person can switch, so theirs comes from the request.
  if (p.kind === "run") return !!p.workspaceId && p.workspaceId === app.workspaceId;
  const workspaceId = await getWorkspaceIdForUser(p.userId, "artifact-apps", requestWorkspaceHint(req));
  return !!workspaceId && workspaceId === app.workspaceId;
}

/** Did they start this app agent run? */
export async function ownRun(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.artifactAppAgentRun.findFirst({ where: { id, userId: { in: [...p.ids] }, orgId: p.orgId }, select: { id: true } }));
}
