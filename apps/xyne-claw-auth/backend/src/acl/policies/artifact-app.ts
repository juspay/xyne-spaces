/**
 * Saved artifact apps (ArtifactApp), by id. An app is its owner's; publishing opens its pinned
 * version to the owner's Spaces workspace. Anything else is not found.
 *
 *   own      the person owns the app
 *   view     own, or it's published to the workspace the person is acting in: a user's, the one
 *            Spaces verified for the request; a run's, the one recorded when it started (none: no)
 *   ownRun   an app agent run the person started
 */
import type { Request } from "express";
import { prisma } from "../../db.js";
import { getWorkspaceIdForUser, requestWorkspaceHint } from "../../lib/spaces-db.js";
import { isPerson, isPersonInOrg, type Principal } from "../principal.js";

export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p)) return false;
  return !!(await prisma.artifactApp.findFirst({ where: { id, ownerUserId: { in: [...p.ids] } }, select: { id: true } }));
}

export async function view(p: Principal, id: string, req: Request): Promise<boolean> {
  if (!isPerson(p)) return false;
  const app = await prisma.artifactApp.findUnique({ where: { id }, select: { ownerUserId: true, workspaceId: true, visibility: true } });
  if (!app) return false;
  if (p.ids.includes(app.ownerUserId)) return true;
  if (app.visibility !== "WORKSPACE") return false;
  if (p.kind === "run") return !!p.workspaceId && p.workspaceId === app.workspaceId;
  const workspaceId = await getWorkspaceIdForUser(p.userId, "artifact-apps", requestWorkspaceHint(req));
  return !!workspaceId && workspaceId === app.workspaceId;
}

/** An app agent run (ArtifactAppAgentRun) the person started. */
export async function ownRun(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.artifactAppAgentRun.findFirst({ where: { id, userId: { in: [...p.ids] }, orgId: p.orgId }, select: { id: true } }));
}
