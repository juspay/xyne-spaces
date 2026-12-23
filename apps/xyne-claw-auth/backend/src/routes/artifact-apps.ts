/**
 * Saved & published artifact apps.
 *
 * A generated React project starts life as a throwaway `ChatAttachment`, readable
 * only by the person who ran the chat. Saving promotes it into an `ArtifactApp`
 * with its own id, title and version history; publishing makes the pinned version
 * readable by everyone in the owner's Spaces workspace.
 *
 * Two deliberate choices are load-bearing:
 *
 *  - **The bytes are copied at save**, not referenced from the attachment. A
 *    published app must not break because someone deleted the conversation that
 *    produced it.
 *  - **The existing attachment ACL is untouched.** `agent-chat.ts` enforces
 *    "uploader or claw admin" on its four attachment routes; widening that to
 *    understand publication would put shared-read logic inside the path that also
 *    serves private chat files. Saved apps get their own object, route and check.
 */

import express, { Router, type Request, type Response } from "express";
import { ingestDeliveredArtifact } from "../lib/conversation-artifact-signals.js";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { gcsService } from "../services/storageService.js";
import { getRequesterId } from "../middleware/agent-acl.js";
import { addGrant, isPerson, principalOf } from "../acl/principal.js";
import { isSpacesThreadId } from "../lib/conversation-kind.js";
import { orgView } from "../acl/policies/agent-run.js";
import { requireAgentRun } from "../middleware/require-auth.js";
import { guard } from "../acl/guard.js";
import * as artifactApp from "../acl/policies/artifact-app.js";
import { getWorkspaceIdForUser, requestWorkspaceHint } from "../lib/spaces-db.js";
import { APP_VISIBILITY_WORKSPACE as VISIBILITY_WORKSPACE, canOpenApp } from "../lib/artifact-app-access.js";
import { buildReactArtifact } from "xyne-claw-shared/tools/react-artifact";
import { ICON_META } from "@xyne/icons/meta";
import { createLogger } from "../logger.js";
import {
  MAX_PICTURE_BYTES,
  PICTURE_MIME_TYPES,
  pictureMimeTypeOf,
  picturePathFor,
  readPicture,
} from "../lib/artifact-app-picture.js";
import { formatDayIST } from "../lib/ist-time.js";
import { summarizeError } from "xyne-claw-shared/mcp/error-summary";

const log = createLogger("artifact-apps");
export const artifactAppsRouter: Router = Router();
/** The app routes a running agent calls for its user (react-artifact tool); mounted under /internal/artifact-apps. */
export const artifactAppsInternalRouter: Router = Router();

const VISIBILITY_PRIVATE = "PRIVATE";

const ARTIFACT_MIME = "application/json";
const MAX_TITLE = 120;
const MAX_DESCRIPTION = 500;

/**
 * Where a saved project's bytes live, independent of the originating chat.
 * Named with a fresh uuid rather than the version id so the object can be
 * written BEFORE the row exists — a row is only ever created once its bytes are
 * durably stored, so `storagePath` can never point at nothing.
 */
function storagePathFor(appId: string): string {
  return `artifact-apps/${appId}/${randomUUID()}.json`;
}

const saveBody = z.object({
  attachmentId: z.string().min(1),
  title: z.string().trim().min(1).max(MAX_TITLE),
  description: z.string().trim().max(MAX_DESCRIPTION).optional(),
});

const addVersionBody = z.object({ attachmentId: z.string().min(1) });
const publishBody = z.object({ versionId: z.string().min(1) });
const restoreBody = z.object({ versionId: z.string().min(1) });

/** The dashboard can only draw icons the set contains; reject anything else at
 *  the boundary rather than storing a name that renders as the fallback. */
const ICON_NAMES = new Set(ICON_META.map((m) => m.name));
const patchBody = z.object({
  icon: z
    .string()
    .trim()
    .toLowerCase()
    .refine((n) => ICON_NAMES.has(n), { message: "Not a Xyne icon id" })
    .nullable(),
});

function badRequest(res: Response, parsed: z.ZodSafeParseError<unknown>): void {
  res.status(400).json({
    success: false,
    error: "ValidationError",
    details: parsed.error.flatten(),
  });
}

interface AttachmentMessage {
  id: string;
  conversationId: string | null;
  orgId: string | null;
}

async function recordArtifactAppInLedger(
  message: AttachmentMessage | null | undefined,
  requesterId: string,
  appId: string,
  versionId: string,
  title: string,
): Promise<void> {
  try {
    if (!message?.conversationId) return;
    await ingestDeliveredArtifact(
      {
        conversationId: message.conversationId,
        userId: requesterId,
        orgId: message.orgId,
        messageId: message.id,
      },
      { kind: "REACT_APP", refId: appId, title, latestVersionRef: versionId },
    );
  } catch (err) {
    log.warn(`artifact-app ledger write failed appId=${appId}: ${String(err)}`);
  }
}

/**
 * Read the project JSON out of an attachment the caller owns, and re-validate it
 * through the tool's own validator. Stored bytes are not trusted: a save must not
 * be able to introduce a payload `create-react-artifact` would have rejected.
 */
async function readAttachmentPayload(
  attachmentId: string,
  requesterId: string,
): Promise<
  | { ok: true; buffer: Buffer; manifest: unknown; message: AttachmentMessage | null }
  | { ok: false; status: number; error: string }
> {
  const att = await prisma.chatAttachment.findUnique({
    where: { id: attachmentId },
    include: { chatMessage: { select: { id: true, conversationId: true, orgId: true } } },
  });
  if (!att) return { ok: false, status: 404, error: "Attachment not found" };
  if (att.uploaderUserId !== requesterId) {
    return { ok: false, status: 403, error: "You can only save your own artifacts" };
  }

  let raw: Buffer;
  try {
    raw = await gcsService.getFileBuffer(att.url);
  } catch (err) {
    log.error(`failed reading attachment bytes attachmentId=${attachmentId}: ${String(err)}`);
    return { ok: false, status: 502, error: "Could not read the artifact payload" };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
  } catch {
    return { ok: false, status: 422, error: "Attachment is not a valid artifact payload" };
  }

  try {
    const built = buildReactArtifact(parsed);
    // Re-serialize from the validated payload so what we persist is exactly what
    // the validator approved, not the original bytes.
    return {
      ok: true,
      buffer: Buffer.from(JSON.stringify(built.payload), "utf8"),
      manifest: built.manifest,
      message: att.chatMessage,
    };
  } catch (err) {
    return {
      ok: false,
      status: 422,
      error: err instanceof Error ? err.message : "Artifact payload failed validation",
    };
  }
}

