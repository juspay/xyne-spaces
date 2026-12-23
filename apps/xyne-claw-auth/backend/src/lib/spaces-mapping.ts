/**
 * The Spaces org and workspace → Claw org mapping (connected_surfaces), with Spaces the authority:
 * the Claw org is the one the Spaces org is linked to, never an org id from a request. Written by
 * spaces-sync provisioning, and registered or confirmed on every Spaces call that names a
 * workspace with its Spaces org and status (resolveWorkspaceOrg).
 */
import { prisma, type AppPrismaClient, type AppTransactionClient } from "../db.js";
import { conflict, HttpError } from "./http.js";
import { workspaceOrgId } from "./workspace-org.js";
import { signedQuery } from "./service-assertion.js";
import type { Request } from "express";

export type DbClient = AppPrismaClient | AppTransactionClient;

// The producer (Spaces) owns the status vocabulary. Unknown/missing values
// deliberately coerce to ACTIVE rather than 400 — the external provisioning
// contract must not break when Spaces ships a newer status value.
function mapOrgStatus(status: string | undefined): "ACTIVE" | "ARCHIVED" | "DELETED" {
  if (status === "ARCHIVED" || status === "DELETED") return status;
  return "ACTIVE";
}

// Same lenient producer contract as mapOrgStatus: any value other than an
// explicit "ACTIVE" (including unknown future statuses) coerces to INACTIVE
// so an unrecognized status fails safe (surface disabled, not hidden-active).
export function mapSurfaceStatus(status: string | undefined): "ACTIVE" | "INACTIVE" {
  return status === "ACTIVE" || !status ? "ACTIVE" : "INACTIVE";
}

/** The Spaces surface's id and key. An org's link is its row with no tenant; a workspace's, the workspace's id. */
const SPACES = "spaces";
const ORG_TENANT = "";

/** Set once the Spaces surface row is seen as it should be: it never changes after. */
let spacesSurfaceReady = false;

async function ensureSpacesSurface(client: DbClient): Promise<void> {
  if (spacesSurfaceReady) return;
  const byId = await client.surface.findUnique({ where: { id: SPACES }, select: { id: true, key: true } });
  if (byId) {
    if (byId.key !== SPACES) {
      await client.surface.update({ where: { id: SPACES }, data: { key: SPACES } });
    } else {
      spacesSurfaceReady = true;
    }
    return;
  }

  const byKey = await client.surface.findUnique({ where: { key: SPACES }, select: { id: true } });
  if (byKey && byKey.id !== SPACES) {
    throw conflict(`surface key "spaces" already exists with id ${byKey.id}; expected id "spaces"`);
  }

  await client.surface.create({
    data: {
      id: SPACES,
      key: SPACES,
      identityMode: "USER_ID",
      supportsUserResolution: true,
      status: "ACTIVE",
    },
  });
}

/** The Claw org Spaces org `spacesOrgId` is linked to, if any; two is a conflict. */
async function orgLinkOf(client: DbClient, spacesOrgId: string): Promise<string | undefined> {
  const rows = await client.connectedSurface.findMany({
    where: { surfaceId: SPACES, surfaceTenantId: ORG_TENANT, surfaceOrgId: spacesOrgId },
    select: { orgId: true },
    orderBy: { createdAt: "asc" },
    take: 2,
  });
  const orgIds = [...new Set(rows.map((row) => row.orgId))];
  if (orgIds.length > 1) throw conflict(`Spaces org ${spacesOrgId} maps to multiple Claw orgs: ${orgIds.join(",")}`);
  return orgIds[0];
}

/** A workspace mapping's key in its org. */
function workspaceKey(orgId: string, workspaceId: string) {
  return { orgId_surfaceId_surfaceTenantId: { orgId, surfaceId: SPACES, surfaceTenantId: workspaceId } };
}

/** A workspace mapping's config: what Spaces said the workspace is. */
function workspaceConfig(input: { name?: string | undefined; description?: string | undefined; metadata?: unknown }) {
  return {
    kind: "spaces-workspace",
    name: input.name ?? null,
    description: input.description ?? null,
    spacesMetadata: input.metadata ?? null,
  };
}

