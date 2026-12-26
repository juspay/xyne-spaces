/**
 * S2S endpoint exposing the eval-pair extractor to claw-auth.
 *
 * claw-auth fetches a thread from Spaces, normalizes it (role tags, quote
 * stripping), POSTs the ordered messages here, and gets back the selected
 * (query, response) pairs — reconstructed verbatim from the thread.
 */
import { Router, type Request, type Response } from "express";
import { requireClawAuthService } from "../middleware/auth.js";
import { createLogger } from "../logger.js";
import { extractEvalPairs, type ThreadMessage } from "../eval-extract.js";

const log = createLogger("eval-extract");
const router = Router();

/** claw-auth reads at most 500 mails or 300 messages of a thread, and a message has at most 40,000 characters. */
const MAX_MESSAGES = 500;
const MAX_TOTAL_CHARS = 12_500_000;

const ROLES = new Set(["customer", "human-agent", "bot", "other"]);

router.post("/eval-extract", requireClawAuthService, async (req: Request, res: Response): Promise<void> => {
  const body = req.body as { messages?: unknown; kind?: unknown; model?: unknown; copilot?: { token?: unknown; model?: unknown } } | undefined;
  if (!body || !Array.isArray(body.messages)) {
    res.status(400).json({ success: false, error: "messages array is required" });
    return;
  }

  const messages: ThreadMessage[] = [];
  for (const m of body.messages) {
    if (!m || typeof m !== "object") continue;
    const o = m as Record<string, unknown>;
    if (typeof o["id"] !== "string" || typeof o["text"] !== "string") continue;
    messages.push({
      id: o["id"],
      text: o["text"],
      role: ROLES.has(o["role"] as string) ? (o["role"] as ThreadMessage["role"]) : "other",
    });
  }
  if (messages.length === 0) {
    res.status(400).json({ success: false, error: "no valid messages (need {id, text, role})" });
    return;
  }

  const chars = messages.reduce((n, m) => n + m.id.length + m.text.length, 0);
  if (messages.length > MAX_MESSAGES || chars > MAX_TOTAL_CHARS) {
    log.warn(`[eval-extract] refused a thread of ${messages.length} messages and ${chars} characters`);
    res.status(400).json({ success: false, error: `a thread can have at most ${MAX_MESSAGES} messages and ${MAX_TOTAL_CHARS} characters` });
    return;
  }

  const copilot =
    body.copilot && typeof body.copilot.token === "string" && typeof body.copilot.model === "string"
      ? { token: body.copilot.token, model: body.copilot.model }
      : undefined;
  const result = await extractEvalPairs({
    messages,
    ...(copilot ? { copilot } : {}),
    kind: body.kind === "email" ? "email" : "chat",
    model: typeof body.model === "string" ? body.model : undefined,
  });

  res.json({ success: true, ...result });
});

export { router as evalExtractRouter };
