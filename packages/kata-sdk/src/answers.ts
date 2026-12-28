/** The largest file read whole: as much as a sandbox delivers as a stream (agent-workspace's MAX_STREAMED_BYTES). */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
/** For an answer that says little: a job's id, a file that was written. */
export const SMALL_ANSWER_BYTES = 1024 * 1024;
/** Of an error's body: the message is at the start. */
const MAX_ERROR_BYTES = 64 * 1024;
const MAX_ERROR_CHARS = 200;

/** The size of the JSON answer that holds a file of `bytes` as base64. */
export const fileAnswerBytes = (bytes: number): number => Math.ceil(bytes / 3) * 4 + 64 * 1024;
/** The most read of one answer, unless a call says otherwise: a file of MAX_FILE_BYTES. */
export const MAX_ANSWER_BYTES = fileAnswerBytes(MAX_FILE_BYTES);

/**
 * What a command or a job printed. The workspace server gives up to 100 MiB of each of stdout and
 * stderr, and JSON makes that longer. Reading it takes several times its size in memory.
 */
export const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
/** The entries of a folder. */
export const MAX_LIST_BYTES = 8 * 1024 * 1024;

export class AnswerTooLargeError extends Error {
  constructor(what: string, maxBytes: number, instead: string) {
    const size = maxBytes > 0 && maxBytes % (1024 * 1024) === 0 ? `${maxBytes / (1024 * 1024)} MiB` : `${maxBytes} bytes`;
    super(`${what} is over ${size}. ${instead}`);
    this.name = "AnswerTooLargeError";
  }
}

const answerTooLarge = (maxBytes: number) =>
  new AnswerTooLargeError("The sandbox's answer", maxBytes, "Write the output to a file and read a part of it.");

/** An answer's JSON object or array. Its fields may be anything: check each before it is used. */
export async function jsonOf(response: Response): Promise<object> {
  const answer: unknown = await response.json().catch((err: unknown) => {
    // the parser's own message quotes the answer
    if (err instanceof SyntaxError) return undefined;
    throw err;
  });
  if (typeof answer !== "object" || answer === null) throw new Error("The sandbox's answer isn't the JSON it should be.");
  return answer;
}

/**
 * `response` with a body that fails once more than `maxBytes` of it came, whoever reads it.
 * `ended` is called when it was read to its end, failed or was cancelled.
 */
export function limited(response: Response, maxBytes: number, ended: () => void = () => undefined): Response {
  if (!response.body) {
    ended();
    return response;
  }
  if (Number(response.headers.get("content-length")) > maxBytes) {
    void response.body.cancel().catch(() => undefined);
    throw answerTooLarge(maxBytes);
  }
  let total = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, to) {
      total += chunk.byteLength;
      if (total > maxBytes) throw answerTooLarge(maxBytes);
      to.enqueue(chunk);
    },
  });
  void response.body.pipeTo(counter.writable).then(ended, ended);
  return new Response(counter.readable, { status: response.status, statusText: response.statusText, headers: response.headers });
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
export function saidIn(text: string): string | undefined {
  if (!/^\s*[{["<]/.test(text)) return text;
  try {
    const { message, detail } = JSON.parse(text) as { message?: unknown; detail?: unknown };
    return [message, detail].find((said): said is string => typeof said === "string");
  } catch {
    return undefined;
  }
}

/** Where a file name or an address begins in `text`: at a quote or a word with a slash. */
function nameStart(text: string): number {
  const quote = text.search(/(?<![^\s(])['"`]/);
  const slash = text.indexOf("/");
  if (slash < 0 || (quote >= 0 && quote < slash)) return quote;
  let start = text.slice(0, slash).search(/\S*$/);
  // a relative path: the words before it may be part of it
  if (start < slash && text[slash + 1] !== "/") start = text.slice(0, slash).search(/[^:,]*$/);
  return start;
}

/** What `text` says in one short line, up to the first file name or address in it; "" when that is nothing. */
export function shortened(text: string): string {
  const said = text.trim().slice(0, 5 * MAX_ERROR_CHARS);
  // cut first: a file name may have a line break in it
  const name = nameStart(said);
  const line = (name < 0 ? said : `${said.slice(0, name).trimEnd()} …`)
    .split(/[\r\n]/, 1)[0]!
    .replace(/\p{Cc}/gu, "")
    .slice(0, MAX_ERROR_CHARS)
    .trim();
  return /[^\s…]/.test(line) ? line : "";
}

/** A failed call's message. */
export async function errorMessage(response: Response): Promise<string> {
  const said = saidIn(await startOf(response, MAX_ERROR_BYTES)) ?? "";
  return shortened(said) || `Sandbox router request failed with status ${response.status}.`;
}
