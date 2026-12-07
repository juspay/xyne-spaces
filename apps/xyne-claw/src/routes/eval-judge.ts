import { trackHttpHandler } from '../http-work.js';
/**
 * S2S endpoints exposing the eval semantic judge to claw-auth.
 *
 * Same "LLM-on-claw-only" pattern as goal-judge: the LiteLLM key lives on claw,
 * so claw-auth POSTs each turn's (expected, generated) here and gets back a
 * `{ score, reasoning }`. The model list endpoint feeds claw-auth's judge model
 * picker.
 */
import { Router, type Request, type Response } from "express";
import { validateS2SKey } from "../middleware/auth.js";
import { judgeSemanticMatch, listJudgeModels } from "../eval-judge.js";
import { LITELLM } from "../config.js";
import { xorEnabled } from "../xor.js";
import { OPTIMIZATIONS, OPTIMIZATION_KEYS } from "../optimizations.js";

const router = Router();

router.post("/eval-judge", trackHttpHandler(validateS2SKey), trackHttpHandler(async (req: Request, res: Response): Promise<void> => {
  const body = req.body as {
    expected?: unknown;
    generated?: unknown;
    message?: unknown;
    prompt?: unknown;
    model?: unknown;
    copilot?: { token?: unknown; model?: unknown };
  } | undefined;

  if (!body || typeof body.expected !== "string" || typeof body.generated !== "string") {
    res.status(400).json({ success: false, error: "expected and generated must be strings" });
    return;
  }

  const result = await judgeSemanticMatch({
    expected: body.expected,
    generated: body.generated,
    message: typeof body.message === "string" ? body.message : undefined,
    prompt: typeof body.prompt === "string" ? body.prompt : undefined,
    model: typeof body.model === "string" ? body.model : undefined,
    copilot:
      body.copilot && typeof body.copilot.token === "string" && typeof body.copilot.model === "string"
        ? { token: body.copilot.token, model: body.copilot.model }
        : undefined,
  });

  res.json({ success: true, ...result });
}));

router.get("/eval-models", trackHttpHandler(validateS2SKey), trackHttpHandler(async (_req: Request, res: Response): Promise<void> => {
  const models = await listJudgeModels();
  const judgeBackends = xorEnabled() ? ["xor"] : [];
  const judgeBackendLabels: Record<string, string> = xorEnabled() ? { xor: "Xor (our Jev)" } : {};
  // defaultModel = what an empty model resolves to (judge + extraction fallback).
  const optimizations = OPTIMIZATION_KEYS.map((key) => ({
    key,
    summary: OPTIMIZATIONS[key].summary,
    defaultOn: OPTIMIZATIONS[key].defaultOn,
  }));
  res.json({ success: true, models, defaultModel: LITELLM.fastModel, judgeBackends, judgeBackendLabels, optimizations });
}));

export { router as evalJudgeRouter };
