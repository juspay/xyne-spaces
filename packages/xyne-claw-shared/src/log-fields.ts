/**
 * What a log line says of a text it doesn't print. A gateway's or provider's answer can quote the
 * request, so its log line carries the error's status and code, else how long the text is.
 */

const CODE = /^[\w.-]{1,64}$/;
/** Values of a code, type or status field that say nothing. */
const EMPTY_CODE = /^(?:error|none|null)$/i;
const DIGITS = /^\d+$/;

/** The first of `values` that is a code; a number only when there is no other. */
function firstCode(values: unknown[]): string | undefined {
  const codes = values.filter((v) => typeof v === "string" || typeof v === "number").map(String).filter((v) => CODE.test(v) && !EMPTY_CODE.test(v));
  return codes.find((c) => !DIGITS.test(c)) ?? codes[0];
}

/** LiteLLM names the class of the provider's error only in its message. */
const LITELLM_CLASS = /\blitellm\.(\w*(?:Error|Timeout))\b/;

/** What stands directly in the object that opens at `from`, without the objects and lists inside it. */
function ownFields(body: string, from: number): string {
  let depth = 0;
  let quoted = false;
  let own = "";
  for (let i = from; i < body.length; i++) {
    const c = body[i]!;
    const start = i;
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "{" || c === "[")) depth++;
    else if (!quoted && (c === "}" || c === "]") && --depth === 0) break;
    if (depth === 1) own += body.slice(start, i + 1);
  }
  return own;
}

