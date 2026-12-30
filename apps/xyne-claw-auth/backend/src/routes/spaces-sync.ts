import { Router, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import { OrgRole } from "@prisma/client";
import { prisma } from "../db.js";
import { asyncHandler, badRequest, conflict, ok } from "../lib/http.js";
import { ensureOrgMapping, ensureWorkspaceMapping, mapSurfaceStatus, type DbClient } from "../lib/spaces-mapping.js";
import { resolveSurfacePerson } from "../lib/identity-resolution.js";
import { provisionDefaultAgents } from "../lib/provision-org-agents.js";
import { createLogger } from "../logger.js";
import { guard } from "../acl/guard.js";

const log = createLogger("spaces-sync");
const router = Router();

function stringField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !value.trim()) {
    throw badRequest(`${key} is required`);
  }
  return value.trim();
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Platform roles are privileged, so this intentionally accepts only a literal
 * boolean from the already-authenticated internal provisioning contract.
 */
function optionalBoolean(body: Record<string, unknown>, key: string): boolean {
  const value = body[key];
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw badRequest(`${key} must be a boolean`);
  return value;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function mapOrgRole(role: string | undefined): OrgRole {
  const normalized = role?.trim().toUpperCase();
  if (
    normalized === OrgRole.OWNER ||
    normalized === OrgRole.ADMIN ||
    normalized === OrgRole.MEMBER ||
    normalized === OrgRole.COMMUNITY_MEMBER
  ) {
    return normalized;
  }
  // Unrecognized or missing role falls back to MEMBER.
  return OrgRole.MEMBER;
}

async function linkSpacesUserIdentity(
  client: DbClient,
  input: {
    orgId: string;
    userId: string;
    spacesUserId: string;
    spacesWorkspaceId: string;
    status?: string | undefined;
    /** Spaces org_members id — stored as the generic surface member key. */
    memberId?: string | undefined;
  },
): Promise<void> {
  const existing = await client.userSurfaceIdentity.findUnique({
    where: {
      surfaceId_surfaceWorkspaceId_surfaceUserId: {
        surfaceId: "spaces",
        surfaceWorkspaceId: input.spacesWorkspaceId,
        surfaceUserId: input.spacesUserId,
      },
    },
    select: { id: true, userId: true, orgId: true },
  });

  if (existing?.userId && existing.userId !== input.userId) {
    throw conflict(
      `Spaces user ${input.spacesUserId} in workspace ${input.spacesWorkspaceId} is already linked to Claw user ${existing.userId}`,
    );
  }
  if (existing?.orgId && existing.orgId !== input.orgId) {
    throw conflict(
      `Spaces user ${input.spacesUserId} in workspace ${input.spacesWorkspaceId} is already linked to Claw org ${existing.orgId}`,
    );
  }

  await client.userSurfaceIdentity.upsert({
    where: {
      surfaceId_surfaceWorkspaceId_surfaceUserId: {
        surfaceId: "spaces",
        surfaceWorkspaceId: input.spacesWorkspaceId,
        surfaceUserId: input.spacesUserId,
      },
    },
    create: {
      surfaceId: "spaces",
      surfaceWorkspaceId: input.spacesWorkspaceId,
      surfaceUserId: input.spacesUserId,
      orgId: input.orgId,
      userId: input.userId,
      ...(input.memberId ? { surfaceMemberId: input.memberId } : {}),
      status: mapSurfaceStatus(input.status),
      linkedAt: new Date(),
      lastSeenAt: new Date(),
    },
    update: {
      orgId: input.orgId,
      userId: input.userId,
      ...(input.memberId ? { surfaceMemberId: input.memberId } : {}),
      status: mapSurfaceStatus(input.status),
      lastSeenAt: new Date(),
      linkedAt: new Date(),
    },
  });
}

// Spaces provisions orgs, workspaces and people: a service acting across people by design.
router.post("/org", guard({ who: ["service:xyne-spaces"] }), asyncHandler(async (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown>;
  const spacesOrgId = stringField(body, "spacesOrgId");
  const name = stringField(body, "name");
  const result = await prisma.$transaction(async (tx) => {
    return ensureOrgMapping(tx, {
      spacesOrgId,
      name,
      description: optionalString(body, "description"),
      createdBySpacesUserId: optionalString(body, "createdBySpacesUserId"),
      status: optionalString(body, "status"),
      metadata: body["metadata"],
    });
  });
  provisionDefaultAgents(result.orgId).catch((err) => {
    log.error("[spaces-sync] provisionDefaultAgents failed", { orgId: result.orgId, err });
  });
  ok(res, result);
}));

router.post("/workspace", guard({ who: ["service:xyne-spaces"] }), asyncHandler(async (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown>;
  const spacesWorkspaceId = stringField(body, "spacesWorkspaceId");
  const spacesOrgId = stringField(body, "spacesOrgId");
  const result = await prisma.$transaction(async (tx) => {
    return ensureWorkspaceMapping(tx, {
      spacesWorkspaceId,
      spacesOrgId,
      name: optionalString(body, "name"),
      orgName: optionalString(body, "orgName"),
      description: optionalString(body, "description"),
      createdBySpacesUserId: optionalString(body, "createdBySpacesUserId"),
      status: optionalString(body, "status"),
      metadata: body["metadata"],
    });
  });
  provisionDefaultAgents(result.orgId).catch((err) => {
    log.error("[spaces-sync] provisionDefaultAgents failed", { orgId: result.orgId, err });
  });
  ok(res, result);
}));

router.post("/user", guard({ who: ["service:xyne-spaces"] }), asyncHandler(async (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown>;
  const spacesUserId = stringField(body, "spacesUserId");
  const spacesWorkspaceId = stringField(body, "spacesWorkspaceId");
  const spacesOrgId = stringField(body, "spacesOrgId");
  // Person resolution is EMAIL-PRIMARY (product decision) and shared with the
  // request-time JIT mirror — see src/lib/identity-resolution.ts for the full
  // fail-closed refusal policy (its refusals become HTTP 409 here via the
  // shared HttpError plumbing).
  const spacesOrgMemberId = optionalString(body, "spacesOrgMemberId")
    ?? optionalString(body, "orgMemberId");
  const email = normalizeEmail(stringField(body, "email"));
  const name = stringField(body, "name");
  // `grantClawAdmin` (Spaces' first member of an org) is ignored: admins are the data plane's
  // per-org list (middleware/agent-acl.ts orgAdmins), and its first admin is added by ops.
  const result = await prisma.$transaction(async (tx) => {
    const workspace = await ensureWorkspaceMapping(tx, {
      spacesWorkspaceId,
      spacesOrgId,
      name: optionalString(body, "workspaceName"),
      orgName: optionalString(body, "orgName"),
      createdBySpacesUserId: optionalString(body, "createdBySpacesUserId") ?? spacesUserId,
      status: "ACTIVE",
    });

    const resolution = await resolveSurfacePerson(tx, {
      orgId: workspace.orgId,
      email,
      exactUserId: spacesUserId,
      ...(spacesOrgMemberId ? { memberId: spacesOrgMemberId } : {}),
    });
    if (resolution.kind === "refused") {
      throw conflict(resolution.reason);
    }

    const canonicalUser = resolution.kind === "reuse"
      ? { id: resolution.userId }
      : await tx.user.create({
          // Claw owns its primary key; Spaces' workspace membership id lives
          // only in the UserSurfaceIdentity row linked below.
          data: {
            id: `claw-user-${randomUUID()}`,
            email,
            name,
            orgId: workspace.orgId,
          },
          select: { id: true },
        });

    if (resolution.kind === "reuse") {
      await tx.user.update({
        where: { id: canonicalUser.id },
        data: { email, name },
      });
    }

    // Only write `role` when the payload carries one: re-provisioning an
    // existing member must not silently demote an OWNER/ADMIN to the MEMBER
    // default the create branch needs.
    const suppliedRole = optionalString(body, "role");
    const role = suppliedRole ? mapOrgRole(suppliedRole) : undefined;
    // A sync keeps a member who left as they are, unless Spaces makes their inactive user active again.
    const status = optionalString(body, "status");
    const link = await tx.userSurfaceIdentity.findUnique({
      where: { surfaceId_surfaceWorkspaceId_surfaceUserId: { surfaceId: "spaces", surfaceWorkspaceId: spacesWorkspaceId, surfaceUserId: spacesUserId } },
      select: { status: true },
    });
    const reactivated = status === "ACTIVE" && link?.status === "INACTIVE";
    await tx.orgMember.upsert({
      where: { userId_orgId: { userId: canonicalUser.id, orgId: workspace.orgId } },
      create: {
        userId: canonicalUser.id,
        orgId: workspace.orgId,
        role: role ?? OrgRole.MEMBER,
        invitedBy: optionalString(body, "createdBySpacesUserId") ?? "spaces-sync",
        ...(mapSurfaceStatus(status) === "INACTIVE" ? { leftAt: new Date() } : {}),
      },
      update: { ...(role ? { role } : {}), ...(reactivated ? { leftAt: null } : {}) },
    });

    await linkSpacesUserIdentity(tx, {
      orgId: workspace.orgId,
      userId: canonicalUser.id,
      spacesUserId,
      spacesWorkspaceId,
      status,
      ...(spacesOrgMemberId ? { memberId: spacesOrgMemberId } : {}),
    });

    return {
      orgId: workspace.orgId,
      userId: canonicalUser.id,
      spacesUserId,
      reusedExistingUser: resolution.kind === "reuse",
    };
  });
  provisionDefaultAgents(result.orgId).catch((err) => {
    log.error("[spaces-sync] provisionDefaultAgents failed", { orgId: result.orgId, err });
  });
  ok(res, result);
}));

export const spacesSyncRouter = router;
