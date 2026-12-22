import { Router } from "express";
import { asyncHandler, ok } from "../lib/http.js";
import { resolveGitScopeRunScope } from "../lib/git-scope-signing.js";
import { loadEffectiveRepoConfigs } from "../lib/sandbox-repo-configs.js";
import { guard } from "../acl/guard.js";

export const sandboxReposInternalRouter = Router();

sandboxReposInternalRouter.get(
  "/",
  guard({ who: ["run"] }),
  asyncHandler(async (req, res) => {
    // the run's own profiles, as git-scope signs them: its org's built-ins plus its workspace's (requireAgentRun set req.session)
    const run = await resolveGitScopeRunScope(req.session!);
    ok(res, await loadEffectiveRepoConfigs(run.orgId, run.workspaceId));
  }),
);
