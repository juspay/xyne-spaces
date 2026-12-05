// TODO(claw-enc): move to the claw encryption service
// Interim canvas routes. No /decrypt route: hub knowledge and the twin decrypt in-process.
import { Router, type NextFunction, type Request, type Response } from "express";
import { asyncHandler, badRequest, HttpError } from "../lib/http.js";
import { CONFIG } from "../config.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { createLogger } from "../logger.js";
import {
  CanvasFailure,
  editCanvasMarkdown,
  fillDeskCanvas,
  readCanvasMarkdown,
  reportDeskCanvasStatus,
  type SdlcScope,
} from "../services/canvasContent.js";
import type { SectionAction } from "../services/canvasMarkdown.js";

const log = createLogger("canvas-internal");

const SECTION_ACTIONS: ReadonlySet<string> = new Set(["replace_section", "insert_section", "remove_section"]);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

// TODO(claw-enc): move to the claw encryption service
/**
 * Only the MCP child this pod spawns may call. The Istio sidecar forwards inbound traffic from
 * 127.0.0.6, so an exact loopback match also refuses other pods and the edge.
 */
export function requireLoopback(req: Request, res: Response, next: NextFunction): void {
  const addr = req.socket.remoteAddress;
  if (addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1") {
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

// TODO(claw-enc): move to the claw encryption service
/** `${BASE}/internal/canvas`. */
export const canvasInternalRouter = Router();

canvasInternalRouter.post(
  "/read",
  asyncHandler(async (req, res) => {
    const canvasId = str(req.body?.canvasId);
    const userId = str(req.body?.userId);
    if (!canvasId || !userId) throw badRequest("canvasId and userId are required");
    res.json(await readCanvasMarkdown(canvasId, userId, str(req.body?.versionId)));
  }),
);

canvasInternalRouter.post(
  "/edit",
  asyncHandler(async (req, res) => {
    const canvasId = str(req.body?.canvasId);
    const userId = str(req.body?.userId);
    const markdown = typeof req.body?.markdown === "string" ? req.body.markdown : undefined;
    const section = sectionOf(req.body?.section);
    if (!canvasId || !userId) throw badRequest("canvasId and userId are required");
    if (markdown === undefined && section?.action !== "remove_section") throw badRequest("markdown is required");
    const { persisted: _persisted, ...result } = await editCanvasMarkdown(canvasId, userId, {
      ...(markdown !== undefined ? { markdown } : {}),
      section,
      title: str(req.body?.title),
      sdlc: sdlcOf(req.body?.sdlc),
    });
    res.json(result);
  }),
);

// TODO(claw-enc): move to the claw encryption service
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

// TODO(claw-enc): move to the claw encryption service
/**
 * SDK / spaces-mcp markdown routes for keyed canvases, behind requireUserAuth.
 * Accepted interim gap: the plaintext reply leaves through istio-ingress, not the gateway.
 */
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

canvasSdkRouter.patch(
  "/:canvasId/markdown",
  asyncHandler(async (req: Request<{ canvasId: string }>, res) => {
    const markdown = typeof req.body?.markdown === "string" ? req.body.markdown : "";
    if (!markdown) throw badRequest("markdown is required");
    const { id, title, url } = await editCanvasMarkdown(req.params.canvasId, spacesUser(req), { markdown });
    res.json({ id, title, url });
  }),
);

canvasSdkRouter.post(
  "/create",
  asyncHandler(async (req, res) => {
    const userId = spacesUser(req);
    const title = str(req.body?.title);
    const markdown = typeof req.body?.markdown === "string" ? req.body.markdown : "";
    if (!title || !markdown) throw badRequest("title and markdown are required");
    // With the caller's own session: the backend makes the row and an empty (keyed) doc. No markdown to the backend.
    const created = await internalFetch(`${CONFIG.spacesInternalUrl.replace(/\/+$/, "")}/api/canvas/claw/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: req.headers.cookie ?? "",
        ...(typeof req.headers["x-workspace-id"] === "string" ? { "x-workspace-id": req.headers["x-workspace-id"] } : {}),
      },
      body: JSON.stringify({
        title,
        visibility: req.body?.visibility === "PUBLIC" ? "PUBLIC" : "PRIVATE",
        ...(str(req.body?.channelId) ? { channelId: str(req.body?.channelId) } : {}),
      }),
    }, { timeoutMs: 30_000 });
    const row = (await created.json().catch(() => ({}))) as { id?: string; title?: string; url?: string; error?: string };
    if (!created.ok || !row.id) throw new HttpError(created.status < 500 ? created.status : 502, row.error ?? "Canvas create failed");
    const written = await editCanvasMarkdown(row.id, userId, { markdown });
    // the backend's reply title is sealed for the user's transit session; the caller sent it in plaintext.
    res.json({ id: row.id, title, url: row.url ?? written.url });
  }),
);
