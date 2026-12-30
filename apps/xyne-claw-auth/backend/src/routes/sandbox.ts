import { Router, type Request } from "express";
import { asyncHandler, ok } from "../lib/http.js";
import { SBX_GIT } from "xyne-claw-shared";
import { gitScopeReposForProfile } from "xyne-claw-shared/git-scope";
import { builtInsFor, loadEffectiveRepoConfigs } from "../lib/sandbox-repo-configs.js";
import { getWorkspaceIdForUser } from "../lib/spaces-db.js";
import { guard } from "../acl/guard.js";
import { admin, member } from "../acl/policies/org.js";
import { principalOf, type PersonPrincipal } from "../acl/principal.js";

const router = Router();

/** The caller's org's effective profiles plus their own workspace's (never another workspace's or org's). */
async function callerRepoConfigs(req: Request) {
  const p = principalOf(req) as PersonPrincipal;
  const workspaceId = await getWorkspaceIdForUser(p.userId, "require-auth").catch(() => null);
  return loadEffectiveRepoConfigs(p.orgId ?? null, workspaceId);
}

/**
 * Catalog of sandbox repo setups for the agent-config UI (the "Sandbox
 * repository" dropdown). Source: the effective sandbox repo configs of the
 * caller's org — the static REPO_CONFIGS in xyne-claw-shared overlaid with that
 * org's rows from sandbox_repo_configs (its org admins' edits of built-ins and
 * its workspaces' profiles). The runtime gets the same for its run's org and
 * workspace (/internal/sandbox-repos).
 *
 * GET /api/v1/sandbox/repos → { success, data: [{ key, name, description, repoUrl, defaultBranch, template, sessionTimeoutMs, idleTimeoutMs }] }
 */
router.get("/repos", guard({ who: ["user"], check: member }), asyncHandler(async (req, res) => {
  // Built-ins (as the caller's org has them) plus the caller's workspace's own profiles.
  const data = Object.entries(await callerRepoConfigs(req)).map(([key, c]) => ({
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
router.get("/repos/:key", guard({ who: ["user"], check: admin }), asyncHandler(async (req, res) => {
  const key = String(req.params["key"] ?? "");
  // The admin's org's built-ins plus their own workspace's profiles, as /repos lists them.
  const configs = await callerRepoConfigs(req);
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
 * UI's "Repo context" multi-select for read-only (forceReadOnlySandbox) agents. Only
 * those a built-in profile of the caller's org lists.
 *
 * GET /api/v1/sandbox/sbx-git-repos → { success, data: [{ key, path }] }
 */
router.get("/sbx-git-repos", guard({ who: ["user"] }), asyncHandler(async (req, res) => {
  const builtIns = await builtInsFor((principalOf(req) as PersonPrincipal).orgId ?? null);
  const names = new Set(Object.values(builtIns).flatMap(gitScopeReposForProfile).map((repo) => repo.split("/").at(-1)));
  ok(res, Object.entries(SBX_GIT.repoPaths).filter(([key]) => names.has(key)).map(([key, path]) => ({ key, path })));
}));

export default router;
