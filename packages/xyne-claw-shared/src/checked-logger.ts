import { forLog, idText } from "./log-values.js";
import { createLogger, type Logger } from "./logger.js";

/**
 * A logger that gets each value of a line by itself and prints it through forLog (log-values.ts):
 *
 *   log.info`uploaded ${fileName} for ${logId(slug)}`                    →  uploaded 14 chars for my-agent
 *   log.warn("upload failed", { error, runId, tool: logId(tool) })
 *   log.child({ runId, error }).warn`upload failed after ${ms} ms`
 *
 * A plain call takes only a text without values. The types can't tell an outside value that was cast to
 * a few fixed words from such a text, nor refuse this logger where an interface has `info(text: string)`
 * as a method. A field of the log context (withLogContext) goes before a line's field of the same name.
 */

type IsAny<T> = 0 extends 1 & T ? true : false;
type Hint = "Text with values: write log.info`...${value}`, without parentheses";

/** The strings of a tagged template, or a text known when the code is compiled. */
type LogText<T> = IsAny<T> extends true ? never : T extends TemplateStringsArray ? T : T extends string ? ({} extends Record<T, 1> ? Hint : T) : Hint;

/** Fields of a line, each printed as a value in a template. */
export type LogFields = Readonly<Record<string, unknown>>;

export type CheckedLog = <const T>(text: LogText<T>, ...values: T extends TemplateStringsArray ? unknown[] : [fields?: LogFields]) => void;

type Level = "error" | "warn" | "info" | "debug";

export interface CheckedLogger extends Readonly<Record<Level, CheckedLog>> {
  /** Keeps a logger of createLogger from being taken for one of these. */
  readonly checked: true;
  isLevelEnabled(level: Level): boolean;
  /** A logger that adds `fields` to each of its lines. */
  child(fields: LogFields): CheckedLogger;
}

/** Names winston or logger.ts give a line's own fields. */
const OWN_FIELD = /^(?:message|level|timestamp|service|version|component|details)$/;
const FIELD_NAME = /^[A-Za-z_][\w.-]{0,40}$/;

/** The fields as they are printed. Never throws, whatever a cast let through. */
function fieldsForLog(fields: unknown): Record<string, unknown> {
  if (fields === undefined || fields === null) return {};
  const out: Record<string, unknown> = {};
  try {
    if (typeof fields !== "object" || fields instanceof Error) return { error: forLog(fields) };
    for (const [i, name] of Object.keys(fields).entries()) {
      const printed = !FIELD_NAME.test(name) ? `field${i + 1}` : OWN_FIELD.test(name) ? `${name}_` : name;
      try {
        out[printed] = forLog((fields as LogFields)[name]);
      } catch {
        out[printed] = "unreadable value";
      }
    }
  } catch {
    // Its names can't be read.
  }
  return out;
}

function lineOf(parts: TemplateStringsArray, values: readonly unknown[]): string {
  return parts.raw.map((raw, i) => `${i > 0 ? String(forLog(values[i - 1])) : ""}${parts[i] ?? raw}`).join("");
}

function checked(target: Logger): CheckedLogger {
  const at =
    (level: Level): CheckedLog =>
    (text: unknown, ...values: unknown[]): void => {
      try {
        if (!target.isLevelEnabled(level)) return;
        if (typeof text !== "string") target[level](lineOf(text as TemplateStringsArray, values));
        // In a child: winston leaves out the fields of a line whose text has a "%d" or the like.
        else (values[0] ? target.child(fieldsForLog(values[0])) : target)[level](text);
      } catch {
        // A line that can't be written doesn't stop the code that logs it.
      }
    };
  return {
    checked: true,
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
  return checked(createLogger(idText(component), traceId && idText(traceId)));
}
