import { Router } from "express";
import { asyncHandler, ok } from "../lib/http.js";
import { loadRuntimeRepoConfigs } from "../lib/sandbox-repo-configs.js";

export const sandboxReposInternalRouter = Router();

sandboxReposInternalRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    // built-ins from code plus every org's workspace profiles; an org's edit of a built-in is not in this map
    ok(res, await loadRuntimeRepoConfigs());
  }),
);
