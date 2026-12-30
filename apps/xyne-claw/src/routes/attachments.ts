/**
 * Internal attachment-ingestion endpoint.
 *
 * Turns raw document attachments (pdf / docx / xlsx / pptx / html / csv / txt /
 * json / zip) into extracted markdown using claw's own converter pipeline
 * (`ingestAttachments`). This lets callers that only have an LLM transport —
 * e.g. the Spaces summariser calling LiteLLM directly — reuse the exact
 * extraction the agent runtime uses, instead of duplicating the parser
 * dependencies (unpdf, mammoth, exceljs, jszip, …).
 *
 * Documents only. Images need no server-side processing (the caller inlines
 * them as vision `image_url` parts); if any are sent they're simply not part of
 * the returned markdown.
 *
 * Why on claw, not claw-auth: the converter pipeline lives here alongside the
 * agent runtime that already depends on it. claw-auth just proxies.
 *
 * Only claw-auth may call it (signed service assertion, middleware/auth.ts). Reached through claw-auth's
 * `/attachments/ingest` proxy, never directly by a browser.
 */

import { Router } from "express";
import type { Request, Response } from "express";
import { requireClawAuthService } from "../middleware/auth.js";
import { ingestAttachments, type AttachmentInput } from "../attachment-ingest.js";
import { normalizeAttachmentBase64 } from "../attachment-write.js";
import { createLogger } from "../logger.js";
import { errorForLog } from "xyne-claw-shared";
import { safeFetch, SafeFetchError } from "../safe-fetch.js";
import { withReaderCall } from "xyne-claw-shared/reader";

const log = createLogger("attachments-ingest");
const URL_ATTACHMENT_DOWNLOAD_TIMEOUT_MS = Number(process.env["ATTACHMENT_URL_DOWNLOAD_TIMEOUT_MS"] ?? 120_000);
const URL_ATTACHMENT_MAX_BYTES = Number(process.env["ATTACHMENT_URL_MAX_BYTES"]) || 50 * 1024 * 1024;
/** As many files as claw-auth's upload route takes at once, and their size together. */
const MAX_ATTACHMENTS = 20;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;

/**
 * SSRF fence for the URL-ingest path.
 *
 * This endpoint downloads a caller-supplied URL server-side. It is S2S-guarded,
 * but that alone is not a boundary: any bug or compromise upstream would turn
 * this pod into a fetch proxy for the cluster's internal network — including the
 * GCP metadata server (169.254.169.254), which would hand out this pod's own
 * service-account credentials. The URL is only ever a storage signed URL, so
 * restrict it to storage hosts and https by construction rather than trusting
 * the caller. Extra hosts (fake-gcs in dev, a custom S3 endpoint) come from
 * ATTACHMENT_URL_ALLOWED_HOSTS as a comma-separated list.
 */
const CONFIGURED_HOSTS = new Set(
  (process.env["ATTACHMENT_URL_ALLOWED_HOSTS"] ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
);
const URL_ATTACHMENT_ALLOWED_HOSTS = new Set(["storage.googleapis.com", ...CONFIGURED_HOSTS]);

function assertDownloadableUrl(raw: string, fileName: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new IngestBadRequest(`Attachment "${fileName}": malformed download URL`);
  }
  // http:// is allowed ONLY for a host the deployment configured (dev fake-gcs), never in production;
  // everything else must be https so the bytes aren't readable in transit.
  const host = parsed.hostname.toLowerCase();
  const allowed = URL_ATTACHMENT_ALLOWED_HOSTS.has(host)
    || [...URL_ATTACHMENT_ALLOWED_HOSTS].some((h) => host.endsWith(`.${h}`));
  if (!allowed) {
    throw new IngestBadRequest(
      `Attachment "${fileName}": download host "${host}" is not an allowed storage host`,
    );
  }
  if (parsed.protocol !== "https:" && (!CONFIGURED_HOSTS.has(host) || process.env["NODE_ENV"] === "production")) {
    throw new IngestBadRequest(`Attachment "${fileName}": download URL must use https`);
  }
  return parsed;
}

export const attachmentsRouter = Router();

/** Raised for malformed request payloads → surfaced as 400 (caller bug). */
class IngestBadRequest extends Error {}

