/** What a stored trace keeps of a header or an event: ids, models, counts and times, and of an error its class. */
import { TOOL_ERROR_CLASSES, toolErrorClass } from "xyne-claw-shared";
import type { DebugEventV2 } from "./types.js";

/** Fields that hold what people wrote, or who they are. Their ids stay, so a trace can be found. */
const TEXTS = new Set(["task", "question", "context", "userName", "userEmail"]);
const ERRORS = new Set(["error", "errorMessage", "providerError", "lastRetryReason"]);

/** An error's class; a class stays as it is. */
const errorClass = (text: string): string => TOOL_ERROR_CLASSES.find((known) => known === text) ?? toolErrorClass(text);

function kept(key: string, value: unknown): unknown {
  if (ERRORS.has(key) && typeof value === "string") return errorClass(value);
  return key === "latency" && value && typeof value === "object" ? withoutTexts(value) : value;
}

/** `value` without its texts, and each error as its class. */
export function withoutTexts<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !TEXTS.has(key)).map(([key, v]) => [key, kept(key, v)]),
  ) as T;
}

export const storedEvent = (e: DebugEventV2): DebugEventV2 => (e.data ? { ...e, data: withoutTexts(e.data) } : e);
