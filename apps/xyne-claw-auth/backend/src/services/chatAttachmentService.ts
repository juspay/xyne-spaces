import { openFile, type RunAttachment } from "../lib/delivered-files.js";
import { randomUUID } from "node:crypto";
import { errKind } from "../lib/errors.js";
import { gcsService } from "./storageService.js";
import { chatAttachmentRepository } from "../repositories/chatAttachmentRepository.js";
import { createLogger } from "../logger.js";
import { attachArtifactToApp, type ArtifactAppTarget } from "../lib/artifact-app-session.js";
import { queueAgentFileThumbnail } from "../lib/agent-file-thumbnail.js";
import { currentPrincipal, isPerson } from "../acl/principal.js";

const log = createLogger("chat-attachment-service");

export interface FileMeta {
  hasThumbnail?: boolean;
  width?: number;
  height?: number;
}

export interface UploadedAttachment {
  id: string;
  url: string;
  thumbnailUrl: string | null;
  mimeType: string;
  originalFilename: string;
  size: number;
  width: number | null;
  height: number | null;
}

export type Base64Attachment = RunAttachment & {
  metadata?: Record<string, unknown> | undefined;
};

export interface CallbackAppContext {
  conversationId: string | null | undefined;
}

export interface PersistedAppBuild {
  appId: string;
  versionId: string;
  versionNumber: number;
  title: string | null;
}

export interface PersistedAttachmentRef {
  id: string;
  originalFilename: string;
  mimeType: string;
  app?: PersistedAppBuild;
}

/** The acting person's org: every attachment row is the uploader's, in their org (acl/models). */
function actingOrgId(): string {
  const p = currentPrincipal();
  if (!isPerson(p) || !p.orgId) throw new Error("chat attachments: no acting person with an org");
  return p.orgId;
}

function sanitizeFilename(name: string): string {
  return name.replace(/[^\w.\-]+/g, "_").slice(0, 200);
}

function pathFor(uploaderUserId: string, filename: string): string {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `chat-attachments/${uploaderUserId}/${year}/${month}/${Date.now()}-${randomUUID()}-${sanitizeFilename(filename)}`;
}

export async function uploadChatAttachments(
  files: Express.Multer.File[],
  thumbnails: Express.Multer.File[] | undefined,
  fileMetadata: FileMeta[],
  uploaderUserId: string,
): Promise<UploadedAttachment[]> {
  const results: UploadedAttachment[] = [];
  const orgId = actingOrgId();
  let thumbCursor = 0;

  for (let i = 0; i < files.length; i++) {
    const f = files[i]!;
    const meta = fileMetadata[i] ?? {};
    const destPath = pathFor(uploaderUserId, f.originalname);
    await gcsService.uploadFile(f.buffer, destPath, f.mimetype);

    let thumbnailUrl: string | null = null;
    if (meta.hasThumbnail && thumbnails && thumbnails[thumbCursor]) {
      const tf = thumbnails[thumbCursor]!;
      const thumbPath = `${destPath}_thumb.jpg`;
      await gcsService.uploadFile(tf.buffer, thumbPath, tf.mimetype || "image/jpeg");
      thumbnailUrl = thumbPath;
      thumbCursor++;
    }

    const row = await chatAttachmentRepository.create({
      uploaderUserId,
      orgId,
      url: destPath,
      thumbnailUrl,
      originalFilename: f.originalname,
      mimeType: f.mimetype,
      size: f.size,
      width: meta.width ?? null,
      height: meta.height ?? null,
    });

    results.push({
      id: row.id,
      url: row.url,
      thumbnailUrl: row.thumbnailUrl,
      mimeType: row.mimeType,
      originalFilename: row.originalFilename,
      size: row.size,
      width: row.width,
      height: row.height,
    });
  }

  return results;
}

/** Persist trusted internal-run callback attachments and bind them to a message. */
function inlineMetadata(attachment: Base64Attachment): Record<string, unknown> | undefined {
  const { metadata } = attachment;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined;
  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

const SERVER_APP_FIELDS = ["appId", "versionId", "versionNumber", "pending"] as const;

interface ArtifactAppResult {
  metadata: Record<string, unknown> | undefined;
  build: PersistedAppBuild | null;
}

function titleOf(manifest: Record<string, unknown>): string | null {
  const { title } = manifest;
  return typeof title === "string" && title.trim() ? title.trim() : null;
}

function withoutServerAppFields(manifest: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...manifest };
  for (const field of SERVER_APP_FIELDS) delete rest[field];
  return rest;
}

async function withArtifactApp(
  metadata: Record<string, unknown> | undefined,
  buffer: Buffer,
  uploaderUserId: string,
  app: CallbackAppContext | undefined,
): Promise<ArtifactAppResult> {
  const reactArtifact = metadata?.["reactArtifact"];
  if (!reactArtifact || typeof reactArtifact !== "object" || Array.isArray(reactArtifact)) {
    return { metadata, build: null };
  }
  const manifest = withoutServerAppFields(reactArtifact as Record<string, unknown>);
  const session = app
    ? await attachArtifactToApp({
        conversationId: app.conversationId,
        userId: uploaderUserId,
        payload: buffer,
        target: reactArtifact as ArtifactAppTarget,
      })
    : null;
  if (!session) return { metadata: { ...metadata, reactArtifact: manifest }, build: null };
  return {
    metadata: {
      ...metadata,
      reactArtifact: {
        ...manifest,
        appId: session.appId,
        versionId: session.versionId,
        versionNumber: session.versionNumber,
        ...(session.pending ? { pending: true } : {}),
      },
    },
    build: {
      appId: session.appId,
      versionId: session.versionId,
      versionNumber: session.versionNumber,
      title: titleOf(manifest),
    },
  };
}

export async function persistBase64ChatAttachments(
  chatMessageId: string,
  uploaderUserId: string,
  attachments: Base64Attachment[] | undefined,
  app?: CallbackAppContext,
): Promise<PersistedAttachmentRef[]> {
  const results: PersistedAttachmentRef[] = [];
  if (!attachments?.length) return results;
  const orgId = actingOrgId();
  for (const attachment of attachments) {
    try {
      const buffer = attachment.file ? await openFile({ size: attachment.size, file: attachment.file }) : Buffer.from(attachment.data, "base64");
      const destPath = pathFor(uploaderUserId, attachment.fileName);
      await gcsService.uploadFile(buffer, destPath, attachment.mimeType);
      const { metadata, build } = await withArtifactApp(inlineMetadata(attachment), buffer, uploaderUserId, app);
      const row = await chatAttachmentRepository.create({
        chatMessageId,
        uploaderUserId,
        orgId,
        url: destPath,
        originalFilename: attachment.fileName,
        mimeType: attachment.mimeType,
        size: buffer.length,
        ...(metadata ? { metadata } : {}),
      });
      queueAgentFileThumbnail(row, buffer);
      results.push({
        id: row.id,
        originalFilename: row.originalFilename,
        mimeType: row.mimeType,
        ...(build ? { app: build } : {}),
      });
    } catch (err) {
      log.warn(`[callback] failed to persist attachment ${attachments.indexOf(attachment)} of message ${chatMessageId}: ${errKind(err)}`);
    }
  }
  return results;
}
