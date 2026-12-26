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

/** The commands a chat turn can carry: the task commands, and the two the runtime expands itself (its expandedCommandTask). */
const CHAT_COMMANDS: ReadonlySet<string> = new Set([...TASK_COMMAND_NAMES, "compact", "goal"].map((name) => `/${name}`));

/**
 * The command in a chat message, as sent in the open beside its sealed text: the `/name` it
 * starts with, or a turn-control command at its start or end. Any other text has none, a path
 * (`/usr/bin`) or an unknown `/name` included.
 */
export function chatCommand(text: string): string | undefined {
  const trimmed = text.trim().toLowerCase();
  const leading = /^\/[a-z-]+(?=\s|$)/.exec(trimmed)?.[0];
  if (leading && CHAT_COMMANDS.has(leading)) return leading;
  return /^\/(?:stop|cancel|clear)(?=\s|$)/.exec(trimmed)?.[0] ?? /(?:^|\s)(\/(?:stop|cancel|clear))$/.exec(trimmed)?.[1];
}

/** What a control command in a Spaces message is signed as, by how it may be typed. */
const CONTROL_FORMS: Readonly<Record<string, string>> = {
  "/clear": "/clear",
  "/stop": "/stop",
  "/goal clear": "/stop",
  "/status": "/status",
  "/help": "/help",
  "/queue": "/queue",
  "/queue clear": "/queue clear",
  "/debug": "/debug",
  "/debug all": "/debug all",
  "/debug sessions": "/debug all",
  "/debug chain": "/debug chain",
  "/debug workflow": "/debug chain",
  "/fast": "/fast on",
  "/fast on": "/fast on",
  "/fast off": "/fast off",
};
/** Paused: answered with a notice, whatever follows them. The loops go by /experiment. */
const PAUSED_FORMS: Readonly<Record<string, string>> = {
  "/goal": "/goal",
  "/eval": "/eval",
  "/experiment": "/experiment",
  "/understanding": "/experiment",
  "/framework": "/experiment",
  "/security-scan": "/experiment",
  "/repo-history": "/experiment",
  "/ui-test": "/experiment",
};
const CONTROL_COMMANDS: ReadonlySet<string> = new Set([...Object.values(CONTROL_FORMS), ...Object.values(PAUSED_FORMS)]);
/** `/queue <message>`: its run waits behind the current one. */
export const QUEUE_MESSAGE_COMMAND = "/queue-add";

/** A command carried out without a run (the data plane's plane/commands.rs has the same list). */
export function isControlCommand(command: string): boolean {
  return CONTROL_COMMANDS.has(command);
}

/** A paused command (isControlCommand is true for it too). */
export function isPausedCommand(command: string): boolean {
  return Object.values(PAUSED_FORMS).includes(command);
}

/**
 * The command a Spaces message to an agent is, as the sender's browser signs it beside the message
 * (`text`: the message without its mentions). A control command is the whole message; a command
 * that starts a run leads it. Any other text is an ordinary message.
 */
export function messageCommand(text: string): string | undefined {
  const typed = text.replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const [name = ""] = typed.split(" ", 1);
  if (Object.hasOwn(CONTROL_FORMS, typed)) return CONTROL_FORMS[typed];
  if (Object.hasOwn(PAUSED_FORMS, name)) return PAUSED_FORMS[name];
  if (/^\/help \/?[a-z][\w-]*$/.test(typed)) return "/help";
  if (name === "/queue") return QUEUE_MESSAGE_COMMAND;
  return name === "/compact" || IMMEDIATE_TASK_COMMAND_RE.test(typed) ? name : undefined;
}