/**
 * Build a validated payload from raw project files sent by a local tool.
 *
 * The counterpart to `readAttachmentPayload`: instead of reading bytes from a
 * chat attachment, it takes the files directly from the request body and runs
 * them through the SAME `buildReactArtifact` validator, so a CLI push and an
 * in-chat generation are held to identical rules — file count, per-file and
 * total byte caps, the extension allowlist (which is what rejects .env / .db /
 * .sqlite), reserved paths, and the AST/dependency checks. Nothing a local
 * caller sends can bypass what the agent path enforces.
 */
function buildUploadPayload(
  body: unknown,
): { ok: true; buffer: Buffer; manifest: unknown; title: string } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null) {
    return { ok: false, error: "Request body must be a project object" };
  }
  try {
    const built = buildReactArtifact(body as Record<string, unknown>);
    return {
      ok: true,
      buffer: Buffer.from(JSON.stringify(built.payload), "utf8"),
      manifest: built.manifest,
      title: built.payload.title,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Invalid project payload" };
  }
}

// Title comes from the files via buildReactArtifact (which requires it), so it is
// not parsed here — only the optional description, which the validator ignores.
const uploadCreateMeta = z.object({
  description: z.string().trim().max(MAX_DESCRIPTION).optional(),
});

const blankCreateBody = z.object({
  title: z.string().trim().min(1).max(MAX_TITLE),
  description: z.string().trim().min(5).max(MAX_DESCRIPTION),
  icon: z
    .string()
    .trim()
    .toLowerCase()
    .refine((n) => ICON_NAMES.has(n), { message: "Not a Xyne icon id" })
    .optional(),
});

/**
 * POST /blank — create an app with a name and nothing built yet.
 *
 * The Apps screen's "Create app" starts here: the app exists, with its name and
 * icon, before any code does, so its id can go into the `spaces app init
 * --app-id` command the screen hands out. The first `spaces app push` from that
 * project adds version 1. Until then the app has no head version, which every
 * route here already allows for: the list shows it with no manifest, and its
 * payload is a 404 until something is pushed. Private, like every new app.
 */
artifactAppsRouter.post("/blank", guard({ who: ["user"] }), async (req: Request, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const parsed = blankCreateBody.safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);

  const workspaceId = await getWorkspaceIdForUser(requesterId, "artifact-apps", requestWorkspaceHint(req));
  if (!workspaceId) {
    res.status(409).json({ success: false, error: "No Spaces workspace for this user" });
    return;
  }

  const app = await prisma.artifactApp.create({
    data: {
      workspaceId,
      ownerUserId: requesterId,
      title: parsed.data.title,
      description: parsed.data.description,
      ...(parsed.data.icon ? { icon: parsed.data.icon } : {}),
      visibility: VISIBILITY_PRIVATE,
    },
  });

  res.status(201).json({ success: true, app: { ...app, versions: [] } });
});

/**
 * POST /upload — create an app (version 1) from raw files, no chat attachment.
 *
 * This is the entry point for a locally-built project: the CLI serialises its
 * files into the body, the server validates and stores them exactly as the
 * attachment path does. The caller becomes the owner; the app starts PRIVATE
 * and is made workspace-visible only by an explicit publish.
 */
artifactAppsRouter.post("/upload", guard({ who: ["user"] }), async (req: Request, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const meta = uploadCreateMeta.safeParse(req.body);
  if (!meta.success) return badRequest(res, meta);

  const workspaceId = await getWorkspaceIdForUser(requesterId, "artifact-apps", requestWorkspaceHint(req));
  if (!workspaceId) {
    res.status(409).json({ success: false, error: "No Spaces workspace for this user" });
    return;
  }

  const built = buildUploadPayload(req.body);
  if (!built.ok) {
    res.status(422).json({ success: false, error: built.error });
    return;
  }

  const contentHash = createHash("sha256").update(built.buffer).digest("hex");
  const app = await prisma.artifactApp.create({
    data: {
      workspaceId,
      ownerUserId: requesterId,
      title: built.title,
      ...(meta.data.description ? { description: meta.data.description } : {}),
      visibility: VISIBILITY_PRIVATE,
    },
  });

  const path = storagePathFor(app.id);
  try {
    await gcsService.uploadFile(built.buffer, path, ARTIFACT_MIME);
  } catch (err) {
    await prisma.artifactApp.delete({ where: { id: app.id } }).catch(() => undefined);
    log.error(`failed storing uploaded artifact app appId=${app.id}: ${String(err)}`);
    res.status(502).json({ success: false, error: "Could not store the app" });
    return;
  }

  const version = await prisma.artifactAppVersion.create({
    data: {
      workspaceId: app.workspaceId,
      appId: app.id,
      versionNumber: 1,
      manifest: built.manifest as object,
      storagePath: path,
      contentHash,
      sizeBytes: built.buffer.byteLength,
      createdBy: requesterId,
    },
  });

  // HEAD points at the build the owner is working on — the one just created.
  const updated = await prisma.artifactApp.update({
    where: { id: app.id },
    data: { headVersionId: version.id },
  });

  res.status(201).json({ success: true, app: { ...updated, versions: [version] } });
});

/**
 * POST /:id/versions/upload — append a version from raw files.
 *
 * Same content-hash dedupe as the attachment path: pushing an unchanged project
 * is a no-op that returns the existing version with `deduped: true`, which makes
 * a CLI `push` safe to run repeatedly.
 */
