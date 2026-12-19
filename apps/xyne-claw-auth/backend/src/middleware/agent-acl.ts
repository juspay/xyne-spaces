import type { Request, Response, NextFunction } from "express";
import { userRoleRepository, agentShareRepository } from "../repositories/index.js";
import { agentRepository } from "../repositories/index.js";
import { prisma } from "../db.js";
import { badRequest, unauthorized } from "../lib/http.js";
import { deviceCall } from "../lib/data-plane.js";
import { createLogger } from "../logger.js";

const log = createLogger("agent-acl");

// ── Helpers ────────────────────────────────────────────────────────────────────

/** How long one org's admin list is reused before the data plane is asked again. */
const ADMIN_LIST_MS = 30_000;
const adminLists = new Map<string, { until: number; users: ReadonlySet<string> }>();

/**
 * `orgId`'s admins, as the data plane keeps them (xyne-claw-encryption plane/admins.rs): the only
 * list that makes someone an admin. claw-auth's own tables (user_roles, OrgMember roles)
 * can't: the data plane changes it only with an existing admin's passkey. Asked as `askingUserId`;
 * reused for ADMIN_LIST_MS. When the data plane can't be asked, no one is an admin (fails closed).
 */
export async function orgAdmins(orgId: string, askingUserId: string, opts: { strict?: boolean } = {}): Promise<ReadonlySet<string>> {
  const now = Date.now();
  const kept = adminLists.get(orgId);
  if (kept && kept.until > now) return kept.users;
  try {
    const { admins } = (await deviceCall("admins", { orgId, userId: askingUserId }, {})) as { admins?: Array<{ user?: unknown }> };
    const users = new Set((admins ?? []).flatMap((a) => (typeof a.user === "string" ? [a.user] : [])));
    adminLists.set(orgId, { until: now + ADMIN_LIST_MS, users });
    return users;
  } catch (err) {
    log.warn(`[acl] org admins unavailable org=${orgId}: ${err instanceof Error ? err.message : String(err)}`);
    // `strict`: a caller that must know the list (e.g. "is X off it now?") gets the failure, not
    // an empty list that would read as "no one is an admin".
    if (opts.strict) throw err;
    return new Set();
  }
}

/** Forget `orgId`'s kept admin list (after it changes here). */
export function forgetOrgAdmins(orgId: string): void {
  adminLists.delete(orgId);
}

/**
 * Whether `userId` may use Search Evals in `orgId`: an admin of that org, or someone that org's
 * admin gave the narrower SEARCH_EVAL_ACCESS role (the feature's "without permission" mode runs
 * an ACL-bypassing search).
 */
export async function hasSearchEvalAccess(userId: string, orgId: string | undefined): Promise<boolean> {
  if (!userId || !orgId) return false;
  if (await isOrgAdmin(userId, orgId)) return true;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
  if (user?.orgId !== orgId) return false;
  return Boolean(await userRoleRepository.findByUserAndRole(userId, "SEARCH_EVAL_ACCESS"));
}

/**
 * Resolve the requesting user ID from the request.
 * Reads `x-user-id` header (set by the caller — Spaces backend or internal service).
 */
export function getRequesterId(req: Request): string | undefined {
  const id = req.headers["x-user-id"];
  return typeof id === "string" && id.trim() ? id.trim() : undefined;
}

export function requireRequester(req: Request, message?: string): string {
  const id = getRequesterId(req);
  if (!id) throw unauthorized(message);
  return id;
}

/**
 * Resolve the requesting org ID from the request.
 * Reads `x-org-id` header (set by `requireAuth` — see require-auth.ts).
 */
export function getOrgId(req: Request): string | undefined {
  const id = req.headers["x-org-id"];
  return typeof id === "string" && id.trim() ? id.trim() : undefined;
}

/** The session's org, or 400: for a route that works on that org's rows only. */
export function requireSessionOrg(req: Request): string {
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("x-org-id is required");
  return orgId;
}

/**
 * Org roles. `isOrgOwner` is true only for OWNER (claw-auth's own distinction, by the OrgMember
 * row); `isOrgAdmin` is the data plane's admin list for that org (orgAdmins), which the members
 * routes keep in line with OWNER and ADMIN.
 */
