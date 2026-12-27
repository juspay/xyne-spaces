/**
 * A Spaces attachment as text: downloaded here when Spaces gave a signed link, then read in a
 * process of its own (reader/).
 *
 *   ATTACHMENT_URL_ALLOWED_HOSTS        storage hosts besides storage.googleapis.com (comma list)
 *   ATTACHMENT_URL_MAX_BYTES            the largest file read (default 50 MB)
 *   ATTACHMENT_URL_DOWNLOAD_TIMEOUT_MS  how long a download may take (default 120 s)
 */
import { convertAttachments, type ContextFile } from "../../attachments/index.js";
import { createLogger } from "../../logger.js";
import { readerCall } from "../../reader/index.js";
import { Places } from "../../reader/places.js";
import { safeFetch } from "../safe-fetch.js";

/** Where the bytes are: a signed storage link, or base64. */
export type AttachmentSource = { url: string } | { data: string };

const log = createLogger("spaces-attachment");
/** Whole files are in this process's memory, so few at once, and one per person. */
export const inMemory = new Places({ what: "files", atOnce: 2, waitMs: 30_000 });

/** `raw`, when it is on a storage host. The errors name the host, never the link: whoever has the link can read the file. */
function storageUrl(raw: string): string {
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (!url) throw new Error("malformed download link");
  const host = url.hostname.toLowerCase();
  const configured = (process.env["ATTACHMENT_URL_ALLOWED_HOSTS"] ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  const hosts = ["storage.googleapis.com", ...configured];
  if (!hosts.some((h) => host === h || host.endsWith(`.${h}`))) throw new Error(`"${host}" is not an allowed storage host`);
  // Plain http only for a host the operator named (a storage emulator).
  if (url.protocol !== "https:" && !configured.includes(host)) throw new Error("the download link must use https");
  return url.toString();
}

async function download(url: string, maxBytes: number, signal: AbortSignal | undefined): Promise<string> {
  const timeout = AbortSignal.timeout(Number(process.env["ATTACHMENT_URL_DOWNLOAD_TIMEOUT_MS"] ?? 120_000));
  // The operator listed the host, so its address may be private. A redirect is an answer that isn't ok.
  const res = await safeFetch(storageUrl(url), { signal: signal ? AbortSignal.any([signal, timeout]) : timeout }, { allowPrivate: true, maxRedirects: 0, maxResponseBytes: maxBytes });
  if (!res.ok) throw new Error(`the storage answered with HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer()).toString("base64");
}

/** The attachment's text files: one for a document, one per entry for an archive. */
export async function attachmentText(file: { fileName: string; mimeType: string; size: number; source: AttachmentSource }): Promise<ContextFile[]> {
  const { fileName, mimeType, size, source } = file;
  const maxBytes = Number(process.env["ATTACHMENT_URL_MAX_BYTES"] ?? 50 * 1024 * 1024);
  if (size > maxBytes) throw new Error(`the file is larger than ${Math.floor(maxBytes / 1024 / 1024)} MB`);
  const { person, signal } = readerCall();
  const release = await inMemory.take(person, signal);
  try {
    const data = "url" in source ? await download(source.url, maxBytes, signal) : source.data;
    return (await convertAttachments([{ fileName, mimeType, data }], (m) => log.info(m))).derivedContextFiles;
  } finally {
    release();
  }
}
