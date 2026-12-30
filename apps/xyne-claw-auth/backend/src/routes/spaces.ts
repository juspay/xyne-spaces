import { Router, type Request, type Response } from "express";
import { spacesFetch, type SpacesAuthContext } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { listChannels } from "xyne-claw-shared/mcp/spaces-api/channels";
import { listSpacesBoards, listSpacesProjects } from "xyne-claw-shared/mcp/spaces-api/tickets";
import { getRequesterId } from "../middleware/agent-acl.js";
import { requestWorkspaceHint } from "../lib/spaces-db.js";
import { guard } from "../acl/guard.js";
import { invoke } from "../acl/policies/agent.js";
import { requestSpacesAccess, resolveSpacesAccess, type SpacesAccess } from "../surfaces/spaces/user-auth.js";

import { createLogger } from "../logger.js";
const log = createLogger("spaces");

const router = Router();

async function resolveUserSpacesAuth(
  userId: string,
  workspaceHint: string | undefined,
  access: SpacesAccess,
): Promise<SpacesAuthContext | null> {
  // The user's OWN Claw session token that arrived on this request — Spaces
  // validates it itself. None: no Spaces auth.
  if (!access.clawSession) return null;
  return resolveSpacesAccess(userId, workspaceHint, access);
}

// GET /api/v1/spaces/channels?q=&limit=&scopeType=&agentSlug=
//
// Channel picker proxy: the channels the user can see, read with their own
// Claw session token. Without one: 412.
router.get("/channels", guard({ who: ["user"], query: { agentSlug: invoke } }), async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "x-user-id required" });
    return;
  }

  const q = typeof req.query["q"] === "string" ? req.query["q"].trim() : "";
  const scopeType =
    typeof req.query["scopeType"] === "string" ? req.query["scopeType"] : "DEFAULT";
  const limitRaw = Number(req.query["limit"] ?? 50);
  const limit = Math.max(1, Math.min(isFinite(limitRaw) ? limitRaw : 50, 200));
  const memberOnly = req.query["memberOnly"] === "true";

  const userAuth = await resolveUserSpacesAuth(requesterId, requestWorkspaceHint(req), requestSpacesAccess(req)).catch((err) => {
    log.error("[spaces/channels] failed to load MCP credentials:", err);
    return null;
  });

  if (userAuth) {
    // Channel names are stored WITHOUT the leading "#" (the UI renders "#name").
    // Users naturally type "#merchant" copying what they see, which would make
    // `name contains "#merchant"` match nothing. Strip a leading #/@ and trim so
    // the substring match works against the stored name.
    const term = q.replace(/^[#@\s]+/, "").trim();

    let memberUserId: string | undefined;
    if (memberOnly) {
      try {
        const meRes = await spacesFetch("/api/auth/me", undefined, userAuth) as { user?: { id?: string } };
        memberUserId = meRes?.user?.id;
      } catch (err) {
        log.warn("[spaces/channels] memberOnly: could not resolve Spaces userId, skipping filter:", err);
      }
    }

    try {
      const { channels: rows } = await listChannels(
        { name: term, ...(scopeType ? { scopeType: [scopeType] } : {}), ...(memberUserId ? { memberUserId } : {}), limit },
        userAuth,
      );

      res.json({
        success: true,
        data: rows.map((r) => ({
          id: r.id,
          name: r.name,
          scopeType: r.scopeType,
          visibility: r.visibility,
          participantCount: r.memberCount,
          lastActivityAt: r.lastActivityAt ?? null,
          projectName: null, // the row carries only projectId
        })),
      });
    } catch (err) {
      log.error("[spaces/channels] list error:", err);
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : "Failed to list channels",
      });
    }
    return;
  }

  res.status(412).json({
    success: false,
    error: "Xyne Spaces MCP connection not found for this user. Connect Spaces first.",
  });
});

// GET /api/v1/spaces/projects?q=&limit=
router.get("/projects", guard({ who: ["user"] }), async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "x-user-id required" });
    return;
  }

  const q = typeof req.query["q"] === "string" ? req.query["q"].trim() : "";
  const limitRaw = Number(req.query["limit"] ?? 50);
  const limit = Math.max(1, Math.min(isFinite(limitRaw) ? limitRaw : 50, 200));

  const userAuth = await resolveUserSpacesAuth(requesterId, requestWorkspaceHint(req), requestSpacesAccess(req)).catch((err) => {
    log.error("[spaces/projects] failed to load Spaces auth:", err);
    return null;
  });
  if (!userAuth) {
    res.status(412).json({
      success: false,
      error: "Xyne Spaces MCP connection not found for this user. Connect Spaces first.",
    });
    return;
  }

  try {
    const rows = await listSpacesProjects({ search: q || undefined, orderBy: "updatedAt", limit }, userAuth);

    res.json({
      success: true,
      data: rows.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description ?? null,
        updatedAt: p.updatedAt ? new Date(p.updatedAt).toISOString() : null,
      })),
    });
  } catch (err) {
    log.error("[spaces/projects] list error:", err);
    res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : "Failed to list projects",
    });
  }
});

// GET /api/v1/spaces/boards?q=&limit=&projectId=
router.get("/boards", guard({ who: ["user"] }), async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "x-user-id required" });
    return;
  }

  const q = typeof req.query["q"] === "string" ? req.query["q"].trim() : "";
  const projectId = typeof req.query["projectId"] === "string" ? req.query["projectId"].trim() : "";
  const limitRaw = Number(req.query["limit"] ?? 50);
  const limit = Math.max(1, Math.min(isFinite(limitRaw) ? limitRaw : 50, 200));

  const userAuth = await resolveUserSpacesAuth(requesterId, requestWorkspaceHint(req), requestSpacesAccess(req)).catch((err) => {
    log.error("[spaces/boards] failed to load Spaces auth:", err);
    return null;
  });
  if (!userAuth) {
    res.status(412).json({
      success: false,
      error: "Xyne Spaces MCP connection not found for this user. Connect Spaces first.",
    });
    return;
  }

  try {
    const rows = await listSpacesBoards({ search: q || undefined, projectId: projectId || undefined, limit }, userAuth);

    res.json({
      success: true,
      data: rows.map((b) => ({
        id: b.id,
        name: b.name,
        description: b.description ?? null,
        projectId: b.projectId ?? null,
        projectName: b.projectName,
        updatedAt: b.updatedAt ? new Date(b.updatedAt).toISOString() : null,
      })),
    });
  } catch (err) {
    log.error("[spaces/boards] list error:", err);
    res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : "Failed to list boards",
    });
  }
});

export { router as spacesRouter };
