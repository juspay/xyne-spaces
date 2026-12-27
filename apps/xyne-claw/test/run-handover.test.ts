/** A queued run this pod can't finish: put back for the next pod, or not when its user stopped it. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();
process.env["REDIS_HOST"] = "127.0.0.1";
process.env["RUN_QUEUE_AUTOMATION_CONCURRENCY"] = "1";

type Hooks = { onDrainRequested: (begun: boolean, stoppedTasks: string[]) => Promise<string> };
const m = vi.hoisted(() => ({
  process: undefined as undefined | ((job: unknown, token?: string) => Promise<void>),
  active: {} as Record<string, unknown>,
  processTask: vi.fn(),
  draining: false,
  sendCallback: vi.fn(async () => true),
}));
vi.mock("bullmq", () => ({
  DelayedError: class extends Error {},
  Worker: class {
    constructor(_name: string, process: typeof m.process) { m.process = process; }
    on() { return this; }
  },
}));
vi.mock("../src/routes/run.js", () => ({
  abortRunForOwnershipLoss: vi.fn(),
  buildInterruptSummary: () => "",
  ensureActiveRun: () => m.active,
  finishActiveRun: vi.fn(),
  getActiveRunCount: () => 0,
  normalizeExperimentContext: () => undefined,
  processTask: m.processTask,
  sendCallback: m.sendCallback,
}));
vi.mock("../src/drain.js", () => ({ isDraining: () => m.draining }));
vi.mock("../src/storage.js", () => ({ gcsDownloadResultMarker: vi.fn(async () => null) }));
vi.mock("../src/run-ownership.js", () => ({
  claimOwnership: async () => true, createOwnerToken: () => "pod:1", currentOwnerPod: async () => null, fenceSession: vi.fn(),
  inspectOwner: async () => ({ status: "free", holder: null }), releaseOwnership: async () => true, registerOwnedSession: vi.fn(),
  unregisterOwnedSession: vi.fn(), unfenceSession: vi.fn(), warmOwnershipClient: vi.fn(),
}));
vi.mock("../src/run-control.js", () => ({ startRunControlSubscriber: vi.fn() }));
vi.mock("../src/metrics.js", () => ({ metric: { count: vi.fn(), observe: vi.fn() } }));

const { startRunQueueWorker } = await import("../src/run-queue-worker.js");
const { RunNotStartedError } = await import("../src/data-plane.js");
startRunQueueWorker();

/** Runs the job; how long it was put back for (undefined when it wasn't), and its data after. */
async function runJob(extra: Record<string, unknown> = {}) {
  const job = {
    id: "s1", timestamp: Date.now(), attemptsMade: 0,
    data: { sessionId: "s1", sessionToken: "tok", callbackUrl: "http://claw.invalid/result", task: "t", ...extra } as Record<string, unknown>,
    updateData: vi.fn(async (data: Record<string, unknown>) => void (job.data = data)),
    moveToDelayed: vi.fn(async (_at: number) => {}),
  };
  const at = Date.now();
  await m.process!(job, "lock").catch(() => {});
  const until = job.moveToDelayed.mock.calls[0]?.[0];
  return { delay: until === undefined ? undefined : Math.round((until - at) / 1000), data: job.data };
}

/** What processTask does when the pod drains during the run. */
const drained = (begun: boolean) => async (...args: unknown[]) => {
  const execution = args.at(-1) as { hooks: Hooks; outcome?: string };
  if ((await execution.hooks.onDrainRequested(begun, ["research"])) === "reschedule") execution.outcome = "rescheduled";
};

beforeEach(() => {
  vi.clearAllMocks();
  m.draining = false;
  m.active = { abortController: new AbortController(), userId: "u" };
});

describe("a run put back in the queue", () => {
  it("is resumed by the next pod when its task had reached the session", async () => {
    m.processTask.mockImplementationOnce(drained(true));
    expect(await runJob()).toMatchObject({ delay: 1, data: { task: "t", resumedFromHandoff: true, stoppedTasks: ["research"] } });
    m.processTask.mockImplementationOnce(drained(false));
    const fresh = await runJob();
    expect(fresh.delay).toBe(1);
    expect(fresh.data).not.toHaveProperty("resumedFromHandoff");
  });

  it("goes back before it starts when the pod is already draining", async () => {
    m.draining = true;
    const { delay, data } = await runJob();
    expect(delay).toBe(1);
    expect(data).not.toHaveProperty("resumedFromHandoff");
    expect(m.processTask).not.toHaveBeenCalled();
  });

  it("stays stopped when its user stopped it meanwhile", async () => {
    m.active["userCancelled"] = true;
    m.processTask.mockImplementationOnce(drained(true));
    expect((await runJob()).delay).toBeUndefined();
    expect(m.sendCallback).toHaveBeenCalledWith("http://claw.invalid/result", "tok", expect.objectContaining({ sessionId: "s1", status: "cancelled" }));
  });

  it("is tried again while another pod's lease lasts, and not once it has ended", async () => {
    m.processTask.mockRejectedValueOnce(new RunNotStartedError("409", true, true));
    expect((await runJob()).delay).toBe(15);
    m.processTask.mockRejectedValueOnce(new RunNotStartedError("409", true));
    expect((await runJob()).delay).toBeUndefined();
    expect(m.sendCallback).not.toHaveBeenCalled();
  });

  it("waits 5 to 10 seconds when it is an automation over the cap; a person's run starts", async () => {
    let finish!: () => void;
    m.processTask.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    const first = runJob({ eventType: "automation" });
    await vi.waitFor(() => expect(m.processTask).toHaveBeenCalledTimes(1));

    const { delay } = await runJob({ eventType: "automation" });
    expect(delay).toBeGreaterThanOrEqual(5);
    expect(delay).toBeLessThanOrEqual(10);
    expect(m.processTask).toHaveBeenCalledTimes(1);
    expect((await runJob()).delay).toBeUndefined();
    expect(m.processTask).toHaveBeenCalledTimes(2);

    finish();
    await first;
    expect((await runJob({ eventType: "automation" })).delay).toBeUndefined();
    expect(m.processTask).toHaveBeenCalledTimes(3);
  });

  it("is tried again when this pod drains before it could claim it", async () => {
    m.active["handoffRequested"] = true;
    m.processTask.mockRejectedValueOnce(new RunNotStartedError("503"));
    expect((await runJob()).delay).toBe(15);
  });
});
