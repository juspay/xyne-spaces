export const TASK_COMMAND_NAMES = ["explainer", "record-skill", "design", "dashboard", "spec", "review", "learn", "brand"] as const;

export type TaskCommandName = (typeof TASK_COMMAND_NAMES)[number];

export const IMMEDIATE_TASK_COMMAND_RE = new RegExp(`^\\/(?:${TASK_COMMAND_NAMES.join("|")})(?:\\s|$)`, "i");

export const RECORD_SKILL_COMMAND_RE = /^\/record-skill(?:\s|$)/i;

/** Commands that may run in a user's LOCAL sandbox. `/brand` is deliberately
 *  absent: extracting a brand needs the remote `browser` sandbox profile to
 *  open the site and read computed styles. */
export const LOCAL_SANDBOX_COMMANDS = ["design", "dashboard", "spec", "review", "learn"] as const;

export type LocalSandboxCommandName = (typeof LOCAL_SANDBOX_COMMANDS)[number];

export const LOCAL_SANDBOX_COMMAND_RE = new RegExp(`^\\/(?:${LOCAL_SANDBOX_COMMANDS.join("|")})(?:\\s|$)`, "i");

export function parseLocalSandboxCommand(task: string): LocalSandboxCommandName | null {
  const match = new RegExp(`^\\/(${LOCAL_SANDBOX_COMMANDS.join("|")})(?:\\s|$)`, "i").exec(task.trim());
  const name = match?.[1]?.toLowerCase();
  return (LOCAL_SANDBOX_COMMANDS as readonly string[]).includes(name ?? "") ? (name as LocalSandboxCommandName) : null;
}

/** `/stop`, `/cancel` or `/clear` as the last token of a message, or as the first. */
const TRAILING_TURN_CONTROL_RE = /(?:^|\s)\/(?:stop|cancel|clear)\s*$/i;
const LEADING_TURN_CONTROL_RE = /^\/(?:stop|cancel|clear)\b/i;

/** Whether `task` is a turn-control command: it acts on the running turn instead of starting one. */
export function isTurnControlCommand(task: string): boolean {
  const trimmed = task.trim();
  return TRAILING_TURN_CONTROL_RE.test(trimmed) || LEADING_TURN_CONTROL_RE.test(trimmed);
}

/** The longest command name `taskHint` names (the characters after the slash), as the data plane's task facts. */
export const MAX_TASK_COMMAND_NAME = 32;

const LEADING_TASK_COMMAND_RE = /^(\/[a-z0-9][a-z0-9_-]*)(?:\s|$)/;

/** The `/name` a task starts with (followed by whitespace or the end), lowercased; a name of any length. */
export function leadingTaskCommand(task: string): string | undefined {
  return LEADING_TASK_COMMAND_RE.exec(task.trimStart().toLowerCase())?.[1];
}

// The characters and leading `@mention`s claw-auth's parseSlashCommand sets aside before it reads
// a command (`@Agent /compact`, `@Xyne Doctor /compact`).
const ZERO_WIDTH_RE = /[​-‍⁠﻿]/g;
const LEADING_MENTIONS_RE = /^(?:@[\w.\-]+(?:\s+[\w.\-]+)*\s*)+/;

/** Whether claw-auth's parseSlashCommand reads `task` as `/compact` or `/compact <instructions>`. */
function isCompactCommand(task: string): boolean {
  const lower = task.replace(ZERO_WIDTH_RE, "").trim().replace(LEADING_MENTIONS_RE, "").toLowerCase();
  return lower === "/compact" || lower.startsWith("/compact ");
}

/**
 * What goes beside a task whose text the reader can't see, so the decisions made before a run
 * starts stay the same: its leading command's name and whether it is `/compact` or a turn-control
 * command. Nothing else of the text.
 *
 *   command   the leading `/name`, lowercased (`leadingTaskCommand`); none for a name longer than
 *             `MAX_TASK_COMMAND_NAME`
 *   compact   the task is `/compact`, after any leading `@mention`s
 *   control   the task is a turn-control command (`isTurnControlCommand`)
 */
export type TaskHint = { command?: string; compact?: true; control?: true };

export function taskHint(text: string): TaskHint {
  const command = leadingTaskCommand(text);
  return {
    ...(command && command.length <= MAX_TASK_COMMAND_NAME + 1 ? { command } : {}),
    ...(isCompactCommand(text) ? { compact: true as const } : {}),
    ...(isTurnControlCommand(text) ? { control: true as const } : {}),
  };
}
