/**
 * A scheduled job's approval card (builder.ts buildScheduledJobApprovalFlow). Approve is signed by
 * the clicking browser (browser/device.ts jobSignature), for the task and context the card shows:
 * they are read from its text, not from its data. Browser-safe: no imports.
 */

/** The card's text components that hold the job's exact task and context. */
export const JOB_TASK_ID = "job-task";
export const JOB_CONTEXT_ID = "job-context";
/** The card's part that holds both. The dashboard draws the job it signs itself, in place of this. */
export const JOB_CARD_ID = "job";

const EMOJI = "\\p{Extended_Pictographic}(?:\\ufe0f|[\\u{1f3fb}-\\u{1f3ff}])?";
/** Joiners where writing uses them (inside an emoji, a keycap, Indic text), or else a character that doesn't show. */
const UNSEEN = new RegExp(
  `(${EMOJI}(?:\\u200d${EMOJI})*|[#*0-9]\\ufe0f\\u20e3|[\\u094d\\u09cd\\u0a4d\\u0acd\\u0b4d\\u0bcd\\u0c4d\\u0ccd\\u0d4d\\u0dca]\\u200d)|[^\\P{C}\\n\\t]|[\\u034f\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180f\\u2800\\u3164\\ufe00-\\ufe0f\\uffa0\\u{e0100}-\\u{e01ef}]`,
  "gu",
);

/** `text` with characters that don't show (control, format, blank letters, tag characters) written out as `\u{...}`, so nothing in it is invisible. */
export function visibleText(text: string): string {
  return text.replace(UNSEEN, (c, kept?: string) => kept ?? `\\u{${c.codePointAt(0)!.toString(16)}}`);
}

export interface JobOnCard {
  agentId: string;
  jobId: string;
  task: string;
  context?: string;
  label?: string;
}

interface Component {
  id?: unknown;
  props?: unknown;
  children?: unknown;
}

/** The text of every component with this id, at any depth. */
function textsOf(components: unknown, id: string): string[] {
  if (!Array.isArray(components)) return [];
  return (components as Component[]).flatMap((c) => {
    const content = c.id === id ? (c.props as { content?: unknown } | undefined)?.content : undefined;
    return [...(typeof content === "string" ? [content] : []), ...textsOf(c.children, id)];
  });
}

/** The job a click on `actionId` approves, as its card shows it; null for any other click or a card without one. */
export function scheduledJobOnCard(flow: { components?: unknown; data?: Record<string, unknown> | undefined }, actionId: string): JobOnCard | null {
  const data = flow.data ?? {};
  if (data["actionType"] !== "schedule-approval" || actionId !== "schedule-approve") return null;
  const agentId = data["agentId"];
  const jobId = data["scheduledJobId"];
  const tasks = textsOf(flow.components, JOB_TASK_ID);
  const contexts = textsOf(flow.components, JOB_CONTEXT_ID);
  if (typeof agentId !== "string" || typeof jobId !== "string" || tasks.length !== 1 || contexts.length > 1) return null;
  const label = data["label"];
  return {
    agentId,
    jobId,
    task: tasks[0]!,
    ...(contexts.length ? { context: contexts[0]! } : {}),
    ...(typeof label === "string" && label ? { label } : {}),
  };
}