artifactAppsRouter.post("/:id/versions/upload", guard({ who: ["user"], params: { id: artifactApp.own } }), async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  if (!app || app.isArchived) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }
  if (app.ownerUserId !== requesterId) {
    res.status(403).json({ success: false, error: "Forbidden" });
    return;
  }

  const built = buildUploadPayload(req.body);
  if (!built.ok) {
    res.status(422).json({ success: false, error: built.error });
    return;
  }

  const contentHash = createHash("sha256").update(built.buffer).digest("hex");
  const existing = await prisma.artifactAppVersion.findUnique({
    where: { appId_contentHash: { appId: app.id, contentHash } },
  });
  if (existing) {
    res.json({ success: true, version: existing, deduped: true });
    return;
  }

  const last = await prisma.artifactAppVersion.findFirst({
    where: { appId: app.id },
    orderBy: { versionNumber: "desc" },
    select: { versionNumber: true },
  });

  const path = storagePathFor(app.id);
  try {
    await gcsService.uploadFile(built.buffer, path, ARTIFACT_MIME);
  } catch (err) {
    log.error(`failed storing uploaded version appId=${app.id}: ${String(err)}`);
    res.status(502).json({ success: false, error: "Could not store the app" });
    return;
  }

  try {
    const version = await prisma.artifactAppVersion.create({
      data: {
        workspaceId: app.workspaceId,
        appId: app.id,
        versionNumber: (last?.versionNumber ?? 0) + 1,
        manifest: built.manifest as object,
        storagePath: path,
        contentHash,
        sizeBytes: built.buffer.byteLength,
        createdBy: requesterId,
      },
    });
    // HEAD moves forward to the pushed build, and the app takes the build's title,
    // so renaming is editing `title` in the project and pushing again.
    await prisma.artifactApp.update({
      where: { id: app.id },
      data: { headVersionId: version.id, pendingVersionId: null, title: built.title },
    });
    res.status(201).json({ success: true, version });
  } catch (err) {
    // A concurrent/retried push can lose the check-then-insert race: the unique
    // (appId, contentHash) or (appId, versionNumber) index rejects the second
    // writer with P2002. An identical push is really a dedupe, not an error — so
    // return the version that won. Any other failure leaves the just-written GCS
    // object orphaned, so drop it before surfacing the error.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const existing = await prisma.artifactAppVersion.findUnique({
        where: { appId_contentHash: { appId: app.id, contentHash } },
      });
      if (existing) {
        await gcsService.deleteFile(path).catch(() => undefined);
        res.json({ success: true, version: existing, deduped: true });
        return;
      }
    }
    await gcsService.deleteFile(path).catch(() => undefined);
    throw err;
  }
});

/** POST / — save an artifact as a new app (version 1). */
artifactAppsRouter.post("/", guard({ who: ["user"] }), async (req: Request, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const parsed = saveBody.safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);

  const workspaceId = await getWorkspaceIdForUser(requesterId, "artifact-apps", requestWorkspaceHint(req));
  if (!workspaceId) {
    res.status(409).json({ success: false, error: "No Spaces workspace for this user" });
    return;
  }

  const payload = await readAttachmentPayload(parsed.data.attachmentId, requesterId);
  if (!payload.ok) {
    res.status(payload.status).json({ success: false, error: payload.error });
    return;
  }

  const contentHash = createHash("sha256").update(payload.buffer).digest("hex");

  const app = await prisma.artifactApp.create({
    data: {
      workspaceId,
      ownerUserId: requesterId,
      title: parsed.data.title,
      ...(parsed.data.description ? { description: parsed.data.description } : {}),
      visibility: VISIBILITY_PRIVATE,
    },
  });

  const path = storagePathFor(app.id);
  try {
    await gcsService.uploadFile(payload.buffer, path, ARTIFACT_MIME);
  } catch (err) {
    // Don't leave a titled app with nothing behind it.
    await prisma.artifactApp.delete({ where: { id: app.id } }).catch(() => undefined);
    log.error(`failed storing artifact app bytes appId=${app.id}: ${String(err)}`);
    res.status(502).json({ success: false, error: "Could not store the app" });
    return;
  }

  const version = await prisma.artifactAppVersion.create({
    data: {
      // Denormalized from the parent so a versions query cannot cross tenants.
      workspaceId: app.workspaceId,
      appId: app.id,
      versionNumber: 1,
      manifest: payload.manifest as object,
      storagePath: path,
      contentHash,
      sizeBytes: payload.buffer.byteLength,
      createdBy: requesterId,
    },
  });

  await recordArtifactAppInLedger(payload.message, requesterId, app.id, version.id, app.title);

  res.status(201).json({ success: true, app: { ...app, versions: [version] } });
});

/** POST /:id/versions — append a new build to an app the caller owns. */
artifactAppsRouter.post("/:id/versions", guard({ who: ["user"], params: { id: artifactApp.own } }), async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const parsed = addVersionBody.safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  if (!app || app.isArchived) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }
  if (app.ownerUserId !== requesterId) {
    res.status(403).json({ success: false, error: "Forbidden" });
    return;
  }

  const payload = await readAttachmentPayload(parsed.data.attachmentId, requesterId);
  if (!payload.ok) {
    res.status(payload.status).json({ success: false, error: payload.error });
    return;
  }

  const contentHash = createHash("sha256").update(payload.buffer).digest("hex");

  // The agent regenerates near-identical apps readily; a byte-identical build is
  // the same version, not a new one.
  const existing = await prisma.artifactAppVersion.findUnique({
    where: { appId_contentHash: { appId: app.id, contentHash } },
  });
  if (existing) {
    res.json({ success: true, version: existing, deduped: true });
    return;
  }

  const last = await prisma.artifactAppVersion.findFirst({
    where: { appId: app.id },
    orderBy: { versionNumber: "desc" },
    select: { versionNumber: true },
  });

  const path = storagePathFor(app.id);
  try {
    await gcsService.uploadFile(payload.buffer, path, ARTIFACT_MIME);
  } catch (err) {
    log.error(`failed storing artifact app version appId=${app.id}: ${String(err)}`);
    res.status(502).json({ success: false, error: "Could not store the app" });
    return;
  }

  const version = await prisma.artifactAppVersion.create({
    data: {
      workspaceId: app.workspaceId,
      appId: app.id,
      versionNumber: (last?.versionNumber ?? 0) + 1,
      manifest: payload.manifest as object,
      storagePath: path,
      contentHash,
      sizeBytes: payload.buffer.byteLength,
      createdBy: requesterId,
    },
  });

  await recordArtifactAppInLedger(payload.message, requesterId, app.id, version.id, app.title);

  res.status(201).json({ success: true, version });
});

