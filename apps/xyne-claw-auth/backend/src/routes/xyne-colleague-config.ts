import { Router } from "express";
import { asyncHandler, badRequest, ok } from "../lib/http.js";
import { getRequesterId } from "../middleware/agent-acl.js";
import { xyneColleagueConfigRepository, type XyneColleaguePrompts } from "../repositories/index.js";
import { guard } from "../acl/guard.js";
import { createLogger } from "../logger.js";
import { writeAuditLog } from "../lib/audit.js";

const log = createLogger("xyne-colleague-config");

const MAX_PROMPT_CHARS = 40_000;
const PROMPT_KEYS = ["voicePrompt", "routerPrompt"] as const;

type Row = Awaited<ReturnType<typeof xyneColleagueConfigRepository.get>>;

const prompts = (row: Row): XyneColleaguePrompts => ({
  voicePrompt: row?.voicePrompt ?? null,
  routerPrompt: row?.routerPrompt ?? null,
});

const adminView = (row: Row) => ({
  ...prompts(row),
  updatedAt: row?.updatedAt.toISOString() ?? null,
  updatedByUserId: row?.updatedByUserId ?? null,
});

function parsePrompts(body: unknown): XyneColleaguePrompts {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("body must be an object");
  const out = {} as XyneColleaguePrompts;
  for (const key of PROMPT_KEYS) {
    const value = (body as Record<string, unknown>)[key];
    if (value !== null && typeof value !== "string") throw badRequest(`${key} must be a string or null`);
    // a blank prompt means "use the worker's built-in one"
    const trimmed = value?.trim() || null;
    if (trimmed && trimmed.length > MAX_PROMPT_CHARS) {
      throw badRequest(`${key} must be at most ${MAX_PROMPT_CHARS} characters`);
    }
    out[key] = trimmed;
  }
  return out;
}

export const adminXyneColleagueRouter = Router();

adminXyneColleagueRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    ok(res, adminView(await xyneColleagueConfigRepository.get()));
  }),
);

adminXyneColleagueRouter.put(
  "/",
  asyncHandler(async (req, res) => {
    const next = parsePrompts(req.body);
    const requesterId = getRequesterId(req) ?? null;
    const previous = await xyneColleagueConfigRepository.get();
    const row = await xyneColleagueConfigRepository.save(next, requesterId);
    log.info(`[xyne-colleague-config] ${requesterId ?? "unknown"} saved the prompts`);
    // before/after kept in full: the audit log is the prompts' history
    void writeAuditLog({
      ...(requesterId ? { actorUserId: requesterId } : {}),
      eventType: "AGENT_CONFIG_UPDATED",
      targetId: "xyne-colleague-config",
      description: "Xyne Colleague prompts updated",
      metadata: { kind: "xyneColleagueConfig", before: prompts(previous), after: prompts(row) },
    });
    ok(res, adminView(row));
  }),
);

/** Spaces backend → the prompts the Xyne Colleague worker loads at each call start. */
export const internalXyneColleagueRouter = Router();

internalXyneColleagueRouter.get(
  "/config",
  guard({ who: ["service:xyne-spaces"] }),
  asyncHandler(async (_req, res) => {
    ok(res, prompts(await xyneColleagueConfigRepository.get()));
  }),
);
