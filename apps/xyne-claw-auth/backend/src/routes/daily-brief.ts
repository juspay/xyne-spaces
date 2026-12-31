import { Router, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import { prisma } from "../db.js";
import { getRequesterId, getOrgId, requireRequester } from "../middleware/agent-acl.js";
import { asyncHandler, ok, badRequest, unauthorized } from "../lib/http.js";
import { handleTarget, requireAdminPasskey } from "../lib/admin-passkey.js";
import { withGlobalLlmSlot } from "../lib/llm-slot.js";
import { createLogger } from "../logger.js";
import { CONFIG } from "../config.js";
import { TextInput, textSource } from "./texts.js";
import { deleteNamedTexts } from "../lib/data-plane.js";
import { clawUserTokenFromRequest, rememberRunClawUserToken } from "../lib/spaces-request-auth.js";
import {
  agentRunRepository,
  userAgentInstructionRepository,
  generatedContentRepository,
  DAILY_BRIEF_KIND,
} from "../repositories/index.js";
import {
  generateDailyBrief,
  briefDateBucket,
  renderBriefMarkdown,
  resolveBriefAgentSlug,
  DAILY_BRIEF_SLUG,
  type DailyBriefPayload,
} from "../services/dailyBrief.js";
import {
  recordDailyBriefOptInChange,
  recordDailyBriefRegeneration,
  recordDailyBriefSwitch,
  recordDailyBriefViewed,
  type BriefSwitchSource,
} from "../otel/daily-brief-metrics.js";

import { guard } from "../acl/guard.js";
import { principalOf } from "../acl/principal.js";
import { visibleWhere } from "../acl/policies/agent-list.js";
import { agentAdmin, member } from "../acl/policies/org.js";

const log = createLogger("daily-brief-routes");

const MAX_INSTRUCTIONS = 8000;
const MAX_REGENERATIONS_PER_DAY = 20;

/** One regeneration at a time per person; a pod that dies gives the slot back after ttlMs. */
const regenerationSlot = (userId: string) => ({
  key: `claw:daily-brief:regenerating:${userId}`,
  cap: 1,
  waitMs: 100,
  ttlMs: 15 * 60 * 1000,
  label: "daily-brief-regenerate",
});

const router = Router();

/** GET /config — the user's Daily Brief enable flag + custom instructions. */
router.get("/config", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = getRequesterId(req);
  const orgId = getOrgId(req);
  if (!userId || !orgId) throw unauthorized();
  const [user, instruction] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { dailyBriefEnabled: true } }),
    userAgentInstructionRepository.findByUserAndAgent(userId, orgId, DAILY_BRIEF_SLUG),
  ]);
  ok(res, {
    enabled: user?.dailyBriefEnabled ?? false,
    instructions: instruction?.instructions ?? "",
    instructionsEnabled: instruction ? instruction.enabled : true,
    updatedAt: instruction?.updatedAt ?? null,
  });
}));

