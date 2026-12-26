const SEGMENT_RE = /^[A-Za-z0-9._~-]+$/;

export function pathSegment(label: string, value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  if (!raw || !SEGMENT_RE.test(raw) || raw === "." || raw === "..") {
    throw new Error(`${label}: invalid value — expected a single path segment matching [A-Za-z0-9._~-]+`);
  }
  return encodeURIComponent(raw);
}

export function safePathSegment(value: unknown): string | null {
  const raw = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  if (!raw || !SEGMENT_RE.test(raw) || raw === "." || raw === "..") return null;
  return encodeURIComponent(raw);
}

const MAX_ID_CHARS = 2_048;

/** A name (a file's, a sheet range) as one path segment, its own spaces kept. */
export function nameSegment(label: string, value: unknown): string {
  const raw = typeof value === "string" ? value : "";
  if (!raw) throw new Error(`${label} must not be empty`);
  if (raw === "." || raw === ".." || raw.length > MAX_ID_CHARS) throw new Error(`${label}: not a valid value`);
  return encodeURIComponent(raw);
}

/**
 * A provider's own id (Graph, Gmail, Drive, a memory) as one path segment. Such ids may hold
 * `=`, `+` or `/`, which pathSegment refuses; here they are encoded and arrive whole.
 */
export function idSegment(label: string, value: unknown): string {
  return nameSegment(label, typeof value === "string" ? value.trim() : value);
}

/** Whether a path, before its query, has a `.` or `..` part, however URL parsing would read it. */
export function hasDotSegment(path: string): boolean {
  const written = (path.split(/[?#]/)[0] ?? "").replace(/[\t\r\n]/g, "");
  return /(?:^|[\\/])(?:\.|%2e){1,2}(?=[\\/]|$)/i.test(written);
}

export function repoFilePath(label: string, value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) throw new Error(`${label}: a relative repository path is required`);
  if (/^[\\/]/.test(raw)) throw new Error(`${label}: path must be relative`);
  return raw
    .split("/")
    .map((segment) => pathSegment(label, segment))
    .join("/");
}

export function countTrailingBase64Padding(value: string): number {
  let n = 0;
  while (n < value.length && value.charCodeAt(value.length - 1 - n) === 61) n += 1;
  return n;
}
