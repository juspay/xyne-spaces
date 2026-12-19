import { createIntake, type Intake, type IntakeOptions } from './intake.js';
import type { PipelineDeps } from './pipeline.js';
import type { IndexJob } from './types.js';
import { startLaneWorkers, type LaneWorkerOptions } from './worker.js';

export type OrchestratorOptions = IntakeOptions & LaneWorkerOptions;

export interface Orchestrator {
  /** Where jobs come in; any process can add to any lane, whichever lanes it works on. */
  intake: Intake;
  /** Lets the running jobs finish, then disconnects. Call it on shutdown. */
  close(): Promise<void>;
}

/**
 * Starts the workers for `options.lanes` and returns the intake. Community runs it inside the backend's worker
 * process; enterprise runs it in its own deployment, one per lane.
 */
export function startOrchestrator(deps: PipelineDeps, options: OrchestratorOptions): Orchestrator {
  const intake = createIntake(options);

  function enqueue(job: IndexJob): Promise<void> {
    return intake.add(job);
  }

  const workers = startLaneWorkers({ ...deps, enqueue }, options);

  async function close(): Promise<void> {
    const closingWorkers = workers.map(worker => worker.close());
    await Promise.all(closingWorkers);
    await intake.close();
  }

  return { intake, close };
}
