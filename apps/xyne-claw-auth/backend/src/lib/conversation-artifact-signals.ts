import type { ToolArtifact } from "xyne-claw-shared";
import { createLogger } from "./../logger.js";
import {
  detectLinkProvider,
  normalizeExternalUrl,
  recordConversationArtifact,
  type ConversationArtifactKind,
} from "./conversation-artifacts.js";

const log = createLogger("conversation-artifact-signals");

export interface ArtifactSignalContext {
  conversationId: string;
  messageId?: string | null | undefined;
  runId?: string | null | undefined;
  userId: string;
  orgId?: string | null | undefined;
}

export interface IngestArtifactSignalsInput extends ArtifactSignalContext {
  /** The tool card's `facts.artifacts` (xyne-claw-shared ToolArtifact[]): titles are markers. */
  artifacts: unknown;
}

/**
 * Best-effort artifact write. Never throws, but reports whether a row was
 * actually written: `recordConversationArtifact` can also return `null`
 * without throwing (no org for the user, bad kind, oversized refId), and
 * callers that gate user-visible output on the row existing must see that.
 */
async function safeRecord(
  label: string,
  input: Parameters<typeof recordConversationArtifact>[0],
): Promise<boolean> {
  try {
    const recorded = await recordConversationArtifact(input);
    if (!recorded) {
      log.warn(`${label} ingestion skipped: no row written (conversationId=${input.conversationId} refId=${input.refId})`);
      return false;
    }
    return true;
  } catch (err) {
    log.warn(`${label} ingestion failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Record the canvases and links a tool made, from the runtime's facts (it read the plain result). */
export async function ingestArtifactSignals(input: IngestArtifactSignalsInput): Promise<void> {
  try {
    const { conversationId, userId } = input;
    if (!conversationId || !userId || !Array.isArray(input.artifacts)) return;
    const base = {
      conversationId,
      messageId: input.messageId ?? null,
      runId: input.runId ?? null,
      createdByUserId: userId,
      orgId: input.orgId ?? null,
    };
    for (const a of input.artifacts as Array<Partial<ToolArtifact> | null>) {
      if (!a || typeof a.id !== "string" || typeof a.title !== "string") continue;
      if (a.type === "canvas") {
        await safeRecord("canvas", { ...base, kind: "CANVAS", refService: "SPACES", refId: a.id, title: a.title, latestVersionRef: a.versionRef ?? null });
      } else if (a.type === "link" && typeof a.url === "string") {
        const normalized = normalizeExternalUrl(a.url);
        if (!normalized) continue;
        const provider = detectLinkProvider(normalized);
        if (provider === "other") continue;
        await safeRecord("link", { ...base, kind: "LINK", refService: "EXTERNAL", refId: normalized, url: a.url, provider, title: a.title });
      }
    }
  } catch (err) {
    log.warn(`ingestArtifactSignals threw: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function ingestDeliveredArtifact(
  ctx: ArtifactSignalContext,
  artifact: {
    kind: ConversationArtifactKind;
    refId: string;
    title: string;
    latestVersionRef?: string | null;
    url?: string | null;
  },
): Promise<void> {
  if (!ctx.conversationId || !ctx.userId || !artifact.refId) return;
  await safeRecord(artifact.kind.toLowerCase(), {
    conversationId: ctx.conversationId,
    messageId: ctx.messageId ?? null,
    runId: ctx.runId ?? null,
    createdByUserId: ctx.userId,
    orgId: ctx.orgId ?? null,
    kind: artifact.kind,
    refService: "CLAW",
    refId: artifact.refId,
    title: artifact.title,
    latestVersionRef: artifact.latestVersionRef ?? null,
    url: artifact.url ?? null,
  });
}

export async function recordUploadedArtifacts(args: {
  conversationId: string;
  messageId: string | null;
  userId: string;
  orgId: string | null;
  uploads: Array<{ id: string; originalFilename: string }>;
}): Promise<void> {
  for (const upload of args.uploads) {
    try {
      await ingestDeliveredArtifact(
        {
          conversationId: args.conversationId,
          userId: args.userId,
          orgId: args.orgId,
          messageId: args.messageId,
        },
        {
          kind: "UPLOAD",
          refId: upload.id,
          title: upload.originalFilename || "Attachment",
          latestVersionRef: upload.id,
        },
      );
    } catch {
      /* a source row is a convenience; the run still has the file */
    }
  }
}

export async function recordThreadUploads(args: {
  conversationId: string | null | undefined;
  userId: string | null | undefined;
  orgId: string | null | undefined;
  uploads: ReadonlyArray<{ attachmentId?: string | null; fileName?: string | null }> | undefined;
}): Promise<number> {
  const conversationId = args.conversationId?.trim();
  if (!conversationId || !args.userId || !args.uploads?.length) return 0;
  let recorded = 0;
  for (const upload of args.uploads) {
    const attachmentId = upload.attachmentId?.trim();
    if (!attachmentId) continue;
    const saved = await safeRecord("thread upload", {
      conversationId,
      createdByUserId: args.userId,
      orgId: args.orgId ?? null,
      kind: "UPLOAD",
      refService: "SPACES",
      refId: attachmentId,
      title: upload.fileName?.trim() || "Attachment",
      latestVersionRef: attachmentId,
    });
    if (saved) recorded += 1;
  }
  return recorded;
}
