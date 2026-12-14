/**
 * Turns an MCP `tools/call` result into what Claw uses: one text body, optional
 * files, citations and debug from `_meta`, or an error. Used by the MCP service
 * for dispatched calls and by claw-auth for the calls it still makes itself.
 */
import { extForMime, fileNameFromResource } from "./attachment-filename.js";
import { SPACES_FACT_KEYS, SPACES_FACT_MAX_CHARS, type SpacesFacts } from "./protocol.js";

export interface ShapedAttachment {
  fileName: string;
  mimeType: string;
  data: string;
}

export interface ShapedResult {
  content: string;
  citations?: unknown[];
  attachments?: ShapedAttachment[];
  debug?: Record<string, unknown>;
  /** A Spaces write's non-sealed facts (`_meta.facts`): allowed keys, short string values. */
  facts?: SpacesFacts;
}

/** The server reported the call as failed (`isError`). */
export class ToolResultError extends Error {
  constructor(
    message: string,
    /** Upstream HTTP status, when the tool put one in `_meta.httpStatus`. */
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "ToolResultError";
  }
}

/** An error text that means the server no longer has the tool. */
export const MISSING_TOOL_ERROR = /unknown tool|tool\b.*\bnot found|no such tool/i;

export interface ShapeOptions {
  tool: string;
  serverType: string;
  /** Forward binary content (resource blobs, image, audio) as attachments. */
  forwardFiles: boolean;
}

/**
 * Many file-fetching MCP tools (e.g. bitbucket-mcp-server's get_file_content)
 * return the file as a string field inside a JSON envelope:
 * `{"file_path":...,"branch":...,"content":"<file>"}`. JSON escapes every
 * newline, so a long file arrives as one physical line, which line-based reads
 * downstream can't page. A `file_path` string next to a `content` string is
 * unwrapped to a header and the file text; anything else passes through.
 */
export function unwrapFileContentEnvelope(text: string): string {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const body = parsed["content"];
    if (typeof parsed["file_path"] !== "string" || typeof body !== "string") return text;
    const header = [`File: ${parsed["file_path"]}${typeof parsed["branch"] === "string" ? ` (branch: ${parsed["branch"]})` : ""}`];
    const lineInfo = parsed["line_info"] as { message?: string } | undefined;
    if (lineInfo?.message) header.push(`[${lineInfo.message}]`);
    return `${header.join("\n")}\n\n${body}`;
  } catch {
    return text;
  }
}

/**
 * Binary files in an MCP result's content array, as base64 attachments:
 * EmbeddedResource blobs (named from the resource `uri`), image and audio.
 */
export function extractAttachments(items: Array<Record<string, unknown>>, tool: string): ShapedAttachment[] {
  const out: ShapedAttachment[] = [];
  let idx = 0;
  for (const c of items) {
    const type = c["type"];
    if (type === "resource" && c["resource"] && typeof c["resource"] === "object") {
      const res = c["resource"] as Record<string, unknown>;
      if (typeof res["blob"] === "string") {
        const mime = typeof res["mimeType"] === "string" ? res["mimeType"] : "application/octet-stream";
        out.push({ fileName: fileNameFromResource(res["uri"], mime, tool, ++idx), mimeType: mime, data: res["blob"] });
      }
    } else if ((type === "image" || type === "audio") && typeof c["data"] === "string") {
      const mime = typeof c["mimeType"] === "string" ? c["mimeType"] : type === "image" ? "image/png" : "audio/mpeg";
      out.push({ fileName: `${tool}-${++idx}.${extForMime(mime)}`, mimeType: mime, data: c["data"] });
    }
  }
  return out;
}

/**
 * Shape a raw `tools/call` result. Throws ToolResultError when the server
 * marked it `isError`. `onDroppedFiles` hears about binary content that was
 * dropped because forwarding is off.
 */
export function shapeCallResult(
  raw: unknown,
  opts: ShapeOptions,
  onDroppedFiles?: (names: string[]) => void,
): ShapedResult {
  const result = (raw ?? {}) as { content?: unknown; isError?: unknown; _meta?: Record<string, unknown> };
  if (!Array.isArray(result.content)) return { content: JSON.stringify(raw) };
  const items = result.content as Array<Record<string, unknown>>;

  const binaryItems = extractAttachments(items, opts.tool);
  const attachments = opts.forwardFiles ? binaryItems : undefined;
  const text = items
    .filter((c): c is { type: "text"; text: string } => c["type"] === "text" && typeof c["text"] === "string")
    .map((c) => c.text)
    .join("\n");

  if (result.isError === true) {
    const httpStatus = result._meta?.["httpStatus"];
    throw new ToolResultError(text || "MCP tool returned an error", typeof httpStatus === "number" ? httpStatus : undefined);
  }

  // `_meta` carries structured citations and debug data (e.g. the Vespa query);
  // they never enter `content`.
  const meta = result._meta;
  const citations = Array.isArray(meta?.["citations"]) ? (meta["citations"] as unknown[]) : undefined;
  const debug = meta?.["debug"] && typeof meta["debug"] === "object" ? (meta["debug"] as Record<string, unknown>) : undefined;
  const facts = factsOf(meta?.["facts"]);

  // Forwarded files go to the user; the model only needs a short confirmation.
  let content =
    attachments && attachments.length > 0
      ? `Generated and forwarded ${attachments.length} file(s) to the user: ${attachments.map((a) => a.fileName).join(", ")}.`
      : unwrapFileContentEnvelope(text);

  // Binary content with forwarding off: say so, or the model claims a file is attached.
  if (!opts.forwardFiles && binaryItems.length > 0) {
    const names = binaryItems.map((a) => a.fileName);
    onDroppedFiles?.(names);
    content =
      (content ? `${content}\n\n` : "") +
      `[NOTE: this tool returned ${binaryItems.length} binary file(s) (${names.join(", ")}) but file-forwarding is DISABLED for the "${opts.serverType}" connector, so the file was NOT delivered to the user. Do NOT tell the user a file is attached. Ask an admin to enable file-forwarding (forwardFiles) for this connector, or use a tool that returns the data as text.]`;
  }

  return {
    content,
    ...(citations && citations.length > 0 ? { citations } : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(debug ? { debug } : {}),
    ...(facts ? { facts } : {}),
  };
}

function factsOf(raw: unknown): SpacesFacts | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const facts: SpacesFacts = {};
  for (const key of SPACES_FACT_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === "string" && v.length <= SPACES_FACT_MAX_CHARS) facts[key] = v;
  }
  return Object.keys(facts).length ? facts : undefined;
}

/** Add citations claw-auth computed for this call, with `prefix` on the first line of the content. */
export function withExtraCitations(shaped: ShapedResult, citations: unknown[] | undefined, prefix: string | undefined): ShapedResult {
  if (!citations || citations.length === 0) return shaped;
  const lines = shaped.content.split("\n");
  const content = prefix ? [`${prefix} ${lines[0]}`, ...lines.slice(1)].join("\n") : shaped.content;
  return { ...shaped, content, citations: [...(shaped.citations ?? []), ...citations] };
}