/** PUT /config — toggle the brief on/off and/or set custom instructions. */
router.put("/config", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = getRequesterId(req);
  const orgId = getOrgId(req);
  if (!userId || !orgId) throw unauthorized();
  const body = req.body as {
    enabled?: unknown;
    instructions?: unknown;
    instructionsEnabled?: unknown;
  };

  if (body.instructionsEnabled !== undefined && typeof body.instructionsEnabled !== "boolean") {
    throw badRequest("instructionsEnabled must be a boolean");
  }

  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") {
      throw badRequest("enabled must be a boolean");
    }
    const before = await prisma.user
      .findUnique({ where: { id: userId }, select: { dailyBriefEnabled: true } })
      .catch(() => null);
    await prisma.user.update({
      where: { id: userId },
      data: {
        dailyBriefEnabled: body.enabled,
        ...(body.enabled ? { dailyBriefEnabledAt: new Date() } : {}),
      },
    });
    if (before && before.dailyBriefEnabled !== body.enabled) {
      recordDailyBriefOptInChange(body.enabled);
    }
  }

  if (body.instructions !== undefined || body.instructionsEnabled !== undefined) {
    const input = body.instructions === undefined || body.instructions === null ? undefined : TextInput.safeParse(body.instructions);
    if (input && !input.success) throw badRequest("instructions must be a string, a sealed text or null");
    // Absent instructionsEnabled keeps the historical write-enables behaviour.
    const enabled = typeof body.instructionsEnabled === "boolean" ? body.instructionsEnabled : true;
    const text = input?.data;
    if (text === undefined || text === "") {
      // null or "" clears the text, and deletes the stored one.
      const clear = body.instructions !== undefined;
      const before = clear ? await userAgentInstructionRepository.findByUserAndAgent(userId, orgId, DAILY_BRIEF_SLUG) : null;
      await userAgentInstructionRepository.upsert(userId, orgId, DAILY_BRIEF_SLUG, { enabled, ...(clear ? { instructions: "" } : {}) });
      await deleteNamedTexts({ orgId, userId }, [before?.instructions]);
    } else {
      const { source, base } = textSource(req, typeof text === "string" ? text.slice(0, MAX_INSTRUCTIONS) : text, true);
      await userAgentInstructionRepository.putInstructions({ orgId, userId }, DAILY_BRIEF_SLUG, source, base, enabled);
    }
  }

  const [user, instruction] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { dailyBriefEnabled: true } }),
    userAgentInstructionRepository.findByUserAndAgent(userId, orgId, DAILY_BRIEF_SLUG),
  ]);
  ok(res, {
    enabled: user?.dailyBriefEnabled ?? false,
    instructions: instruction?.instructions ?? "",
    instructionsEnabled: instruction ? instruction.enabled : true,
    updatedAt: instruction?.updatedAt ?? null,
  });
}));

/** GET /latest — today's stored brief (falls back to the most recent one). */
router.get("/latest", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = requireRequester(req);
  const orgId = getOrgId(req);
  const today = briefDateBucket();
  const todays = await generatedContentRepository.findForBucket(userId, DAILY_BRIEF_KIND, today);
  const row = todays ?? (await generatedContentRepository.findLatest(userId, DAILY_BRIEF_KIND));
  if (!row) {
    ok(res, { status: "none" });
    return;
  }
  if (orgId) void recordDailyBriefViewed(userId, orgId, today);
  ok(res, {
    status: row.status,
    date: row.dateBucket,
    content: row.content,
    data: row.data,
    generatedAt: row.generatedAt,
    isToday: row.dateBucket === today,
    open: (await agentRunRepository.withOpenScope([row]))[0]!.open,
  });
}));

/** GET /history — the user's recent briefs, newest first (for the history list). */
router.get("/history", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = requireRequester(req);
  const limitRaw = Number(req.query.limit);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 100) : 30;
  const rows = await generatedContentRepository.findHistory(userId, DAILY_BRIEF_KIND, limit);
  ok(res, (await agentRunRepository.withOpenScope(rows)).map((row) => ({
    date: row.dateBucket,
    status: row.status,
    content: row.content,
    data: row.data,
    agentSlug: row.agentSlug,
    generatedAt: row.generatedAt,
    open: row.open,
  })));
}));

/** GET /dates — every day the user has a brief for, newest first (date + status, no content). */
router.get("/dates", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = requireRequester(req);
  const limitRaw = Number(req.query.limit);
  const limit = Number.isFinite(limitRaw)
    ? Math.min(Math.max(Math.trunc(limitRaw), 1), 1000)
    : 365;
  const rows = await generatedContentRepository.findDateBuckets(userId, DAILY_BRIEF_KIND, limit);
  ok(res, rows.map((row) => ({ date: row.dateBucket, status: row.status })));
}));

