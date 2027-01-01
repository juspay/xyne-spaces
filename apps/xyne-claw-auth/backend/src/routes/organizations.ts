/**
 * Organization management — PHASE 1 (org-only foundation).
 *
 * Read + member-management for the org(s) a user belongs to. With one-org-per-
 * user this is effectively the caller's single org, but the routes are written
 * to generalize. Mounted under `requireAuth` (main.ts), so `x-user-id` /
 * `x-org-id` / `x-user-role` are set for every request here.
 *
 * Gating:
 *   - GET routes: any member of the org.
 *   - member mutations (POST/PATCH/DELETE): OWNER or ADMIN (isOrgAdmin).
 *
 * DEFERRED to later phases (NOT here): org creation, invitations + email,
 * workspaces, transfer-ownership, delete-org.
 */

import { Router, type Request, type Response } from "express";
import { asyncHandler, ok, badRequest, unauthorized, forbidden, notFound, conflict, HttpError } from "../lib/http.js";
import { forgetOrgAdmins, getRequesterId, isOrgAdmin, isOrgOwner, orgAdmins } from "../middleware/agent-acl.js";
import { LIST_CONCURRENCY, listOf, listTarget, requireAdminPasskey } from "../lib/admin-passkey.js";
import { mapWithConcurrency } from "../lib/concurrency.js";
import { writeAuditLog } from "../lib/audit.js";
import { errMsg } from "../lib/errors.js";
import { prisma } from "../db.js";
import { findUserByAnyId, resolveCanonicalUserIdOrSelf } from "../lib/users-jit.js";

import { guard } from "../acl/guard.js";
import * as org from "../acl/policies/org.js";
import * as userAcl from "../acl/policies/user.js";
import { endRunsOfFormerMember } from "../services/ended-membership.js";
import { createLogger } from "../logger.js";
const log = createLogger("organizations");

const router = Router();

/** OWNER and ADMIN are both admins on the data plane's list (owner is claw-auth's own distinction). */
const isAdminRole = (role: string): boolean => role === "OWNER" || role === "ADMIN";

/**
 * The data plane's admin list (middleware/agent-acl.ts orgAdmins) must already say what this role
 * change says: the browser changes it first, with the admin's passkey (devices admins-change), and
 * claw-auth's role follows. So claw-auth's table alone never makes or keeps someone an admin.
 */
/**
 * `?check=1`: run every rule of the change without making it. The browser asks this before it
 * changes the data plane's admin list with the passkey, so a change claw-auth would refuse never
 * gets that far (e.g. an ADMIN taking an OWNER off the list).
 */
const isDryRun = (req: Request): boolean => req.query["check"] === "1";

/**
 * Whether the requester may act on `targetUserId` here: an admin of the org, or the person
 * themself stepping down (`stepsDown`: losing admin, by demotion or leaving). They come off the
 * data plane's list first, so by the time claw-auth's role follows they are no longer an admin.
 */
async function mayChangeMember(requesterId: string, orgId: string, targetUserId: string, stepsDown: boolean): Promise<boolean> {
  return (await isOrgAdmin(requesterId, orgId)) || (stepsDown && requesterId === targetUserId);
}

/** The data plane's admin list as it is now. When it can't answer, refuse rather than read "not on the list". */
async function adminList(orgId: string, requesterId: string): Promise<ReadonlySet<string>> {
  forgetOrgAdmins(orgId);
  return orgAdmins(orgId, requesterId, { strict: true }).catch(() => {
    throw new HttpError(503, "Couldn't check the admin list; try again");
  });
}

async function requireListAgrees(orgId: string, requesterId: string, targetUserIds: string | string[], admin: boolean): Promise<void> {
  const list = await adminList(orgId, requesterId);
  if ([targetUserIds].flat().some((id) => list.has(id) !== admin)) {
    throw conflict(admin ? "Approve them as an admin with your passkey first." : "Remove them as an admin with your passkey first.");
  }
}

type OrgRole = "OWNER" | "ADMIN" | "MEMBER";

/** One audit row for a change to an org's membership: ids and roles. */
async function audit(orgId: string, actorUserId: string, targetId: string, granted: boolean, change: "added" | "role" | "agent-admin" | "removed", detail: Record<string, string | boolean>): Promise<void> {
  await writeAuditLog({
    orgId,
    actorUserId,
    eventType: granted ? "ROLE_GRANTED" : "ROLE_REVOKED",
    targetId,
    description: `Org member ${targetId}: ${change} (${Object.entries(detail).map(([k, v]) => `${k} ${v}`).join(", ")})`,
    metadata: { kind: "orgMember", change, ...detail },
  });
}

