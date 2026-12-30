import { errorForLog } from "./log-fields.js";

/** How the checked logger (checked-logger.ts) prints a value, and the marks for texts it prints as they are. */

/** Ids, slugs, codes and keys made of them: no spaces, no "@", at most 128 characters. */
const ID_SHAPE = /^[\w.:/+#~-]{1,128}$/;
/** A uuid or a cuid; the latter has a digit, which a long word hasn't. */
const RANDOM_ID = /^(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|c(?=[a-z]*\d)[a-z\d]{24})$/i;
/** Of a marked list, how many entries are printed. */
const MAX_LISTED = 20;

/** A number, a boolean, null, a uuid, a cuid, a date and a marked text as they are; an error through errorForLog; another text as its length; of an object nothing. Never throws. */
export function forLog(value: unknown): string | number | boolean | null {
  try {
    if (value === null || typeof value === "number" || typeof value === "boolean") return value;
    if (value === undefined || typeof value === "bigint") return String(value);
    if (typeof value === "string") return RANDOM_ID.test(value) ? value : `${value.length} chars`;
    if (value instanceof LogId) return value.toString();
    if (value instanceof Error) return errorForLog(value);
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? "invalid date" : value.toISOString();
    return Array.isArray(value) ? `${value.length} items` : typeof value;
  } catch {
    return "unreadable value";
  }
}

/** A marked text as it is if it has the shape of an id, else as any other value. */
export const idText = (value: unknown): string => (typeof value === "string" && ID_SHAPE.test(value) ? value : String(forLog(value)));

/** What logId makes; checked in a template string too. */
export class LogId {
  readonly #value: unknown;
  constructor(value: unknown) {
    this.#value = value;
  }
  toString(): string {
    const value = this.#value;
    if (!Array.isArray(value)) return idText(value);
    const more = value.length - MAX_LISTED;
    return `${value.slice(0, MAX_LISTED).map(idText).join(", ") || "none"}${more > 0 ? ` and ${more} more` : ""}`;
  }
}

type IdValue = string | number | null | undefined;

/**
 * Marks an id, a slug, a status or another code of ours, or a list of them, to be printed as it is. Not
 * for what a person, a model or a provider wrote: its single words have the shape of an id too.
 */
export function logId(value: IdValue | readonly IdValue[]): LogId {
  return new LogId(value);
}

/** Of a text that isn't ours, the first of the `known` words in it, to be printed as they are; with none, the text, so its length. */
export function logMatch(text: string, known: RegExp): LogId | string {
  const found = known.exec(text)?.[0];
  return found ? new LogId(found.replace(/\s+/g, "-")) : text;
}
