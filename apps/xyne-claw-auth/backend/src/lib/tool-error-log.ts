import { classifyToolError, extractErrorStatus } from "./flow-action-error.js";

/** The data plane's reasons and Node's error codes: one word, never a sentence. */
const word = (v: unknown): string | undefined => (typeof v === "string" && /^[\w-]{1,64}$/.test(v) ? v : undefined);

/**
 * A failed tool call for the log: the error's kind, our code for it, the HTTP status, the data
 * plane's reason and the network code. The message stays out: it is the server's own reply.
 */
export function toolErrorForLog(err: unknown): string {
  const { name, reason, code, cause } = (err ?? {}) as { name?: unknown; reason?: unknown; code?: unknown; cause?: { code?: unknown } | null };
  const status = extractErrorStatus(err);
  const network = word(code) ?? word(cause?.code);
  return [
    word(name) ?? typeof err,
    `code=${classifyToolError(err, { tool: "" }).code}`,
    ...(status !== undefined ? [`status=${status}`] : []),
    ...(word(reason) ? [`reason=${word(reason)}`] : []),
    ...(network ? [`network=${network}`] : []),
  ].join(" ");
}
