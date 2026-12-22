import { Router, type Request, type Response } from "express";
import { createLogger } from "../logger.js";
import { prisma } from "../db.js";
import { getRequesterId } from "../middleware/agent-acl.js";
import { getRequesterAliases, spacesUserIdOf } from "../middleware/pin-user-id-param.js";
import { canOpenApp } from "../lib/artifact-app-access.js";
import { getWorkspaceIdForUser, requestWorkspaceHint } from "../lib/spaces-db.js";
import {
  findArtifactsByRef,
  getConversationArtifact,
  isArtifactRefService,
  isArtifactStatus,
  canReadConversation,
  listConversationArtifacts,
  toOpenRef,
  updateConversationArtifact,
} from "../lib/conversation-artifacts.js";
import { readPanelCommands, readThreadPreference } from "../lib/panel-focus.js";

const log = createLogger("conversation-artifacts-routes");

export const conversationArtifactsRouter = Router();

type ArtifactRow = Awaited<ReturnType<typeof getConversationArtifact>>;

export interface ArtifactAppRef {
  appId: string;
  versionId: string | null;
  title: string | null;
}

export interface ClawFileDetails {
  app: ArtifactAppRef | null;
  mimeType: string;
  size: number;
  hasThumbnail: boolean;
}

function serialize(artifact: NonNullable<ArtifactRow>, file?: ClawFileDetails): Record<string, unknown> {
  if (!file) return { ...artifact, openRef: toOpenRef(artifact) };
  return {
    ...artifact,
    openRef: toOpenRef(artifact),
    mimeType: file.mimeType,
    size: file.size,
    hasThumbnail: file.hasThumbnail,
    ...(file.app ? { app: file.app } : {}),
  };
}

function stringField(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" && value.trim() ? value : null;
}

export function appRefOf(metadata: unknown): ArtifactAppRef | null {
  if (!metadata || typeof metadata !== "object") return null;
  const manifest = (metadata as Record<string, unknown>)["reactArtifact"];
  if (!manifest || typeof manifest !== "object") return null;
  const fields = manifest as Record<string, unknown>;
  const appId = stringField(fields, "appId");
  if (!appId) return null;
  return { appId, versionId: stringField(fields, "versionId"), title: stringField(fields, "title") };
}

function isClawFile(row: NonNullable<ArtifactRow>): boolean {
  return (row.kind === "FILE" || row.kind === "UPLOAD") && row.refService === "CLAW";
}

async function openableAppIds(appIds: readonly string[], req: Request): Promise<ReadonlySet<string>> {
  const requesterId = getRequesterId(req);
  if (!requesterId || appIds.length === 0) return new Set();
  const apps = await prisma.artifactApp.findMany({
    where: { id: { in: [...new Set(appIds)] } },
    select: { id: true, ownerUserId: true, workspaceId: true, visibility: true, isArchived: true },
  });
  const workspaceId = apps.some((app) => app.ownerUserId !== requesterId)
    ? await getWorkspaceIdForUser(requesterId, "artifact-apps", requestWorkspaceHint(req))
    : null;
  return new Set(apps.filter((app) => canOpenApp(app, requesterId, workspaceId)).map((app) => app.id));
}

async function clawFileDetails(
  rows: ReadonlyArray<NonNullable<ArtifactRow>>,
  req: Request,
): Promise<Map<string, ClawFileDetails>> {
  const attachmentIds = rows.filter(isClawFile).map((row) => row.refId);
  if (attachmentIds.length === 0) return new Map();
  const attachments = await prisma.chatAttachment.findMany({
    where: { id: { in: attachmentIds } },
    select: { id: true, metadata: true, mimeType: true, size: true, thumbnailUrl: true },
  });
  const apps = new Map(attachments.map((attachment) => [attachment.id, appRefOf(attachment.metadata)]));
  const openable = await openableAppIds(
    [...apps.values()].flatMap((app) => (app ? [app.appId] : [])),
    req,
  ).catch((err: unknown): ReadonlySet<string> => {
    log.warn("app access lookup failed", err);
    return new Set();
  });
  return new Map(
    attachments.map((attachment) => {
      const app = apps.get(attachment.id) ?? null;
      return [
        attachment.id,
        {
          app: app && openable.has(app.appId) ? app : null,
          mimeType: attachment.mimeType,
          size: attachment.size,
          hasThumbnail: Boolean(attachment.thumbnailUrl),
        },
      ];
    }),
  );
}

// Artifact rows and conversation chat rows may be keyed by EITHER verified id
// form of a user (canonical Claw id or the workspace's raw Spaces alias) —
// every ACL compare must match the caller's full alias set, not one form.
// Reading is conversation-scoped: anyone who can access the conversation can
// read its artifacts. Writing stays creator-only (canWrite).
async function canRead(artifact: NonNullable<ArtifactRow>, req: Request): Promise<boolean> {
  const requesterAliases = getRequesterAliases(req);
  if (requesterAliases.includes(artifact.createdByUserId)) return true;
  return canReadConversation(artifact.conversationId, [...requesterAliases], spacesUserIdOf(req));
}

function canWrite(artifact: NonNullable<ArtifactRow>, requesterAliases: readonly string[]): boolean {
  return requesterAliases.includes(artifact.createdByUserId);
}

