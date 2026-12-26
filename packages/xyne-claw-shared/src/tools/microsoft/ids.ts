import { idSegment } from "../../mcp/url-path.js";

/**
 * An Outlook item's or calendar's id as one path segment. A web link carries the id's
 * `+`, `/` and `=` percent-encoded, and an id itself never holds a `%`, so those are first put back.
 */
export function outlookIdSegment(label: string, value: unknown): string {
  return idSegment(label, typeof value === "string" ? value.replace(/%(?:2B|2F|3D)/gi, decodeURIComponent) : value);
}
