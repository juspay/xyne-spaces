/**
 * What the user attached to a run, as the data plane keeps it: uploads converted to markdown
 * here (xyne-claw-shared/attachments) and the context files (tickets, threads, canvases)
 * as they are, each as `{ name, text }` for runs/start. The data plane seals
 * them and saves them by name for the conversation; claw only gets the names and reads them
 * with its saved-result tools, so it never holds the upload or the text.
 *
 * Images and videos still go to claw as attachments: images become the model's image blocks,
 * and /record-skill hands a video to the sandbox.
 */
import { MAX_OPENED_BYTES } from "./delivered-files.js";
import { convertAttachments, fileNameFor, withinLimits, type AttachmentInput, type ResolvedAttachment, type RunFile } from "xyne-claw-shared/attachments";
import { withReaderCall } from "xyne-claw-shared/reader";

// The images a model takes as an image block; any other image (SVG) is converted here.
const MODEL_IMAGES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const isImageOrVideo = (a: { mimeType?: string | undefined }) => {
  const mime = (a.mimeType ?? "").split(";")[0]!.trim().toLowerCase();
  return MODEL_IMAGES.has(mime) || mime.startsWith("video/");
};

/** Of one run's uploads together, as claw-auth holds them while it converts them: a full chat upload. */
const MAX_UPLOAD_BYTES = 250 * 1024 * 1024;

/** The room left for one run's uploads. Images and videos not in storage go to claw in one body (MAX_OPENED_BYTES). */
export class UploadBudget {
  private all = MAX_UPLOAD_BYTES;
  private inline = MAX_OPENED_BYTES;

  room(mimeType: string | undefined, stored = false): number {
    return isImageOrVideo({ mimeType }) && !stored ? Math.min(this.all, this.inline) : this.all;
  }

  /** Counts a file in; false when there is no room for it. */
  add(mimeType: string | undefined, bytes: number, stored = false): boolean {
    if (bytes > this.room(mimeType, stored)) return false;
    this.all -= bytes;
    if (isImageOrVideo({ mimeType }) && !stored) this.inline -= bytes;
    return true;
  }
}

/** Each attachment with its bytes: inline `data`, or fetched by `gcsRef`; one that can't be is dropped. */
async function resolve(attachments: AttachmentInput[], log: (m: string) => void): Promise<ResolvedAttachment[]> {
  const out: ResolvedAttachment[] = [];
  for (const a of attachments) {
    if (typeof a.data === "string") {
      out.push(a as ResolvedAttachment);
      continue;
    }
    // Loaded only when needed: the storage client wants its bucket configured.
    const store = a.gcsRef ? await import("./run-attachment-store.js") : undefined;
    const buf = a.gcsRef && store ? await store.readRunAttachment(a.gcsRef) : null;
    if (!buf) {
      log(`attachment ${attachments.indexOf(a)} could not be fetched; dropped`);
      continue;
    }
    out.push({ ...a, data: buf.toString("base64") });
  }
  return out;
}

/**
 * The run's files for the data plane, and the attachments claw still needs (images, videos).
 * A document that can't be read is a file that says so. They are read as `person`'s.
 */
export async function runFiles(
  attachments: AttachmentInput[] | undefined,
  contextFiles: Array<{ path: string; content: string }>,
  log: (m: string) => void,
  person: string,
): Promise<{ files: RunFile[]; forClaw: AttachmentInput[] }> {
  const all = attachments ?? [];
  const forClaw = all.filter(isImageOrVideo);
  const documents = await resolve(all.filter((a) => !isImageOrVideo(a)), log);
  const converted = documents.length > 0 ? (await withReaderCall({ person }, () => convertAttachments(documents, log))).derivedContextFiles : [];
  const files = withinLimits([...contextFiles, ...converted].map((f) => ({ name: fileNameFor(f.path), text: f.content })));
  return { files, forClaw };
}