/** GET /by-date/:date — the stored brief for one YYYY-MM-DD bucket. */
router.get("/by-date/:date", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = requireRequester(req);
  const date = String(req.params.date ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest("date must be YYYY-MM-DD");
  const row = await generatedContentRepository.findForBucket(userId, DAILY_BRIEF_KIND, date);
  if (!row) {
    ok(res, { status: "none", date });
    return;
  }
  ok(res, {
    status: row.status,
    date: row.dateBucket,
    content: row.content,
    data: row.data,
    agentSlug: row.agentSlug,
    generatedAt: row.generatedAt,
    isToday: row.dateBucket === briefDateBucket(),
    open: (await agentRunRepository.withOpenScope([row]))[0]!.open,
  });
}));

/**
 * POST /switched — beacon for "this user switched to another brief". The screen
 * holds the recent window in memory, so most switches never hit the server and
 * cannot be inferred from any other route.
 */
router.post("/switched", guard({ who: ["user"], check: member }), async (req: Request, res: Response) => {
  try {
    const userId = getRequesterId(req);
    const orgId = getOrgId(req);
    if (!userId) {
      res.status(401).json({ success: false, error: "Unauthorized" });
      return;
    }
    // Coerced, not validated: `source` is client-supplied and lands on a metric
    // label, so an unknown value must collapse into a known one rather than
    // open the label up to arbitrary cardinality.
    const body = req.body as { source?: unknown };
    const source: BriefSwitchSource = body.source === "date_picker" ? "date_picker" : "history_menu";
    if (orgId) await recordDailyBriefSwitch(userId, orgId, source, briefDateBucket());
    res.status(204).end();
  } catch (err) {
    log.error("[daily-brief] post switched", err);
    res.status(500).json({ success: false, error: "Failed to record brief switch" });
  }
});

/**
 * POST /regenerate — (SSE) re-run the brief now, streaming progress, and overwrite
 * today's stored brief. Emits: `start`, `progress` (label), `complete` (brief +
 * markdown), or `error`.
 */
router.post("/regenerate", guard({ who: ["user"], check: member }), async (req: Request, res: Response) => {
  const userId = getRequesterId(req);
  const orgId = getOrgId(req);
  if (!userId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }
  // Spaces' token for this user's brief: the run gets its id up front and the token is kept
  // under it, so the brief's Spaces calls go as the user.
  const clawUserToken = clawUserTokenFromRequest(req);
  const runSessionId = clawUserToken ? randomUUID() : undefined;
  if (runSessionId) await rememberRunClawUserToken(runSessionId, clawUserToken);

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (event: string, data: unknown) => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // Nothing is written between the last tool call and `emit_brief`, so both
  // downstream legs (Spaces backend ← here, browser ← Spaces backend) go idle
  // for minutes and an L7 proxy severs them — surfacing as "terminated" even
  // though the run completes. Same 15s comment frame as run-stream.ts; every
  // SSE parser on the path ignores comment lines.
  let keepalive: ReturnType<typeof setInterval> | null = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) {
      try { res.write(":ka\n\n"); } catch { /* response already torn down */ }
    }
  }, 15_000);

  // Abort the underlying run if the client disconnects.
  const abort = new AbortController();
  res.on("close", () => {
    if (keepalive) { clearInterval(keepalive); keepalive = null; }
    if (!res.writableEnded) abort.abort();
  });

  const dateBucket = briefDateBucket();
  // Read the row BEFORE generateDailyBrief flips it to "generating", otherwise
  // there is no way to tell a rejected brief from a retry after a failure.
  const existing = await generatedContentRepository
    .findForBucket(userId, DAILY_BRIEF_KIND, dateBucket)
    .catch(() => null);
  let started = false;
  try {
    await withGlobalLlmSlot(regenerationSlot(userId), async () => {
      started = true;
      const attempt = orgId ? await recordDailyBriefRegeneration(userId, orgId, dateBucket, existing) : 1;
      if (attempt > MAX_REGENERATIONS_PER_DAY) {
        send("error", { message: `You have regenerated today's brief ${MAX_REGENERATIONS_PER_DAY} times. You can do it again tomorrow.` });
        return;
      }
      send("start", { date: dateBucket });
      const result = await generateDailyBrief(userId, {
        signal: abort.signal,
        trigger: "regenerate",
        attempt,
        ...(runSessionId ? { sessionId: runSessionId } : {}),
        onProgress: (label) => send("progress", { label }),
      });
      if (result) {
        send("complete", { brief: result.brief satisfies DailyBriefPayload, content: result.content });
      } else {
        send("error", { message: "Could not generate the brief. Please try again." });
      }
    });
  } catch (err) {
    log.error("[daily-brief] regenerate", err);
    send("error", {
      message: !started ? "Your brief is already being generated. Try again when it is done." : err instanceof Error ? err.message : "Regeneration failed",
    });
  } finally {
    if (keepalive) { clearInterval(keepalive); keepalive = null; }
    if (!res.writableEnded) res.end();
  }
});