interface AttachmentIngestRequestItem {
  fileName: string;
  mimeType: string;
  data?: string;
  url?: string;
  size?: number;
}

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? value.toFixed(0) : value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]} (${bytes} bytes)`;
}

function parseAttachments(raw: unknown): AttachmentIngestRequestItem[] {
  if (!Array.isArray(raw)) {
    throw new IngestBadRequest("`attachments` must be an array");
  }
  if (raw.length > MAX_ATTACHMENTS) {
    throw new IngestBadRequest(`At most ${MAX_ATTACHMENTS} attachments can be read at once`);
  }
  return raw.map((a, i) => {
    if (a === null || typeof a !== "object") {
      throw new IngestBadRequest(`attachments[${i}] must be an object`);
    }
    const { fileName, mimeType, data, url, size } = a as Record<string, unknown>;
    if (typeof fileName !== "string" || typeof mimeType !== "string") {
      throw new IngestBadRequest(`attachments[${i}] requires string fileName and mimeType`);
    }
    if (typeof data !== "string" && typeof url !== "string") {
      throw new IngestBadRequest(`attachments[${i}] requires either string data or url`);
    }
    if (typeof data === "string" && typeof url === "string") {
      throw new IngestBadRequest(`attachments[${i}] must not include both data and url`);
    }
    if (size !== undefined && typeof size !== "number") {
      throw new IngestBadRequest(`attachments[${i}] size must be a number when provided`);
    }
    return {
      fileName,
      mimeType,
      ...(typeof data === "string" ? { data } : {}),
      ...(typeof url === "string" ? { url } : {}),
      ...(typeof size === "number" ? { size } : {}),
    };
  });
}

async function downloadUrlAttachment(item: AttachmentIngestRequestItem, index: number, bytesLeft: number, signal: AbortSignal): Promise<{ attachment: AttachmentInput; bytes: number }> {
  const tooLarge = (size: string, together = bytesLeft < URL_ATTACHMENT_MAX_BYTES): IngestBadRequest => new IngestBadRequest(
    together
      ? `Attachment "${item.fileName}" (${item.mimeType}, ${size}) exceeds the ${formatBytes(MAX_TOTAL_BYTES)} the attachments may have together`
      : `Attachment "${item.fileName}" (${item.mimeType}, ${size}) exceeds URL ingest limit ${formatBytes(URL_ATTACHMENT_MAX_BYTES)}`,
  );
  if (typeof item.data === "string") {
    const bytes = Buffer.byteLength(normalizeAttachmentBase64(item.data), "base64");
    if (bytes > bytesLeft) throw tooLarge(formatBytes(bytes), true);
    return { attachment: { fileName: item.fileName, mimeType: item.mimeType, data: item.data }, bytes };
  }
  if (!item.url) {
    throw new IngestBadRequest(`attachments[${index}] requires either string data or url`);
  }
  const maxBytes = Math.min(URL_ATTACHMENT_MAX_BYTES, bytesLeft);
  if (typeof item.size === "number" && item.size > maxBytes) throw tooLarge(formatBytes(item.size), item.size <= URL_ATTACHMENT_MAX_BYTES);

  // Validate BEFORE fetching. Errors deliberately name the host, never the URL —
  // a signed URL is a bearer credential and must not reach logs or the model.
  const downloadUrl = assertDownloadableUrl(item.url, item.fileName);
  // The host is on the operator's storage list (checked above), so it is called as configured.
  // A redirect is returned, not followed: a 302 to an internal host would bypass the allowlist.
  const response = await safeFetch(downloadUrl.toString(), {
    signal,
  }, { allowPrivate: true, maxRedirects: 0, maxResponseBytes: maxBytes }).catch((err: unknown) => {
    throw err instanceof SafeFetchError && err.code === "response-too-large" ? tooLarge(`more than ${formatBytes(maxBytes)}`) : err;
  });
  if (!response.ok) {
    throw new Error(`Download failed for "${item.fileName}" (${item.mimeType}): signed URL returned HTTP ${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  return { attachment: { fileName: item.fileName, mimeType: item.mimeType, data: buffer.toString("base64") }, bytes: buffer.length };
}

export async function materializeIngestAttachments(raw: unknown): Promise<AttachmentInput[]> {
  const attachments: AttachmentInput[] = [];
  let bytesLeft = MAX_TOTAL_BYTES;
  const signal = AbortSignal.timeout(URL_ATTACHMENT_DOWNLOAD_TIMEOUT_MS); // for all of them: claw-auth waits no longer
  for (const [index, item] of parseAttachments(raw).entries()) {
    const { attachment, bytes } = await downloadUrlAttachment(item, index, bytesLeft, signal);
    bytesLeft -= bytes;
    attachments.push(attachment);
  }
  return attachments;
}

attachmentsRouter.post(
  "/internal/attachments/ingest",
  requireClawAuthService,
  async (req: Request, res: Response) => {
    const gone = new AbortController();
    res.once("close", () => {
      if (!res.writableFinished) gone.abort();
    });
    try {
      const attachments = await materializeIngestAttachments(
        (req.body as { attachments?: unknown } | undefined)?.attachments,
      );
      // Each converter resolves to an error stub rather than throwing, so a bad
      // single file never aborts the batch; ingestAttachments returns cleanly.
      const person = (req.body as { person?: unknown } | undefined)?.person;
      const { derivedContextFiles } = await withReaderCall({ person: typeof person === "string" ? person : undefined, signal: gone.signal }, () =>
        ingestAttachments(attachments, (m) => log.info(m)),
      );
      res.json({
        success: true,
        files: derivedContextFiles.map((f) => ({ path: f.path, content: f.content })),
      });
    } catch (err) {
      const status = err instanceof IngestBadRequest ? 400 : 500;
      const message = err instanceof Error ? err.message : "Internal error";
      if (status >= 500) log.error(`[attachments-ingest] failed: ${errorForLog(err)}`);
      res.status(status).json({ success: false, error: message });
    }
  },
);
