/**
 * Evals router — composed from focused sub-routers. All routes are mounted
 * behind requireAuth + an admin check in http/routes.ts; that mount is disabled (not org-scoped).
 */
import { Router } from "express";
import { evalFoldersRouter } from "./folders.js";
import { evalGenerationsRouter } from "./generations.js";
import { evalJudgingRouter } from "./judging.js";

const router = Router();
router.use(evalFoldersRouter);
router.use(evalGenerationsRouter);
router.use(evalJudgingRouter);
// Off: Spaces thread mentions only (2026-11-12). Eval import posts to Spaces.
// router.use(evalImportRouter);

export { router as evalsRouter };