/**
 * GET /settings — which agent runs this org's brief + the pickable agents.
 * Readable by any authenticated user (informational). Returns the effective slug
 * (resolved override→default), the raw org override (null if unset), the
 * deployment default, and the enabled agents the caller may see, for a picker.
 */
router.get("/settings", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = getRequesterId(req);
  const orgId = getOrgId(req);
  const visible = await visibleWhere(principalOf(req)!);
  if (!userId || !orgId || !visible) throw unauthorized();
  const [org, agents, effective] = await Promise.all([
    prisma.organization.findUnique({ where: { id: orgId }, select: { dailyBriefAgentSlug: true } }),
    prisma.agent.findMany({
      where: { AND: [visible, { enabled: true }] },
      select: { slug: true, name: true },
      orderBy: { name: "asc" },
    }),
    resolveBriefAgentSlug(orgId),
  ]);
  ok(res, {
    agentSlug: effective,
    configured: org?.dailyBriefAgentSlug ?? null,
    default: CONFIG.dailyBriefAgentSlug,
    available: agents,
  });
}));

/**
 * PUT /settings — set (or clear, with null) which agent runs this org's brief.
 * AGENT-ADMIN only. A non-null slug must be an existing enabled agent in the org.
 */
router.put("/settings", guard({ who: ["user"], check: agentAdmin }), asyncHandler(async (req: Request, res: Response) => {
  const userId = getRequesterId(req);
  const orgId = getOrgId(req);
  if (!userId || !orgId) throw unauthorized();
  const body = req.body as { agentSlug?: unknown };
  if (body.agentSlug !== undefined && body.agentSlug !== null && typeof body.agentSlug !== "string") {
    throw badRequest("agentSlug must be a string or null");
  }
  const slug = typeof body.agentSlug === "string" ? body.agentSlug.trim() : "";

  let target = "default";
  if (slug) {
    const agent = await prisma.agent.findUnique({
      where: { orgId_slug: { orgId, slug } },
      select: { id: true, slug: true, enabled: true },
    });
    if (!agent) throw badRequest(`Agent '${slug}' not found in this org`);
    if (!agent.enabled) throw badRequest(`Agent '${slug}' is disabled`);
    target = handleTarget(agent);
  }

  await requireAdminPasskey(req, "daily-brief-agent", target, "agent-admin");
  await prisma.organization.update({
    where: { id: orgId },
    data: { dailyBriefAgentSlug: slug || null },
  });
  log.info(`[daily-brief] org ${orgId} brief agent set to '${slug || "(default)"}' by ${userId}`);

  ok(res, {
    agentSlug: await resolveBriefAgentSlug(orgId),
    configured: slug || null,
    default: CONFIG.dailyBriefAgentSlug,
  });
}));

// Re-export so callers can render a stored brief's JSON if needed.
export { renderBriefMarkdown };
export { router as dailyBriefRouter };
