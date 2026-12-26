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

/** Once a run's attachments from storage hold this much together, no further one is fetched. */
const MAX_HYDRATED_BYTES = 200 * 1024 * 1024;

/**
 * Resolve every `gcsRef` attachment to inline base64. Attachments that already
 * carry `data` pass through untouched, so a recovery-replayed payload built
 * before the ref path existed keeps working. A ref whose bytes can't be fetched
 * is DROPPED with a log rather than failing the run — same tolerance the
 * download path in claw-auth applies. So is every ref after the ones that together reach
 * MAX_HYDRATED_BYTES. The names of all dropped ones go to `leftOut`.
 */
export async function hydrateAttachmentRefs(
  attachments: AttachmentInput[],
  log: (message: string) => void,
  leftOut: string[] = [],
): Promise<ResolvedAttachment[]> {
  const resolved: ResolvedAttachment[] = [];
  let hydratedBytes = 0;
  for (const a of attachments) {
    if (typeof a.data === "string") {
      resolved.push(a as ResolvedAttachment);
      continue;
    }
    if (!a.gcsRef) {
      log(`Attachment ${a.fileName} has neither data nor gcsRef — dropped.`);
      leftOut.push(a.fileName);
      continue;
    }
    if (hydratedBytes >= MAX_HYDRATED_BYTES) {
      log(`Attachment ${a.fileName} is past the ${MAX_HYDRATED_BYTES / 1024 / 1024} MB a run's attachments may have together — dropped.`);
      leftOut.push(a.fileName);
      continue;
    }
    const buf = await gcsDownloadObject(a.gcsRef);
    if (!buf) {
      log(`Attachment ${a.fileName} (${a.gcsRef}) could not be fetched from object storage — dropped.`);
      leftOut.push(a.fileName);
      continue;
    }
    hydratedBytes += buf.length;
    resolved.push({ ...a, data: buf.toString("base64") });
  }
  return resolved;
}

/** What the agent is told about the attachments that aren't part of its run; undefined when all are. */
export function leftOutNote(names: string[]): string | undefined {
  if (names.length === 0) return undefined;
  return `## Attachments Left Out\nNot part of this run, because they could not be loaded or are past the ${MAX_HYDRATED_BYTES / 1024 / 1024} MB it can hold: ${names.join(", ")}. Tell the user that you did not see them.`;
}

export async function ingestAttachments(
  attachments: AttachmentInput[] | undefined,
  log: (message: string) => void,
  options: IngestAttachmentOptions = {},
): Promise<IngestedAttachments & { leftOut: string[] }> {
  const leftOut: string[] = [];
  const resolved = await hydrateAttachmentRefs(attachments ?? [], log, leftOut);
  return { ...(await convertAttachments(resolved, log, options)), leftOut };
}
