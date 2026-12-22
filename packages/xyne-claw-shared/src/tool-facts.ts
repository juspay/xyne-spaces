/**
 * What a stored tool card says about its call besides markers (G4): numbers, closed-set
 * classes and markers, never result text. The runtime computes them on the plain result before
 * it seals it; claw-auth's stats and artifact rows read only these.
 */

export const TOOL_ERROR_CLASSES = ["http-4xx", "http-5xx", "timeout", "not-found", "auth", "rate-limit", "invalid-args", "network", "other"] as const;
export type ToolErrorClass = (typeof TOOL_ERROR_CLASSES)[number];

/** An artifact a tool made: `title` is a marker once the runtime sealed it. */
export interface ToolArtifact {
  type: "canvas" | "link";
  id: string;
  url?: string;
  title: string;
  versionRef?: string;
}

export interface ToolFacts {
  chars: number;
  empty: boolean;
  /** The result carries clf citation tokens. */
  citeable: boolean;
  /** sha256 of the canonical args: repeats without the args. */
  argsHash: string;
  notFound?: boolean;
  errorClass?: ToolErrorClass;
  artifacts?: ToolArtifact[];
}

const ERROR_CLASS_RULES: ReadonlyArray<[RegExp, ToolErrorClass]> = [
  [/\b429\b|rate.?limit|too many requests|quota/i, "rate-limit"],
  [/\b40[13]\b|unauthori[sz]ed|forbidden|permission denied|access denied|invalid (?:api )?(?:key|token)|expired token/i, "auth"],
  [/\b404\b|not found|no such|does not exist|doesn't exist/i, "not-found"],
  [/timed? ?out|timeout|deadline exceeded|\babort/i, "timeout"],
  [/econnrefused|econnreset|enotfound|eai_again|socket hang up|network|fetch failed/i, "network"],
  [/invalid (?:arg|param|input)|validation|required (?:property|field|parameter)|must be|expected .+ (?:got|received)/i, "invalid-args"],
  [/\b5\d\d\b|internal server error|bad gateway|service unavailable/i, "http-5xx"],
  [/\b4\d\d\b|bad request/i, "http-4xx"],
];

/** A failed call's text to one closed-set class: the class never quotes the text. */
export function toolErrorClass(text: string): ToolErrorClass {
  for (const [re, cls] of ERROR_CLASS_RULES) if (re.test(text)) return cls;
  return "other";
}

// ── Artifact signals (moved from claw-auth's conversation-artifact-signals.ts) ──

const CANVAS_TOOLS = new Set(["spaces-create-canvas", "spaces-edit-canvas", "spaces-sdlc-write-artifact"]);

const LINK_TOOLS = new Set([
  "google-docs-create", "google-docs-edit", "google-docs-append", "google-docs-format",
  "google-sheets-create", "google-sheets-update", "google-sheets-append",
  "google-slides-create", "google-slides-add-slide", "google-forms-create", "google-forms-add-questions",
  "google-drive-upload", "google-drive-create-folder",
  "create_page", "update_page", "create_database", "update_database",
  "create_pull_request", "update_pull_request", "create_repository", "create_or_update_file",
  "create_issue", "update_issue", "create_comment", "create_file", "create_frame", "create_deck", "create_presentation",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string" || !value.trim().startsWith("{")) return null;
  try {
    const parsed = JSON.parse(value.trim()) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function textRecord(result: unknown): Record<string, unknown> | null {
  let text: string | null = null;
  if (typeof result === "string") text = result;
  else if (Array.isArray(result)) {
    text = result
      .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
      .filter(Boolean)
      .join("\n");
  } else if (result && typeof result === "object") {
    const content = (result as { content?: unknown }).content;
    if (typeof content === "string") text = content;
    else if (Array.isArray(content)) return textRecord(content);
  }
  if (!text || text.trim().startsWith("{")) return null;
  const record: Record<string, unknown> = {};
  const title = /^[ \t]*Title:(.*)$/im.exec(text)?.[1]?.trim();
  if (title && title !== "(unknown)") record["title"] = title;
  const urlLine = /^[ \t]*URL:[ \t]*(https?:\/\/\S+)[ \t]*$/im.exec(text)?.[1] ?? /https?:\/\/[^\s)>\]]+/i.exec(text)?.[0];
  if (urlLine) {
    record["url"] = urlLine;
    const canvasId = /\/canvas\/([A-Za-z0-9_-]+)/.exec(urlLine)?.[1];
    if (canvasId) record["canvasId"] = canvasId;
  }
  return Object.keys(record).length > 0 ? record : null;
}

function candidateRecords(result: unknown): Record<string, unknown>[] {
  const root = asRecord(result);
  if (!root) {
    const fromText = textRecord(result);
    return fromText ? [fromText] : [];
  }
  const out = [root];
  const fromText = textRecord(root);
  if (fromText) out.push(fromText);
  for (const key of ["data", "canvas", "artifact", "result", "output", "document", "file", "page"]) {
    const nested = asRecord(root[key]);
    if (nested) out.push(nested);
  }
  return out;
}

function pickString(records: Record<string, unknown>[], keys: string[]): string | null {
  for (const record of records) {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return null;
}

/** The canvas or link a tool's plain result names, title still plain; null when none. */
export function artifactSignal(toolName: string, result: unknown): ToolArtifact | null {
  if (!CANVAS_TOOLS.has(toolName) && !LINK_TOOLS.has(toolName)) return null;
  const records = candidateRecords(result);
  if (records.length === 0) return null;
  if (CANVAS_TOOLS.has(toolName)) {
    const id = pickString(records, ["canvasId", "artifactId", "canvas_id", "id"]);
    if (!id) return null;
    const versionRef = pickString(records, ["versionId", "canvasVersionId", "version_id"]);
    return { type: "canvas", id, title: pickString(records, ["title", "name", "canvasTitle"]) ?? "Canvas", ...(versionRef ? { versionRef } : {}) };
  }
  const url = pickString(records, ["url", "webUrl", "webViewLink", "link", "permalink", "htmlUrl", "html_url", "documentUrl", "shareUrl"]);
  if (!url || !/^https?:\/\//i.test(url)) return null;
  return { type: "link", id: url, url, title: pickString(records, ["title", "name", "documentTitle", "subject"]) ?? url };
}