export async function isOrgOwner(userId: string, orgId: string): Promise<boolean> {
  if (!userId || !orgId) return false;
  const member = await prisma.orgMember.findUnique({
    where: { userId_orgId: { userId, orgId } },
    select: { role: true, leftAt: true },
  });
  return Boolean(member && member.leftAt === null && member.role === "OWNER");
}

/**
 * Whether `userId` is an admin of `orgId`: an active member of it (OrgMember not left, and User.orgId;
 * someone who moved to another org isn't) and on its data-plane admin list. There is no admin of every org: an admin acts on
 * their org's rows only, so a row found by id is checked with its own org (`isOrgAdmin(user,
 * row.orgId)`), never with "is this person an admin somewhere".
 */
export async function isOrgAdmin(userId: string, orgId: string | null | undefined): Promise<boolean> {
  if (!userId || !orgId) return false;
  // An active member of the org (left or never added: not its admin, whatever the list says).
  const member = await prisma.orgMember.findUnique({
    where: { userId_orgId: { userId, orgId } },
    select: { leftAt: true, user: { select: { orgId: true } } },
  });
  if (!member || member.leftAt !== null || member.user.orgId !== orgId) return false;
  return (await orgAdmins(orgId, userId)).has(userId);
}

/** Whether the requester is an admin of the request's own org (its session, `x-org-id`). */
export async function isRequestOrgAdmin(req: Request): Promise<boolean> {
  const userId = getRequesterId(req);
  return !!userId && isOrgAdmin(userId, getOrgId(req));
}

/**
 * Whether `userId` may run all of `orgId`'s agents: edit any of them, review agent requests, see
 * the org's jobs, metrics and audit log, manage shared model credentials. An org admin, or a member
 * an org admin made an agent admin (OrgMember.agentAdmin). It never decides trust (members, admins,
 * others' connections, custom connectors, org credentials: isOrgAdmin), and no admin reads or acts
 * as another person.
 */
export async function isAgentAdmin(userId: string, orgId: string | null | undefined): Promise<boolean> {
  if (!userId || !orgId) return false;
  const member = await prisma.orgMember.findUnique({
    where: { userId_orgId: { userId, orgId } },
    select: { agentAdmin: true, leftAt: true, user: { select: { orgId: true } } },
  });
  if (member?.agentAdmin && member.leftAt === null && member.user.orgId === orgId) return true;
  return isOrgAdmin(userId, orgId);
}

/** Whether the requester is an agent admin of the request's own org. */
export async function isRequestAgentAdmin(req: Request): Promise<boolean> {
  const userId = getRequesterId(req);
  return !!userId && isAgentAdmin(userId, getOrgId(req));
}

type AgentRecord = NonNullable<Awaited<ReturnType<typeof agentRepository.findBySlug>>>;

export interface AgentEditAccess {
  agent: AgentRecord;
  isOwner: boolean;
  /** True only for explicit EDITOR/CONTRIBUTOR AgentShare rows. Owners are represented by isOwner. */
  isContributor: boolean;
  /** Existing contributor/edit model: owner OR EDITOR/CONTRIBUTOR share. */
  canEdit: boolean;
}

/**
 * Existing agent contributor/edit ACL: the owner, or a user with an AgentShare
 * role of EDITOR or CONTRIBUTOR. The lookup is org-scoped by the caller's orgId.
 */
export async function getAgentEditAccess(
  userId: string,
  slug: string,
  orgId?: string | null,
): Promise<AgentEditAccess | null> {
  const agent = await agentRepository.findBySlug(slug, orgId);
  if (!agent) return null;

  const isOwner = agent.ownerUserId === userId;
  let isContributor = false;
  if (!isOwner) {
    const share = await agentShareRepository.findByAgentAndUser(agent.id, userId);
    isContributor = share?.role === "EDITOR" || share?.role === "CONTRIBUTOR";
  }

  return {
    agent,
    isOwner,
    isContributor,
    canEdit: isOwner || isContributor,
  };
}

// ── Middleware ─────────────────────────────────────────────────────────────────

/** Require the requester to be an admin of the request's own org (isRequestOrgAdmin). */
export async function requireOrgAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getRequesterId(req)) {
    res.status(401).json({ success: false, error: "x-user-id header is required" });
    return;
  }
  if (!(await isRequestOrgAdmin(req))) {
    res.status(403).json({ success: false, error: "Organization admin required" });
    return;
  }
  next();
}

