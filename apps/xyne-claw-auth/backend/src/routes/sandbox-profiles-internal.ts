import { Router, type Request } from "express";
import { DEFAULT_REPO_CONFIGS, type RepoSetupConfig } from "xyne-claw-shared";
import { HttpError, asyncHandler, badRequest, ok } from "../lib/http.js";
import { isOrgAdmin } from "../middleware/agent-acl.js";
import { loadProfiles } from "../lib/sandbox-profile-store.js";
import { loadEffectiveRepoConfigs, parseRepoSetupConfig } from "../lib/sandbox-repo-configs.js";
import { listSandboxTemplates } from "../lib/sandbox-templates.js";
import { resolveWorkspaceOrg, spacesWorkspaceFacts } from "../lib/spaces-mapping.js";
import { guard } from "../acl/guard.js";
import { orgAdminActor, spacesUserOrg } from "../acl/policies/sandbox-profile.js";

/**
 * Spaces → sandbox profiles (Spaces service assertion). Every row is one org's (the org of the Spaces user or
 * workspace), and a workspace's profile is reachable only with that workspaceId. A built-in's row is that org's. Every
 * profile row is the vault's: each read is one data plane call (lib/sandbox-profile-store.ts), and fails when it can't
 * be reached. Nothing is written here: a config takes a request another admin of the org approves
 * (admin-sandbox-environment-requests.ts), and switching a profile on or off, or a reset, takes an org admin's passkey,
 * which their browser gives claw-auth itself (admin-sandbox-repos.ts), never through Spaces.
 */
export const sandboxProfilesInternalRouter = Router();

export interface SandboxProfileRow {
  key: string;
  config: RepoSetupConfig;
  enabled: boolean;
  builtIn: boolean;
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

/** Built-ins (each on or off, as the org has it) plus the workspace's own rows, disabled ones included. */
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
    for (const [key, config] of Object.entries(DEFAULT_REPO_CONFIGS)) {
      profiles.push({ key, config, enabled: rows.get(key)?.enabled ?? true, builtIn: true, workspaceId: null, createdByUserId: null });
    }
    for (const row of rows.values()) {
      if (isBuiltIn(row.key) || row.workspaceId !== workspaceId) continue;
      const parsed = parseRepoSetupConfig(row.config);
      if (!parsed.ok) continue;
      profiles.push({
        key: row.key,
        config: parsed.config,
        enabled: row.enabled,
        builtIn: false,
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

// Spaces asks this in the SDLC hub (sdlcSandboxProfiles.ts): whether to show someone a profile's
// setup commands and its raw config tab, and whether to list the profiles that are switched off.
// Yes only for an org admin of the Claw org they act in for the workspace. Switching a profile on
// or off takes an admin's passkey, and a change of one is a request another admin approves with
// theirs: all on claw-auth's own routes, not through Spaces.
sandboxProfilesInternalRouter.get(
  "/claw-admin",
  guard({ who: ["service:xyne-spaces"] }),
  asyncHandler(async (req, res) => {
    const userId = str(req.query["userId"]);
    if (!userId) throw badRequest("userId is required");
    ok(res, { isAdmin: await isSpacesUserOrgAdmin(userId, str(req.query["workspaceId"])) });
  }),
);

// A switch through Spaces: on and off each take an org admin's passkey, which their browser gives claw-auth itself
// (admin-sandbox-repos.ts), so neither is taken here. Nothing changes.
sandboxProfilesInternalRouter.post(
  "/:key/enabled",
  guard({ who: ["service:xyne-spaces"], body: { actorUserId: orgAdminActor }, required: ["actorUserId"] }),
  asyncHandler(async () => {
    throw new HttpError(403, "a sandbox profile is switched on or off with an org admin's passkey, on the Environments page", "admin-passkey-required");
  }),
);
