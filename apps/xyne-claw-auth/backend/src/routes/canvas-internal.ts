// TODO(claw-enc): move to the claw encryption service
// Interim canvas routes. No /decrypt route: hub knowledge and the twin decrypt in-process.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { asyncHandler, badRequest, HttpError } from "../lib/http.js";
import { createLogger } from "../logger.js";
import {
  CanvasFailure,
  editCanvasMarkdown,
  fillDeskCanvas,
  readCanvasMarkdown,
  reportDeskCanvasStatus,
  type SdlcScope,
} from "../services/canvasContent.js";
import type { SectionAction } from "@xyne/shared/canvas/markdownSection";

const log = createLogger("canvas-internal");

const SECTION_ACTIONS: ReadonlySet<string> = new Set(["replace_section", "insert_section", "remove_section"]);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** A secret only this process and the xyne-spaces MCP children it spawns know (adapters/xyne-spaces.ts). */
const LOOPBACK_SECRET = randomBytes(32).toString("base64url");
export function canvasLoopbackSecret(): string {
  return LOOPBACK_SECRET;
}

/**
 * Only the xyne-spaces MCP child this pod spawns may call: from loopback (the Istio sidecar
 * forwards inbound traffic from 127.0.0.6, so an exact match also refuses other pods and the
 * edge), carrying this process's loopback secret, which other MCP children never get.
 */
export function requireLoopback(req: Request, res: Response, next: NextFunction): void {
  const addr = req.socket.remoteAddress;
  const loopback = addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  const given = Buffer.from(String(req.headers["x-claw-canvas-secret"] ?? ""));
  const want = Buffer.from(LOOPBACK_SECRET);
  if (loopback && given.length === want.length && timingSafeEqual(given, want)) {
    next();
    return;
  }
  res.status(403).json({ success: false, error: "Canvas routes are reachable only from inside claw-auth" });
}

function sectionOf(v: unknown): { action: SectionAction; heading: string } | undefined {
  if (v === undefined) return undefined;
  const s = v as { action?: unknown; heading?: unknown };
  const heading = str(s?.heading);
  if (typeof s?.action !== "string" || !SECTION_ACTIONS.has(s.action) || !heading) {
    throw badRequest("section must be { action: replace_section|insert_section|remove_section, heading }");
  }
  return { action: s.action as SectionAction, heading };
}

function sdlcOf(v: unknown): SdlcScope | undefined {
  if (v === undefined) return undefined;
  const s = v as { artifact?: unknown; wiki?: { workspaceId?: unknown; channelId?: unknown; repoId?: unknown; generationCommit?: unknown } };
  if (s?.artifact === true) return { artifact: true };
  const channelId = str(s?.wiki?.channelId);
  if (!channelId) throw badRequest("sdlc must be { artifact: true } or { wiki: { channelId, repoId?, generationCommit? } }");
  const workspaceId = str(s.wiki?.workspaceId);
  const repoId = str(s.wiki?.repoId);
  const generationCommit = str(s.wiki?.generationCommit);
  return {
    wiki: { channelId, ...(workspaceId ? { workspaceId } : {}), ...(repoId ? { repoId } : {}), ...(generationCommit ? { generationCommit } : {}) },
  };
}

/**
 * A canvas read or edit for the Spaces tools: over the loopback routes below, or called directly
 * when the tools run in claw-auth's own process (mcp/spaces-in-process.ts).
 */
export async function canvasOp(op: "read" | "edit", body: Record<string, unknown> | undefined): Promise<unknown> {
  const canvasId = str(body?.["canvasId"]);
  const userId = str(body?.["userId"]);
  if (!canvasId || !userId) throw badRequest("canvasId and userId are required");
  if (op === "read") return readCanvasMarkdown(canvasId, userId, str(body?.["versionId"]));
  const markdown = typeof body?.["markdown"] === "string" ? body["markdown"] : undefined;
  const section = sectionOf(body?.["section"]);
  if (markdown === undefined && section?.action !== "remove_section") throw badRequest("markdown is required");
  const { persisted: _persisted, ...result } = await editCanvasMarkdown(canvasId, userId, {
    ...(markdown !== undefined ? { markdown } : {}),
    section,
    title: str(body?.["title"]),
    sdlc: sdlcOf(body?.["sdlc"]),
  });
  return result;
}

/** `${BASE}/internal/canvas`. */
export const canvasInternalRouter = Router();

canvasInternalRouter.post(
  "/read",
  asyncHandler(async (req, res) => {
    res.json(await canvasOp("read", req.body));
  }),
);

canvasInternalRouter.post(
  "/edit",
  asyncHandler(async (req, res) => {
    res.json(await canvasOp("edit", req.body));
  }),
);

/** `${BASE}/internal/desk-canvas`, called by xyne-claw sendCallback. */
export const deskCanvasCallbackRouter = Router();

deskCanvasCallbackRouter.post(
  "/callback/:canvasId",
  asyncHandler(async (req: Request<{ canvasId: string }>, res) => {
    const { canvasId } = req.params;
    const payload = (req.body ?? {}) as Record<string, unknown>;
    const status = typeof payload["status"] === "string" ? payload["status"] : undefined;
    const error = typeof payload["error"] === "string" && payload["error"] ? payload["error"] : undefined;
    const failed = (status !== undefined && status !== "completed") || !!error;
    const markdown = !failed && typeof payload["result"] === "string" ? payload["result"].trim() : "";

    // claw always gets a 200 once the run's fate is recorded, so it never retries a deterministic failure.
    let persisted = false;
    try {
      if (!markdown) throw new CanvasFailure(error ?? (failed ? `Agent run ${status}` : "The agent returned no canvas content"));
      persisted = (await fillDeskCanvas(canvasId, markdown)).persisted;
    } catch (err) {
      const reason = err instanceof CanvasFailure ? err.message : "Unexpected persistence failure";
      log.warn("[desk-canvas] marking failed", { canvasId, status, error: err instanceof Error ? err.message : String(err) });
      await fillDeskCanvas(canvasId, `Couldn't generate this canvas from the ticket thread: ${reason}`).catch((markErr) =>
        log.error("[desk-canvas] failed even to mark FAILED", { canvasId, error: markErr instanceof Error ? markErr.message : String(markErr) }),
      );
    }
    await reportDeskCanvasStatus(canvasId, { ...(status ? { status } : {}), ...(error ? { error } : {}) }).catch((err) =>
      log.warn("[desk-canvas] status report to Spaces failed", { canvasId, error: err instanceof Error ? err.message : String(err) }),
    );
    res.json({ success: true, persisted });
  }),
);

/** spaces-mcp markdown read for keyed canvases, behind requireUserAuth. */
export const canvasSdkRouter = Router();

const spacesUser = (req: Request): string => {
  const id = req.headers["x-spaces-user-id"];
  if (typeof id !== "string" || !id) throw new HttpError(401, "User session required");
  return id;
};

canvasSdkRouter.get(
  "/:canvasId/markdown",
  asyncHandler(async (req: Request<{ canvasId: string }>, res) => {
    res.json(await readCanvasMarkdown(req.params.canvasId, spacesUser(req)));
  }),
);