const RANK: Record<OrgRole, number> = { MEMBER: 0, ADMIN: 1, OWNER: 2 };

/** True if `userId` is a current (non-left) member of `orgId`. */
export async function isOrgMember(userId: string, orgId: string): Promise<boolean> {
  const member = await prisma.orgMember.findUnique({
    where: { userId_orgId: { userId, orgId } },
    select: { leftAt: true },
  });
  return Boolean(member && member.leftAt === null);
}

/**
 * GET /organizations
 * Orgs the caller currently belongs to (with roles).
 */
router.get("/", guard({ who: ["user"] }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized();
  }

  const memberships = await prisma.orgMember.findMany({
    where: { userId: requesterId, leftAt: null },
    select: {
      role: true,
      organization: {
        select: { id: true, name: true, description: true, status: true, createdAt: true },
      },
    },
    orderBy: { joinedAt: "asc" },
  });

  const data = memberships.map((m) => ({ ...m.organization, role: m.role }));
  ok(res, data);
}));

/**
 * GET /organizations/:id/surfaces
 * Connected surfaces for an org. Gated OWNER/ADMIN.
 */
router.get("/:id/surfaces", guard({ who: ["user"], params: { id: org.ownOrg }, check: org.admin }), async (req: Request, res: Response) => {
  try {
    const requesterId = getRequesterId(req);
    if (!requesterId) {
      res.status(401).json({ success: false, error: "Unauthorized" });
      return;
    }
    const orgId = req.params["id"] as string;

    if (!(await isOrgAdmin(requesterId, orgId))) {
      res.status(403).json({ success: false, error: "Requires OWNER or ADMIN" });
      return;
    }

    const surfaces = await prisma.connectedSurface.findMany({
      where: { orgId },
      include: { surface: true },
      orderBy: { createdAt: "asc" },
    });

    const data = surfaces.map((connection) => {
      const raw = connection.config && typeof connection.config === "object" && !Array.isArray(connection.config)
        ? connection.config as Record<string, unknown>
        : {};
      const config = Object.fromEntries(
        Object.entries(raw).filter(([key]) => !/(token|secret)/i.test(key)),
      );
      const hasConfigPair = typeof raw["configAccessToken"] === "string"
        && typeof raw["configRefreshToken"] === "string";
      if (hasConfigPair) {
        const rotatedAt = typeof raw["configTokenRotatedAt"] === "string"
          ? Date.parse(raw["configTokenRotatedAt"])
          : Number.NaN;
        const storedStatus = raw["configTokenStatus"];
        config["configTokenStatus"] = storedStatus === "expired"
          || (Number.isFinite(rotatedAt) && Date.now() - rotatedAt >= 12 * 60 * 60 * 1000)
          ? "expired"
          : storedStatus === "valid" ? "valid" : "present";
        if (Number.isFinite(rotatedAt)) config["configTokenRotatedAt"] = new Date(rotatedAt).toISOString();
      }
      return { ...connection, accessToken: undefined, refreshToken: undefined, config };
    });

    res.json(data);
  } catch (err) {
    log.error("[organizations] list surfaces error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

/**
 * GET /organizations/:id
 * Org details + members. Gated: caller must be a member.
 */
router.get("/:id", guard({ who: ["user"], params: { id: org.ownOrg } }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized();
  }
  const orgId = req.params["id"] as string;

  if (!(await isOrgMember(requesterId, orgId))) {
    throw forbidden("Not a member of this organization");
  }

  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { id: true, name: true, description: true, status: true, createdAt: true, createdBy: true },
  });
  if (!org) {
    throw notFound("Organization not found");
  }

  const members = await prisma.orgMember.findMany({
    where: { orgId, leftAt: null },
    select: {
      role: true,
      agentAdmin: true,
      joinedAt: true,
      user: { select: { id: true, email: true, name: true } },
    },
    orderBy: { joinedAt: "asc" },
  });

  ok(res, {
    ...org,
    members: members.map((m) => ({
      userId: m.user.id,
      email: m.user.email,
      name: m.user.name,
      role: m.role,
      agentAdmin: m.agentAdmin,
      joinedAt: m.joinedAt,
    })),
  });
}));

