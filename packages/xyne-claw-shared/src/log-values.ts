import { errorForLog } from "./log-fields.js";

/**
 * How a log line prints a value. The build puts these around the values of every log call
 * (scripts/log-values.mjs), so the calls themselves stay plain.
 *
 * Nothing (null, undefined, "") stays as it is, so that `a ?? b` and `a || b` still choose. None of
 * them throws, whatever the value is.
 */

const ID_SHAPE = /^[\w.:/@+#~-]{1,128}$/;
/** An address names a person. */
const ADDRESS = /@[\w-]+\.\w/;
/** A uuid, or a cuid: that has a digit, which a long word hasn't. */
const RANDOM_ID = /^(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|c(?=[a-z]*\d)[a-z\d]{24})$/i;
const FIELD_NAME = /^[A-Za-z_][\w.-]{0,40}$/;
/** Fields that hold an id, where only their names say so: `...ctx`. */
const ID_FIELD = /(?:^id|Ids?|[sS]lug)$/;
const MAX_LISTED = 20;

type Printed = string | number | boolean | null | undefined;

function safely(print: () => Printed): Printed {
  try {
    return print();
  } catch {
    return "unreadable value";
  }
}

/** Numbers, booleans, dates, uuids and cuids as they are, an error through errorForLog, another text or a list as its length. */
export function value(v: unknown): Printed {
  return safely(() => {
    if (v === null || v === undefined || v === "" || typeof v === "number" || typeof v === "boolean") return v;
    if (typeof v === "bigint") return String(v);
    if (typeof v === "string") return RANDOM_ID.test(v) ? v : `${v.length} chars`;
    if (v instanceof Error) return errorForLog(v);
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? "invalid date" : v.toISOString();
    return Array.isArray(v) ? `${v.length} items` : typeof v;
  });
}

const one = (v: unknown): Printed => (typeof v === "string" && ID_SHAPE.test(v) && !ADDRESS.test(v) ? v : value(v));

/** An id, a slug or a code of ours, or a list of them: as it is when it has the shape of one. */
export function id(v: unknown): Printed {
  return safely(() => {
    if (!Array.isArray(v)) return one(v);
    const more = v.length - MAX_LISTED;
    return `${v.slice(0, MAX_LISTED).map((x) => String(one(x))).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  });
}

/** A route's path, without what follows a "?". */
export const path = (v: unknown): Printed => (typeof v === "string" ? id(v.split("?", 1)[0]) : value(v));

/** An error, or an error's text: its name, status and code (errorForLog). */
export const error = (v: unknown): Printed => (v === null || v === undefined || v === "" ? v : errorForLog(v));

/** What a log call gets after its text: an error, or fields, each printed as a value or an id. */
export function arg(v: unknown): unknown {
  try {
    if (v === null || typeof v !== "object" || v instanceof Error || v instanceof Date || Array.isArray(v)) return value(v);
    return Object.fromEntries(Object.entries(v).map(([name, x], i) => [FIELD_NAME.test(name) ? name : `field${i + 1}`, (ID_FIELD.test(name) ? id : value)(x)]));
  } catch {
    return "unreadable value";
  }
}

/** Of a text that isn't ours, the first of the `known` words in it, else its length. */
export function matchForLog(text: string, known: RegExp): string {
  return known.exec(text)?.[0].replace(/\s+/g, "-") ?? `${text.length} chars`;
}
