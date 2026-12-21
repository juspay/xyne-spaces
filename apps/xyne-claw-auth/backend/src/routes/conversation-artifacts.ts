import { Router, type Request, type Response } from "express";
import { createLogger } from "../logger.js";
import { prisma } from "../db.js";
import { guard } from "../acl/guard.js";
import { principalOf, isPerson, isSelf, type PersonPrincipal } from "../acl/principal.js";
import * as artifactAcl from "../acl/policies/conversation-artifact.js";
import {
  findArtifactsByRef,
  getConversationArtifact,
  isArtifactRefService,
  isArtifactStatus,
  listConversationArtifacts,
  toOpenRef,
  updateConversationArtifact,
} from "../lib/conversation-artifacts.js";

const log = createLogger("conversation-artifacts-routes");

export const conversationArtifactsRouter = Router();

type ArtifactRow = Awaited<ReturnType<typeof getConversationArtifact>>;

function serialize(artifact: NonNullable<ArtifactRow>): Record<string, unknown> {
  return { ...artifact, openRef: toOpenRef(artifact) };
}

/** The person the guard admitted, in their org. */
function caller(req: Request): PersonPrincipal & { orgId: string } {
  const p = principalOf(req);
  if (!isPerson(p) || !p.orgId) throw new Error("conversation-artifacts: route reached without a person in an org");
  return p as PersonPrincipal & { orgId: string };
}

// An artifact of the person's org they created, or one of a conversation they take part in
// (XYNE-66344: anyone Spaces lets into the thread sees every artifact, not just their own).
async function canRead(artifact: NonNullable<ArtifactRow>, p: PersonPrincipal & { orgId: string }): Promise<boolean> {
  if (artifact.orgId !== p.orgId) return false;
  return isSelf(p, artifact.createdByUserId) || artifactAcl.participant(p, artifact.conversationId);
}

// Reading is conversation-scoped: anyone who takes part in the conversation reads its artifacts
// (artifactAcl.read). Writing stays creator-only (artifactAcl.write).

conversationArtifactsRouter.get(
  "/",
  guard({ who: ["user"], query: { conversationId: artifactAcl.readIn }, required: ["conversationId"] }),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const conversationId = String(req.query["conversationId"]).trim();
      const p = caller(req);
      const rows = await listConversationArtifacts(conversationId, p.orgId, p.ids, await artifactAcl.participant(p, conversationId));
      res.json({ success: true, artifacts: rows.map(serialize) });
    } catch (err) {
      log.error("list failed", err);
      res.status(500).json({ success: false, error: "Failed to list conversation artifacts" });
    }
  },
);

conversationArtifactsRouter.get("/by-ref", guard({ who: ["user"] }), async (req: Request, res: Response): Promise<void> => {
  try {
    const service = typeof req.query["service"] === "string" ? req.query["service"].trim().toUpperCase() : "";
    const refId = typeof req.query["refId"] === "string" ? req.query["refId"].trim() : "";
    if (!isArtifactRefService(service) || !refId) {
      res.status(400).json({ success: false, error: "service and refId are required" });
      return;
    }
    const rows = await findArtifactsByRef(service, refId);
    const p = caller(req);
    const visible: Record<string, unknown>[] = [];
    for (const row of rows) {
      if (await canRead(row, p)) visible.push(serialize(row));
    }
    res.json({ success: true, artifacts: visible });
  } catch (err) {
    log.error("by-ref failed", err);
    res.status(500).json({ success: false, error: "Failed to look up artifacts" });
  }
});

conversationArtifactsRouter.get(
  "/:id",
  guard({ who: ["user"], params: { id: artifactAcl.read } }),
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    try {
      const artifact = await getConversationArtifact(req.params.id);
      if (!artifact) {
        res.status(404).json({ success: false, error: "Artifact not found" });
        return;
      }
      res.json({ success: true, artifact: serialize(artifact) });
    } catch (err) {
      log.error("get failed", err);
      res.status(500).json({ success: false, error: "Failed to load artifact" });
    }
  },
);

conversationArtifactsRouter.patch(
  "/:id",
  guard({ who: ["user"], params: { id: artifactAcl.write } }),
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    try {
      const body = req.body as Record<string, unknown>;
      const title = typeof body["title"] === "string" ? body["title"].trim() : undefined;
      const pinned = typeof body["pinned"] === "boolean" ? body["pinned"] : undefined;
      const status = typeof body["status"] === "string" ? body["status"].trim().toUpperCase() : undefined;

      if (title !== undefined && (!title || title.length > 500)) {
        res.status(400).json({ success: false, error: "title must be 1-500 characters" });
        return;
      }
      if (status !== undefined && !isArtifactStatus(status)) {
        res.status(400).json({ success: false, error: "status must be ACTIVE, STALE or DELETED" });
        return;
      }
      if (title === undefined && pinned === undefined && status === undefined) {
        res.status(400).json({ success: false, error: "Nothing to update" });
        return;
      }

      const updated = await updateConversationArtifact(req.params.id, {
        ...(title !== undefined ? { title } : {}),
        ...(pinned !== undefined ? { pinned } : {}),
        ...(status !== undefined && isArtifactStatus(status) ? { status } : {}),
      });
      res.json({ success: true, artifact: serialize(updated) });
    } catch (err) {
      log.error("patch failed", err);
      res.status(500).json({ success: false, error: "Failed to update artifact" });
    }
  },
);

