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
import { convertAttachments, type AttachmentInput, type ResolvedAttachment } from "xyne-claw-shared/attachments";
import { withReaderCall } from "xyne-claw-shared/reader";

/** One file for runs/start. */
export interface RunFile {
  name: string;
  text: string;
}

/** The data plane takes 200 characters; the rest is its suffix for a name this conversation has already. */
const MAX_NAME = 190;
/** The data plane seals at most 500 texts in one request. */
const MAX_FILES = 400;
/**
 * Within the data plane's request limit (MAX_BODY_BYTES, 16 MB by default) with room for the
 * task, context and JSON escaping: a file is cut at MAX_FILE_BYTES, and once the files reach
 * MAX_TOTAL_BYTES the rest are kept as a note only. A converted ZIP or workbook can be much
 * larger than its upload.
 */
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;

/** `files` cut to the limits above; each cut says so in the file. */
export function withinLimits(files: RunFile[]): RunFile[] {
  let total = 0;
  return files.map((f) => {
    const size = Buffer.byteLength(f.text, "utf8");
    if (total >= MAX_TOTAL_BYTES) {
      return { name: f.name, text: `[Not kept: the attachments passed the ${MAX_TOTAL_BYTES / 1024 / 1024} MB limit before this file (${size} bytes).]` };
    }
    const keep = Math.min(size, MAX_FILE_BYTES, MAX_TOTAL_BYTES - total);
    total += keep;
    if (keep === size) return f;
    // Cut on a character boundary: decode the kept bytes, dropping a split last character.
    const kept = Buffer.from(f.text, "utf8").subarray(0, keep).toString("utf8").replace(/\uFFFD$/, "");
    return { name: f.name, text: `${kept}\n\n[Truncated: this file is ${size} bytes; only the first ${keep} are kept.]` };
  });
}

/**
 * A data-plane file name for `path` (`.context/x/y.md` → `x-y.md`): letters, digits, `.`,
 * `_` and `-` only, never starting with `.` (the data plane's files.rs `valid_name`).
 */
export function fileNameFor(path: string): string {
  const parts = path.split(/[/\\]+/).filter((p) => p && p !== "." && p !== ".." && p !== ".context");
  const name = parts.join("-").replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  return shortened(name || "attached", "");
}

/** `name` with `suffix` before its extension, within MAX_NAME. */
function shortened(name: string, suffix: string): string {
  const ext = /(?<=.)\.[A-Za-z0-9]{1,10}$/.exec(name)?.[0] ?? "";
  return name.slice(0, name.length - ext.length).slice(0, MAX_NAME - suffix.length - ext.length) + suffix + ext;
}

/** `files` with a name each, and at most MAX_FILES: the first then names the ones left out, which keeps it within MAX_TOTAL_BYTES. */
export function named(files: RunFile[]): RunFile[] {
  const left = files.length > MAX_FILES ? files.slice(MAX_FILES - 1) : [];
  const kept = left.length ? files.slice(0, MAX_FILES - 1) : files;
  if (left.length) kept.unshift({ name: "files-not-kept.md", text: `[Not kept: a message can have ${MAX_FILES} files. Left out:]\n${left.map((f) => `- ${f.name}`).join("\n")}` });
  const taken = new Set<string>();
  return kept.map((f) => {
    let name = f.name;
    for (let n = 2; taken.has(name); n++) name = shortened(f.name, `-${n}`);
    taken.add(name);
    return { name, text: f.text };
  });
}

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
  const files = withinLimits(named([...contextFiles, ...converted].map((f) => ({ name: fileNameFor(f.path), text: f.content }))));
  return { files, forClaw };
}
