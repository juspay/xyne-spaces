import { Router } from "express";
import { asyncHandler, ok } from "../lib/http.js";
import { SBX_GIT } from "xyne-claw-shared";
import { loadEffectiveRepoConfigs } from "../lib/sandbox-repo-configs.js";
import { getOrgId, getRequesterId, requireOrgAdmin } from "../middleware/agent-acl.js";
import { getWorkspaceIdForUser } from "../lib/spaces-db.js";

const router = Router();

/**
 * Catalog of sandbox repo setups for the agent-config UI (the "Sandbox
 * repository" dropdown). Source: the effective sandbox repo configs of the
 * caller's org — the static REPO_CONFIGS in xyne-claw-shared overlaid with that
 * org's rows from sandbox_repo_configs (its org admins' edits of built-ins and
 * its workspaces' profiles). The runtime's map (/internal/sandbox-repos) has the
 * same workspace profiles, but the code's built-ins without any org's edits.
 *
 * GET /api/v1/sandbox/repos → { success, data: [{ key, name, description, repoUrl, defaultBranch, template, sessionTimeoutMs, idleTimeoutMs }] }
 */
router.get("/repos", asyncHandler(async (req, res) => {
  // Built-ins (as the caller's org has them) plus the caller's workspace's own profiles.
  const requesterId = getRequesterId(req);
  const workspaceId = requesterId ? await getWorkspaceIdForUser(requesterId, "require-auth").catch(() => null) : null;
  const data = Object.entries(await loadEffectiveRepoConfigs(getOrgId(req) ?? null, workspaceId)).map(([key, c]) => ({
    key,
    name: c.name,
    description: c.description,
    repoUrl: c.repoUrl,
    defaultBranch: c.defaultBranch,
    template: c.template,
    sessionTimeoutMs: c.sessionTimeoutMs,
    idleTimeoutMs: c.idleTimeoutMs,
  }));
  ok(res, data);
}));

/** Raw effective config for the Environments page's "Raw config" tab. Admin only: it carries every setup command. */
router.get("/repos/:key", requireOrgAdmin, asyncHandler(async (req, res) => {
  const key = String(req.params["key"] ?? "");
  // The admin's org's built-ins plus their own workspace's profiles, as /repos lists them; never another workspace's or org's.
  const requesterId = getRequesterId(req);
  const workspaceId = requesterId ? await getWorkspaceIdForUser(requesterId, "require-auth").catch(() => null) : null;
  const configs = await loadEffectiveRepoConfigs(getOrgId(req) ?? null, workspaceId);
  const config = Object.hasOwn(configs, key) ? configs[key] : undefined;
  if (!config) {
    res.status(404).json({ success: false, error: "Unknown sandbox profile" });
    return;
  }
  ok(res, { key, ...config });
}));

/**
 * The individual repos cloned into the shared read-only sbx-git sandbox
 * (SBX_GIT.repoPaths — the SAME list the prebake clones). Used by the agent-config
 * UI's "Repo context" multi-select for read-only (forceReadOnlySandbox) agents.
 *
 * GET /api/v1/sandbox/sbx-git-repos → { success, data: [{ key, path }] }
 */
router.get("/sbx-git-repos", (_req, res) => {
  const data = Object.entries(SBX_GIT.repoPaths).map(([key, path]) => ({ key, path }));
  ok(res, data);
});

export default router;
