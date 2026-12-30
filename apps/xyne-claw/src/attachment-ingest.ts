/**
 * Attachment ingestion on the claw pod: resolve `gcsRef` attachments to bytes, then convert
 * them (xyne-claw-shared/attachments, shared with claw-auth).
 */
import {
  convertAttachments,
  type AttachmentInput,
  type IngestAttachmentOptions,
  type IngestedAttachments,
  type ResolvedAttachment,
} from "xyne-claw-shared/attachments";
import { mimeForLog } from "xyne-claw-shared";
import { gcsDownloadObject } from "./storage.js";

export type { AttachmentInput, ContextFile, IngestedAttachments, ResolvedAttachment, TextAttachmentFile } from "xyne-claw-shared/attachments";

/** Where claw-auth puts a run's attachments (run-attachment-store.ts runAttachmentObjectPath). */
const RUN_ATTACHMENT_REF = /^run-attachments(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9_.-]{1,160}){2}$/;

/** Of a run's attachments from storage together; one whose size isn't known is the last that may go past it. */
const MAX_HYDRATED_BYTES = 200 * 1024 * 1024;

/**
 * Resolve every `gcsRef` attachment to inline base64. Attachments that already
 * carry `data` pass through untouched, so a recovery-replayed payload built
 * before the ref path existed keeps working. A ref whose bytes can't be fetched
 * is DROPPED with a log rather than failing the run — same tolerance the
 * download path in claw-auth applies. So is one that doesn't fit
 * in MAX_HYDRATED_BYTES with those before it. The names of all dropped ones go to `leftOut`.
 */
export async function hydrateAttachmentRefs(
  attachments: AttachmentInput[],
  log: (message: string) => void,
  leftOut: string[] = [],
): Promise<ResolvedAttachment[]> {
  const resolved: ResolvedAttachment[] = [];
  let hydratedBytes = 0;
  for (const [i, a] of attachments.entries()) {
    if (typeof a.data === "string") {
      resolved.push(a as ResolvedAttachment);
      continue;
    }
    if (!a.gcsRef) {
      log(`Attachment ${i + 1} (${mimeForLog(a.mimeType)}) has neither data nor gcsRef — dropped.`);
      leftOut.push(a.fileName);
      continue;
    }
    if (hydratedBytes + (a.sizeBytes ?? 0) >= MAX_HYDRATED_BYTES) {
      log(`Attachment ${i + 1} (${mimeForLog(a.mimeType)}) is past the ${MAX_HYDRATED_BYTES / 1024 / 1024} MB a run's attachments may have together — dropped.`);
      leftOut.push(a.fileName);
      continue;
    }
    if (!RUN_ATTACHMENT_REF.test(a.gcsRef)) {
      log("An attachment's gcsRef is not a run attachment's: dropped.");
      leftOut.push(a.fileName);
      continue;
    }
    const buf = await gcsDownloadObject(a.gcsRef);
    if (!buf) {
      log(`Attachment ${i + 1} (${mimeForLog(a.mimeType)}, ${a.gcsRef}) could not be fetched from object storage — dropped.`);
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