/** The person an admin adds, if they may be added: known, in this org and not a member yet; for a plain member (`admins`), not on the admin list. */
async function personToAdd(orgId: string, raw: string, admins?: ReadonlySet<string>): Promise<{ id: string; email: string }> {
  // `raw` may be a canonical Claw id, a Spaces workspace-scoped alias, or an
  // email — resolve through all three ladders before giving up.
  let targetUser = await findUserByAnyId(raw);
  if (!targetUser) targetUser = await prisma.user.findFirst({ where: { email: raw, orgId } });
  if (!targetUser) {
    throw notFound(`No user matches "${raw}"`);
  }
  // Only someone already in this org: an admin can't pull a user over from another org.
  if (targetUser.orgId !== orgId) {
    throw forbidden("That user belongs to another organization");
  }
  // Adding never changes a current member's role (that is PATCH, with its own checks).
  const current = await prisma.orgMember.findUnique({ where: { userId_orgId: { userId: targetUser.id, orgId } }, select: { leftAt: true } });
  if (current && current.leftAt === null) {
    throw conflict("Already a member. Change their role instead.");
  }
  if (admins?.has(targetUser.id)) throw conflict("Already approved as an admin. Add them as an admin.");
  return targetUser;
}

/** Make them a member with this role, with one audit row. */
async function addMember(orgId: string, requesterId: string, targetUserId: string, requestedRole: OrgRole) {
  const member = await prisma.orgMember.upsert({
    where: { userId_orgId: { userId: targetUserId, orgId } },
    create: { orgId, userId: targetUserId, role: requestedRole, invitedBy: requesterId },
    update: { role: requestedRole, leftAt: null },
  });

  await audit(orgId, requesterId, targetUserId, true, "added", { role: requestedRole });
  log.info(`[organizations] user ${targetUserId} added to org ${orgId} as ${requestedRole} by ${requesterId}`);
  return member;
}

/**
 * POST /organizations/:id/members
 * Add an existing claw user (by id or email) to the org. Gated OWNER/ADMIN.
 * Phase 1 has no invitations/email — the target user must already exist
 * (JIT-mirrored). Body: { userIdOrEmail: string, role?: "ADMIN" | "MEMBER" }.
 */
router.post("/:id/members", guard({ who: ["user"], params: { id: org.ownOrg }, check: org.admin }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized();
  }
  const orgId = req.params["id"] as string;

  if (!(await isOrgAdmin(requesterId, orgId))) {
    throw forbidden("Requires OWNER or ADMIN");
  }

  const body = req.body as { userIdOrEmail?: string; role?: string };
  const raw = (body.userIdOrEmail ?? "").trim();
  if (!raw) {
    throw badRequest("userIdOrEmail is required");
  }
  // POST never mints an OWNER — new members are MEMBER or ADMIN (an OWNER is
  // promoted afterwards via PATCH, which is OWNER-gated). Fails safe.
  const requestedRole: OrgRole = body.role === "ADMIN" ? "ADMIN" : "MEMBER";

  const targetUser = await personToAdd(orgId, raw, requestedRole === "MEMBER" ? await adminList(orgId, requesterId) : undefined);
  if (isDryRun(req)) {
    ok(res, { allowed: true, userId: targetUser.id });
    return;
  }
  // An admin was approved with a passkey when they were put on the list. `raw` is who the admin typed or picked.
  if (requestedRole === "ADMIN") await requireListAgrees(orgId, requesterId, targetUser.id, true);
  else await requireAdminPasskey(req, "org-member-add", `${raw} ${requestedRole}`);

  const member = await addMember(orgId, requesterId, targetUser.id, requestedRole);
  res.status(201).json({ success: true, data: member });
}));

/**
 * POST /organizations/:id/members/list
 * Add several people with one approval. Body: { people: string[] (ids or emails), role }. Nobody is
 * added unless all may be; then each is added on its own, and the answer says who was.
 */
