/** The screen recordings sent with /record-skill, as references: the sandbox streams them through claw-auth. */
import { isSupportedInboundAttachment, isVideoAttachment, videoFileExtension } from "xyne-claw-shared";
import type { QueuedMessage } from "../../lib/message-queue.js";

const MAX_RECORDINGS = 4;
const MAX_RECORDING_BYTES = 1024 * 1024 * 1024;

export type RecordingRef = NonNullable<QueuedMessage["recordingRefs"]>[number];

interface Attached {
  attachmentId: string;
  fileName?: string | undefined;
  mimeType?: string | undefined;
  fileSize?: number | string | undefined;
}

/** The recordings among `attachments`, and those left out with the reason to tell the person. */
export function recordingsOf(attachments: readonly Attached[]): { refs: RecordingRef[]; dropped: Array<{ name: string; reason: string }> } {
  const refs: RecordingRef[] = [];
  const dropped: Array<{ name: string; reason: string }> = [];
  for (const att of attachments) {
    if (!isSupportedInboundAttachment(att.fileName ?? "", att.mimeType) || !isVideoAttachment(att.fileName, att.mimeType)) continue;
    const drop = (reason: string) => dropped.push({ name: att.fileName ?? att.attachmentId, reason });
    const fileSize = Number(att.fileSize);
    if (!Number.isFinite(fileSize) || fileSize <= 0) drop("its size was not reported by the upload — please re-upload it");
    else if (fileSize > MAX_RECORDING_BYTES) drop("it exceeds the 1 GB recording limit");
    else if (refs.length >= MAX_RECORDINGS) drop(`at most ${MAX_RECORDINGS} recordings are analyzed per run`);
    else {
      refs.push({
        attachmentId: att.attachmentId,
        fileName: (att.fileName ?? `recording-${att.attachmentId}`).replace(/[/\\]/g, "_").slice(0, 255),
        mimeType: att.mimeType?.toLowerCase().startsWith("video/") ? att.mimeType : `video/${videoFileExtension(att.fileName) ?? "mp4"}`,
        fileSize,
      });
    }
  }
  return { refs, dropped };
}
