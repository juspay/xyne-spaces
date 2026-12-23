/**
 * The sandbox profile a run may push with, or undefined when its sandboxes only fetch. Decided once,
 * when the run starts, and carried in the run's token (session-tokens.ts `push`), so a dispatch's own
 * permission (an automation step's or an SDLC run's `allowWriteInReadOnlyJob`) is known to the signer.
 *
 * - only the agent's pinned profile, and never for an agent set to always read;
 * - an automation, scheduled or proactive run (`readOnlyJob`) only when its settings allow writing.
 *
 * `agentConfig` is the agent's saved settings, `runConfig` those settings with the dispatch's on top. An
 * agent called by another one goes by its own saved settings (calleePushProfile): its sandbox is the one
 * a direct run of it in the same conversation reuses, so both must get the same list.
 */
export function pushProfileOf(run: {
  agentConfig: Record<string, unknown>;
  runConfig: Record<string, unknown>;
  readOnlyJob: boolean;
}): string | undefined {
  const { agentConfig, runConfig } = run;
  // the pin comes from the saved settings only: a dispatch can't choose another profile
  const pin = typeof agentConfig["sandboxRepo"] === "string" ? agentConfig["sandboxRepo"].trim() : "";
  if (!pin) return undefined;
  if (agentConfig["forceReadOnlySandbox"] === true || runConfig["forceReadOnlySandbox"] === true) return undefined;
  if (run.readOnlyJob && runConfig["allowWriteInReadOnlyJob"] !== true) return undefined;
  return pin;
}

/** pushProfileOf for an agent called in a run: `agentConfig` is the called agent's, `readOnlyJob` the run's. */
export function calleePushProfile(agentConfig: Record<string, unknown> | undefined, readOnlyJob: boolean): string | undefined {
  const own = agentConfig ?? {};
  return pushProfileOf({ agentConfig: own, runConfig: own, readOnlyJob });
}
