import { Router, type Request, type Response } from "express";
import { spacesFetch, type SpacesAuthContext } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { listChannels } from "xyne-claw-shared/mcp/spaces-api/channels";
import { listSpacesBoards, listSpacesProjects } from "xyne-claw-shared/mcp/spaces-api/tickets";
import { spacesAppFetchGet } from "../surfaces/spaces/client.js";
import { getAgentBotAuth, type BotRef } from "../lib/spaces-bot.js";
import { prisma } from "../db.js";
import { CONFIG } from "../config.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { getRequesterId } from "../middleware/agent-acl.js";
import { requestWorkspaceHint } from "../lib/spaces-db.js";
import { guard } from "../acl/guard.js";
import { isPerson, principalOf, type Principal } from "../acl/principal.js";
import { invoke } from "../acl/policies/agent.js";

import { createLogger } from "../logger.js";
const log = createLogger("spaces");

// Shape returned by GET /api/apps/channel/list on the Spaces backend
interface AppChannelListItem {
  id: string;
  name: string;
  description?: string;
  scopeType: string;
  projectId: string;
  createdBy: string;
  createdAt: string;
}

interface AppChannelListResponse {
  items: AppChannelListItem[];
  hasMore: boolean;
  nextCursor?: string;
}

const router = Router();

async function resolveUserSpacesAuth(
  userId: string,
  workspaceHint?: string,
  requestCookie?: string,
): Promise<SpacesAuthContext | null> {
  // Forward the user's OWN Spaces cookie that arrived on this request — Spaces
  // validates and refreshes it itself. claw-auth no longer reads users' live
  // sessions from the Spaces DB (that let it act as anyone).
  if (typeof requestCookie === "string" && requestCookie.trim()) {
    return {
      cookie: requestCookie,
      baseUrl: CONFIG.spacesInternalUrl,
      ...(workspaceHint ? { workspaceId: workspaceHint } : {}),
    };
  }

  // No cookie: no Spaces auth. (The old fallback decrypted a stored copy of the
  // user's Spaces token from userMcpConnection; stored user credentials are gone.)
  return null;
}

/**
 * The org's agent (by slug, or the default agent) as a bot reference in the
 * request's workspace, or null when it isn't added to that Spaces workspace or
 * the caller may not use it.
 */
async function resolveAgentBot(p: Principal, orgId: string | undefined, agentSlug: string | undefined, workspaceId: string | null): Promise<BotRef | null> {
  if (!orgId) {
    log.error(`[spaces] orgId is required; refusing global agent lookup agentSlug=${agentSlug ?? "none"}`);
    return null;
  }
  const agent = await prisma.agent.findFirst({
    where: agentSlug ? { orgId, slug: agentSlug } : { orgId, isDefault: true },
    select: { id: true, slug: true },
  });
  // The bot lists what it can see, so only an agent the caller may call lends it.
  if (!agent || !(await invoke(p, agent.slug))) return null;
  const bot: BotRef = { clawAgentId: agent.id, workspaceId };
  return (await getAgentBotAuth(agent.id, workspaceId)) ? bot : null;
}

