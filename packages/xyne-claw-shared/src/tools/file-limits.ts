/** Files the Google and Microsoft tools read for a person: how large, and what they answer past that. */
import { ZipLimitError } from "../attachments/bounded-zip.js";
import { readCapped, SafeFetchError } from "../mcp/safe-fetch.js";

const MAX_DOWNLOAD_MB = 100;
const MAX_DOWNLOAD_BYTES = MAX_DOWNLOAD_MB * 1024 * 1024;

class DownloadTooLargeError extends Error {
  constructor() {
    super(`The file is over ${MAX_DOWNLOAD_MB} MB, the most that can be read here.`);
  }
}

/** A downloaded file's bytes, stopping at the limit whether or not the reply states its size. */
export async function readDownload(response: Response): Promise<Buffer> {
  if (Number(response.headers.get("content-length")) > MAX_DOWNLOAD_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new DownloadTooLargeError();
  }
  try {
    return await readCapped(response, MAX_DOWNLOAD_BYTES, response.url);
  } catch (err) {
    if (err instanceof SafeFetchError && err.code === "response-too-large") throw new DownloadTooLargeError();
    throw err;
  }
}

export function isTooLarge(err: unknown): err is Error {
  return err instanceof DownloadTooLargeError || err instanceof ZipLimitError;
}

export interface FileContent {
  text: string;
  dataUrl?: string;
  mime: string;
}

/** What `read` gives, or a sentence naming the limit when the file is over one. */
export async function orTooLarge(read: () => Promise<FileContent>): Promise<FileContent> {
  try {
    return await read();
  } catch (err) {
    if (isTooLarge(err)) return { text: err.message, mime: "text/plain" };
    throw err;
  }
}
