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

/** A letter or emoji with the emoji style or joiner that belongs to it, or (captured) a character that doesn't show. */
const HIDDEN = /(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{M}\p{Emoji}]\ufe0f?\u200d?|([^\P{C}\n\t]|[\p{Default_Ignorable_Code_Point}\u2800])/gu;

/** `text` with characters that don't show (control, format, tag characters, fillers) written out as `\u{...}`, so nothing in it is invisible. */
export function visibleText(text: string): string {
  return text.replace(HIDDEN, (match, hidden?: string) => (hidden ? `\\u{${hidden.codePointAt(0)!.toString(16)}}` : match));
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