// GET /api/v1/spaces/channels?q=&limit=&scopeType=&agentSlug=
//
// Channel picker proxy. Two auth paths:
//   1. User has a Spaces MCP connection → use their token with GET /api/channels/claw
//      (ACL-scoped to what they can see).
//   2. No user session → as the agent's bot, GET /api/apps/channel/list
//      (agent token, no user session needed).
router.get("/channels", guard({ who: ["user"], query: { agentSlug: invoke } }), async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "x-user-id required" });
    return;
  }

  const agentSlug = typeof req.query["agentSlug"] === "string" ? req.query["agentSlug"].trim() : undefined;
  const p = principalOf(req)!;
  const orgId = isPerson(p) ? p.orgId : undefined;
  const q = typeof req.query["q"] === "string" ? req.query["q"].trim() : "";
  const scopeType =
    typeof req.query["scopeType"] === "string" ? req.query["scopeType"] : "DEFAULT";
  const limitRaw = Number(req.query["limit"] ?? 50);
  const limit = Math.max(1, Math.min(isFinite(limitRaw) ? limitRaw : 50, 200));
  const memberOnly = req.query["memberOnly"] === "true";

  const userAuth = await resolveUserSpacesAuth(requesterId, requestWorkspaceHint(req), req.headers.cookie).catch((err) => {
    log.error("[spaces/channels] failed to load MCP credentials:", err);
    return null;
  });

  // Path 1: user MCP connection — the typed channels read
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

  // Path 2: no user session — list channels as the agent's bot (/api/apps/channel/list)
  const workspaceHint = requestWorkspaceHint(req);
  const bot = await resolveAgentBot(p, orgId, agentSlug, workspaceHint ?? null).catch((err) => {
    log.error("[spaces/channels] failed to resolve the agent bot:", err);
    return null;
  });

  if (!bot) {
    res.status(412).json({
      success: false,
      error: "Xyne Spaces MCP connection not found for this user. Connect Spaces first.",
    });
    return;
  }

  try {
    // /api/apps/channel/list has NO server-side name search and applies its
    // `limit` BEFORE returning. With a small display limit (e.g. 20) the
    // client-side name filter below can only ever see the first 20 channels —
    // so searching for a channel that sorts past position 20 returns nothing
    // even though it exists (this is the "q=spa → []" bug). When the user is
    // searching, fetch a large page so the match isn't truncated, filter in
    // memory, then cap to the requested display `limit`.
    //
    // Proper long-term fix lives on the Spaces backend: add a `q`/`search`
    // param to /api/apps/channel/list so the filter runs in-query before the
    // limit (mirrors Path 1's server-side name filter).
    const SEARCH_FETCH_LIMIT = 1000;
    const fetchLimit = q ? SEARCH_FETCH_LIMIT : limit;
    const params = new URLSearchParams({ limit: String(fetchLimit), scopeType });
    const result = (await spacesAppFetchGet(
      `/channel/list?${params.toString()}`,
      bot,
    )) as AppChannelListResponse;

    let items = result.items ?? [];

    if (q) {
      // Match Path 1: strip a leading #/@ since stored names have no "#".
      const lq = q.replace(/^[#@\s]+/, "").trim().toLowerCase();
      if (lq.length > 0) {
        items = items.filter((c) => c.name.toLowerCase().includes(lq)).slice(0, limit);
      } else {
        items = items.slice(0, limit);
      }
    }

    res.json({
      success: true,
      data: items.map((c) => ({
        id: c.id,
        name: c.name,
        scopeType: c.scopeType,
        visibility: "PUBLIC",
        participantCount: 0,
        lastActivityAt: null,
        projectName: null,
      })),
    });
  } catch (err) {
    log.error("[spaces/channels] app-token list error:", err);
    res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : "Failed to list channels",
    });
  }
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

  const userAuth = await resolveUserSpacesAuth(requesterId, requestWorkspaceHint(req), req.headers.cookie).catch((err) => {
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

  const userAuth = await resolveUserSpacesAuth(requesterId, requestWorkspaceHint(req), req.headers.cookie).catch((err) => {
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

// GET /api/v1/spaces/automations-schema/triggers
// Proxies to Spaces GET /api/automations/schema/triggers using the user's stored Spaces token.
router.get("/automations-schema/triggers", guard({ who: ["user"] }), async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "x-user-id required" });
    return;
  }

  const userAuth = await resolveUserSpacesAuth(requesterId, requestWorkspaceHint(req), req.headers.cookie).catch(() => null);
  if (!userAuth) {
    res.status(412).json({
      success: false,
      error: "Xyne Spaces MCP connection not found for this user. Connect Spaces first.",
    });
    return;
  }

  try {
    const url = `${userAuth.baseUrl}/api/automations/schema/triggers`;
    const spacesRes = await internalFetch(url, {
      headers: { Authorization: `Bearer ${userAuth.token}` },
      signal: AbortSignal.timeout(10_000),
    });

    if (!spacesRes.ok) {
      const text = await spacesRes.text().catch(() => "");
      res.status(spacesRes.status).json({ success: false, error: text.slice(0, 200) });
      return;
    }

    const data = await spacesRes.json();
    res.json(data);
  } catch (err) {
    log.error("[spaces/automations-schema/triggers] error:", err);
    res.status(500).json({ success: false, error: "Failed to fetch trigger schema" });
  }
});

// GET /api/v1/spaces/automations-schema/triggers/:type
// Proxies to Spaces GET /api/automations/schema/triggers/:type using the user's stored Spaces token.
router.get("/automations-schema/triggers/:type", guard({ who: ["user"] }), async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "x-user-id required" });
    return;
  }

  const userAuth = await resolveUserSpacesAuth(requesterId, requestWorkspaceHint(req), req.headers.cookie).catch(() => null);
  if (!userAuth) {
    res.status(412).json({
      success: false,
      error: "Xyne Spaces MCP connection not found for this user. Connect Spaces first.",
    });
    return;
  }

  try {
    const triggerType = req.params.type as string;
    const url = `${userAuth.baseUrl}/api/automations/schema/triggers/${encodeURIComponent(triggerType)}`;
    const spacesRes = await internalFetch(url, {
      headers: { Authorization: `Bearer ${userAuth.token}` },
      signal: AbortSignal.timeout(10_000),
    });

    if (!spacesRes.ok) {
      const text = await spacesRes.text().catch(() => "");
      res.status(spacesRes.status).json({ success: false, error: text.slice(0, 200) });
      return;
    }

    const data = await spacesRes.json();
    res.json(data);
  } catch (err) {
    log.error("[spaces/automations-schema/triggers/:type] error:", err);
    res.status(500).json({ success: false, error: "Failed to fetch trigger schema" });
  }
});

export { router as spacesRouter };
