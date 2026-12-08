/** Which attachments are read as text, and the base64 clean-up every decode needs. */

import { extname } from "node:path";

export const TEXT_ATTACHMENT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "application/json",
  "text/csv",
  "application/yaml",
  "text/yaml",
  "application/xml",
  "text/xml",
]);

export const TEXT_ATTACHMENT_EXTENSIONS = new Set([".txt", ".md", ".json", ".csv", ".yml", ".yaml", ".xml", ".log"]);

export function isTextAttachment(fileName: string, mimeType: string): boolean {
  if (TEXT_ATTACHMENT_MIME_TYPES.has(mimeType.toLowerCase())) return true;
  return TEXT_ATTACHMENT_EXTENSIONS.has(extname(fileName).toLowerCase());
}

/** Strip a leading data: URI and any whitespace from a base64 payload. */
export function normalizeAttachmentBase64(data: string): string {
  return data.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
}
