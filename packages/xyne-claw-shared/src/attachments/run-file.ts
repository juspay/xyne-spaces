/** What a run was given, as the text files the data plane saves by name for its conversation. */

/** One such file. */
export interface RunFile {
  name: string;
  text: string;
}

const MAX_NAME = 200;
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
  return (name || "attached").slice(0, MAX_NAME);
}
