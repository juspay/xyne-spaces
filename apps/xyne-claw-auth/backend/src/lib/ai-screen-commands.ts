import { parseSlashCommand } from "./parseSlashCommand.js";
import type { TaskHint } from "./transit.js";

export interface AiScreenCommandResult {
  task: string;
  /** /compact: claw compacts the session before this run, as on the webhook. */
  compactBeforeRun?: true;
}

/**
 * A chat turn's task: the user's message as they wrote it (trimmed for claw-auth's own records;
 * the run starts with the exact text the browser signed). `/compact` stays as typed: the runtime
 * expands it into the summary prompt (xyne-claw task-commands.ts), and claw compacts first.
 */
export function applyAiScreenCommand(message: string): AiScreenCommandResult {
  const task = message.trim();
  return parseSlashCommand(message)?.kind === "compact" ? { task, compactBeforeRun: true } : { task };
}

/**
 * The same for a turn whose task the browser sealed (lib/transit.ts): there is no text here, so
 * the task is empty and `/compact` is read from the hint the browser sent beside the box.
 */
export function applyAiScreenHint(hint: TaskHint): AiScreenCommandResult {
  return hint.compact === true ? { task: "", compactBeforeRun: true } : { task: "" };
}
