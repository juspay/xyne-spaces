/** A queued run this pod can't finish: put back for the next pod, or not when its user stopped it. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();
process.env["REDIS_HOST"] = "127.0.0.1";
process.env["RUN_QUEUE_AUTOMATION_CONCURRENCY"] = "1";

type Hooks = { onDrainRequested: (begun: boolean, stoppedTasks: string[]) => Promise<string> };
const m = vi.hoisted(() => ({
  process: undefined as undefined | ((job: unknown, token?: string) => Promise<void>),
  processOld: undefined as undefined | ((job: unknown, token?: string) => Promise<void>),
  owner: "free",
  active: {} as Record<string, unknown>,
  processTask: vi.fn(),
  draining: false,
  sendCallback: vi.fn(async () => true),
}));
vi.mock("bullmq", () => ({
  DelayedError: class extends Error {},
  Worker: class {
    constructor(name: string, process: typeof m.process) { if (name === "run-execution") m.processOld = process; else m.process = process; }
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
  inspectOwner: async () => ({ status: m.owner, holder: null }), releaseOwnership: async () => true, registerOwnedSession: vi.fn(),
  unregisterOwnedSession: vi.fn(), unfenceSession: vi.fn(), warmOwnershipClient: vi.fn(),
}));
vi.mock("../src/run-control.js", () => ({ startRunControlSubscriber: vi.fn() }));
vi.mock("../src/metrics.js", () => ({ metric: { count: vi.fn(), observe: vi.fn() } }));

const { startRunQueueWorker } = await import("../src/run-queue-worker.js");
const { RunNotStartedError } = await import("../src/data-plane.js");
startRunQueueWorker();

const runToken = (claims: Record<string, unknown>) => `${Buffer.from(JSON.stringify({ exp: Date.now(), ...claims })).toString("base64url")}.sig`;
const token = runToken({ sid: "s1", uid: "u" });
/** What claw-auth answers when the pod asks for the run behind a job. */
let opened: { status: number; run?: Record<string, unknown>; body?: unknown };
const waiting = (over: Record<string, unknown> = {}) => ({ status: 200, run: { sessionId: "s1", userId: "u", sessionToken: token, callbackUrl: "http://claw.invalid/result", task: "t", ...over } });
vi.stubGlobal("fetch", vi.fn(async (url: string | URL) =>
  String(url).endsWith("/claw/api/v1/sessions/s1/queued-run") ? new Response(JSON.stringify(opened.body ?? { run: opened.run }), { status: opened.status }) : new Response("{}", { status: 503 })));

/** Runs the job; how long it was put back for (undefined when it wasn't), and its data after. */
async function runJob(resume?: unknown) {
  const job = {
    id: "s1", timestamp: Date.now(), attemptsMade: 0,
    data: { sealed: "n1.x", ...(resume ? { resume } : {}) } as Record<string, unknown>,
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
  opened = waiting();
  m.active = { abortController: new AbortController(), userId: "u" };
});

