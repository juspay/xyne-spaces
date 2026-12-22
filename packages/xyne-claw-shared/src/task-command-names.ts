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

const TURN_CONTROL_COMMAND_RE = /(?:^|\s)\/(?:stop|cancel|clear)\s*$/i;

/** A message that stops, cancels or clears the turn in progress: `/stop`, `/cancel`, `/clear` at its start or end. */
export function isTurnControlCommand(task: string): boolean {
  const trimmed = task.trim();
  return TURN_CONTROL_COMMAND_RE.test(trimmed) || /^\/(?:stop|cancel|clear)\b/i.test(trimmed);
}

/** Text a browser sends as typed, never sealed: blank, a slash command, or a turn-control message. */
export function isPlainTurnText(text: string): boolean {
  return text.trim() === "" || text.trimStart().startsWith("/") || isTurnControlCommand(text);
}
