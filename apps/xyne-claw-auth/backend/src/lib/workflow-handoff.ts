import { isSupportedInboundAttachment, isVideoAttachment } from "xyne-claw-shared";
import { sliceOutsideMarkers } from "xyne-claw-shared/text-refs";
import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { internalFetch } from "./safe-fetch.js";
import { runAttachmentRefsEnabled, uploadRunAttachment } from "./run-attachment-store.js";
import { UploadBudget } from "./run-files.js";

const log = createLogger("workflow-handoff");

const MAX_ROOT_ATTACHMENTS = 10;
const ROOT_TASK_CHARS = 4000;
const PREVIOUS_OUTPUT_CHARS = 8000;

export interface RootAttachmentRef {
  attachmentId: string;
  fileName: string;
  mimeType: string;
}

export interface HandoffAttachment {
  fileName: string;
  mimeType: string;
  data?: string;
  gcsRef?: string;
  sizeBytes?: number;
}

export function toRootAttachmentRefs(
  attachments: ReadonlyArray<{ attachmentId?: string; fileName?: string; mimeType?: string }> | undefined,
): RootAttachmentRef[] {
  const refs: RootAttachmentRef[] = [];
  for (const att of attachments ?? []) {
    if (!att.attachmentId || !att.fileName) continue;
    const mimeType = att.mimeType ?? "application/octet-stream";
    if (!isSupportedInboundAttachment(att.fileName, mimeType)) continue;
    if (isVideoAttachment(att.fileName, mimeType)) continue;
    refs.push({ attachmentId: att.attachmentId, fileName: att.fileName, mimeType });
    if (refs.length >= MAX_ROOT_ATTACHMENTS) break;
  }
  return refs;
}

export async function downloadRootAttachments(
  refs: ReadonlyArray<RootAttachmentRef>,
  opts: { appToken: string; scopeId: string },
): Promise<{ attachments: HandoffAttachment[]; failed: string[] }> {
  const attachments: HandoffAttachment[] = [];
  const failed: string[] = [];
  const useRefs = runAttachmentRefsEnabled();
  const budget = new UploadBudget();
  for (const ref of refs) {
    const id = encodeURIComponent(ref.attachmentId);
    let buffer: Buffer | null = null;
    // The app token works only on the app route; the user route reads only a user's session.
    const path = `/api/apps/files/download/${id}`;
    try {
      // stream: an attachment can pass the 10 MB buffer cap.
      const res = await internalFetch(`${CONFIG.spacesInternalUrl}${path}`, {
        headers: { Authorization: `Bearer ${opts.appToken}` },
        signal: AbortSignal.timeout(CONFIG.attachmentDownloadTimeoutMs),
      }, { stream: true });
      if (Number(res.headers.get("content-length") ?? 0) > budget.room(ref.mimeType, useRefs)) {
        await res.body?.cancel();
        log.warn(`[handoff] ${ref.attachmentId} left out: over the request's size limit`);
      } else if (res.ok) buffer = Buffer.from(await res.arrayBuffer());
      else log.warn(`[handoff] download ${ref.attachmentId} via ${path} failed: HTTP ${res.status}`);
    } catch (err) {
      log.warn(`[handoff] download ${ref.attachmentId} via ${path} failed: ${errMsg(err)}`);
    }
    if (!buffer) {
      failed.push(ref.fileName);
      continue;
    }
    const uploaded = useRefs ? await uploadRunAttachment(opts.scopeId, ref.attachmentId, buffer, ref.mimeType) : null;
    if (!budget.add(ref.mimeType, buffer.length, !!uploaded)) {
      failed.push(ref.fileName);
      continue;
    }
    attachments.push(
      uploaded
        ? { fileName: ref.fileName, mimeType: ref.mimeType, gcsRef: uploaded.gcsRef, sizeBytes: uploaded.sizeBytes }
        : { fileName: ref.fileName, mimeType: ref.mimeType, data: buffer.toString("base64") },
    );
  }
  return { attachments, failed };
}

export function mergeHandoffAttachments(
  root: ReadonlyArray<HandoffAttachment>,
  previous: ReadonlyArray<HandoffAttachment>,
): HandoffAttachment[] {
  const byName = new Map<string, HandoffAttachment>();
  for (const att of root) byName.set(att.fileName, att);
  for (const att of previous) byName.set(att.fileName, att);
  return [...byName.values()];
}

export function buildHandoffContext(input: {
  rootTask: string | undefined;
  senderName: string | undefined;
  rootFileNames: ReadonlyArray<string>;
  failedFileNames: ReadonlyArray<string>;
  previousAgentSlug: string;
  previousOutput: string;
}): string {
  const sections: string[] = [];
  if (input.rootTask?.trim()) {
    sections.push(
      `--- Original request from ${input.senderName || "the user"} (start of this workflow) ---\n` +
        sliceOutsideMarkers(input.rootTask.trim(), 0, ROOT_TASK_CHARS),
    );
  }
  if (input.rootFileNames.length > 0) {
    sections.push(`Files attached to the original request (included with this run): ${input.rootFileNames.join(", ")}`);
  }
  if (input.failedFileNames.length > 0) {
    sections.push(
      `These files from the original request could not be downloaded for this run: ${input.failedFileNames.join(", ")}. ` +
        "Fetch them from the thread with spaces-messages / spaces-fetch-attachment, or tell the user they are missing.",
    );
  }
  sections.push(`--- Final output from the previous agent ("${input.previousAgentSlug}") ---\n${sliceOutsideMarkers(input.previousOutput, 0, PREVIOUS_OUTPUT_CHARS)}`);
  return sections.join("\n\n");
}
