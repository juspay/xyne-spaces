import { Router, type Request, type Response } from "express";
import { createLogger } from "../logger.js";
import { prisma } from "../db.js";
import { checked, guard } from "../acl/guard.js";
import { principalOf, isPerson, isSelf, peek, personInOrg, type PersonInOrg } from "../acl/principal.js";
import * as artifactAcl from "../acl/policies/conversation-artifact.js";
import { canOpenApp } from "../lib/artifact-app-access.js";
import { getWorkspaceIdForUser, requestWorkspaceHint } from "../lib/spaces-db.js";
import { heldOwnerOfRun, sealHeld } from "../lib/data-plane.js";
import {
  artifactAgentSlugs,
  findArtifactsByRef,
  getConversationArtifact,
  isArtifactRefService,
  isArtifactStatus,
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

/** `agentSlug`: the agent its title opens with when the title is sealed (the browser's `/:slug/chat/:convId/open`). */
function serialize(
  artifact: NonNullable<ArtifactRow>,
  agentSlug: string | undefined,
  file: ClawFileDetails | undefined,
): Record<string, unknown> {
  const base = { ...artifact, openRef: toOpenRef(artifact), agentSlug: agentSlug ?? null };
  if (!file) return base;
  return {
    ...base,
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
  const requesterId = personInOrg(req)?.userId;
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
  const attachments = await peek("ChatAttachment", { id: { in: attachmentIds } }, () =>
    prisma.chatAttachment.findMany({
      where: { id: { in: attachmentIds } },
      select: { id: true, metadata: true, mimeType: true, size: true, thumbnailUrl: true },
    }),
  );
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

async function serializeAll(
  rows: Array<NonNullable<ArtifactRow>>,
  files?: ReadonlyMap<string, ClawFileDetails>,
): Promise<Array<Record<string, unknown>>> {
  const slugs = await artifactAgentSlugs(rows);
  return rows.map((row) => serialize(row, slugs.get(row.id), isClawFile(row) ? files?.get(row.refId) : undefined));
}

/** The person the guard admitted, in their org. */
function caller(req: Request): PersonInOrg {
  const p = personInOrg(req);
  if (!p) throw new Error("conversation-artifacts: route reached without a person in an org");
  return p;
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
      const canReadThread = checked<boolean>(req, "conversationId");
      const rows = await listConversationArtifacts(conversationId, p.orgId, p.ids, canReadThread);
      const [files, commands, preference] = await Promise.all([
        clawFileDetails(rows, req).catch((err: unknown) => {
          log.warn("file details lookup failed", err);
          return new Map<string, ClawFileDetails>();
        }),
        canReadThread ? readPanelCommands(conversationId, p.ids).catch(() => []) : [],
        canReadThread ? readThreadPreference(conversationId, p.ids).catch(() => null) : null,
      ]);
      const visibleCommands = commands.filter(
        (command) => !("artifactId" in command) || rows.some((row) => row.id === command.artifactId),
      );
      res.json({
        success: true,
        artifacts: await serializeAll(rows, files),
        ...(visibleCommands.length > 0 ? { commands: visibleCommands } : {}),
        ...(preference ? { preference } : {}),
      });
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
    const p = caller(req);
    // An artifact of the person's org they created, or one of a conversation they take part in
    // (XYNE-66344: anyone Spaces lets into the thread sees every artifact, not just their own).
    // Each conversation is checked once.
    const rows = (await findArtifactsByRef(service, refId)).filter((row) => row.orgId === p.orgId);
    const others = [...new Set(rows.filter((row) => !isSelf(p, row.createdByUserId)).map((row) => row.conversationId))];
    const verdicts = await Promise.all(others.map((id) => artifactAcl.participant(p, id)));
    const joined = new Set(others.filter((_, i) => verdicts[i]));
    const visible = rows.filter((row) => isSelf(p, row.createdByUserId) || joined.has(row.conversationId));
    res.json({ success: true, artifacts: await serializeAll(visible) });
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
      res.json({ success: true, artifact: (await serializeAll([artifact]))[0] });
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

      // A rename is stored sealed for the artifact's creator, agent and conversation; with no agent to
      // seal it for, it is refused.
      let sealedTitle: string | undefined;
      if (title !== undefined) {
        const artifact = await getConversationArtifact(req.params.id);
        const agentSlug = artifact ? (await artifactAgentSlugs([artifact])).get(artifact.id) : undefined;
        const owner = artifact && agentSlug
          ? await heldOwnerOfRun({ orgId: artifact.orgId, userId: artifact.createdByUserId, agentSlug, conversationId: artifact.conversationId })
          : undefined;
        if (!owner?.agentId) {
          res.status(409).json({ success: false, error: "This artifact can't be renamed" });
          return;
        }
        [sealedTitle] = await sealHeld(owner, [title], "title");
      }

      const updated = await updateConversationArtifact(req.params.id, {
        ...(sealedTitle !== undefined ? { title: sealedTitle } : {}),
        ...(pinned !== undefined ? { pinned } : {}),
        ...(status !== undefined && isArtifactStatus(status) ? { status } : {}),
      });
      res.json({ success: true, artifact: (await serializeAll([updated]))[0] });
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

/** `agentSlug` and `conversationId` are where the browser opens the comment's markers (the open scope of a listed row). */
function serializeComment(row: {
  id: string;
  artifactId: string;
  conversationId: string;
  body: string;
  userId: string;
  createdAt: Date;
  anchor: unknown;
  resolved: boolean;
  byAgent: boolean;
}, names: Map<string, string> | undefined, agentSlug: string | undefined): Record<string, unknown> {
  return {
    id: row.id,
    itemId: row.artifactId,
    agentSlug: agentSlug ?? null,
    conversationId: row.conversationId,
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
    const agentSlug = (await artifactAgentSlugs([artifact])).get(artifact.id);
    res.json({ success: true, comments: rows.map((row) => serializeComment(row, names, agentSlug)) });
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

    // The comment and the passage it quotes are sealed for its author, the artifact's agent and the conversation.
    const agentSlug = (await artifactAgentSlugs([artifact])).get(artifact.id);
    if (!agentSlug) {
      res.status(409).json({ success: false, error: "This artifact can't be commented on" });
      return;
    }
    const owner = await heldOwnerOfRun({ orgId: artifact.orgId, userId: requesterId, agentSlug, conversationId: artifact.conversationId });
    const [sealedBody, sealedQuote] = await sealHeld(owner, [body, String(anchor?.["quote"] ?? "")], "held");

    const row = await prisma.artifactComment.create({
      data: {
        conversationId: artifact.conversationId,
        artifactId: artifact.id,
        orgId: artifact.orgId,
        userId: requesterId,
        body: sealedBody!,
        ...(anchor ? { anchor: { ...anchor, quote: sealedQuote } } : {}),
      },
    });
    const names = await commentAuthorNames([row.userId]);
    res.status(201).json({ success: true, comment: serializeComment(row, names, agentSlug) });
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
