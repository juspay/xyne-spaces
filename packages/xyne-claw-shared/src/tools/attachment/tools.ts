import type { ToolDefinition } from "../types.js";

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64_ANY_ALPHABET = /^[A-Za-z0-9+/_-]+={0,2}$/;
const TEXT_MIME = /^(text\/.+|application\/(json|xml|csv|javascript|sql|yaml|x-yaml|x-sh)|.+\+(json|xml))$/;
const HEX_ONLY = /^[0-9a-f]+$/i;
const MIN_LEGACY_TEXT_BYTES = 32;
const MIN_READABLE_SHARE = 0.8;

function isUtf8(bytes: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function paddedBase64(compact: string): string | null {
  if (!BASE64_ANY_ALPHABET.test(compact)) return null;
  const body = compact.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  if (body.length % 4 === 1) return null;
  return body.padEnd(Math.ceil(body.length / 4) * 4, "=");
}

function readsAsLegacyText(bytes: Buffer): boolean {
  if (bytes.length < MIN_LEGACY_TEXT_BYTES || bytes.includes(0)) return false;
  let readable = 0;
  for (const byte of bytes) {
    if ((byte >= 0x20 && byte < 0x7f) || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      readable += 1;
    }
  }
  return readable / bytes.length >= MIN_READABLE_SHARE;
}

export function attachmentBase64(data: string, mimeType: string): string {
  const compact = data.replace(/\s+/g, "");
  const isText = TEXT_MIME.test((mimeType.split(";")[0] ?? "").trim().toLowerCase());
  if (!isText) {
    const encoded = paddedBase64(compact);
    if (encoded) return encoded;
    throw new Error(`data must be the file's bytes as base64 for ${mimeType}`);
  }
  const looksBase64 =
    compact.length % 4 === 0 && BASE64.test(compact) && !HEX_ONLY.test(compact);
  if (looksBase64) {
    const decoded = Buffer.from(compact, "base64");
    if (isUtf8(decoded) || readsAsLegacyText(decoded)) return compact;
  }
  return Buffer.from(data, "utf8").toString("base64");
}

/**
 * Tool to prepare file attachments for sending to Spaces.
 * Returns a special marker that xyne-claw extracts and sends via webhook.
 */
export const sendAttachmentTool: ToolDefinition = {
  slug: "send-attachment",
  name: "Send File Attachment",
  description:
    "Post a file you ALREADY HOLD AS BYTES in this turn to the channel as an attachment — you pass the " +
    "content inline; it is uploaded when the response is processed. Any file type.\n\n" +
    "Do NOT use it to ship something that lives on disk somewhere else — there is a tool for each place:\n" +
    "- file inside the server sandbox → `sandbox-deliver-files` (pass its path; never read-then-resend it).\n" +
    "- file in the local harness workspace → `deliver-files`.\n" +
    "- bytes you generated or fetched in this turn → this tool.",
  source: "custom:attachment",
  inputSchema: {
    type: "object",
    properties: {
      fileName: {
        type: "string",
        description: "Name of the file including extension (e.g., 'report.pdf', 'chart.png')",
      },
      mimeType: {
        type: "string",
        description: "MIME type of the file (e.g., 'application/pdf', 'image/png', 'text/csv')",
      },
      data: {
        type: "string",
        description: "Base64 encoded file content. Text files (CSV, Markdown, JSON, HTML…) may pass the plain text instead.",
      },
    },
    required: ["fileName", "mimeType", "data"],
  },
  async execute(args, _ctx) {
    const fileName = args["fileName"] as string;
    const mimeType = args["mimeType"] as string;
    const data = args["data"] as string;

    if (!fileName || !fileName.trim()) {
      throw new Error("fileName is required");
    }
    if (!mimeType || !mimeType.trim()) {
      throw new Error("mimeType is required");
    }
    if (!data || !data.trim()) {
      throw new Error("data (base64 content) is required");
    }

    return `[ATTACHMENT:${fileName}:${mimeType}]\n${attachmentBase64(data, mimeType)}`;
  },
};
