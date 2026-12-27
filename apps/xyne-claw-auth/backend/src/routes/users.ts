import { Router, type Request, type Response } from "express";
import { asyncHandler, ok, badRequest, notFound, HttpError } from "../lib/http.js";
import { prisma } from "../db.js";
import { ensureOrgMembership, ensureUserExists, findUserByAnyId } from "../lib/users-jit.js";
import { guard } from "../acl/guard.js";
import { getOrgId } from "../middleware/agent-acl.js";
import { isPerson, principalOf } from "../acl/principal.js";
import * as org from "../acl/policies/org.js";
import * as userAcl from "../acl/policies/user.js";

import { createLogger } from "../logger.js";
const log = createLogger("users");
const router = Router();

/**
 * GET /users/me
 *
 * The Spaces session identifies a workspace-scoped Spaces user, whereas Claw
 * owns the canonical person id. `requireAuth` resolves that identity before
 * this handler runs and stamps both values onto the request. The SPA must use
 * `userId` for every Claw URL; retaining the raw Spaces id here is useful only
 * to callers that also need to call Spaces directly.
 */
router.get("/me", guard({ who: ["user"] }), (req: Request, res: Response) => {
  const userId = req.headers["x-user-id"];
  if (typeof userId !== "string" || !userId) {
    res.status(401).json({ success: false, error: "authenticated user required" });
    return;
  }

  // The org the session acts in: browsers name it in what they sign for stored texts.
  const orgId = getOrgId(req);
  const spacesUserId = req.headers["x-spaces-user-id"];
  const spacesWorkspaceId = req.headers["x-spaces-workspace-id"];
  const spacesOrgMemberId = req.headers["x-spaces-org-member-id"];
  res.json({
    success: true,
    data: {
      userId,
      ...(orgId ? { orgId } : {}),
      ...(typeof spacesUserId === "string" && spacesUserId ? { spacesUserId } : {}),
      ...(typeof spacesWorkspaceId === "string" && spacesWorkspaceId ? { spacesWorkspaceId } : {}),
      ...(typeof spacesOrgMemberId === "string" && spacesOrgMemberId ? { spacesOrgMemberId } : {}),
    },
  });
});

/**
 * GET /users[?q=<substr>]
 *
 * List claw users for the Contributors typeahead. Only returns people who
 * already exist locally — sharing is limited to people who've actually
 * interacted with claw (webhook, dashboard, scheduled job). New Spaces
 * users become resolvable automatically once they trigger any JIT path.
 *
 * The `q` filter does a case-insensitive substring match on both `email`
 * and `name`. Capped at 20 to keep the dropdown payload small.
 *
 * Response: `{ success: true, data: [{ id, email, name }, ...] }`
 */
router.get("/", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const qRaw = req.query["q"];
  const q = typeof qRaw === "string" ? qRaw.trim() : "";
  const p = principalOf(req);
  const orgId = isPerson(p) ? p.orgId : undefined;
  if (!orgId) throw badRequest("orgId is required");

  const users = await prisma.user.findMany({
    where: {
      orgId,
      ...(q
        ? {
            OR: [
              { email: { contains: q, mode: "insensitive" as const } },
              { name: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    },
    select: { id: true, email: true, name: true },
    orderBy: { name: "asc" },
    take: 20,
  });

  ok(res, users);
}));

// Sync the caller's own Claw user row. Email and name come only from the person's Spaces profile
// (ensureUserExists reads it), never from the body: a body email would let a caller take a
// colleague's email, and email lookups (org member adds, shares) would resolve to them.
router.post("/", guard({ who: ["user"], body: { id: userAcl.self }, required: ["id"] }), asyncHandler(async (req: Request, res: Response) => {
  const p = principalOf(req);
  if (!isPerson(p)) throw notFound("User not found");
  const id = String((req.body as { id: string }).id).trim();

  // Org placement (§13): the mapping-aware JIT path puts a second-tenant user in the RIGHT org
  // (via SurfaceTenantLink), not the default, and refreshes email/name from Spaces.
  await ensureUserExists(id, "require-auth");
  const user = await prisma.user.findUnique({ where: { id: p.userId } });
  if (!user) {
    log.error(`[users] no Claw identity for verified user ${p.userId}`);
    throw new HttpError(503, "User identity is still being synchronized");
  }
  // Gap 8: re-assert OrgMembership for a pre-existing user (ensureUserExists
  // short-circuits without touching it when the row already exists). Idempotent.
  await ensureOrgMembership(user.id, user.orgId);

  // claw-auth no longer stores users' Spaces tokens or session ids (they let it
  // act as the user indefinitely). Spaces access is per request: the user's own
  // Claw session token when they are present, or the agent's app token (as its bot) in a run.

  ok(res, user);
}));

router.get("/:id", guard({ who: ["user"], params: { id: userAcl.sameOrg } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const p = principalOf(req);
  const orgId = isPerson(p) ? p.orgId : undefined;
  if (!orgId) throw notFound("User not found");

  // `:id` may be a canonical Claw id or a Spaces workspace-scoped alias —
  // resolve through the identity/exact-id ladder before scoping by org.
  const resolved = await findUserByAnyId(req.params.id);
  if (!resolved || resolved.orgId !== orgId) {
    throw notFound("User not found");
  }

  ok(res, { id: resolved.id, email: resolved.email, name: resolved.name });
}));

export { router as usersRouter };
