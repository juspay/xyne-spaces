import { Router } from "express";
import { asyncHandler, ok } from "../lib/http.js";
import { SBX_GIT, internalBuiltinsEnabled } from "xyne-claw-shared";
import { loadEffectiveRepoConfigs } from "../lib/sandbox-repo-configs.js";
import { getRequesterId, requireClawAdmin } from "../middleware/agent-acl.js";
import { getWorkspaceIdForUser } from "../lib/spaces-db.js";

const router = Router();

/**
 * Catalog of sandbox repo setups for the agent-config UI (the "Sandbox
 * repository" dropdown). Source: the effective sandbox repo configs — the static
 * REPO_CONFIGS in xyne-claw-shared overlaid with rows from sandbox_repo_configs
 * (admin-managed), the SAME merged map the xyne-claw runtime fetches from
 * /internal/sandbox-repos to actually set the sandbox up.
 *
 * GET /api/v1/sandbox/repos → { success, data: [{ key, name, description, repoUrl, defaultBranch, template, sessionTimeoutMs, idleTimeoutMs }] }
 */
router.get("/repos", asyncHandler(async (req, res) => {
  // Built-ins plus the caller's workspace's own profiles.
  const requesterId = getRequesterId(req);
  const workspaceId = requesterId ? await getWorkspaceIdForUser(requesterId, "require-auth").catch(() => null) : null;
  const data = Object.entries(await loadEffectiveRepoConfigs(workspaceId)).map(([key, c]) => ({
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
router.get("/repos/:key", requireClawAdmin, asyncHandler(async (req, res) => {
  const key = String(req.params["key"] ?? "");
  const configs = await loadEffectiveRepoConfigs();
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
  // A client stack has no shared read-only sandbox, so it lists none of its repos.
  const data = internalBuiltinsEnabled()
    ? Object.entries(SBX_GIT.repoPaths).map(([key, path]) => ({ key, path }))
    : [];
  ok(res, data);
});

export default router;