/** POST /:id/publish — pin a version and open it to the workspace. */
const publishApp = async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const parsed = publishBody.safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  if (!app || app.isArchived) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }
  if (app.ownerUserId !== requesterId) {
    res.status(403).json({ success: false, error: "Forbidden" });
    return;
  }

  const version = await prisma.artifactAppVersion.findUnique({ where: { id: parsed.data.versionId } });
  if (!version || version.appId !== app.id) {
    res.status(404).json({ success: false, error: "Version not found for this app" });
    return;
  }

  // `isArchived: false` in the update itself, not only the check above: an archive
  // landing between the two would otherwise leave an archived app published, and
  // unarchive would then bring it back published.
  let updated;
  try {
    updated = await prisma.artifactApp.update({
      where: { id: app.id, isArchived: false },
      data: {
        visibility: VISIBILITY_WORKSPACE,
        publishedVersionId: version.id,
        publishedAt: new Date(),
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      res.status(404).json({ success: false, error: "App not found" });
      return;
    }
    throw err;
  }

  res.json({ success: true, app: updated });
};
artifactAppsRouter.post("/:id/publish", guard({ who: ["user"], params: { id: artifactApp.own } }), publishApp);

/** POST /:id/unpublish — back to private; the pin is cleared. */
/**
 * POST /:id/restore — move HEAD back to an earlier version.
 *
 * A pointer move, never a copy. `@@unique([appId, contentHash])` makes
 * re-inserting an old build as a new row impossible by design, so restore
 * declares which immutable version is current rather than duplicating content.
 * That also means restoring is free and endlessly reversible: every version
 * stays in the list, including the one you restored away from.
 *
 * Deliberately does NOT touch `publishedVersionId`. Head is what the owner and
 * the agent work on; the pin is what everyone else sees. Rolling back your own
 * draft must not silently republish something different to the workspace —
 * un-publishing is its own explicit act.
 *
 * Because the move leaves no trace in the data it touches, the act itself is
 * recorded as an `ArtifactAppRestore` in the same transaction. That row is the
 * only thing that can later explain why a thread whose newest generation is v5
 * is showing v2.
 */
artifactAppsRouter.post("/:id/restore", guard({ who: ["user"], params: { id: artifactApp.own } }), async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const parsed = restoreBody.safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  if (!app || app.isArchived) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }
  // Owner-only for now. Step 4 widens this to group-DM participants, at which
  // point the check becomes channel membership rather than ownership.
  if (app.ownerUserId !== requesterId) {
    res.status(403).json({ success: false, error: "Forbidden" });
    return;
  }

  // The version must belong to THIS app — otherwise head could be pointed at
  // another app's build, which the payload route would then happily serve.
  const version = await prisma.artifactAppVersion.findUnique({ where: { id: parsed.data.versionId } });
  if (!version || version.appId !== app.id) {
    res.status(404).json({ success: false, error: "Version not found for this app" });
    return;
  }

  // Restoring to what is already current is a no-op, and logging it would put a
  // "Restored to v3" line in the transcript that explains nothing. Return the
  // app unchanged rather than 400 — the caller asked for a state that holds.
  if (app.headVersionId === version.id) {
    res.json({ success: true, app, versionId: version.id, versionNumber: version.versionNumber });
    return;
  }

  const from = app.headVersionId
    ? await prisma.artifactAppVersion.findUnique({
        where: { id: app.headVersionId },
        select: { id: true, versionNumber: true },
      })
    : null;

  // One transaction: a head that moved without its event would be exactly the
  // silent rollback this table exists to prevent.
  const [updated] = await prisma.$transaction([
    prisma.artifactApp.update({
      where: { id: app.id },
      data: { headVersionId: version.id, pendingVersionId: null, updatedAt: new Date() },
    }),
    prisma.artifactAppRestore.create({
      data: {
        workspaceId: app.workspaceId,
        appId: app.id,
        versionId: version.id,
        versionNumber: version.versionNumber,
        fromVersionId: from?.id ?? null,
        fromVersionNumber: from?.versionNumber ?? null,
        userId: requesterId,
      },
    }),
  ]);

  log.info(`app ${app.id} head restored to v${version.versionNumber} by ${requesterId}`);
  res.json({ success: true, app: updated, versionId: version.id, versionNumber: version.versionNumber });
});

artifactAppsRouter.post("/:id/unpublish", guard({ who: ["user"], params: { id: artifactApp.own } }), async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  if (!app || app.isArchived) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }
  if (app.ownerUserId !== requesterId) {
    res.status(403).json({ success: false, error: "Forbidden" });
    return;
  }

  const updated = await prisma.artifactApp.update({
    where: { id: app.id },
    data: { visibility: VISIBILITY_PRIVATE, publishedVersionId: null, publishedAt: null },
  });

  res.json({ success: true, app: updated });
});

/**
 * POST /:id/archive — hide the app everywhere, without deleting anything.
 *
 * Every other route already treats an archived app as not found (listings, the
 * payload, storage, agents), so setting the flag is the whole change. Versions,
 * storage records and the publish pin are kept as they are, which is what makes
 * unarchive a true undo: a published app comes back published. Idempotent.
 */
artifactAppsRouter.post("/:id/archive", guard({ who: ["user"], params: { id: artifactApp.own } }), async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  // An archived app is invisible to everyone but its owner: same 404 as missing.
  if (!app || (app.isArchived && app.ownerUserId !== requesterId)) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }
  if (app.ownerUserId !== requesterId) {
    res.status(403).json({ success: false, error: "Forbidden" });
    return;
  }
  if (app.isArchived) {
    res.json({ success: true, app });
    return;
  }

  const updated = await prisma.artifactApp.update({
    where: { id: app.id },
    data: { isArchived: true, archivedAt: new Date() },
  });

  log.info(`app ${app.id} archived by ${requesterId}`);
  res.json({ success: true, app: updated });
});

/** POST /:id/unarchive — bring an archived app back exactly as it was. Idempotent. */
artifactAppsRouter.post("/:id/unarchive", guard({ who: ["user"], params: { id: artifactApp.own } }), async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  // Only the owner may know an archived app exists, so a non-owner gets 404, not 403.
  if (!app || app.ownerUserId !== requesterId) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }
  if (!app.isArchived) {
    res.json({ success: true, app });
    return;
  }

  const updated = await prisma.artifactApp.update({
    where: { id: app.id },
    data: { isArchived: false, archivedAt: null },
  });

  log.info(`app ${app.id} unarchived by ${requesterId}`);
  res.json({ success: true, app: updated });
});

/**
 * GET /?scope=mine|workspace|archived — gallery listings. Manifests only, never
 * bytes. `archived` is the owner's own archived apps, so they can be found and
 * unarchived; nothing else ever lists them.
 */
