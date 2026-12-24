/**
 * What a run handed over to another pod (or started again after its pod was lost) tells the agent
 * there: that it was interrupted, and which background tasks went with the old pod.
 */
import { cancelChildTask, type ChildTaskRegistry } from "./child-tasks.js";

/** Stop the background tasks whose result the agent hasn't received. Returns their names. */
export function stopChildTasks(registry: ChildTaskRegistry | undefined): string[] {
  const open = [...(registry?.values() ?? [])].filter((t) => !t.delivered);
  for (const t of open) {
    cancelChildTask(registry!, t.taskId);
    t.delivered = true;
  }
  return open.map((t) => t.name);
}

/** The note a session gets when a run's task was sent to it. `run` is the same for every start of that run, `start` is this one's. */
export interface RunMark {
  run: string;
  start: string;
}
const RUN_MARK_TYPE = "xyne.run";

interface Entry {
  type: string;
  customType?: string;
  data?: unknown;
  message?: { role?: string };
}

export function markRunBegun(session: { appendCustomEntry(type: string, data: unknown): unknown }, mark: RunMark): void {
  session.appendCustomEntry(RUN_MARK_TYPE, mark);
}

/** Whether an earlier start of the run sent the session its task: this start continues it. */
export function begunBefore(entries: readonly unknown[], mark: RunMark | undefined): boolean {
  if (!mark) return false;
  return (entries as Entry[]).some((e) => {
    if (e.type !== "custom" || e.customType !== RUN_MARK_TYPE) return false;
    const data = e.data as Partial<RunMark> | undefined;
    return data?.run === mark.run && data.start !== mark.start;
  });
}

/** A number no model call of the session's earlier starts had: their streamed parts are named by it. */
export function lastLlmCall(entries: readonly unknown[]): number {
  return (entries as Entry[]).filter((e) => e.type === "message" && e.message?.role === "assistant").length + 1;
}

export function resumeNote(task: string, stoppedTasks: readonly string[] = []): string {
  return [
    "This run was interrupted and resumed on a new instance.",
    "Continue from where the transcript leaves off; do not restart the task.",
    "Re-verify the effect of your last tool call before repeating it.",
    "Approval cards, questions and files from before the interruption that the user hasn't received are gone: make them again if they are still needed.",
    stoppedTasks.length > 0
      ? `These background tasks were stopped and their results will not be delivered: ${stoppedTasks.join(", ")}. Part of their work may already have been done: check before starting any of them again.`
      : "The result of a background task that hasn't been delivered yet will not come: part of its work may already have been done, so check before starting it again.",
    "",
    `Original task: ${task}`,
  ].join("\n");
}