describe("a run put back in the queue", () => {
  it("is resumed by the next pod when its task had reached the session", async () => {
    m.processTask.mockImplementationOnce(drained(true));
    const put = await runJob();
    expect(put).toMatchObject({ delay: 1, data: { sealed: "n1.x", resume: { stoppedTasks: ["research"] } } });
    // The next pod takes the note, and only as the first one wrote it.
    const seen = async (resume: unknown) => {
      m.processTask.mockImplementationOnce(async () => {});
      await runJob(resume);
      return (m.processTask.mock.calls.at(-1)!.at(-1) as { stoppedTasks?: string[] }).stoppedTasks;
    };
    expect(await seen(put.data["resume"])).toEqual(["research"]);
    expect(await seen({ ...(put.data["resume"] as object), stoppedTasks: ["else"] })).toBeUndefined();
    expect(JSON.stringify(put.data)).not.toContain(token);
    m.processTask.mockImplementationOnce(drained(false));
    const fresh = await runJob();
    expect(fresh.delay).toBe(1);
    expect(fresh.data).not.toHaveProperty("resume");
  });

  it("goes back before it starts when the pod is already draining", async () => {
    m.draining = true;
    const { delay, data } = await runJob();
    expect(delay).toBe(1);
    expect(data).not.toHaveProperty("resume");
    expect(m.processTask).not.toHaveBeenCalled();
  });

  it("stays stopped when its user stopped it meanwhile", async () => {
    m.active["userCancelled"] = true;
    m.processTask.mockImplementationOnce(drained(true));
    expect((await runJob()).delay).toBeUndefined();
    expect(m.sendCallback).toHaveBeenCalledWith("http://claw.invalid/result", token, expect.objectContaining({ sessionId: "s1", status: "cancelled" }));
  });

  it("is tried again while another pod's lease lasts, and not once it has ended", async () => {
    m.processTask.mockRejectedValueOnce(new RunNotStartedError("409", true, true));
    expect((await runJob()).delay).toBe(15);
    m.processTask.mockRejectedValueOnce(new RunNotStartedError("409", true));
    expect((await runJob()).delay).toBeUndefined();
    expect(m.sendCallback).not.toHaveBeenCalled();
  });

  it("waits while claw-auth can't open it", async () => {
    opened = { status: 503 };
    expect((await runJob()).delay).toBeGreaterThan(1);
    expect(m.processTask).not.toHaveBeenCalled();
  });

  it("waits when the claw-auth pod doesn't have the route", async () => {
    opened = { status: 404, body: {} };
    expect((await runJob()).delay).toBeGreaterThan(1);
  });

  it("tells the thread of a run that waited in the queue of the release before, and doesn't start it", async () => {
    m.sendCallback.mockClear();
    const moveToDelayed = vi.fn(async () => {});
    const old = () => m.processOld!({ data: waiting().run, moveToDelayed }, "lock").catch(() => {});
    m.owner = "alive-other";
    await old();
    m.owner = "free";
    expect(m.sendCallback).not.toHaveBeenCalled();
    m.sendCallback.mockResolvedValueOnce(false);
    await old();
    expect(moveToDelayed).toHaveBeenCalledTimes(2);
    m.sendCallback.mockClear();
    await old();
    expect(moveToDelayed).toHaveBeenCalledTimes(2);
    expect(m.sendCallback).toHaveBeenCalledExactlyOnceWith("http://claw.invalid/result", token, expect.objectContaining({ sessionId: "s1", status: "failed", error: expect.stringContaining("send it again") }));
    expect(m.processTask).not.toHaveBeenCalled();
  });

  it.each([
    ["claw-auth doesn't know", () => ({ status: 404, body: { success: false, error: "No such run is waiting" } })],
    ["has another run's id", () => waiting({ sessionId: "s2" })],
    ["has another run's token", () => waiting({ sessionToken: runToken({ sid: "s2", uid: "u" }) })],
    ["has another person's token", () => waiting({ sessionToken: runToken({ sid: "s1", uid: "other" }) })],
  ])("doesn't start when it %s", async (_why, answer) => {
    opened = answer();
    expect((await runJob()).delay).toBeUndefined();
    expect(m.processTask).not.toHaveBeenCalled();
  });

  it("waits 5 to 10 seconds when it is an automation over the cap; a person's run starts", async () => {
    let finish!: () => void;
    m.processTask.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    const automation = () => {
      opened = waiting({ eventType: "automation" });
      return runJob();
    };
    const first = automation();
    await vi.waitFor(() => expect(m.processTask).toHaveBeenCalledTimes(1));

    const { delay } = await automation();
    expect(delay).toBeGreaterThanOrEqual(5);
    expect(delay).toBeLessThanOrEqual(10);
    expect(m.processTask).toHaveBeenCalledTimes(1);
    opened = waiting();
    expect((await runJob()).delay).toBeUndefined();
    expect(m.processTask).toHaveBeenCalledTimes(2);

    finish();
    await first;
    expect((await automation()).delay).toBeUndefined();
    expect(m.processTask).toHaveBeenCalledTimes(3);
  });

  it("is tried again when this pod drains before it could claim it", async () => {
    m.active["handoffRequested"] = true;
    m.processTask.mockRejectedValueOnce(new RunNotStartedError("503"));
    expect((await runJob()).delay).toBe(15);
  });
});
