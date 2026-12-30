/**
 * What a log line says of an error, a service's reply or a file, without their text: a message can
 * quote the request it answers.
 */

const CODE = /^[\w.-]{1,64}$/;
/** Values of a code or type field that say nothing. */
const EMPTY_CODE = /^(?:error|none|null|true|false)$/i;
const DIGITS = /^\d+$/;

/** The first of `values` that is a code; a number only when there is no other. */
function firstCode(...values: unknown[]): string | undefined {
  const codes = values.filter((v) => typeof v === "string" || typeof v === "number").map(String).filter((v) => CODE.test(v) && !EMPTY_CODE.test(v));
  return codes.find((c) => !DIGITS.test(c)) ?? codes[0];
}

/** LiteLLM names the class of the provider's error only in its message. */
const LITELLM_CLASS = /\blitellm\.(\w*(?:Error|Timeout))\b/;

/** The code or type in a JSON error body. */
function bodyCode(body: string): string | undefined {
  try {
    const { error } = JSON.parse(body) as { error?: { code?: unknown; type?: unknown; status?: unknown; message?: unknown } };
    return firstCode(error, error?.code, error?.type, error?.status, LITELLM_CLASS.exec(String(error?.message))?.[1]);
  } catch {
    return undefined;
  }
}

/** A service's error reply: its error code or type, else its length. */
export function replyForLog(body: string): string {
  return bodyCode(body) ?? `${body.length} chars`;
}

/** An HTTP status in a message: first, or after a word that announces one, and not a number of the units listed. */
const STATUS =
  /(?:^|\b(?:HTTP|status|status code|error|returned|API|Spaces|upload|Hindsight \w+|data plane[^:]{0,200}|failed|auto-retries)[:=]?\s{0,8}\(?)([45]\d\d)\b(?![.,]?\d|\s*(?:m?s|seconds|bytes|chars|tokens|records|rows|items|files|results|times)\b)/i;

/** Wording of the model clients, the network and our own services that names a cause; printed as it stands in the message. */
const KNOWN =
  /\b(?:E(?:CONNRESET|CONNREFUSED|TIMEDOUT|AI_AGAIN|NOTFOUND|PIPE)|insufficient_quota|quota[_ -]exceeded|exceeded your current quota|usage limit|out of credits|rate[_ ]limit(?:ed|_exceeded|_error)?|overloaded|(?:authentication|permission)_error|invalid[_ ]api[_ ]key|no api key for provider|token (?:is |has )?expired|unauthorized|prompt is too long|maximum context length|exceeds the context window|stream ended (?:without finish_reason|before message_stop)|websocket (?:stream )?closed(?: \d{4})?|websocket error|no stream activity|slot busy|empty completion|fetch failed|socket hang up|connection error|network error|(?:request )?timed out|(?:gateway )?timeout|bad gateway|service unavailable|internal server error|bad request body|terminated|aborted|cancelled by user)\b|^[A-Z][A-Z0-9_]+ not configured$/i;

/** The code a message names: in its JSON part, as the last word of a service's refusal, or as a known cause. */
function messageCode(message: string): string | undefined {
  const at = message.indexOf("{");
  return (
    firstCode(
      at < 0 ? undefined : bodyCode(message.slice(at)),
      /\bdata plane[^:]{0,200}: (?:\d{3} )?([a-z][\w-]*)$/i.exec(message)?.[1],
      /^(?:Provider finish_reason|incomplete): ([\w.-]+)$/.exec(message)?.[1],
      /: ([a-z]+(?:_[a-z]+)+)$/.exec(message)?.[1],
      LITELLM_CLASS.exec(message)?.[1],
    ) ?? KNOWN.exec(message)?.[0]
  );
}

/** `at <file>:<line>` of the first frame in a file, read after the message, which can have several lines. */
function thrownAt({ stack, message }: Error): string | undefined {
  if (!stack?.includes(message)) return undefined;
  for (const line of stack.slice(stack.indexOf(message) + message.length).split("\n", 20)) {
    const place = line.length < 500 && /^ +at /.test(line) ? /([^/\\()\s]+:\d+):\d+\)?$/.exec(line) : null;
    if (place) return `at ${place[1]}`;
  }
  return undefined;
}

type ErrorFields = { message?: unknown; code?: unknown; reason?: unknown; type?: unknown; status?: unknown; statusCode?: unknown; cause?: unknown; $metadata?: { httpStatusCode?: unknown } };

const fieldsOf = (err: unknown): ErrorFields => (typeof err === "object" && err !== null ? err : {});

/**
 * An error, or an error's message: its name, HTTP status and code, without its text. With neither
 * status nor code, the message's length and where the error was thrown. Never throws.
 */
export function errorForLog(err: unknown): string {
  try {
    if (typeof err === "string" && CODE.test(err)) return err;
    const fields = fieldsOf(err);
    const message = String(fields.message ?? err);
    const status =
      [fields.status, fields.statusCode, fields.$metadata?.httpStatusCode, fields.code].map(String).find((s) => /^[1-5]\d\d$/.test(s)) ?? STATUS.exec(message)?.[1];
    const own = firstCode(fields.code, fields.reason, fieldsOf(fields.cause).code, fields.type);
    const code = own && !DIGITS.test(own) ? own : messageCode(message);
    const name = err instanceof Error ? firstCode(err.name) ?? "Error" : undefined;
    const unknown = status || code ? [] : [`${message.length} chars`, err instanceof Error ? thrownAt(err) : undefined];
    return [name, status, code === status ? undefined : code, ...unknown].filter(Boolean).join(" ");
  } catch {
    return "unreadable error";
  }
}

/** A content type without its parameters, which can hold a file's name. */
export function mimeForLog(type: unknown): string {
  return (typeof type === "string" && /^[\w.+-]+\/[\w.+-]+(?=\s*(?:;|$))/.exec(type)?.[0]) || "unknown type";
}
