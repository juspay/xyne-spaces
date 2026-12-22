/**
 * Sandbox profiles, changed by Spaces for a Spaces user (routes/sandbox-profiles-internal.ts).
 *
 *   orgAdminActor   a change's `actorUserId`: an org admin of the claw org they act in for the
 *                   body's workspace; passes with their principal, which the change runs as
 */
import type { Request } from "express";
import { prisma } from "../../db.js";
import type { Verdict } from "../guard.js";
import { userPrincipal } from "../identity.js";
import type { Principal } from "../principal.js";
import { admin } from "./org.js";

/**
 * The claw user and org a Spaces user acts as in `workspaceId`: their Spaces identity there (one per
 * workspace membership; any workspace when none is named), else a claw user by that id in its own org.
 */
export async function spacesUserOrg(spacesUserId: string, workspaceId: string): Promise<{ userId: string; orgId: string } | null> {
  const identity = await prisma.userSurfaceIdentity.findFirst({
    where: {
      surfaceId: "spaces",
      surfaceUserId: spacesUserId,
      status: "ACTIVE",
      userId: { not: null },
      ...(workspaceId ? { surfaceWorkspaceId: workspaceId } : {}),
    },
    select: { userId: true, orgId: true },
    orderBy: { updatedAt: "desc" },
  });
  if (identity?.userId) return { userId: identity.userId, orgId: identity.orgId };
  const user = await prisma.user.findUnique({ where: { id: spacesUserId }, select: { id: true, orgId: true } });
  return user ? { userId: user.id, orgId: user.orgId } : null;
}

export async function orgAdminActor(_p: Principal, actorUserId: string, req: Request): Promise<Verdict<Principal>> {
  const workspaceId = (req.body as Record<string, unknown> | undefined)?.["workspaceId"];
  const who = await spacesUserOrg(actorUserId, typeof workspaceId === "string" ? workspaceId.trim() : "");
  if (!who) return false;
  const actor = await userPrincipal(who.userId, undefined, [actorUserId]);
  return (await admin(actor)) ? { ok: true, value: actor } : false;
}
