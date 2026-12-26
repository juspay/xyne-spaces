import { beforeEach, describe, expect, it, vi } from "vitest";

/** The thread a job's or an automation's run belongs to: the bot may answer there without a card. */

const m = vi.hoisted(() => ({ redis: vi.fn(), run: vi.fn(), job: vi.fn(), recovery: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: { agentRun: { findUnique: m.run }, scheduledJob: { findUnique: m.job } } }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: m.redis }) } }));
vi.mock("../queue/run-recovery-worker.js", () => ({ getRecoveryContextForSession: m.recovery }));
vi.mock("./data-plane.js", () => ({ runInputMarkers: vi.fn() }));
const { ownRunThread } = await import("./session-context.js");

beforeEach(() => {
  vi.resetAllMocks();
  m.redis.mockResolvedValue(null);
  m.recovery.mockResolvedValue(null);
  m.run.mockResolvedValue({ scheduledJobId: null });
});

describe("ownRunThread", () => {
  it("is an automation's own thread", async () => {
    m.recovery.mockResolvedValue({ conversationId: "cv-ticket" });
    expect(await ownRunThread("s-1", "agent")).toEqual({ thread: "cv-ticket" });
  });

  it("is the thread a scheduled job was set up in, for a person's job and the agent's", async () => {
    m.run.mockResolvedValue({ scheduledJobId: "job-1" });
    m.job.mockResolvedValue({ conversationId: "cv-job" });
    expect(await ownRunThread("s-1", "u-1")).toEqual({ thread: "cv-job" });
    expect(await ownRunThread("s-1", "agent")).toEqual({ thread: "cv-job" });
    expect(m.job).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "job-1" } }));
  });

  it("is none for a run a person started, an automation or job with no thread, or a failed read", async () => {
    m.recovery.mockResolvedValue({ conversationId: "cv-1" });
    expect(await ownRunThread("s-1", "u-1")).toEqual({});
    m.recovery.mockResolvedValue({ conversationId: "" });
    expect(await ownRunThread("s-1", "agent")).toEqual({});
    m.run.mockResolvedValue({ scheduledJobId: "job-1" });
    m.job.mockResolvedValue({ conversationId: null });
    expect(await ownRunThread("s-1", "u-1")).toEqual({});
    m.run.mockRejectedValue(new Error("down"));
    expect(await ownRunThread("s-1", "u-1")).toEqual({});
  });
});