/** The code or type in an error body, which may be cut short. */
function bodyCode(body: string): string | undefined {
  try {
    const { error } = JSON.parse(body) as { error?: { code?: unknown; type?: unknown; status?: unknown; message?: unknown; errors?: Array<{ reason?: unknown }> } };
    // Google's reason says more than its status.
    return firstCode([error?.code, error?.type, error?.errors?.[0]?.reason, error?.status, LITELLM_CLASS.exec(text(error?.message))?.[1]]);
  } catch {
    // Not whole JSON: a field of the error itself, in what is there of it, when only plain texts stand before the error.
    const at = /^\s*\{(?:\s*"\w+"\s*:\s*"[^"\\]*"\s*,)*\s*"error"\s*:\s*(?=\{)/.exec(body);
    const code = at ? firstCode([...ownFields(body, at[0].length).matchAll(/"(?:code|type|status)"\s*:\s*"([^"\\]*)"/g)].map((m) => m[1])) : undefined;
    return code && !DIGITS.test(code) ? code : undefined;
  }
}

/** A gateway's or provider's error body: its error code or type, else its length. */
export function gatewayErrorCode(body: string): string {
  return bodyCode(body) ?? `${body.length} chars`;
}

/** An HTTP status in a message: first, or after a word that announces one; not a number of the units listed. */
const STATUS =
  /(?:^|^data plane[^:]*: |\b(?:(?:HTTP|status|status code|error|returned|API|Drive upload|Hindsight \w+)[:=]?|failed:)\s*\(?)([45]\d\d)\b(?![.,]?\d|\s*(?:m?s|seconds|bytes|chars|tokens|records|rows|items|results|times)\b)/i;

/** The text ProviderTerminalError (agent.ts) puts before the provider's own message. */
const TERMINAL_PREFIX = /^Provider \S+ returned a terminal error after exhausting auto-retries: /;
/** What the agent library puts before it when a session's summary failed. */
const SUMMARY_PREFIX = /^(?:(?:Auto-compaction|Compaction|Context overflow recovery|Summarization|Turn prefix summarization) failed: )+/;

/** Wording that names a cause, printed as it is here: what agent.ts sorts provider errors by, and the fixed texts of the model client and our tools. */
const KNOWN = [
  "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND", "EPIPE",
  "insufficient_quota", "quota_exceeded", "quota exceeded", "quota exhausted", "exceeded your current quota", "exceeded your usage", "exceeded your", "usage limit", "quota-exceeded",
  "out of credits", "out_of_credit", "rate_limit_exceeded", "rate_limit_error", "rate limited",
  "authentication_error", "authentication failed", "invalid_api_key", "invalid api key", "permission_error", "token expired", "token has expired", "token is expired", "No API key for provider", "LITELLM_API_KEY not set", "unauthorized",
  "Stream ended without finish_reason", "stream ended before message_stop", "WebSocket stream closed", "WebSocket closed", "WebSocket error", "WebSocket idle timeout",
  "fetch failed", "socket hang up", "Connection error", "network error", "Request timed out", "timed out", "gateway timeout", "timeout",
  "An unknown error occurred", "Provider returned an error stop reason", "Codex response failed",
  "No image data returned", "neither b64_json nor url", "Empty LLM response", "LLM returned no slides",
  "slot busy", "no stream activity", "cancelled by user", "Context overflow recovery failed", "stopReason=error", "empty completion", "no error details in response",
  "Failed to extract accountId from token", "Could not load the default credentials", "bad request body",
  "bad gateway", "service unavailable", "internal server error", "server_error", "overloaded", "terminated", "aborted",
];

/** The code a message names: in its JSON part, in our data plane's wording (data-plane.ts), at its start, or as known wording. */
function messageCode(whole: string, status: string | undefined): string | undefined {
  // The model client can put its own words and the status before the text it was given.
  const message = whole.replace(/^OpenAI API error \(\d{3}\): /, "").replace(/^\d{3} /, "");
  // The data plane's text for a request over the model's limit, whose type can be any.
  if (/prompt is too long|maximum context length|exceeds the context window/i.test(message)) return "context_length_exceeded";
  const at = message.indexOf("{");
  const inBody = at < 0 ? undefined : bodyCode(message.slice(at));
  if (inBody && inBody !== status) return inBody;
  const lower = message.toLowerCase();
  return (
    firstCode([
      /provider error \d{3} \(([\w.-]+)\)/i.exec(message)?.[1],
      /^data plane[^:]*: (?:\d{3} )?([a-z][\w-]*)$/i.exec(message)?.[1],
      /^(?:Error Code )?([a-z\d]+(?:_[a-z\d]+)+):/i.exec(message)?.[1],
      /^(?:Provider finish_reason|incomplete): ([\w.-]+)$/.exec(message)?.[1],
      LITELLM_CLASS.exec(message)?.[1],
    ]) ??
    /\bWebSocket closed \d{4}\b/.exec(message)?.[0] ??
    KNOWN.find((k) => lower.includes(k.toLowerCase()))
  );
}

/** `at <function> <file>:<line>` of the first frame in a file, read after the message, which can have several lines. */
function firstFrame(stack: unknown, message: string): string | undefined {
  if (typeof stack !== "string" || !stack.includes(message)) return undefined;
  for (const line of stack.slice(stack.indexOf(message) + message.length).split("\n", 20)) {
    if (line.length > 500 || !/^ +at /.test(line)) continue;
    const frame = line.trim().slice("at ".length);
    const open = frame.indexOf(" (");
    const place = open < 0 ? frame : frame.slice(open + 2);
    const at = /^([^()]+):(\d+):\d+\)?$/.exec(place.slice(Math.max(place.lastIndexOf("/"), place.lastIndexOf("\\")) + 1));
    if (at) return `at ${open < 0 ? "" : `${frame.slice(0, open)} `}${at[1]}:${at[2]}`;
  }
  return undefined;
}

function text(value: unknown): string {
  try {
    return String(value);
  } catch {
    return ""; // an object that can't be a string
  }
}

/** For an error whose own fields throw when they are read. */
const UNREADABLE = "unreadable error";

type ErrorFields = { message?: unknown; code?: unknown; type?: unknown; status?: unknown; statusCode?: unknown; cause?: { code?: unknown }; $metadata?: { httpStatusCode?: unknown } };

/**
 * An error, or its message, that may quote such a body: its name, HTTP status and code, without its
 * text. With neither status nor code, the message's length and where it was thrown.
 */
export function errorCode(err: unknown): string {
  try {
    return describeError(err);
  } catch {
    return UNREADABLE;
  }
}

function describeError(err: unknown): string {
  const fields: ErrorFields = typeof err === "object" && err !== null ? err : {};
  const full = text(fields.message ?? err);
  const message = full.replace(TERMINAL_PREFIX, "").replace(SUMMARY_PREFIX, "");
  const status = [fields.status, fields.statusCode, fields.$metadata?.httpStatusCode, fields.code].map(text).find((s) => /^[1-5]\d\d$/.test(s)) ?? STATUS.exec(message)?.[1];
  const own = firstCode([fields.code, fields.cause?.code, fields.type]);
  const code = own && !DIGITS.test(own) ? own : messageCode(message, status);
  const name = err instanceof Error ? firstCode([err.name]) ?? "Error" : undefined;
  const unknown = status || code ? [] : [`${full.length} chars`, err instanceof Error ? firstFrame(err.stack, full) : undefined];
  return [name, status, code, ...unknown].filter(Boolean).join(" ");
}

/** An error's message, without the text a JSON parse error quotes, also inside another error's message. */
export function parseSafeMessage(err: unknown): string {
  try {
    if (err instanceof SyntaxError) return "SyntaxError";
    return text(err instanceof Error ? err.message : err).replace(/Unexpected token [\s\S]{0,500} is not valid JSON/, "SyntaxError");
  } catch {
    return UNREADABLE;
  }
}

/** A content type without its parameters, which can hold a file's name. */
export function mimeForLog(type: unknown): string {
  return /^[\w.+-]+\/[\w.+-]+(?=\s*(?:;|$))/.exec(text(type))?.[0] ?? "unknown type";
}