conversationArtifactsRouter.get("/", async (req: Request, res: Response): Promise<void> => {
  try {
    const requesterId = getRequesterId(req);
    if (!requesterId) {
      res.status(401).json({ success: false, error: "Authenticated user is required" });
      return;
    }
    const conversationId = typeof req.query["conversationId"] === "string" ? req.query["conversationId"].trim() : "";
    if (!conversationId) {
      res.status(400).json({ success: false, error: "conversationId is required" });
      return;
    }
    const requesterAliases = getRequesterAliases(req);
    const canReadThread = await canReadConversation(conversationId, [...requesterAliases], spacesUserIdOf(req));
    const rows = await listConversationArtifacts(conversationId, requesterAliases, canReadThread);
    const [files, commands, preference] = await Promise.all([
      clawFileDetails(rows, req).catch((err: unknown) => {
        log.warn("file details lookup failed", err);
        return new Map<string, ClawFileDetails>();
      }),
      canReadThread ? readPanelCommands(conversationId, requesterAliases).catch(() => []) : [],
      canReadThread ? readThreadPreference(conversationId, requesterAliases).catch(() => null) : null,
    ]);
    const visibleCommands = commands.filter(
      (command) => !("artifactId" in command) || rows.some((row) => row.id === command.artifactId),
    );
    res.json({
      success: true,
      artifacts: rows.map((row) => serialize(row, isClawFile(row) ? files.get(row.refId) : undefined)),
      ...(visibleCommands.length > 0 ? { commands: visibleCommands } : {}),
      ...(preference ? { preference } : {}),
    });
  } catch (err) {
    log.error("list failed", err);
    res.status(500).json({ success: false, error: "Failed to list conversation artifacts" });
  }
});

conversationArtifactsRouter.get("/by-ref", async (req: Request, res: Response): Promise<void> => {
  try {
    const requesterId = getRequesterId(req);
    if (!requesterId) {
      res.status(401).json({ success: false, error: "Authenticated user is required" });
      return;
    }
    const service = typeof req.query["service"] === "string" ? req.query["service"].trim().toUpperCase() : "";
    const refId = typeof req.query["refId"] === "string" ? req.query["refId"].trim() : "";
    if (!isArtifactRefService(service) || !refId) {
      res.status(400).json({ success: false, error: "service and refId are required" });
      return;
    }
    const rows = await findArtifactsByRef(service, refId);
    const visible: Record<string, unknown>[] = [];
    for (const row of rows) {
      if (await canRead(row, req)) visible.push(serialize(row));
    }
    res.json({ success: true, artifacts: visible });
  } catch (err) {
    log.error("by-ref failed", err);
    res.status(500).json({ success: false, error: "Failed to look up artifacts" });
  }
});

conversationArtifactsRouter.get("/:id", async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  try {
    const requesterId = getRequesterId(req);
    if (!requesterId) {
      res.status(401).json({ success: false, error: "Authenticated user is required" });
      return;
    }
    const artifact = await getConversationArtifact(req.params.id);
    if (!artifact || !(await canRead(artifact, req))) {
      res.status(404).json({ success: false, error: "Artifact not found" });
      return;
    }
    res.json({ success: true, artifact: serialize(artifact) });
  } catch (err) {
    log.error("get failed", err);
    res.status(500).json({ success: false, error: "Failed to load artifact" });
  }
});

conversationArtifactsRouter.patch("/:id", async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  try {
    const requesterId = getRequesterId(req);
    if (!requesterId) {
      res.status(401).json({ success: false, error: "Authenticated user is required" });
      return;
    }
    const artifact = await getConversationArtifact(req.params.id);
    const requesterAliases = getRequesterAliases(req);
    if (!artifact || !(await canRead(artifact, req))) {
      res.status(404).json({ success: false, error: "Artifact not found" });
      return;
    }
    if (!canWrite(artifact, requesterAliases)) {
      res.status(403).json({ success: false, error: "Only the artifact creator can update it" });
      return;
    }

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

    const updated = await updateConversationArtifact(artifact.id, {
      ...(title !== undefined ? { title } : {}),
      ...(pinned !== undefined ? { pinned } : {}),
      ...(status !== undefined && isArtifactStatus(status) ? { status } : {}),
    });
    res.json({ success: true, artifact: serialize(updated) });
  } catch (err) {
    log.error("patch failed", err);
    res.status(500).json({ success: false, error: "Failed to update artifact" });
  }
});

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

async function readableArtifact(req: Request, res: Response): Promise<NonNullable<ArtifactRow> | null> {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Authenticated user is required" });
    return null;
  }
  const artifact = await getConversationArtifact(String(req.params["id"] ?? ""));
  if (!artifact) {
    res.status(404).json({ success: false, error: "Artifact not found" });
    return null;
  }
  if (!(await canRead(artifact, req))) {
    res.status(403).json({ success: false, error: "Not allowed" });
    return null;
  }
  return artifact;
}

conversationArtifactsRouter.get("/:id/comments", async (req: Request, res: Response): Promise<void> => {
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

conversationArtifactsRouter.post("/:id/comments", async (req: Request, res: Response): Promise<void> => {
  try {
    const artifact = await readableArtifact(req, res);
    if (!artifact) return;
    const requesterId = getRequesterId(req) as string;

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

conversationArtifactsRouter.patch("/:id/comments/:commentId", async (req: Request, res: Response): Promise<void> => {
  try {
    const artifact = await readableArtifact(req, res);
    if (!artifact) return;
    const resolved = (req.body as { resolved?: unknown })?.resolved === true;

    const updated = await prisma.artifactComment.updateMany({
      where: { id: String(req.params["commentId"] ?? ""), artifactId: artifact.id },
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
