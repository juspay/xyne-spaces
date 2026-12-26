let draining = false;

export function beginDraining(): void {
  draining = true;
}

export function isDraining(): boolean {
  return draining;
}

let held = 0;

/** What a shutdown's drain waits for besides the active runs: results on their way to claw-auth. */
export async function holdDrain<T>(work: () => Promise<T>): Promise<T> {
  held++;
  try {
    return await work();
  } finally {
    held--;
  }
}

/** Waits until nothing is left of the runs `activeRuns` counts and the work that holds the drain. False when `maxMs` ended first. */
export async function drained(activeRuns: () => number, maxMs: number): Promise<boolean> {
  const deadline = Date.now() + maxMs;
  while (activeRuns() + held > 0) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return true;
}

let drainOver = false;

/** The drain's time for runs and results is up, or there were none: the pod ends now. */
export function endDrain(): void {
  drainOver = true;
}

export function isDrainOver(): boolean {
  return drainOver;
}
