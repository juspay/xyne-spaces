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
