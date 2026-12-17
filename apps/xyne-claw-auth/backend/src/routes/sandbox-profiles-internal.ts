import { Router } from "express";
import { DEFAULT_REPO_CONFIGS, type RepoSetupConfig } from "xyne-claw-shared";
import { HttpError, asyncHandler, badRequest, notFound, ok } from "../lib/http.js";
import { isClawAdmin } from "../middleware/agent-acl.js";
import { connectionActor } from "../lib/data-plane.js";
import { loadProfiles } from "../lib/sandbox-profile-store.js";
import { loadEffectiveRepoConfigs, parseStoredRepoSetupConfig, resetTurnsOn, sameRepoConfig, switchProfile } from "../lib/sandbox-repo-configs.js";
import { listSandboxTemplates } from "../lib/sandbox-templates.js";
import { createLogger } from "../logger.js";

const log = createLogger("sandbox-profiles-internal");

/**
 * Spaces → sandbox profiles (Spaces service assertion). Spaces decides who may switch one off; this layer only
 * keeps ownership straight: a workspace's profile is reachable only with that workspaceId. Every profile row is
 * the vault's: each read and write is one data plane call (lib/sandbox-profile-store.ts), and fails when it can't
 * be reached. No config is written here: that takes a request another Claw admin approves
 * (admin-sandbox-environment-requests.ts). Nor is one turned on or reset: both take an approver's passkey, which their
 * browser gives claw-auth itself (admin-sandbox-repos.ts), never through Spaces.
 */
export const sandboxProfilesInternalRouter = Router();

export interface SandboxProfileRow {
  key: string;
  config: RepoSetupConfig;
  enabled: boolean;
  builtIn: boolean;
  /** A built-in whose stored copy differs from the code version. */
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

/** Built-ins (with any global override) plus the workspace's own rows, disabled ones included. */
sandboxProfilesInternalRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const workspaceId = str(req.query["workspaceId"]);
    if (!workspaceId) throw badRequest("workspaceId is required");
    const rows = new Map((await loadProfiles()).rows.map((row) => [row.key, row]));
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
  asyncHandler(async (_req, res) => {
    ok(res, await listSandboxTemplates(await loadEffectiveRepoConfigs()));
  }),
);

sandboxProfilesInternalRouter.get(
  "/claw-admin",
  asyncHandler(async (req, res) => {
    const userId = str(req.query["userId"]);
    if (!userId) throw badRequest("userId is required");
    ok(res, { isAdmin: await isClawAdmin(userId) });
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
    if (body["enabled"]) throw new HttpError(403, "a sandbox profile is turned on with an approver's passkey, on the Environments page", "admin-passkey-required");
    const row = (await loadProfiles()).rows.find((candidate) => candidate.key === key);
    // a workspace's own row, or 404: a key from another workspace must look missing
    if (!isBuiltIn(key) && row?.workspaceId !== workspaceId) throw notFound(`no sandbox profile "${key}"`, "sandbox_profile_not_found");
    // the person Spaces acts for, as the data plane names them
    const actor = { org: (await connectionActor(actorUserId)).orgId, user: actorUserId };
    const switched = await switchProfile({ actor, key, enabled: false, row });
    log.info(`[sandbox-profiles] ${actorUserId} switched "${key}" off`);
    ok(res, switched);
  }),
);
