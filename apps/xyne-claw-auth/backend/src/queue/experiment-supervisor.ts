import { experimentRepository } from "../repositories/index.js";
import { errMsg } from "../lib/errors.js";
import { superviseExperiment } from "../loop-graph/specs/experiment.js";
import { createLogger } from "../logger.js";
import { runAs } from "../acl/principal.js";
import { userPrincipal } from "../acl/identity.js";

const log = createLogger("experiment-supervisor");

const INTERVAL_MS = 60_000;

let timer: ReturnType<typeof setInterval> | null = null;

async function tickOnce(): Promise<void> {
  const runs = await experimentRepository.listActive();
  const now = Date.now();
  for (const run of runs) {
    try {
      // An experiment's epochs are its person's runs: supervised as them.
      await runAs(await userPrincipal(run.userId, run.orgId), () => superviseExperiment(run, now));
    } catch (err) {
      log.warn(`[experiment] supervisor tick failed id=${run.id}: ${errMsg(err)}`);
    }
  }
}

export function initExperimentSupervisor(): void {
  if (timer) return;
  timer = setInterval(() => { void tickOnce(); }, INTERVAL_MS);
  void tickOnce();
  log.info("[experiment] supervisor started");
}

export function closeExperimentSupervisor(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
