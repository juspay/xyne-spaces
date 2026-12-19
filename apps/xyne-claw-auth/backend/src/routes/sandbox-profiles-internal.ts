import { Router, type NextFunction, type Request, type Response } from "express";
import { DEFAULT_REPO_CONFIGS, type RepoSetupConfig } from "xyne-claw-shared";
import { HttpError, asyncHandler, badRequest, notFound, ok } from "../lib/http.js";
import { isOrgAdmin } from "../middleware/agent-acl.js";
import { loadProfiles } from "../lib/sandbox-profile-store.js";
import { loadEffectiveRepoConfigs, parseStoredRepoSetupConfig, resetTurnsOn, sameRepoConfig, switchProfile } from "../lib/sandbox-repo-configs.js";
import { listSandboxTemplates } from "../lib/sandbox-templates.js";
import { resolveWorkspaceOrg, spacesWorkspaceFacts } from "../lib/spaces-mapping.js";
import { createLogger } from "../logger.js";
import { checked, guard } from "../acl/guard.js";
import { orgAdminActor, spacesUserOrg } from "../acl/policies/sandbox-profile.js";
import { enterAs, principalOf, type Principal } from "../acl/principal.js";

const log = createLogger("sandbox-profiles-internal");

/**
 * Spaces → sandbox profiles (Spaces service assertion). Every row is one org's (the org of the Spaces user or
 * workspace), and a workspace's profile is reachable only with that workspaceId. A built-in's row is that org's. A
 * switch runs as its actor, who must be an org admin of the org they act in (checked here, not only by Spaces). Every
 * profile row is the vault's: each read and write is one data plane call (lib/sandbox-profile-store.ts), and fails
 * when it can't be reached. No config is written here: that takes a request another admin of the org approves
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

/** Whether the Spaces user `spacesUserId` is an org admin of the claw org they act in for `workspaceId`. */
async function isSpacesUserOrgAdmin(spacesUserId: string, workspaceId: string): Promise<boolean> {
  const who = await spacesUserOrg(spacesUserId, workspaceId);
  return !!who && isOrgAdmin(who.userId, who.orgId);
}

/** The workspace's active claw org, its mapping registered or confirmed from what Spaces sent (lib/spaces-mapping.ts). */
async function activeWorkspaceOrg(workspaceId: string, req: Request): Promise<string | null> {
  const mapping = await resolveWorkspaceOrg(workspaceId, spacesWorkspaceFacts(req));
  return mapping.kind === "active" ? mapping.orgId : null;
}

/** The rest of a change runs as its actor (the guard checked them). */
function actAsActor(req: Request, _res: Response, next: NextFunction): void {
  enterAs(req, checked<Principal>(req, "actorUserId"), next);
}

/** The org every change below is made in: its actor's. */
function actorOrgId(req: Request): string {
  const p = principalOf(req);
  if (p?.kind !== "user" || !p.orgId) throw notFound("no claw org for this user", "sandbox_profile_org_not_found");
  return p.orgId;
}

/** Built-ins (with the org's override, if any) plus the workspace's own rows, disabled ones included. */
sandboxProfilesInternalRouter.get(
  "/",
  guard({ who: ["service:xyne-spaces"] }),
  asyncHandler(async (req, res) => {
    const workspaceId = str(req.query["workspaceId"]);
    if (!workspaceId) throw badRequest("workspaceId is required");
    const userId = str(req.query["userId"]);
    // a workspace with no (active) org shows the code's built-ins only
    const orgId = userId ? (await spacesUserOrg(userId, workspaceId))?.orgId ?? null : await activeWorkspaceOrg(workspaceId, req);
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
  guard({ who: ["service:xyne-spaces"] }),
  asyncHandler(async (req, res) => {
    // the deployed templates, plus those the workspace's profiles use
    const workspaceId = str(req.query["workspaceId"]);
    if (!workspaceId) throw badRequest("workspaceId is required");
    ok(res, await listSandboxTemplates(await loadEffectiveRepoConfigs(await activeWorkspaceOrg(workspaceId, req), workspaceId)));
  }),
);

// Spaces asks this before letting someone re-enable a profile or edit one: an org admin of the
// user's org. A change is made for that org only, a built-in's included.
sandboxProfilesInternalRouter.get(
  "/claw-admin",
  guard({ who: ["service:xyne-spaces"] }),
  asyncHandler(async (req, res) => {
    const userId = str(req.query["userId"]);
    if (!userId) throw badRequest("userId is required");
    ok(res, { isAdmin: await isSpacesUserOrgAdmin(userId, str(req.query["workspaceId"])) });
  }),
);

sandboxProfilesInternalRouter.post(
  "/:key/enabled",
  guard({ who: ["service:xyne-spaces"], body: { actorUserId: orgAdminActor }, required: ["actorUserId"] }),
  actAsActor,
  asyncHandler(async (req, res) => {
    const key = String(req.params["key"] ?? "");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const workspaceId = str(body["workspaceId"]);
    const actorUserId = str(body["actorUserId"]);
    if (!workspaceId) throw badRequest("workspaceId is required");
    if (typeof body["enabled"] !== "boolean") throw badRequest("enabled must be a boolean");
    if (body["enabled"]) throw new HttpError(403, "a sandbox profile is turned on with an org admin's passkey, on the Environments page", "admin-passkey-required");
    // The org is the actor's: the guard checked they are an org admin of it.
    const orgId = actorOrgId(req);
    const row = (await loadProfiles(orgId)).rows.find((candidate) => candidate.key === key);
    // a workspace's own row, or 404: a key from another workspace or org must look missing
    if (!isBuiltIn(key) && row?.workspaceId !== workspaceId) throw notFound(`no sandbox profile "${key}"`, "sandbox_profile_not_found");
    const switched = await switchProfile({ actor: { org: orgId, user: actorUserId }, key, enabled: false, row });
    log.info(`[sandbox-profiles] ${actorUserId} switched "${key}" off (org ${orgId})`);
    ok(res, switched);
  }),
);
