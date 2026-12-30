/**
 * A run's tool limit (xyne-claw-shared run-tool-limit.ts) must survive the lock-contention queue
 * hop. The queued run starts with a new session, which has no limit note of its own: a hop that
 * drops the limit brings the run back with all of the agent's tools.
 *
 * Pinned as run-recovery-experiment.test.ts pins the experiment context on the same hop.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => readFileSync(resolve(here, rel), "utf8");

describe("the tool limit survives recovery", () => {
  it("the lock-contention queue hop carries the limit from the session or the stored agentConfig", () => {
    const src = read("./run-recovery-worker.ts");
    const hop = src.slice(src.indexOf("async function enqueueLockContentionRun"), src.indexOf("const enq = await enqueueMessage(queuedMsg)"));
    expect(hop).toContain("sessionContext.runToolLimit ?? runToolLimitOf(dispatchPayload.agentConfig)");
    expect(hop).toContain("...(runToolLimit ? { runToolLimit } : {})");
  });

  it("the stored dispatch payload keeps agentConfig, where the limit travels", () => {
    const src = read("./run-recovery-worker.ts");
    const iface = src.slice(src.indexOf("interface RecoveryDispatchPayload"), src.indexOf("export interface RecoverySessionContext"));
    expect(iface).toContain("agentConfig?:");
  });
});
