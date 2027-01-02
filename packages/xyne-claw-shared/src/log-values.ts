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
const MAX_FIELDS = 50;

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
    if (ArrayBuffer.isView(v)) return `${v.byteLength} bytes`;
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

/** A route's path, without what follows a "?": of a part that isn't a plain word or an id, a file's name for one, the length. */
export const path = (v: unknown): Printed =>
  typeof v === "string" ? v.split("?", 1)[0]!.split("/", 20).map((part) => (/^[\w:~-]{0,64}$/.test(part) ? part : `(${part.length} chars)`)).join("/") : value(v);

/** An id that someone else gave, a model for one: as it is when it is a uuid or a cuid, else its length. */
export const randomIdForLog = (v: unknown): string => String(value(v));

/** A name that a model gave: as it is when it is one of `known`, else its length. */
export const knownForLog = (name: string, known: { has(name: string): boolean }): string => (known.has(name) ? name : `${name.length} chars`);

/** An error, or an error's text: its name, status and code (errorForLog). */
export const error = (v: unknown): Printed => (v === null || v === undefined || v === "" ? v : errorForLog(v));

/** What a log call gets after its text: an error, or fields, each printed as a value or an id. */
export function arg(v: unknown): unknown {
  try {
    if (v === null || typeof v !== "object" || v instanceof Error || v instanceof Date || Array.isArray(v) || ArrayBuffer.isView(v)) return value(v);
    const fields: Record<string, Printed> = {};
    let n = 0;
    for (const name in v) {
      if (!Object.hasOwn(v, name)) continue;
      if (++n > MAX_FIELDS) break;
      fields[FIELD_NAME.test(name) ? name : `field${n}`] = (ID_FIELD.test(name) ? id : value)((v as Record<string, unknown>)[name]);
    }
    return fields;
  } catch {
    return "unreadable value";
  }
}

/** Of a text that isn't ours, the first of the `known` words in it, else its length. */
export function matchForLog(text: string, known: RegExp): string {
  return known.exec(text)?.[0].replace(/\s+/g, "-") ?? `${text.length} chars`;
}
