/** The largest file read whole: as much as a sandbox delivers as a stream (agent-workspace's MAX_STREAMED_BYTES). */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
/** For an answer that says little: a job's id, a file that was written. */
export const SMALL_ANSWER_BYTES = 1024 * 1024;
/** Of an error's body: the message is at the start. */
const MAX_ERROR_BYTES = 64 * 1024;
const MAX_ERROR_CHARS = 200;

/** The size of the JSON answer that holds a file of `bytes` as base64. */
export const fileAnswerBytes = (bytes: number): number => Math.ceil(bytes / 3) * 4 + 64 * 1024;
/** The most read of one answer: a file of MAX_FILE_BYTES, which is also more than a job keeps of its output. */
export const MAX_ANSWER_BYTES = fileAnswerBytes(MAX_FILE_BYTES);

export class AnswerTooLargeError extends Error {
  constructor(what: string, maxBytes: number) {
    super(`${what} is over the limit of ${maxBytes} bytes. Write less, or put it in a file and read a part of it.`);
    this.name = "AnswerTooLargeError";
  }
}

/** `response` with a body that fails once more than `maxBytes` of it came, whoever reads it. */
export function limited(response: Response, maxBytes: number): Response {
  if (!response.body) return response;
  if (Number(response.headers.get("content-length")) > maxBytes) {
    void response.body.cancel().catch(() => undefined);
    throw new AnswerTooLargeError("The sandbox's answer", maxBytes);
  }
  let total = 0;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, to) {
      total += chunk.byteLength;
      if (total > maxBytes) throw new AnswerTooLargeError("The sandbox's answer", maxBytes);
      to.enqueue(chunk);
    },
  }));
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** Read an answer nobody needs to its end, so its connection is free again. */
export async function drain(response: Response): Promise<void> {
  await response.arrayBuffer().catch(() => undefined);
}

async function startOf(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  for (let left = maxBytes; left > 0; ) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value.subarray(0, left));
    left -= value.byteLength;
  }
  void reader.cancel().catch(() => undefined);
  return Buffer.concat(chunks).toString("utf8");
}

/** What the router (`detail`) or the workspace server (`message`) says; undefined for a page or other JSON. */
function saidIn(text: string): string | undefined {
  if (!/^\s*[{["<]/.test(text)) return text;
  try {
    const { message, detail } = JSON.parse(text) as { message?: unknown; detail?: unknown };
    return [message, detail].find((said): said is string => typeof said === "string");
  } catch {
    return undefined;
  }
}

/** A failed call's message: one short line, without the file names and paths in it. It ends up in logs. */
export async function errorMessage(response: Response): Promise<string> {
  const said = (saidIn(await startOf(response, MAX_ERROR_BYTES)) ?? "")
    .trim()
    .slice(0, 5 * MAX_ERROR_CHARS)
    .split(/[\r\n]/, 1)[0]!
    .replace(/(^|[\s(])(['"`]).*?\2(?=$|[\s,.;:)])/g, "$1…")
    .replace(/\S*\/\S*/g, "…")
    .replace(/\p{Cc}/gu, "")
    .slice(0, MAX_ERROR_CHARS)
    .trim();
  return said || `Sandbox router request failed with status ${response.status}.`;
}
