/**
 * Sandbox profile changes that Spaces sends for one of its users.
 *
 *   guard({ who: ["service:xyne-spaces"], body: { actorUserId: orgAdminActor }, … })
 *   → orgAdminActor(p, "spaces-user-1", req)   is the person making this change an org admin?
 *
 * The caller here is Spaces, not a person, so the rule checks the person Spaces names in the body.
 */
import type { Request } from "express";
import { prisma } from "../../db.js";
import type { Verdict } from "../guard.js";
import { userPrincipal } from "../identity.js";
import type { Principal } from "../principal.js";
import { admin } from "./org.js";

/**
 * The Claw user and org behind a Spaces user id: their Spaces identity in `workspaceId` (in any
 * workspace when none is named), or else the Claw user with that same id. Null if there is neither.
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

/**
 * Is the named person an admin of their org? If so, hands back their principal, so the change runs as
 * them and not as Spaces.
 */
export async function orgAdminActor(_p: Principal, actorUserId: string, req: Request): Promise<Verdict<Principal>> {
  const workspaceId = (req.body as Record<string, unknown> | undefined)?.["workspaceId"];
  const who = await spacesUserOrg(actorUserId, typeof workspaceId === "string" ? workspaceId.trim() : "");
  if (!who) return false;
  const actor = await userPrincipal(who.userId, undefined, [actorUserId]);
  return (await admin(actor)) ? { ok: true, value: actor } : false;
}