router.post("/:id/members/list", guard({ who: ["user"], params: { id: org.ownOrg }, check: org.admin }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) throw unauthorized();
  const orgId = req.params["id"] as string;
  if (!(await isOrgAdmin(requesterId, orgId))) throw forbidden("Requires OWNER or ADMIN");

  const people = listOf(req.body, "people");
  const role: OrgRole = (req.body as { role?: string }).role === "ADMIN" ? "ADMIN" : "MEMBER";
  const found: Array<{ id: string; userId: string }> = [];
  const refused: string[] = [];
  const admins = role === "MEMBER" ? await adminList(orgId, requesterId) : undefined;
  for (const id of people) {
    try {
      const { id: userId } = await personToAdd(orgId, id, admins);
      if (found.some((f) => f.userId === userId)) throw conflict("On the list twice.");
      found.push({ id, userId });
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      const known = await prisma.user.findFirst({ where: { OR: [{ id }, { email: id }], orgId }, select: { name: true } });
      refused.push(`${known?.name ?? id}: ${err.message}`);
    }
  }
  if (refused.length > 0) throw conflict(`Nobody was added. ${refused.join("; ")}`);
  if (isDryRun(req)) {
    ok(res, { allowed: true, userIds: found.map((f) => f.userId) });
    return;
  }
  // As for one person: admins were approved when they were put on the data plane's list.
  if (role === "ADMIN") await requireListAgrees(orgId, requesterId, found.map((f) => f.userId), true);
  else await requireAdminPasskey(req, "org-member-add-list", `${role} ${listTarget(people)}`);

  const results = await mapWithConcurrency(found, LIST_CONCURRENCY, async ({ id, userId }) => {
    try {
      await addMember(orgId, requesterId, userId, role);
      return { id, ok: true };
    } catch (err) {
      log.error(`[organizations] could not add ${userId} to org ${orgId}: ${errMsg(err)}`);
      return { id, ok: false, error: "Couldn't be added. Try again." };
    }
  });
  ok(res, { results });
}));

/**
 * PATCH /organizations/:id/members/:userId
 * Change a member's role. Gated OWNER/ADMIN. Body: { role: "OWNER"|"ADMIN"|"MEMBER" }.
 */
router.patch("/:id/members/:userId", guard({ who: ["user"], params: { id: org.ownOrg, userId: userAcl.sameOrg } }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized();
  }
  const orgId = req.params["id"] as string;

  // The URL parameter may be a canonical Claw id OR a Spaces alias —
  // normalize when resolvable; otherwise the membership lookup reports not-found.
  const targetUserId = await resolveCanonicalUserIdOrSelf(req.params["userId"] as string);

  const role = (req.body as { role?: string }).role;
  if (role !== "OWNER" && role !== "ADMIN" && role !== "MEMBER") {
    throw badRequest("role must be OWNER, ADMIN, or MEMBER");
  }

  const existing = await prisma.orgMember.findUnique({
    where: { userId_orgId: { userId: targetUserId, orgId } },
    select: { role: true, leftAt: true },
  });
  if (!existing || existing.leftAt !== null) {
    throw notFound("Member not found in this organization");
  }
  if (!(await mayChangeMember(requesterId, orgId, targetUserId, isAdminRole(existing.role) && !isAdminRole(role)))) {
    throw forbidden("Requires OWNER or ADMIN");
  }

  // Anything touching the OWNER role — promoting a member TO owner, or changing
  // an existing OWNER's role — is OWNER-only. An ADMIN cannot self-promote to
  // OWNER or demote an owner (isOrgAdmin alone would allow both). This mirrors
  // the POST route, which never lets an ADMIN mint an OWNER.
  const targetIsOwner = existing.role === "OWNER";
  if ((role === "OWNER" || targetIsOwner) && !(await isOrgOwner(requesterId, orgId))) {
    throw forbidden("Only an OWNER can grant or change the OWNER role");
  }

  // Last-OWNER guard (mirrors DELETE): don't demote the sole OWNER and orphan
  // the org.
  if (targetIsOwner && role !== "OWNER") {
    const owners = await prisma.orgMember.count({ where: { orgId, role: "OWNER", leftAt: null } });
    if (owners <= 1) {
      throw conflict("Cannot demote the last OWNER of the organization");
    }
  }

  if (isDryRun(req)) {
    ok(res, { allowed: true });
    return;
  }
  // Becoming or stopping being an admin: the data plane's list first (OWNER <-> ADMIN is claw-auth's own).
  const crossesList = isAdminRole(role) !== isAdminRole(existing.role);
  if (crossesList) await requireListAgrees(orgId, requesterId, targetUserId, isAdminRole(role));
  // The passkey that changed the list approved an admin, not an owner.
  if (role !== existing.role && (!crossesList || role === "OWNER")) await requireAdminPasskey(req, "org-member-role", `${targetUserId} ${role}`);

  const member = await prisma.orgMember.update({
    where: { userId_orgId: { userId: targetUserId, orgId } },
    data: { role },
  });

  if (role !== existing.role) await audit(orgId, requesterId, targetUserId, RANK[role] > RANK[existing.role as OrgRole], "role", { from: existing.role, to: role });
  log.info(`[organizations] role of ${targetUserId} in org ${orgId} set to ${role} by ${requesterId}`);
  ok(res, member);
}));

