import { isReadOnlyJob } from "xyne-claw-shared";

/**
 * The sandbox profile a run may push with, or undefined when its sandboxes only fetch. Decided once,
 * when the run starts, and carried in the run's token (session-tokens.ts `push`), so a dispatch's own
 * permission (an automation step's or an SDLC run's `allowWriteInReadOnlyJob`) is known to the signer.
 *
 * The same rules the runtime routes sandboxes by (xyne-claw-shared tools/sandbox/tools.ts):
 * - only the agent's pinned profile, and never for an agent set to always read;
 * - an automation, scheduled or proactive run only when its settings allow writing.
 *
 * `agentConfig` is the agent's saved settings, `runConfig` those settings with the dispatch's on top.
 */
export function pushProfileOf(run: {
  agentConfig: Record<string, unknown>;
  runConfig: Record<string, unknown>;
  eventType: string | undefined;
  conversationId: string | undefined;
}): string | undefined {
  const { agentConfig, runConfig } = run;
  // the pin comes from the saved settings only: a dispatch can't choose another profile
  const pin = typeof agentConfig["sandboxRepo"] === "string" ? agentConfig["sandboxRepo"].trim() : "";
  if (!pin) return undefined;
  if (agentConfig["forceReadOnlySandbox"] === true || runConfig["forceReadOnlySandbox"] === true) return undefined;
  if (isReadOnlyJob(run.eventType, run.conversationId) && runConfig["allowWriteInReadOnlyJob"] !== true) return undefined;
  return pin;
}