const MAX_COMMENT_CHARS = 8000;

function readAnchor(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const quote = typeof row["quote"] === "string" ? row["quote"].slice(0, 2000) : "";
  if (!quote) return null;
  return {
    quote,
    ...(typeof row["selector"] === "string" ? { selector: row["selector"].slice(0, 600) } : {}),
    ...(typeof row["line"] === "number" && Number.isFinite(row["line"]) ? { line: Math.floor(row["line"]) } : {}),
    ...(typeof row["offset"] === "number" && Number.isFinite(row["offset"]) ? { offset: Math.floor(row["offset"]) } : {}),
  };
}

function serializeComment(row: {
  id: string;
  artifactId: string;
  body: string;
  userId: string;
  createdAt: Date;
  anchor: unknown;
  resolved: boolean;
  byAgent: boolean;
}, names?: Map<string, string>): Record<string, unknown> {
  return {
    id: row.id,
    itemId: row.artifactId,
    body: row.body,
    author: { id: row.userId, name: names?.get(row.userId) ?? "" },
    createdAt: row.createdAt.toISOString(),
    ...(row.anchor ? { anchor: row.anchor } : {}),
    ...(row.resolved ? { resolved: true } : {}),
    ...(row.byAgent ? { byAgent: true } : {}),
  };
}

async function commentAuthorNames(userIds: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Map();
  const users = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, email: true },
  });
  return new Map(users.map((user) => [user.id, user.name || user.email || ""]));
}

/** The artifact the guard (artifactAcl.read) let through. */
async function readableArtifact(req: Request, res: Response): Promise<NonNullable<ArtifactRow> | null> {
  const artifact = await getConversationArtifact(String(req.params["id"] ?? ""));
  if (!artifact) {
    res.status(404).json({ success: false, error: "Artifact not found" });
    return null;
  }
  return artifact;
}

conversationArtifactsRouter.get("/:id/comments", guard({ who: ["user"], params: { id: artifactAcl.read } }), async (req: Request, res: Response): Promise<void> => {
  try {
    const artifact = await readableArtifact(req, res);
    if (!artifact) return;
    const rows = await prisma.artifactComment.findMany({
      where: { artifactId: artifact.id },
      orderBy: { createdAt: "asc" },
    });
    const names = await commentAuthorNames(rows.map((row) => row.userId));
    res.json({ success: true, comments: rows.map((row) => serializeComment(row, names)) });
  } catch (err) {
    log.error("comment list failed", err);
    res.status(500).json({ success: false, error: "Failed to list comments" });
  }
});

conversationArtifactsRouter.post("/:id/comments", guard({ who: ["user"], params: { id: artifactAcl.read } }), async (req: Request, res: Response): Promise<void> => {
  try {
    const artifact = await readableArtifact(req, res);
    if (!artifact) return;
    const p = principalOf(req);
    if (!isPerson(p)) return;
    const requesterId = p.userId;

    const body = typeof (req.body as { body?: unknown })?.body === "string"
      ? (req.body as { body: string }).body.trim().slice(0, MAX_COMMENT_CHARS)
      : "";
    if (!body) {
      res.status(400).json({ success: false, error: "body is required" });
      return;
    }
    const anchor = readAnchor((req.body as { anchor?: unknown })?.anchor);

    const row = await prisma.artifactComment.create({
      data: {
        conversationId: artifact.conversationId,
        artifactId: artifact.id,
        orgId: artifact.orgId,
        userId: requesterId,
        body,
        ...(anchor ? { anchor } : {}),
      },
    });
    const names = await commentAuthorNames([row.userId]);
    res.status(201).json({ success: true, comment: serializeComment(row, names) });
  } catch (err) {
    log.error("comment create failed", err);
    res.status(500).json({ success: false, error: "Failed to add the comment" });
  }
});

conversationArtifactsRouter.patch("/:id/comments/:commentId", guard({ who: ["user"], params: { id: artifactAcl.read } }), async (req: Request, res: Response): Promise<void> => {
  try {
    const artifact = await readableArtifact(req, res);
    if (!artifact) return;
    const p = principalOf(req);
    if (!isPerson(p)) return;
    const resolved = (req.body as { resolved?: unknown })?.resolved === true;

    // The comment's author or the artifact's creator resolves it; other readers only read.
    const updated = await prisma.artifactComment.updateMany({
      where: {
        id: String(req.params["commentId"] ?? ""),
        artifactId: artifact.id,
        ...(isSelf(p, artifact.createdByUserId) ? {} : { userId: { in: [...p.ids] } }),
      },
      data: { resolved },
    });
    if (updated.count === 0) {
      res.status(404).json({ success: false, error: "Comment not found" });
      return;
    }
    res.json({ success: true });
  } catch (err) {
    log.error("comment update failed", err);
    res.status(500).json({ success: false, error: "Failed to update the comment" });
  }
});