export async function ensureOrgMapping(
  client: DbClient,
  input: {
    spacesOrgId: string;
    name?: string | undefined;
    description?: string | undefined;
    createdBySpacesUserId?: string | undefined;
    status?: string | undefined;
    metadata?: unknown;
  },
): Promise<{ orgId: string; created: boolean }> {
  await ensureSpacesSurface(client);

  const linked = await orgLinkOf(client, input.spacesOrgId);
  if (linked) {
    if (input.name || input.description || input.status) {
      await client.organization.update({
        where: { id: linked },
        data: {
          ...(input.name ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.status ? { status: mapOrgStatus(input.status) } : {}),
        },
      });
    }
    return { orgId: linked, created: false };
  }

  if (!input.name) {
    throw conflict(`No Claw org mapping exists for Spaces org ${input.spacesOrgId}`);
  }

  const nameCollision = await client.organization.findUnique({
    where: { name: input.name },
    select: { id: true },
  });
  if (nameCollision) {
    throw conflict(`Claw organization name "${input.name}" already exists without a Spaces mapping`);
  }

  const org = await client.organization.create({
    data: {
      name: input.name,
      description: input.description ?? null,
      createdBy: input.createdBySpacesUserId || "spaces-sync",
      status: mapOrgStatus(input.status),
      metadata: {
        source: "spaces",
        spacesOrgId: input.spacesOrgId,
        spacesMetadata: input.metadata ?? null,
      },
    },
    select: { id: true },
  });

  await client.connectedSurface.create({
    data: {
      orgId: org.id,
      surfaceId: SPACES,
      surfaceTenantId: ORG_TENANT,
      surfaceOrgId: input.spacesOrgId,
      status: "ACTIVE",
      config: { kind: "spaces-org" },
    },
  });

  return { orgId: org.id, created: true };
}

export async function ensureWorkspaceMapping(
  client: DbClient,
  input: {
    spacesWorkspaceId: string;
    spacesOrgId: string;
    name?: string | undefined;
    orgName?: string | undefined;
    description?: string | undefined;
    createdBySpacesUserId?: string | undefined;
    status?: string | undefined;
    metadata?: unknown;
    /** The Spaces org's Claw org, when the caller has just found its link. */
    linkedOrgId?: string | undefined;
  },
): Promise<{ orgId: string; connectedSurfaceId: string; created: boolean }> {
  const org = input.linkedOrgId
    ? { orgId: input.linkedOrgId }
    : await ensureOrgMapping(client, {
        spacesOrgId: input.spacesOrgId,
        name: input.orgName,
        createdBySpacesUserId: input.createdBySpacesUserId,
      });

  const existingRows = await client.connectedSurface.findMany({
    where: {
      surfaceId: SPACES,
      surfaceTenantId: input.spacesWorkspaceId,
    },
    select: { id: true, orgId: true, surfaceOrgId: true },
    orderBy: { createdAt: "asc" },
    take: 2,
  });
  const conflicting = existingRows.find((row) => row.orgId !== org.orgId);
  if (conflicting) {
    throw conflict(`Spaces workspace ${input.spacesWorkspaceId} is already mapped to Claw org ${conflicting.orgId}`);
  }
  const mismatched = existingRows.find((row) => row.surfaceOrgId && row.surfaceOrgId !== input.spacesOrgId);
  if (mismatched) {
    throw conflict(
      `Spaces workspace ${input.spacesWorkspaceId} mapping has surfaceOrgId ${mismatched.surfaceOrgId}; Spaces says ${input.spacesOrgId}`,
    );
  }

  const row = await client.connectedSurface.upsert({
    where: workspaceKey(org.orgId, input.spacesWorkspaceId),
    create: {
      orgId: org.orgId,
      surfaceId: SPACES,
      surfaceTenantId: input.spacesWorkspaceId,
      surfaceOrgId: input.spacesOrgId,
      status: mapSurfaceStatus(input.status),
      config: workspaceConfig(input),
    },
    update: {
      surfaceOrgId: input.spacesOrgId,
      status: mapSurfaceStatus(input.status),
      // A confirmation that names only the org and status (resolveWorkspaceOrg) keeps the
      // workspace's name and description.
      ...(input.name !== undefined || input.description !== undefined || input.metadata !== undefined
        ? { config: workspaceConfig(input) }
        : {}),
    },
    select: { id: true },
  });

  // Any row of the workspace is this org's (another org's was refused above).
  return { orgId: org.orgId, connectedSurfaceId: row.id, created: existingRows.length === 0 };
}