artifactAppsRouter.get("/", guard({ who: ["user"] }), async (req: Request, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const workspaceId = await getWorkspaceIdForUser(requesterId, "artifact-apps", requestWorkspaceHint(req));
  if (!workspaceId) {
    res.json({ success: true, apps: [] });
    return;
  }

  const rawScope = req.query["scope"];
  const scope = rawScope === "workspace" ? "workspace" : rawScope === "archived" ? "archived" : "mine";
  const where =
    scope === "workspace"
      ? { workspaceId, visibility: VISIBILITY_WORKSPACE, isArchived: false }
      : { workspaceId, ownerUserId: requesterId, isArchived: scope === "archived" };

  const apps = await prisma.artifactApp.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    take: 200,
  });

  // A listed card renders from the manifest alone — for the workspace scope that
  // must be the PINNED version's manifest, never the owner's latest draft.
  const versionIds = apps
    .map((a) => (scope === "workspace" ? a.publishedVersionId : null))
    .filter((id): id is string => Boolean(id));

  const pinned = versionIds.length
    ? await prisma.artifactAppVersion.findMany({ where: { id: { in: versionIds } } })
    : [];
  const pinnedById = new Map(pinned.map((v) => [v.id, v]));

  // The owner's own list describes the version the owner runs: HEAD (which
  // `restore` can move back), else the newest when no head is recorded.
  const headByApp = new Map<string, { manifest: unknown; versionNumber: number }>();
  if (scope !== "workspace" && apps.length) {
    const all = await prisma.artifactAppVersion.findMany({
      where: { appId: { in: apps.map((a) => a.id) } },
      orderBy: { versionNumber: "desc" },
    });
    const headIds = new Set(apps.map((a) => a.headVersionId).filter((id): id is string => Boolean(id)));
    for (const v of all) {
      if (headIds.has(v.id)) headByApp.set(v.appId, v);
      else if (!headByApp.has(v.appId)) headByApp.set(v.appId, v);
    }
  }

  // Owner display names for the library cards — an id is not an answer to "who
  // made this". Resolved from claw-auth's OWN users table (kept current by JIT
  // upsert) rather than across the Spaces connection: `ownerUserId` is set from
  // the authenticated requester, so a local row always exists, and this is the
  // same one-query id→name join every other route here uses. Falls back to the
  // email local-part when a row has no name.
  const ownerIds = [...new Set(apps.map((a) => a.ownerUserId))];
  const owners = ownerIds.length
    ? await prisma.user.findMany({
        where: { id: { in: ownerIds } },
        select: { id: true, name: true, email: true },
      })
    : [];
  const ownerNames = new Map(
    owners.map((u) => [u.id, u.name?.trim() || u.email?.split("@")[0] || null] as const),
  );

  res.json({
    success: true,
    apps: apps.map((a) => {
      const v =
        scope === "workspace"
          ? a.publishedVersionId
            ? pinnedById.get(a.publishedVersionId)
            : undefined
          : headByApp.get(a.id);
      return {
        id: a.id,
        title: a.title,
        description: a.description,
        visibility: a.visibility,
        ownerUserId: a.ownerUserId,
        ownerName: ownerNames.get(a.ownerUserId) ?? null,
        icon: a.icon,
        publishedAt: a.publishedAt,
        archivedAt: a.archivedAt,
        updatedAt: a.updatedAt,
        manifest: v?.manifest ?? null,
      };
    }),
  });
});

const ANALYTICS_RANGES = new Set([7, 30, 90]);
/**
 * Upper bound on rows read per table per request, so one busy workspace can't
 * make it unbounded. Reads are newest first, so a capped read keeps the latest
 * rows and the response says `truncated: true` rather than quietly undercounting.
 */
const ANALYTICS_ROW_CAP = 50_000;
const ANALYTICS_TOP_APPS = 10;
const ANALYTICS_RECENT_ERRORS = 10;
/** Prisma caps one query near 32k bind parameters (Postgres itself allows 65,535); `in` lists stay well below. */
const IN_CHUNK = 5_000;
/**
 * A run row that never got a claw AgentRun (AgentRun.start failing is only
 * logged) has no way to finish. Past this age it counts as failed, not as in
 * progress forever.
 */
const ORPHAN_RUN_AFTER_MS = 60 * 60 * 1000;
/** Each response is reused for a minute per caller, workspace and range: the
 *  data moves slowly and a busy dashboard shouldn't re-run every query. */
const ANALYTICS_CACHE_TTL_MS = 60_000;
const ANALYTICS_CACHE_MAX = 500;
const analyticsCache = new Map<string, { at: number; body: unknown }>();

/**
 * Analytics days are IST calendar days. `formatDayIST` names the day an instant
 * falls on; IST has no daylight saving, so the window's start is a fixed offset.
 */
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
/** IST midnight at the start of `day`. */
const istMidnight = (day: string): Date => new Date(Date.parse(`${day}T00:00:00Z`) - IST_OFFSET_MS);

/**
 * GET /analytics?days=7|30|90 — Apps Marketplace analytics for the caller's
 * workspace, built only from tables that already exist (no event log yet).
 *
 * What a caller may see, by section:
 *  - `totals`, `period`, `composition`, `daily`: counts over every app in the
 *    workspace. No titles, owners or content. Counts can still hint at activity
 *    (in a small workspace, a day's numbers may show a colleague worked on a
 *    private app), so nothing finer than a day per workspace is returned.
 *    Agent-run counts cover the caller's own runs and every run of the apps they
 *    own (their app's usage is theirs to see); an agent admin's cover the org's.
 *  - `topApps`: only apps the caller can open (their own, or published), and
 *    only ones with activity in the range.
 *  - `recentErrors`: only agent runs the caller started themselves, on apps they
 *    can open. Viewers never see each other's runs (see GET /runs in
 *    artifact-app-agents.ts), and an error line can hold someone's data. Only a
 *    one-line summary of the error is returned, never the run's prompt.
 *
 * "Agent runs" are runs of an app's agent, started by anyone using the app; they
 * are not builds of the app.
 *
 * Days are IST calendar days. Built with the query builder only (no raw SQL, per
 * scripts/validate-no-raw-sql.sh): bounded reads of the window, bucketed per day here.
 */
