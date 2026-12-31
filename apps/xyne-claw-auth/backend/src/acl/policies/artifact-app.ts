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
import { getWorkspaceIdForUser, isWorkspaceMember, requestWorkspaceHint } from "../../lib/spaces-db.js";
import { isPerson, isPersonInOrg, type Principal } from "../principal.js";

/**
 * What a person may do with a loaded app. Its owner, while they are a member of its workspace, whichever
 * one they have open; anyone else only opens it, once it's published to `actingIn`, the workspace they act in.
 */
export async function accessTo(
  app: { ownerUserId: string; workspaceId: string; visibility: string },
  ids: readonly string[],
  actingIn: string | null | undefined,
): Promise<"owner" | "viewer" | null> {
  if (ids.includes(app.ownerUserId) && (await isWorkspaceMember(ids, app.workspaceId))) return "owner";
  return app.visibility === "WORKSPACE" && actingIn === app.workspaceId ? "viewer" : null;
}

const load = (id: string) =>
  prisma.artifactApp.findUnique({ where: { id }, select: { ownerUserId: true, workspaceId: true, visibility: true } });

/** Is this their own app? */
export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p)) return false;
  const app = await load(id);
  return !!app && (await accessTo(app, p.ids, null)) === "owner";
}

/** May `p` open this app? Its owner, or anyone acting in the workspace it's published to. */
export async function view(p: Principal, id: string, req: Request): Promise<boolean> {
  if (!isPerson(p)) return false;
  const app = await load(id);
  if (!app) return false;
  // A run's workspace was recorded when it started. A person can switch, so theirs comes from the request.
  const actingIn = p.kind === "run" ? p.workspaceId : await getWorkspaceIdForUser(p.userId, "artifact-apps", requestWorkspaceHint(req));
  return (await accessTo(app, p.ids, actingIn)) !== null;
}

/** Did they start this app agent run? */
export async function ownRun(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.artifactAppAgentRun.findFirst({ where: { id, userId: { in: [...p.ids] }, orgId: p.orgId }, select: { id: true } }));
}
