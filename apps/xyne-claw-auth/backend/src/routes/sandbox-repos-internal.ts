import { Router } from "express";
import { asyncHandler, ok } from "../lib/http.js";
import { loadRuntimeRepoConfigs } from "../lib/sandbox-repo-configs.js";
import { guard } from "../acl/guard.js";

export const sandboxReposInternalRouter = Router();

sandboxReposInternalRouter.get(
  "/",
  guard({ who: ["service:xyne-claw"] }),
  asyncHandler(async (_req, res) => {
    // built-ins from code plus every org's workspace profiles; an org's edit of a built-in is not in this map
    ok(res, await loadRuntimeRepoConfigs());
  }),
);