artifactAppsRouter.get("/analytics", guard({ who: ["user"] }), async (req: Request, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const requestedDays = Number(req.query["days"] ?? 30);
  const days = ANALYTICS_RANGES.has(requestedDays) ? requestedDays : 30;

  const workspaceId = await getWorkspaceIdForUser(requesterId, "artifact-apps", requestWorkspaceHint(req));
  if (!workspaceId) {
    res.status(409).json({ success: false, error: "No Spaces workspace for this user" });
    return;
  }

  // App agent runs are each person's own (ArtifactAppAgentRun's and AgentRun's scope); an app's
  // owner also sees its runs, whoever started them; an agent admin sees the org's (orgView opens
  // the org's AgentRun rows too).
  const p = principalOf(req);
  if (!isPerson(p) || !p.orgId) {
    res.status(404).json({ success: false, error: "Not found" });
    return;
  }
  const orgId = p.orgId;
  const admin = await orgView(p);
  if (admin) {
    addGrant("ArtifactAppAgentRun", { orgId }, { read: true });
  } else {
    const owned = await prisma.artifactApp.findMany({ where: { workspaceId, ownerUserId: { in: [...p.ids] } }, select: { id: true } });
    if (owned.length > 0) addGrant("ArtifactAppAgentRun", { orgId, appId: { in: owned.map((a) => a.id) } }, { read: true });
  }

  const cacheKey = `${requesterId}:${workspaceId}:${days}`;
  const cached = analyticsCache.get(cacheKey);
  if (cached && Date.now() - cached.at < ANALYTICS_CACHE_TTL_MS) {
    res.json(cached.body);
    return;
  }

  const now = new Date();
  // IST midnight of the first day in the window, so every bucket is a whole day.
  const firstDay = addDays(formatDayIST(now), -(days - 1));
  const since = istMidnight(firstDay);

  const [apps, versionCounts, recordCounts, periodVersions, restores, appRuns] = await Promise.all([
    prisma.artifactApp.findMany({
      where: { workspaceId },
      select: {
        id: true,
        title: true,
        icon: true,
        ownerUserId: true,
        visibility: true,
        headVersionId: true,
        publishedVersionId: true,
        isArchived: true,
        archivedAt: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: ANALYTICS_ROW_CAP,
    }),
    prisma.artifactAppVersion.groupBy({ by: ["appId"], where: { workspaceId }, _count: { _all: true } }),
    prisma.artifactAppRecord.groupBy({ by: ["appId"], where: { workspaceId }, _count: { _all: true } }),
    prisma.artifactAppVersion.findMany({
      where: { workspaceId, createdAt: { gte: since } },
      select: { appId: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: ANALYTICS_ROW_CAP,
    }),
    prisma.artifactAppRestore.count({ where: { workspaceId, createdAt: { gte: since } } }),
    prisma.artifactAppAgentRun.findMany({
      where: { workspaceId, appId: { not: null }, createdAt: { gte: since } },
      select: { appId: true, userId: true, status: true, error: true, sessionId: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: ANALYTICS_ROW_CAP,
    }),
  ]);
  const truncated = [apps, periodVersions, appRuns].some((rows) => rows.length >= ANALYTICS_ROW_CAP);

  // A run's live state is on claw's AgentRun; the app row only knows dispatch. The app rows above
  // are the ones this caller may count, so their runs open for their status.
  const sessionIds = appRuns.map((r) => r.sessionId).filter((s): s is string => Boolean(s));
  const agentRuns: { sessionId: string; status: string; error: string | null }[] = [];
  for (let i = 0; i < sessionIds.length; i += IN_CHUNK) {
    if (!admin) addGrant("AgentRun", { orgId, sessionId: { in: sessionIds.slice(i, i + IN_CHUNK) } }, { read: true });
    agentRuns.push(
      ...(await prisma.agentRun.findMany({
        where: { sessionId: { in: sessionIds.slice(i, i + IN_CHUNK) } },
        select: { sessionId: true, status: true, error: true },
      })),
    );
  }
  const runBySession = new Map(agentRuns.map((r) => [r.sessionId, r]));
  type RunOutcome = "completed" | "failed" | "cancelled" | "inProgress";
  const runs = appRuns.map((r) => {
    const live = r.sessionId ? runBySession.get(r.sessionId) : undefined;
    let status = live?.status ?? r.status;
    let error = live?.error ?? r.error ?? null;
    // No AgentRun and long past dispatch: it never started and never will finish.
    const orphaned = !live && now.getTime() - r.createdAt.getTime() > ORPHAN_RUN_AFTER_MS;
    if (orphaned && status !== "completed" && status !== "failed" && status !== "cancelled") {
      status = "failed";
      error ??= "The run never started.";
    }
    const outcome: RunOutcome =
      status === "completed" || status === "failed" || status === "cancelled" ? status : "inProgress";
    return {
      appId: r.appId as string,
      userId: r.userId,
      outcome,
      error,
      source: live ? "run" : "dispatch",
      createdAt: r.createdAt,
    };
  });

  const versionsByApp = new Map(versionCounts.map((v) => [v.appId, v._count._all]));
  const recordsByApp = new Map(recordCounts.map((r) => [r.appId, r._count._all]));
  const isEmpty = (a: (typeof apps)[number]): boolean =>
    !a.headVersionId && !a.publishedVersionId && !versionsByApp.get(a.id);
  const live = apps.filter((a) => !a.isArchived);

  // One part per app, mutually exclusive, so the parts add up to every app.
  const composition = { published: 0, private: 0, empty: 0, archived: 0 };
  for (const a of apps) {
    if (a.isArchived) composition.archived += 1;
    else if (isEmpty(a)) composition.empty += 1;
    else if (a.visibility === VISIBILITY_WORKSPACE) composition.published += 1;
    else composition.private += 1;
  }

  // Every day in the window, including quiet ones, so a chart's x-axis is honest.
  const daily = Array.from({ length: days }, (_, i) => ({
    date: addDays(firstDay, i),
    appsCreated: 0,
    versions: 0,
    runsCompleted: 0,
    runsFailed: 0,
    runsCancelled: 0,
  }));
  const dayIndex = new Map(daily.map((d, i) => [d.date, i]));
  const bump = (at: Date, field: Exclude<keyof (typeof daily)[number], "date">): void => {
    const i = dayIndex.get(formatDayIST(at));
    if (i !== undefined) daily[i]![field] += 1;
  };
  // New apps are counted among the live ones, so the "new" figure can't exceed "live".
  for (const a of live) bump(a.createdAt, "appsCreated");
  for (const v of periodVersions) bump(v.createdAt, "versions");
  for (const r of runs) {
    if (r.outcome === "completed") bump(r.createdAt, "runsCompleted");
    else if (r.outcome === "failed") bump(r.createdAt, "runsFailed");
    else if (r.outcome === "cancelled") bump(r.createdAt, "runsCancelled");
  }

  const runTotals = { total: runs.length, completed: 0, failed: 0, cancelled: 0, inProgress: 0 };
  for (const r of runs) runTotals[r.outcome] += 1;
  const settled = runTotals.completed + runTotals.failed;

  // Per-app rows: only apps this caller can open, and only ones that did something.
  const visible = live.filter((a) => a.ownerUserId === requesterId || a.visibility === VISIBILITY_WORKSPACE);
  const periodVersionsByApp = new Map<string, number>();
  for (const v of periodVersions) periodVersionsByApp.set(v.appId, (periodVersionsByApp.get(v.appId) ?? 0) + 1);
  const runsByApp = new Map<string, { total: number; failed: number }>();
  for (const r of runs) {
    const entry = runsByApp.get(r.appId) ?? { total: 0, failed: 0 };
    entry.total += 1;
    if (r.outcome === "failed") entry.failed += 1;
    runsByApp.set(r.appId, entry);
  }
  const top = visible
    .map((a) => ({
      app: a,
      versions: periodVersionsByApp.get(a.id) ?? 0,
      runs: runsByApp.get(a.id) ?? { total: 0, failed: 0 },
    }))
    .filter((t) => t.versions + t.runs.total > 0)
    .sort(
      (x, y) =>
        y.versions + y.runs.total - (x.versions + x.runs.total) || y.app.updatedAt.getTime() - x.app.updatedAt.getTime(),
    )
    .slice(0, ANALYTICS_TOP_APPS);

  const ownerIds = [...new Set(top.map((t) => t.app.ownerUserId))];
  const owners = ownerIds.length
    ? await prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true, email: true } })
    : [];
  const ownerNames = new Map(owners.map((u) => [u.id, u.name?.trim() || u.email?.split("@")[0] || null] as const));

  const visibleById = new Map(visible.map((a) => [a.id, a]));
  const recentErrors = runs
    .filter((r) => r.outcome === "failed" && r.error && r.userId === requesterId && visibleById.has(r.appId))
    .slice(0, ANALYTICS_RECENT_ERRORS) // runs are already newest first
    .map((r) => ({
      appId: r.appId,
      appTitle: visibleById.get(r.appId)?.title ?? "",
      at: r.createdAt,
      source: r.source,
      message: summarizeError(r.error as string, 200),
    }));

  const body = {
    success: true,
    range: { days, from: since.toISOString(), to: now.toISOString() },
    truncated,
    totals: {
      apps: live.length,
      published: composition.published,
      // People with at least one live app that has been built, not everyone who
      // only clicked "Create app".
      builders: new Set(live.filter((a) => !isEmpty(a)).map((a) => a.ownerUserId)).size,
      versions: [...versionsByApp.values()].reduce((sum, n) => sum + n, 0),
      storageRecords: [...recordsByApp.values()].reduce((sum, n) => sum + n, 0),
    },
    period: {
      appsCreated: daily.reduce((sum, d) => sum + d.appsCreated, 0),
      versions: periodVersions.length,
      restores,
      archived: apps.filter((a) => a.archivedAt && a.archivedAt >= since).length,
      agentRuns: runTotals,
      // Share of FINISHED agent runs that failed; null when nothing has finished yet.
      failureRate: settled > 0 ? runTotals.failed / settled : null,
    },
    composition,
    daily,
    topApps: top.map(({ app: a, versions, runs: r }) => ({
      id: a.id,
      title: a.title,
      icon: a.icon,
      visibility: a.visibility,
      isMine: a.ownerUserId === requesterId,
      ownerName: ownerNames.get(a.ownerUserId) ?? null,
      versions,
      agentRuns: r.total,
      failedRuns: r.failed,
      storageRecords: recordsByApp.get(a.id) ?? 0,
      updatedAt: a.updatedAt,
    })),
    recentErrors,
  };

  if (analyticsCache.size >= ANALYTICS_CACHE_MAX) {
    const oldest = analyticsCache.keys().next().value;
    if (oldest !== undefined) analyticsCache.delete(oldest);
  }
  analyticsCache.set(cacheKey, { at: Date.now(), body });
  res.json(body);
});

