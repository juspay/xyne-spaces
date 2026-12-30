import { SBX_GIT } from "xyne-claw-shared";

/** Whether a run only reads in its sandbox. */
export function readsSandboxOnly(run: {
  /** Plan mode, a daily brief or a proactive run. */
  restricted: boolean;
  /** The agent's own `forceReadOnlySandbox`. */
  forced: boolean;
  /** A scheduled or automation run whose agent isn't allowed to write in one. */
  readOnlyJob: boolean;
  /** The sandbox profile such a run is pinned to: one without a repository may be written to. */
  pinnedProfile?: { repoUrl?: string | undefined } | undefined;
}): boolean {
  return run.restricted || run.forced || (run.readOnlyJob && (!run.pinnedProfile || !!run.pinnedProfile.repoUrl));
}

/** `tools` as such a run gets them: without those that write to a sandbox or run code in it. */
export const sandboxToolsFor = <T extends { name: string }>(readOnly: boolean, tools: T[]): T[] =>
  readOnly ? tools.filter((tool) => !SBX_GIT.disabledTools.includes(tool.name)) : tools;

/**
 * `tools` without those that would let a run start more of its own kind. A scheduled run gets no
 * schedule-task: agents whose task implies recurrence re-armed themselves every run, a chain of
 * once-jobs that deleting the job couldn't stop. An artifact app's run (it acts as the viewer) gets
 * none of the app tools either, so an app can't build, read, rewrite or publish apps, and no
 * schedule-task, so it can't keep invoking agents after it is closed. Applied where the tools are
 * loaded, so the run's subagents and the agents it calls have the same limits.
 */
export function withoutSelfStarting<T extends { name: string }>(run: { scheduled: boolean; artifactApp: boolean }, tools: T[]): T[] {
  const banned = run.artifactApp ? ["create-app", "read-app-file", "publish-app", "schedule-task"] : run.scheduled ? ["schedule-task"] : [];
  return tools.filter((tool) => !banned.includes(tool.name));
}
