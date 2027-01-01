import type { LogText } from "./checked-logger.js";
import { errorForLog, replyForLog } from "./log-fields.js";

const ID_SHAPE = /^[\w.:/+#~-]{1,128}$/;
/** A uuid, or a cuid: that has a digit, which a long word hasn't. */
const RANDOM_ID = /^(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|c(?=[a-z]*\d)[a-z\d]{24})$/i;
const MAX_LISTED = 20;

/** A text that one of the marks below has checked. */
class Marked {
  readonly #text: string;
  constructor(text: string) {
    this.#text = text;
  }
  toString(): string {
    return this.#text;
  }
}

/**
 * How the logger (checked-logger.ts) prints a value:
 * - a number, a boolean, null, a uuid, a cuid, a date: as it is
 * - a text marked with logId, logFixed, logMatch, logReply or logError: as the mark says
 * - an error: through errorForLog
 * - another text: its length
 * - an object: its type; an array: its length
 * Never throws.
 */
export function forLog(value: unknown): string | number | boolean | null {
  try {
    if (value === null || typeof value === "number" || typeof value === "boolean") return value;
    if (value === undefined || typeof value === "bigint") return String(value);
    if (typeof value === "string") return RANDOM_ID.test(value) ? value : `${value.length} chars`;
    if (value instanceof Marked) return value.toString();
    if (value instanceof Error) return errorForLog(value);
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? "invalid date" : value.toISOString();
    return Array.isArray(value) ? `${value.length} items` : typeof value;
  } catch {
    return "unreadable value";
  }
}

const idText = (value: unknown): string => (typeof value === "string" && ID_SHAPE.test(value) ? value : String(forLog(value)));

type IdValue = string | number | null | undefined;

/**
 * An id, a slug, a status or another code of ours, or a list of them: printed as it is if it has the
 * shape of an id, else as its length. Not for what a person, a model or a provider wrote: its single
 * words have that shape too.
 */
export function logId(value: IdValue | readonly IdValue[]): Marked {
  if (!Array.isArray(value)) return new Marked(idText(value));
  const more = value.length - MAX_LISTED;
  return new Marked(`${value.slice(0, MAX_LISTED).map(idText).join(", ") || "none"}${more > 0 ? ` and ${more} more` : ""}`);
}

/** Words of our own, known when the code is compiled: `${logFixed(found ? "yes" : "no")}`. */
export function logFixed<const T>(text: LogText<T> & string): Marked {
  return new Marked(text);
}

/** Of a text that isn't ours, the first of the `known` words in it; with none, the text's length. */
export function logMatch(text: string, known: RegExp): Marked | string {
  const found = known.exec(text)?.[0];
  return found ? logId(found.replace(/\s+/g, "-")) : text;
}

/** A service's error reply: its code or type, else its length. */
export function logReply(body: string): Marked {
  return new Marked(replyForLog(body));
}

/** An error of which only the text is there. An error itself needs no mark. */
export function logError(text: string): Marked {
  return new Marked(errorForLog(text));
}
