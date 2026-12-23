// TODO(claw-enc): move to the claw encryption service
// Interim canvas routes. No /decrypt route: hub knowledge and the twin decrypt in-process.
import { Router, type NextFunction, type Request, type Response } from "express";
import { SPACES_HOST_TOKEN_HEADER, type SpacesHostOp } from "xyne-claw-shared/mcp/protocol";
import { asyncHandler, badRequest, errMsg, HttpError } from "../lib/http.js";
import { verifySpacesHostToken } from "../lib/spaces-request-auth.js";
import { requireResultToken } from "../middleware/require-auth.js";
import { guard } from "../acl/guard.js";
import { canvasRun } from "../acl/policies/runtime.js";
import { enterAs, isSelf, principalOf, type Principal } from "../acl/principal.js";
import { storedRunPrincipal, userPrincipal } from "../acl/identity.js";
import { resolveClawUserIdForSpacesIdentity } from "../lib/users-jit.js";
import { createLogger } from "../logger.js";
import { forwardAttachmentIngest } from "./attachments.js";
import { editCanvasMarkdown, readCanvasMarkdown, type SdlcScope } from "../services/canvasContent.js";
import { handleDeskCanvasCallback } from "../lib/desk-canvas-callback.js";
import type { SectionAction } from "@xyne/shared/canvas/markdownSection";

const log = createLogger("canvas-internal");

const SECTION_ACTIONS: ReadonlySet<string> = new Set(["replace_section", "insert_section", "remove_section"]);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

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

/** A canvas read or edit for the Spaces tools, over the host relay below. */
async function canvasOp(op: "read" | "edit", body: Record<string, unknown> | undefined): Promise<unknown> {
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

/**
 * `${BASE}/internal/spaces-tools`: the MCP service's host relay for the Spaces tools, under the
 * host token claw-auth minted into the call's dispatch (lib/spaces-request-auth.ts). The token is
 * the caller's proof: the request runs as the run that made the call when the token names one
 * (an agent's own run calls Spaces as its bot, which is no Claw user), else as the token's
 * person, and acts for the token's Spaces user only.
 */
export const spacesToolsRelayRouter = Router();

/** Who the token's call acts as: its run (by the run's row), else the person it names. */
async function hostPrincipal(claims: { user: string; ws: string; run?: string | undefined }): Promise<Principal | undefined> {
  if (claims.run) return storedRunPrincipal(claims.run);
  const userId = await resolveClawUserIdForSpacesIdentity(claims.user, claims.ws || undefined);
  return userId ? userPrincipal(userId, undefined, [claims.user]) : undefined;
}

function hostToken(op: SpacesHostOp) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const claims = verifySpacesHostToken(req.headers[SPACES_HOST_TOKEN_HEADER], op);
    if (!claims) {
      res.status(403).json({ error: "Invalid Spaces host token" });
      return;
    }
    let principal: Principal | undefined;
    try {
      principal = await hostPrincipal(claims);
    } catch (err) {
      log.warn(`[spaces-tools] ${op}: could not resolve the token's user: ${errMsg(err)}`);
      res.status(503).json({ error: "try again" });
      return;
    }
    if (!principal) {
      res.status(403).json({ error: "Invalid Spaces host token" });
      return;
    }
    res.locals["hostUser"] = claims.user;
    enterAs(req, principal, next);
  };
}

function hostOp(op: SpacesHostOp, run: (body: Record<string, unknown>, user: string) => Promise<unknown>) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      res.json(await run((req.body ?? {}) as Record<string, unknown>, String(res.locals["hostUser"] ?? "")));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) log.warn(`[spaces-tools] ${op} failed: ${errMsg(err)}`);
      res.status(status).json({ error: status >= 500 ? "Internal server error" : errMsg(err) });
    }
  };
}

const canvasAs = (op: "read" | "edit") => (body: Record<string, unknown>, user: string) => {
  if (!user || str(body["userId"]) !== user) throw new HttpError(403, "userId is not the call's user");
  return canvasOp(op, body);
};

const relayGuard = { who: ["user", "run"] } as const;

spacesToolsRelayRouter.post("/canvas/read", hostToken("canvas-read"), guard(relayGuard), hostOp("canvas-read", canvasAs("read")));
spacesToolsRelayRouter.post("/canvas/edit", hostToken("canvas-edit"), guard(relayGuard), hostOp("canvas-edit", canvasAs("edit")));
spacesToolsRelayRouter.post(
  "/attachments/ingest",
  hostToken("attachments-ingest"),
  guard(relayGuard),
  hostOp("attachments-ingest", async (body) => {
    if (!Array.isArray(body["attachments"])) throw badRequest("attachments must be an array");
    const { ok, status, data } = await forwardAttachmentIngest({ attachments: body["attachments"] });
    const err = (data as { error?: unknown }).error;
    if (!ok) throw new HttpError(status, typeof err === "string" ? err : `ingest HTTP ${status}`);
    return data;
  }),
);

/** `${BASE}/internal/desk-canvas`, called by xyne-claw sendCallback with the run's token: only the run generating this canvas fills it. */
export const deskCanvasCallbackRouter = Router();

deskCanvasCallbackRouter.post(
  "/callback/:canvasId",
  requireResultToken((req) => (req.body as { sessionId?: string } | undefined)?.sessionId),
  guard({ who: ["run"], params: { canvasId: canvasRun } }),
  asyncHandler(async (req: Request<{ canvasId: string }>, res) => {
    res.json(await handleDeskCanvasCallback(req.params.canvasId, (req.body ?? {}) as Record<string, unknown>));
  }),
);

/** spaces-mcp markdown read for keyed canvases, behind requireSpacesUser. Spaces checks the canvas for this user. */
export const canvasSdkRouter = Router();

/** The signed-in person's Spaces id (set by the auth gate), and only theirs. */
const spacesUser = (req: Request): string => {
  const id = req.headers["x-spaces-user-id"];
  if (typeof id !== "string" || !id || !isSelf(principalOf(req), id)) throw new HttpError(401, "User session required");
  return id;
};

canvasSdkRouter.get(
  "/:canvasId/markdown",
  guard({ who: ["user"] }),
  asyncHandler(async (req: Request<{ canvasId: string }>, res) => {
    res.json(await readCanvasMarkdown(req.params.canvasId, spacesUser(req)));
  }),
);
