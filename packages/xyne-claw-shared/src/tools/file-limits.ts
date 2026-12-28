/** Files the Google and Microsoft tools and the knowledge base read for a person: how large, and what they answer when one can't be read. */
import { readCapped, SafeFetchError } from "../mcp/safe-fetch.js";
import { FileReadError } from "../reader/index.js";

const MAX_DOWNLOAD_MB = 50;
export const MAX_DOWNLOAD_BYTES = MAX_DOWNLOAD_MB * 1024 * 1024;

export class DownloadTooLargeError extends Error {
  constructor() {
    super(`The file is over ${MAX_DOWNLOAD_MB} MB, the most that can be read here.`);
  }
}

/** `download`, with a body past its limit as a DownloadTooLargeError. */
export async function withinDownloadLimit<T>(download: Promise<T>): Promise<T> {
  try {
    return await download;
  } catch (err) {
    if (err instanceof SafeFetchError && err.code === "response-too-large") throw new DownloadTooLargeError();
    throw err;
  }
}

/** A downloaded file's bytes, stopping at the limit whether or not the reply states its size. */
export async function readDownload(response: Response): Promise<Buffer> {
  if (Number(response.headers.get("content-length")) > MAX_DOWNLOAD_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new DownloadTooLargeError();
  }
  return withinDownloadLimit(readCapped(response, MAX_DOWNLOAD_BYTES, response.url));
}

export interface FileContent {
  text: string;
  dataUrl?: string;
  mime: string;
}

/** The file is too large or couldn't be read: its message is what the agent gets. */
export const isUnreadable = (err: unknown): err is Error => err instanceof DownloadTooLargeError || err instanceof FileReadError;

/** What `read` gives, or the sentence that says why the file can't be read. */
export async function orUnreadable(read: () => Promise<FileContent>): Promise<FileContent> {
  try {
    return await read();
  } catch (err) {
    if (isUnreadable(err)) return { text: err.message, mime: "text/plain" };
    throw err;
  }
}
