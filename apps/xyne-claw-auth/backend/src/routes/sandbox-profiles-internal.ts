import { Router } from "express";
import { DEFAULT_REPO_CONFIGS, type RepoSetupConfig } from "xyne-claw-shared";
import { HttpError, asyncHandler, badRequest, notFound, ok } from "../lib/http.js";
import { isOrgAdmin } from "../middleware/agent-acl.js";
import { prisma } from "../db.js";
import { loadProfiles } from "../lib/sandbox-profile-store.js";
import { loadEffectiveRepoConfigs, loadRuntimeRepoConfigs, parseStoredRepoSetupConfig, resetTurnsOn, sameRepoConfig, switchProfile } from "../lib/sandbox-repo-configs.js";
import { listSandboxTemplates } from "../lib/sandbox-templates.js";
import { workspaceOrgId } from "../lib/workspace-org.js";
import { createLogger } from "../logger.js";

const log = createLogger("sandbox-profiles-internal");

/**
 * Spaces → sandbox profiles (Spaces service assertion). Spaces decides who may switch one off; this layer only
 * keeps ownership straight: every row is one org's (the org of the Spaces user or workspace), and a workspace's
 * profile is reachable only with that workspaceId. A built-in's row is that org's. Every profile row is
 * the vault's: each read and write is one data plane call (lib/sandbox-profile-store.ts), and fails when it can't
 * be reached. No config is written here: that takes a request another admin of the org approves
 * (admin-sandbox-environment-requests.ts). Nor is one turned on or reset: both take an org admin's passkey, which
 * their browser gives claw-auth itself (admin-sandbox-repos.ts), never through Spaces.
 */
export const sandboxProfilesInternalRouter = Router();

export interface SandboxProfileRow {
  key: string;
  config: RepoSetupConfig;
  enabled: boolean;
  builtIn: boolean;
  /** A built-in whose stored copy (this org's) differs from the code version. */
  overridden: boolean;
  /** Off, and turned on by a reset (lib/sandbox-repo-configs.ts). */
  resetTurnsOn: boolean;
  workspaceId: string | null;
  createdByUserId: string | null;
}

const isBuiltIn = (key: string): boolean => Object.hasOwn(DEFAULT_REPO_CONFIGS, key);

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The claw user and org a Spaces user acts as in `workspaceId`: their Spaces identity there (one per
 * workspace membership; any workspace when none is named), else a claw user by that id in its own org.
 */
async function spacesUserOrg(spacesUserId: string, workspaceId: string): Promise<{ userId: string; orgId: string } | null> {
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

/** Whether the Spaces user `spacesUserId` is an org admin of the claw org they act in for `workspaceId`. */
async function isSpacesUserOrgAdmin(spacesUserId: string, workspaceId: string): Promise<boolean> {
  const who = await spacesUserOrg(spacesUserId, workspaceId);
  return !!who && isOrgAdmin(who.userId, who.orgId);
}

/** Built-ins (with the org's override, if any) plus the workspace's own rows, disabled ones included. */
sandboxProfilesInternalRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const workspaceId = str(req.query["workspaceId"]);
    if (!workspaceId) throw badRequest("workspaceId is required");
    const userId = str(req.query["userId"]);
    // a workspace with no org shows the code's built-ins only
    const orgId = userId ? (await spacesUserOrg(userId, workspaceId))?.orgId ?? null : await workspaceOrgId(workspaceId);
    const rows = new Map((await loadProfiles(orgId)).rows.map((row) => [row.key, row]));
    const profiles: SandboxProfileRow[] = [];
    for (const [key, builtIn] of Object.entries(DEFAULT_REPO_CONFIGS)) {
      // only a row with no workspace owner overrides a built-in; a workspace's own row under that key is ignored
      const stored = rows.get(key);
      const row = stored && !stored.workspaceId ? stored : undefined;
      const parsed = row ? parseStoredRepoSetupConfig(row.config) : undefined;
      const config = parsed?.ok ? parsed.config : builtIn;
      profiles.push({
        key,
        config,
        enabled: row?.enabled ?? true,
        builtIn: true,
        overridden: !sameRepoConfig(config, builtIn),
        resetTurnsOn: resetTurnsOn(key, row),
        workspaceId: null,
        createdByUserId: null,
      });
    }
    for (const row of rows.values()) {
      if (isBuiltIn(row.key) || row.workspaceId !== workspaceId) continue;
      // addresses cleaned as everywhere stored rows are read, so what Spaces shows and sends back on an edit is clean
      const parsed = parseStoredRepoSetupConfig(row.config);
      if (!parsed.ok) continue;
      profiles.push({
        key: row.key,
        config: parsed.config,
        enabled: row.enabled,
        builtIn: false,
        overridden: false,
        resetTurnsOn: false,
        workspaceId: row.workspaceId,
        createdByUserId: row.createdByUserId,
      });
    }
    ok(res, profiles.sort((a, b) => a.key.localeCompare(b.key)));
  }),
);

sandboxProfilesInternalRouter.get(
  "/templates",
  asyncHandler(async (req, res) => {
    // the workspace's org when Spaces names one; else every template a profile uses (the runtime's set)
    const workspaceId = str(req.query["workspaceId"]);
    const configs = workspaceId
      ? await loadEffectiveRepoConfigs(await workspaceOrgId(workspaceId))
      : await loadRuntimeRepoConfigs();
    ok(res, await listSandboxTemplates(configs));
  }),
);

// Spaces asks this before letting someone re-enable a profile or edit one: an org admin of the
// user's org. A change is made for that org only, a built-in's included.
sandboxProfilesInternalRouter.get(
  "/claw-admin",
  asyncHandler(async (req, res) => {
    const userId = str(req.query["userId"]);
    if (!userId) throw badRequest("userId is required");
    ok(res, { isAdmin: await isSpacesUserOrgAdmin(userId, str(req.query["workspaceId"])) });
  }),
);

sandboxProfilesInternalRouter.post(
  "/:key/enabled",
  asyncHandler(async (req, res) => {
    const key = String(req.params["key"] ?? "");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const workspaceId = str(body["workspaceId"]);
    const actorUserId = str(body["actorUserId"]);
    if (!workspaceId || !actorUserId) throw badRequest("workspaceId and actorUserId are required");
    if (typeof body["enabled"] !== "boolean") throw badRequest("enabled must be a boolean");
    if (body["enabled"]) throw new HttpError(403, "a sandbox profile is turned on with an org admin's passkey, on the Environments page", "admin-passkey-required");
    // The org is the workspace's. Who switched it off is only recorded, as Spaces names them: turning a profile off
    // never waits for that person to be known here.
    const orgId = await workspaceOrgId(workspaceId);
    if (!orgId) throw notFound("no claw org for this workspace", "sandbox_profile_org_not_found");
    const row = (await loadProfiles(orgId)).rows.find((candidate) => candidate.key === key);
    // a workspace's own row, or 404: a key from another workspace or org must look missing
    if (!isBuiltIn(key) && row?.workspaceId !== workspaceId) throw notFound(`no sandbox profile "${key}"`, "sandbox_profile_not_found");
    const switched = await switchProfile({ actor: { org: orgId, user: actorUserId }, key, enabled: false, row });
    log.info(`[sandbox-profiles] ${actorUserId} switched "${key}" off (org ${orgId})`);
    ok(res, switched);
  }),
);
