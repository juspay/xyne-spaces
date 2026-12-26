/**
 * Attachment ingestion on the claw pod: resolve `gcsRef` attachments to bytes, then convert
 * them (xyne-claw-shared/attachments, shared with claw-auth). `documentBufferToMarkdown` is
 * also what session-skills.ts uses for skill files.
 */
import {
  convertAttachments,
  isDocxAttachment,
  isHtmlAttachment,
  isPdfAttachment,
  isPptxAttachment,
  isXlsxAttachment,
  docxBufferToMarkdown,
  htmlBufferToMarkdown,
  pdfBufferToMarkdown,
  pptxBufferToMarkdown,
  xlsxBufferToMarkdown,
  type AttachmentInput,
  type IngestAttachmentOptions,
  type IngestedAttachments,
  type ResolvedAttachment,
} from "xyne-claw-shared/attachments";
import { gcsDownloadObject } from "./storage.js";

export type { AttachmentInput, ContextFile, IngestedAttachments, ResolvedAttachment, TextAttachmentFile } from "xyne-claw-shared/attachments";

/** Convert a document buffer to markdown when its type is convertible; null otherwise. */
export async function documentBufferToMarkdown(buf: Buffer, fileName: string, mimeType: string): Promise<string | null> {
  if (isPdfAttachment(fileName, mimeType)) return pdfBufferToMarkdown(buf, fileName);
  if (isXlsxAttachment(fileName, mimeType)) return xlsxBufferToMarkdown(buf, fileName);
  if (isDocxAttachment(fileName, mimeType)) return docxBufferToMarkdown(buf, fileName);
  if (isPptxAttachment(fileName, mimeType)) return pptxBufferToMarkdown(buf, fileName);
  if (isHtmlAttachment(fileName, mimeType)) return htmlBufferToMarkdown(buf, fileName);
  return null;
}

/** Where claw-auth puts a run's attachments (run-attachment-store.ts runAttachmentObjectPath). */
const RUN_ATTACHMENT_REF = /^run-attachments(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9_.-]{1,160}){2}$/;

/**
 * Resolve every `gcsRef` attachment to inline base64. Attachments that already
 * carry `data` pass through untouched, so a recovery-replayed payload built
 * before the ref path existed keeps working. A ref whose bytes can't be fetched
 * is DROPPED with a log rather than failing the run — same tolerance the
 * download path in claw-auth applies.
 */
export async function hydrateAttachmentRefs(
  attachments: AttachmentInput[],
  log: (message: string) => void,
): Promise<ResolvedAttachment[]> {
  const resolved: ResolvedAttachment[] = [];
  for (const a of attachments) {
    if (typeof a.data === "string") {
      resolved.push(a as ResolvedAttachment);
      continue;
    }
    if (!a.gcsRef) {
      log(`Attachment ${a.fileName} has neither data nor gcsRef — dropped.`);
      continue;
    }
    if (!RUN_ATTACHMENT_REF.test(a.gcsRef)) {
      log("An attachment's gcsRef is not a run attachment's: dropped.");
      continue;
    }
    const buf = await gcsDownloadObject(a.gcsRef);
    if (!buf) {
      log(`Attachment ${a.fileName} (${a.gcsRef}) could not be fetched from object storage — dropped.`);
      continue;
    }
    resolved.push({ ...a, data: buf.toString("base64") });
  }
  return resolved;
}

export async function ingestAttachments(
  attachments: AttachmentInput[] | undefined,
  log: (message: string) => void,
  options: IngestAttachmentOptions = {},
): Promise<IngestedAttachments> {
  return convertAttachments(await hydrateAttachmentRefs(attachments ?? [], log), log, options);
}