/** Require the requester to be an agent admin of the request's own org (isRequestAgentAdmin). */
export async function requireAgentAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getRequesterId(req)) {
    res.status(401).json({ success: false, error: "x-user-id header is required" });
    return;
  }
  if (!(await isRequestAgentAdmin(req))) {
    res.status(403).json({ success: false, error: "Agent admin required" });
    return;
  }
  next();
}

/** Require Search Eval access in the request's org (hasSearchEvalAccess). */
export async function requireSearchEvalAccess(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "x-user-id header is required" });
    return;
  }

  const allowed = await hasSearchEvalAccess(requesterId, getOrgId(req));
  if (!allowed) {
    res.status(403).json({ success: false, error: "Search Eval access required" });
    return;
  }

  next();
}

/**
 * Require the requester to be the agent's owner OR an agent admin of the agent's org.
 */
export async function requireAgentOwnerOrAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "x-user-id header is required" });
    return;
  }

  const slug = req.params["slug"] as string | undefined;
  // Phase-2: scope the lookup to the caller's org so an agent in another org is
  // a 404 here (cross-org guard). Falls back to the global lookup when org
  // context is absent (non-requireAuth callers), which is safe while slug is
  // still globally unique.
  const agent = slug ? await agentRepository.findBySlug(slug, getOrgId(req)) : null;
  if (!agent) {
    log.warn(`[agent-acl/owner-or-admin] agent org-scoped miss slug=${slug ?? "none"} orgId=${getOrgId(req) ?? "none"} userId=${requesterId}`);
    res.status(404).json({ success: false, error: "Agent not found" });
    return;
  }

  const admin = await isAgentAdmin(requesterId, agent.orgId);
  const isOwner = agent.ownerUserId === requesterId;

  if (!admin && !isOwner) {
    res.status(403).json({
      success: false,
      error: "Only the agent owner or an agent admin can perform this action",
    });
    return;
  }

  (req as Request & { agentContext: AgentContext }).agentContext = {
    agent,
    isAdmin: admin,
    isOwner,
    isContributor: false,
  };

  next();
}

/**
 * Like requireAgentOwnerOrAdmin, but also accepts contributors (users with an
 * AgentShare row of role EDITOR or CONTRIBUTOR). Used for routes where
 * contributors should be able to act (e.g. agent-pinned MCP credentials,
 * agent-level skill attachments) but where SHARE MANAGEMENT itself should
 * stay owner-only to prevent privilege escalation between contributors.
 */
export async function requireAgentOwnerContributorOrAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "x-user-id header is required" });
    return;
  }

  const slug = req.params["slug"] as string | undefined;
  // Phase-2: org-scoped lookup (cross-org 404); falls back to global when org
  // context is absent. See requireAgentOwnerOrAdmin for the rationale.
  const access = slug ? await getAgentEditAccess(requesterId, slug, getOrgId(req)) : null;
  if (!access) {
    log.warn(`[agent-acl/contributor-or-admin] agent org-scoped miss slug=${slug ?? "none"} orgId=${getOrgId(req) ?? "none"} userId=${requesterId}`);
    res.status(404).json({ success: false, error: "Agent not found" });
    return;
  }

  const admin = await isAgentAdmin(requesterId, access.agent.orgId);
  const isOwner = access.isOwner;
  const isContributor = !admin && access.isContributor;

  if (!admin && !access.canEdit) {
    res.status(403).json({
      success: false,
      error: "Only the agent owner, contributors, or an agent admin can perform this action",
    });
    return;
  }

  (req as Request & { agentContext: AgentContext }).agentContext = {
    agent: access.agent,
    isAdmin: admin,
    isOwner,
    isContributor,
  };

  next();
}

// ── Types ──────────────────────────────────────────────────────────────────────

export interface AgentContext {
  agent: NonNullable<Awaited<ReturnType<typeof agentRepository.findBySlug>>>;
  isAdmin: boolean;
  isOwner: boolean;
  /** True if the requester has an EDITOR/CONTRIBUTOR share row. Always false
   *  when isOwner or isAdmin is true (short-circuit). */
  isContributor: boolean;
}

declare global {
  namespace Express {
    interface Request {
      agentContext?: AgentContext;
    }
  }
}
