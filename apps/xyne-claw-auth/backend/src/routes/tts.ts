import { Router, type NextFunction, type Request, type Response } from "express";
import { synthesizeSpeech, TtsServiceError } from "../lib/azure-tts.js";
import { guard } from "../acl/guard.js";
import { callerService } from "../lib/service-assertion.js";
import { personLimiter } from "../middleware/rate-limiters.js";
import { requireAgentRun } from "../middleware/require-auth.js";

const MAX_TEXT_LENGTH = 2_000;

export const ttsRouter = Router();

interface TtsBody {
  text?: unknown;
  voice?: unknown;
}

const narrationLimiter = personLimiter(60);

/** The runtime narrates for a run: it sends the run's token, and the run's person is counted. Spaces calls as itself. */
function runtimeNeedsRun(req: Request, res: Response, next: NextFunction): void {
  if (callerService(req) !== "xyne-claw") {
    next();
    return;
  }
  requireAgentRun(req, res, (err?: unknown) => (err ? next(err) : narrationLimiter(req, res, next))).catch(next);
}

ttsRouter.post("/", runtimeNeedsRun, guard({ who: ["service:xyne-spaces", "run"] }), async (req: Request, res: Response) => {
  const body = req.body as TtsBody;
  if (
    typeof body.text !== "string" ||
    body.text.trim().length === 0 ||
    body.text.length > MAX_TEXT_LENGTH
  ) {
    res.status(400).json({
      success: false,
      error: `text must be a non-empty string of at most ${MAX_TEXT_LENGTH} characters`,
    });
    return;
  }
  if (body.voice !== undefined && (typeof body.voice !== "string" || !body.voice.trim())) {
    res.status(400).json({ success: false, error: "voice must be a non-empty string" });
    return;
  }

  try {
    const data = await synthesizeSpeech(
      body.text,
      typeof body.voice === "string" ? body.voice.trim() : undefined,
    );
    res.json({ success: true, data });
  } catch (error) {
    if (error instanceof TtsServiceError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
      return;
    }
    res.status(500).json({ success: false, error: "TTS synthesis failed" });
  }
});