/**
 * PATCH /:id — the owner's own edits to app identity. Today: `icon`.
 *
 * Sending `icon: null` clears it back to the fallback mark. The user's choice
 * is durable — the session path never overwrites a non-null icon — so this is
 * the one write that can change it after the first build.
 */
artifactAppsRouter.patch("/:id", guard({ who: ["user"], params: { id: artifactApp.own } }), async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const parsed = patchBody.safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  if (!app || app.isArchived) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }
  if (app.ownerUserId !== requesterId) {
    res.status(403).json({ success: false, error: "Forbidden" });
    return;
  }

  const updated = await prisma.artifactApp.update({
    where: { id: app.id },
    data: { icon: parsed.data.icon, updatedAt: new Date() },
  });
  res.json({ success: true, app: { ...updated, isOwner: true } });
});

/** GET /:id — metadata. Owners see every version; everyone else sees the pin. */
const getApp = async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  if (!app || app.isArchived) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }

  const isOwner = app.ownerUserId === requesterId;
  if (!isOwner) {
    const workspaceId = await getWorkspaceIdForUser(requesterId, "artifact-apps", requestWorkspaceHint(req));
    if (!canOpenApp(app, requesterId, workspaceId)) {
      res.status(404).json({ success: false, error: "App not found" });
      return;
    }
  }

  const versions = await prisma.artifactAppVersion.findMany({
    where: isOwner
      ? { appId: app.id }
      : { id: app.publishedVersionId ?? "__none__" },
    orderBy: { versionNumber: "desc" },
    select: {
      id: true,
      versionNumber: true,
      manifest: true,
      sizeBytes: true,
      createdAt: true,
      pictureStoragePath: true,
    },
  });

  // Restore history is DRAFT history: it names versions a non-owner is not
  // served and describes edits behind the published pin. Owners only — everyone
  // else gets an empty list rather than a shorter one, so the thread renders the
  // same way whether the feature has events or the caller has no right to them.
  const restores = isOwner
    ? await prisma.artifactAppRestore.findMany({
        where: { appId: app.id },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          versionId: true,
          versionNumber: true,
          fromVersionId: true,
          fromVersionNumber: true,
          userId: true,
          createdAt: true,
        },
      })
    : [];

  // Who built it. An id is not an answer to "whose app is this", and the
  // Settings tab shows this to a non-owner looking at a published app. Same
  // local-users join the listing route uses, with the same email fallback.
  const owner = await prisma.user.findUnique({
    where: { id: app.ownerUserId },
    select: { name: true, email: true },
  });
  const ownerName = owner?.name?.trim() || owner?.email?.split("@")[0] || null;

  res.json({
    success: true,
    app: { ...app, isOwner, ownerName },
    versions: versions.map(({ pictureStoragePath, ...version }) => ({ ...version, hasPicture: pictureStoragePath !== null })),
    restores,
  });
};
artifactAppsRouter.get("/:id", guard({ who: ["user"], params: { id: artifactApp.view } }), getApp);

async function isThreadRun(req: Request): Promise<boolean> {
  const p = principalOf(req);
  if (p?.kind !== "run") return false;
  const run = await prisma.agentRun.findUnique({ where: { sessionId: p.sessionId }, select: { conversationId: true } });
  return isSpacesThreadId(run?.conversationId);
}

