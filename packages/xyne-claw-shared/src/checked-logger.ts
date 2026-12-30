import { types } from "node:util";
import { errorForLog } from "./log-fields.js";
import { createLogger, type Logger } from "./logger.js";

/**
 * A logger that gets each value of a line by itself and decides how to print it:
 *
 *   log.info`uploaded ${fileName} for ${id(userId)}`      →  uploaded 14 chars for cmb2x…
 *   log.warn("upload failed", { error, runId, tool: id(tool) })
 *
 * Numbers, booleans and null are printed as they are, an error through errorForLog, a uuid or cuid as
 * it stands, a text in `id(...)` if it has the shape of an id, and any other text as its length. Of an
 * object nothing is printed, of an array its length. A plain call takes only a text without values.
 */

/** Ids, slugs, codes and keys made of them: no spaces, no "@", at most 128 characters. */
const ID_SHAPE = /^[\w.:/+#~-]{1,128}$/;
const RANDOM_ID = /^(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|c(?=[a-z]*\d)[a-z\d]{24})$/i;
/** Of a list in `id(...)`, how many entries are printed. */
const MAX_LISTED = 20;

const lengthOf = (text: string): string => `${text.length} chars`;

function forLog(value: unknown): string | number | boolean | null {
  try {
    if (value === null || typeof value === "number" || typeof value === "boolean") return value;
    if (value === undefined || typeof value === "bigint") return String(value);
    if (typeof value === "string") return RANDOM_ID.test(value) ? value : lengthOf(value);
    if (value instanceof LogId) return value.toString();
    if (value instanceof Error || types.isNativeError(value)) return errorForLog(value);
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? "invalid date" : value.toISOString();
    return Array.isArray(value) ? `${value.length} items` : typeof value;
  } catch {
    return "unreadable value";
  }
}

/** What `id(...)` makes. Its text is checked wherever it is printed, also in a template string or as JSON. */
class LogId {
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
  toJSON(): string {
    return this.toString();
  }
}
export type { LogId };

const idText = (value: unknown): string => (typeof value === "string" && ID_SHAPE.test(value) ? value : String(forLog(value)));

type IdValue = string | number | null | undefined;

/** Marks a value, or a list of them, as an id, slug, status or other code, to be printed as it is. Not for what a person, a model or a provider wrote. */
export function id(value: IdValue | readonly IdValue[]): LogId {
  return new LogId(value);
}

type IsAny<T> = 0 extends 1 & T ? true : false;

/** `T` if it is a text known when the code is compiled; a string, or a template string with a value in it, is refused. */
type FixedText<T> = IsAny<T> extends true ? never : T extends string ? ({} extends Record<T, 1> ? "Text with values: write log.info`...${value}`, without parentheses" : T) : never;
/** The values after the text of a tagged template; a call with anything else doesn't fit. */
type ValuesOf<T> = IsAny<T> extends true ? [never] : T extends TemplateStringsArray ? unknown[] : [never];

/** Fields of a line. Each value is printed as in a template. */
export type LogFields = Readonly<Record<string, unknown>>;

interface CheckedLog {
  <T>(text: T, ...values: ValuesOf<T>): void;
  <const T>(text: FixedText<T> & T, fields?: LogFields): void;
}

type Level = "error" | "warn" | "info" | "debug";

export interface CheckedLogger extends Readonly<Record<Level, CheckedLog>> {
  isLevelEnabled(level: Level): boolean;
  /** A logger that adds `fields` to each of its lines: log.child({ runId }).warn`stopped after ${ms} ms`. */
  child(fields: LogFields): CheckedLogger;
}

const fieldsForLog = (fields: LogFields): Record<string, unknown> => Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, forLog(value)]));

function checked(target: Logger): CheckedLogger {
  const at = (level: Level): CheckedLog => (text: unknown, ...values: unknown[]): void => {
    try {
      if (!target.isLevelEnabled(level)) return;
      if (typeof text !== "string") {
        target[level]((text as TemplateStringsArray).reduce((line, part, i) => `${line}${forLog(values[i - 1])}${part}`));
        return;
      }
      const fields = values[0] as LogFields | undefined;
      if (fields === undefined) target[level](text);
      else target[level](text, fieldsForLog(fields));
    } catch {
      // A line that can't be written doesn't stop the code that logs it.
    }
  };
  return {
    error: at("error"),
    warn: at("warn"),
    info: at("info"),
    debug: at("debug"),
    isLevelEnabled: (level) => target.isLevelEnabled(level),
    child: (fields) => checked(target.child(fieldsForLog(fields))),
  };
}

/** Like createLogger, for lines whose values are checked. */
export function createCheckedLogger(component: string, traceId?: string): CheckedLogger {
  return checked(createLogger(component, traceId));
}
