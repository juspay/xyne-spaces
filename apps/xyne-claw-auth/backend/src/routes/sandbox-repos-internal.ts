import { Router } from "express";
import { asyncHandler, ok } from "../lib/http.js";
import { resolveRunSandboxScope } from "../lib/run-sandbox-scope.js";
import { loadEffectiveRepoConfigs } from "../lib/sandbox-repo-configs.js";
import { guard } from "../acl/guard.js";

export const sandboxReposInternalRouter = Router();

sandboxReposInternalRouter.get(
  "/",
  guard({ who: ["run"] }),
  asyncHandler(async (req, res) => {
    // the run's own profiles: its org's built-ins, without those it switched off, plus its workspace's
    // (requireAgentRun set req.session). The vault decides each claim's list on its own.
    const run = await resolveRunSandboxScope(req.session!);
    ok(res, await loadEffectiveRepoConfigs(run.orgId, run.workspaceId));
  }),
);