/**
 * GET /:id/payload — the project files, and the route that makes a published app
 * usable by someone else.
 *
 * A non-owner is served the pinned version and only the pinned version: honouring
 * a caller-supplied `versionId` would let anyone who can see a published app walk
 * the owner's unpublished drafts.
 */
const getAppPayload = async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  if (!app || app.isArchived) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }

  const isOwner = app.ownerUserId === requesterId;
  if (!isOwner) {
    const workspaceId = await getWorkspaceIdForUser(requesterId, "artifact-apps", requestWorkspaceHint(req));
    if (!canOpenApp(app, requesterId, workspaceId)) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }
  }

  const requestedVersionId = typeof req.query["versionId"] === "string" ? req.query["versionId"] : null;
  // Owner default is HEAD — the version they and the agent are working on —
  // falling back to the pin for apps that predate head tracking. A non-owner is
  // still served the pinned version and only that: honouring a caller-supplied
  // versionId, or serving head, would expose drafts the owner has not published.
  const workingVersionId = app.pendingVersionId && (await isThreadRun(req)) ? app.pendingVersionId : null;
  const versionId = isOwner
    ? (requestedVersionId ?? workingVersionId ?? app.headVersionId ?? app.publishedVersionId)
    : app.publishedVersionId;

  const version = versionId
    ? await prisma.artifactAppVersion.findUnique({ where: { id: versionId } })
    : await prisma.artifactAppVersion.findFirst({
        where: { appId: app.id },
        orderBy: { versionNumber: "desc" },
      });

  if (!version || version.appId !== app.id) {
    res.status(404).json({ success: false, error: "Version not found" });
    return;
  }

  res.setHeader("Content-Type", ARTIFACT_MIME);
  const stream = gcsService.createReadStream(version.storagePath);
  stream.on("error", (err: Error) => {
    log.error(`failed streaming artifact app id=${app.id} version=${version.id}: ${err.message}`);
    if (!res.headersSent) res.status(502).json({ success: false, error: "Could not read the app" });
    else res.destroy();
  });
  stream.pipe(res);
};
artifactAppsRouter.get("/:id/payload", guard({ who: ["user"], params: { id: artifactApp.view } }), getAppPayload);

const putVersionPicture = async (req: Request<{ id: string; versionId: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  if (!app || app.isArchived) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }
  if (app.ownerUserId !== requesterId) {
    res.status(403).json({ success: false, error: "Forbidden" });
    return;
  }

  const version = await prisma.artifactAppVersion.findUnique({ where: { id: req.params.versionId } });
  if (!version || version.appId !== app.id) {
    res.status(404).json({ success: false, error: "Version not found for this app" });
    return;
  }

  const bytes = Buffer.isBuffer(req.body) && !Array.isArray(req.body) ? Buffer.from(req.body) : null;
  const picture = bytes ? readPicture(bytes) : null;
  if (!bytes || !picture) {
    res.status(422).json({ success: false, error: "Send a PNG or JPEG of at most 2 MB and 4096 px a side" });
    return;
  }

  const path = picturePathFor(app.id, version.id, picture.mimeType);
  const discard = (stalePath: string): void => {
    void gcsService.deleteFile(stalePath).catch((err: unknown) => {
      log.warn(`failed deleting picture ${stalePath} app=${app.id} version=${version.id}: ${String(err)}`);
    });
  };

  try {
    await gcsService.uploadFile(bytes, path, picture.mimeType);
  } catch (err) {
    log.error(`failed uploading picture app=${app.id} version=${version.id}: ${String(err)}`);
    res.status(502).json({ success: false, error: "Could not save the picture" });
    return;
  }

  try {
    const swapped = await prisma.artifactAppVersion.updateMany({
      where: { id: version.id, pictureStoragePath: version.pictureStoragePath ?? null },
      data: { pictureStoragePath: path },
    });
    if (swapped.count === 0) {
      discard(path);
      res.status(409).json({ success: false, error: "Another picture was saved for this version first" });
      return;
    }
  } catch (err) {
    discard(path);
    log.error(`failed recording picture app=${app.id} version=${version.id}: ${String(err)}`);
    res.status(502).json({ success: false, error: "Could not save the picture" });
    return;
  }

  if (version.pictureStoragePath) discard(version.pictureStoragePath);
  res.json({ success: true, hasPicture: true });
};
artifactAppsRouter.put(
  "/:id/versions/:versionId/picture",
  guard({ who: ["user"], params: { id: artifactApp.own } }),
  express.raw({ type: [...PICTURE_MIME_TYPES], limit: MAX_PICTURE_BYTES }),
  putVersionPicture,
);

const getVersionPicture = async (req: Request<{ id: string; versionId: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const app = await prisma.artifactApp.findUnique({ where: { id: req.params.id } });
  if (!app || app.isArchived) {
    res.status(404).json({ success: false, error: "App not found" });
    return;
  }

  const isOwner = app.ownerUserId === requesterId;
  if (!isOwner) {
    const workspaceId = await getWorkspaceIdForUser(requesterId, "artifact-apps", requestWorkspaceHint(req));
    if (!canOpenApp(app, requesterId, workspaceId)) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }
    if (req.params.versionId !== app.publishedVersionId) {
      res.status(404).json({ success: false, error: "Picture not found" });
      return;
    }
  }

  const version = await prisma.artifactAppVersion.findUnique({ where: { id: req.params.versionId } });
  if (!version || version.appId !== app.id || !version.pictureStoragePath) {
    res.status(404).json({ success: false, error: "Picture not found" });
    return;
  }

  const path = version.pictureStoragePath;
  res.setHeader("Content-Type", pictureMimeTypeOf(path));
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const stream = gcsService.createReadStream(path);
  stream.on("error", (err: Error) => {
    log.error(`failed streaming picture app=${app.id} version=${version.id}: ${err.message}`);
    if (!res.headersSent) res.status(502).json({ success: false, error: "Could not read the picture" });
    else res.destroy();
  });
  stream.pipe(res);
};
artifactAppsRouter.get(
  "/:id/versions/:versionId/picture",
  guard({ who: ["user"], params: { id: artifactApp.view } }),
  getVersionPicture,
);

artifactAppsInternalRouter.post("/:id/publish", requireAgentRun, guard({ who: ["run"], params: { id: artifactApp.own } }), publishApp);
artifactAppsInternalRouter.get("/:id", requireAgentRun, guard({ who: ["run"], params: { id: artifactApp.view } }), getApp);
artifactAppsInternalRouter.get("/:id/payload", requireAgentRun, guard({ who: ["run"], params: { id: artifactApp.view } }), getAppPayload);