/** What Spaces says about a workspace, read from its own database (never from a browser). */
export interface SpacesWorkspaceFacts {
  spacesOrgId: string;
  status: string | undefined;
  /** The Spaces org's name: with it, a Spaces org Claw hasn't seen gets its Claw org. */
  spacesOrgName?: string | undefined;
}

export type WorkspaceOrg = { kind: "active"; orgId: string } | { kind: "inactive" } | { kind: "unmapped" };

/**
 * The Claw org of Spaces workspace `workspaceId`. With Spaces' facts, the mapping is registered or
 * confirmed first (ensureWorkspaceMapping): the org is the Spaces org's Claw org, a workspace
 * already mapped to another org is refused (409), and a non-ACTIVE status makes it INACTIVE (no
 * agents). A Spaces org Claw has no org for gets one, with its org link, when the facts name it
 * (ensureOrgMapping, the spaces-sync rules); without its name the workspace stays unmapped.
 * Without the facts, only the stored ACTIVE mapping counts. A mapping already as Spaces says is
 * answered from one read; only a missing or changed one is written.
 */
export async function resolveWorkspaceOrg(workspaceId: string, spaces: SpacesWorkspaceFacts | undefined): Promise<WorkspaceOrg> {
  if (!spaces) {
    const orgId = await workspaceOrgId(workspaceId);
    return orgId ? { kind: "active", orgId } : { kind: "unmapped" };
  }
  const status = mapSurfaceStatus(spaces.status);
  const answer = (orgId: string): WorkspaceOrg => (status === "ACTIVE" ? { kind: "active", orgId } : { kind: "inactive" });
  const stored = await prisma.connectedSurface.findMany({
    where: {
      surfaceId: SPACES,
      OR: [{ surfaceTenantId: workspaceId }, { surfaceTenantId: ORG_TENANT, surfaceOrgId: spaces.spacesOrgId }],
    },
    select: { orgId: true, surfaceTenantId: true, surfaceOrgId: true, status: true },
    take: 4,
  });
  const links = stored.filter((row) => row.surfaceTenantId === ORG_TENANT);
  const mappings = stored.filter((row) => row.surfaceTenantId === workspaceId);
  const [link] = links;
  const [mapping] = mappings;
  if (links.length === 1 && mappings.length === 1 && link && mapping && mapping.orgId === link.orgId && mapping.surfaceOrgId === spaces.spacesOrgId && mapping.status === status) {
    return answer(link.orgId);
  }
  const mapped = await prisma.$transaction(async (tx) => {
    const linkedOrgId = await orgLinkOf(tx, spaces.spacesOrgId);
    if (!linkedOrgId && !spaces.spacesOrgName) return null;
    return ensureWorkspaceMapping(tx, {
      spacesWorkspaceId: workspaceId,
      spacesOrgId: spaces.spacesOrgId,
      status: spaces.status,
      ...(linkedOrgId ? { linkedOrgId } : { orgName: spaces.spacesOrgName }),
    });
  });
  return mapped ? answer(mapped.orgId) : { kind: "unmapped" };
}

/**
 * Spaces' facts about a workspace from a call's query (`spacesOrgId`, `workspaceStatus`,
 * `spacesOrgName`), if it sent them. Taken only when the service assertion signed the query
 * (lib/service-assertion.ts signedQuery): unsigned facts are refused.
 */
export function spacesWorkspaceFacts(req: Request): SpacesWorkspaceFacts | undefined {
  const source = req.query as Record<string, unknown> | undefined;
  const spacesOrgId = source?.["spacesOrgId"];
  if (typeof spacesOrgId !== "string" || !spacesOrgId.trim()) return undefined;
  if (!signedQuery(req)) throw new HttpError(400, "workspace facts must be signed");
  const text = (key: string): string | undefined => {
    const v = source?.[key];
    if (v !== undefined && typeof v !== "string") throw new HttpError(400, `${key} must be a string`);
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  const spacesOrgName = text("spacesOrgName");
  return { spacesOrgId: spacesOrgId.trim(), status: text("workspaceStatus"), ...(spacesOrgName ? { spacesOrgName } : {}) };
}