/**
 * PUT /organizations/:id/members/:userId/agent-admin  { agentAdmin: boolean }
 * Make a member an agent admin (runs all the org's agents; middleware/agent-acl.ts isAgentAdmin),
 * or stop them being one. Org admins only: an agent admin can't make another.
 */
router.put("/:id/members/:userId/agent-admin", guard({ who: ["user"], params: { id: org.ownOrg, userId: userAcl.sameOrg } }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized();
  }
  const orgId = req.params["id"] as string;
  if (!(await isOrgAdmin(requesterId, orgId))) {
    throw forbidden("Requires an org admin");
  }
  const agentAdmin = (req.body as { agentAdmin?: unknown }).agentAdmin;
  if (typeof agentAdmin !== "boolean") {
    throw badRequest("agentAdmin must be a boolean");
  }
  const targetUserId = await resolveCanonicalUserIdOrSelf(req.params["userId"] as string);
  const target = await prisma.orgMember.findUnique({
    where: { userId_orgId: { userId: targetUserId, orgId } },
    select: { leftAt: true, agentAdmin: true },
  });
  if (!target || target.leftAt !== null) {
    throw notFound("Member not found in this organization");
  }
  await requireAdminPasskey(req, agentAdmin ? "agent-admin-add" : "agent-admin-remove", targetUserId);
  const member = await prisma.orgMember.update({
    where: { userId_orgId: { userId: targetUserId, orgId } },
    data: { agentAdmin },
  });
  if (agentAdmin !== target.agentAdmin) await audit(orgId, requesterId, targetUserId, agentAdmin, "agent-admin", { agentAdmin });
  log.info(`[organizations] agent admin of ${targetUserId} in org ${orgId} set to ${agentAdmin} by ${requesterId}`);
  ok(res, member);
}));

/**
 * DELETE /organizations/:id/members/:userId
 * Remove a member (soft — sets leftAt). Gated OWNER/ADMIN. Cannot remove the
 * last OWNER (org would be orphaned).
 */
router.delete("/:id/members/:userId", guard({ who: ["user"], params: { id: org.ownOrg, userId: userAcl.sameOrg } }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized();
  }
  const orgId = req.params["id"] as string;

  // The URL parameter may be a canonical Claw id OR a Spaces alias —
  // normalize when resolvable; otherwise the membership lookup reports not-found.
  const targetUserId = await resolveCanonicalUserIdOrSelf(req.params["userId"] as string);

  const target = await prisma.orgMember.findUnique({
    where: { userId_orgId: { userId: targetUserId, orgId } },
    select: { role: true, leftAt: true },
  });
  if (!target || target.leftAt !== null) {
    throw notFound("Member not found in this organization");
  }
  if (!(await mayChangeMember(requesterId, orgId, targetUserId, isAdminRole(target.role)))) {
    throw forbidden("Requires OWNER or ADMIN");
  }

  // Removing an OWNER is OWNER-only, as changing their role is (PATCH).
  if (target.role === "OWNER" && !(await isOrgOwner(requesterId, orgId))) {
    throw forbidden("Only an OWNER can remove an OWNER");
  }
  // Guard: don't strip the org of its last OWNER.
  if (target.role === "OWNER") {
    const owners = await prisma.orgMember.count({ where: { orgId, role: "OWNER", leftAt: null } });
    if (owners <= 1) {
      throw conflict("Cannot remove the last OWNER of the organization");
    }
  }
  if (isDryRun(req)) {
    ok(res, { allowed: true });
    return;
  }
  // An admin who leaves comes off the data plane's list first.
  if (isAdminRole(target.role)) await requireListAgrees(orgId, requesterId, targetUserId, false);
  else await requireAdminPasskey(req, "org-member-remove", targetUserId);

  await prisma.orgMember.update({
    where: { userId_orgId: { userId: targetUserId, orgId } },
    data: { leftAt: new Date(), agentAdmin: false },
  });

  await audit(orgId, requesterId, targetUserId, false, "removed", { role: target.role });
  log.info(`[organizations] ${targetUserId} removed from org ${orgId} by ${requesterId}`);
  void endRunsOfFormerMember(targetUserId, orgId);
  ok(res);
}));

export const organizationsRouter = router;
