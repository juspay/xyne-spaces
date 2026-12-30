import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  store: new Map<string, string>(),
  waiting: new Map<string, Set<string>>(),
  runFor: vi.fn(),
  providerState: "capacity",
  cancelRun: vi.fn(async () => ({ status: 200, body: {} })),
  cancelRunRecovery: vi.fn(async () => true),
  order: [] as string[],
  queues: [] as string[],
  added: [] as Array<{ id: string; data: unknown }>,
  startRetry: vi.fn(),
  failIfRunning: vi.fn(async () => 1),
  process: undefined as undefined | ((job: { id: string; data: unknown }) => Promise<void>),
  findBySlug: vi.fn(),
  getAgentBotAuth: vi.fn(),
  spacesBot: vi.fn(),
  answersAsBefore: vi.fn(async () => {}),
  deliver: vi.fn(async () => undefined),
}));

vi.mock("bullmq", () => ({
  Queue: class {
    constructor(name: string) { mocks.queues.push(name); }
    async add(_n: string, data: unknown, opts: { jobId: string }) { mocks.added.push({ id: opts.jobId, data }); }
  },
  Worker: class {
    constructor(name: string, process: (job: { id: string; data: unknown }) => Promise<void>) { mocks.queues.push(name); mocks.process = process; }
    on() { return this; }
  },
}));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => mocks.store.get(k) ?? null,
      eval: async (_lua: string, _n: number, k: string, v: string) => (mocks.store.get(k) === v && mocks.store.delete(k) ? 1 : 0),
      set: async (k: string, v: string, _ex?: string, _ttl?: number, nx?: string) => {
        if (nx && mocks.store.has(k)) return null;
        mocks.store.set(k, v);
        return "OK";
      },
      del: async (k: string) => (mocks.store.delete(k) ? 1 : 0),
      sadd: async (k: string, v: string) => mocks.waiting.set(k, (mocks.waiting.get(k) ?? new Set()).add(v)),
      srem: async (k: string, v: string) => mocks.waiting.get(k)?.delete(v),
      smembers: async (k: string) => [...(mocks.waiting.get(k) ?? [])],
      expire: async () => 1,
    }),
  },
}));
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32), internalUrl: "http://claw-auth", xyneClawUrl: "http://claw" } }));
vi.mock("../repositories/index.js", () => ({ agentRepository: { findBySlug: mocks.findBySlug }, agentRunRepository: { startRetry: mocks.startRetry, failIfRunning: mocks.failIfRunning } }));
vi.mock("xyne-claw-shared", () => ({ buildCapacityRetryFlow: vi.fn() }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/spaces-bot.js", () => ({ getAgentBotAuth: mocks.getAgentBotAuth, spacesBotUrl: vi.fn() }));
vi.mock("../surfaces/spaces/client.js", () => ({ spacesBot: mocks.spacesBot }));
vi.mock("../lib/card-signing.js", () => ({ sealCard: (flow: unknown) => flow }));
vi.mock("./spaces-result-queue.js", () => ({ deliverSpacesResult: mocks.deliver }));
vi.mock("../lib/spaces-result.js", () => ({ spacesResultRoute: (url: string) => (url.startsWith("http://spaces/") ? new URL(url) : undefined) }));
const contexts = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../lib/session-context.js", () => ({
  answersAsBefore: mocks.answersAsBefore,
  getSession: async (id: string) => contexts.get(id) ?? null,
  contextFromRow: async () => null,
  keepContext: async (id: string, ctx: unknown) => void contexts.set(id, ctx),
}));
vi.mock("../lib/run-control.js", () => ({ runFor: mocks.runFor, cancelRun: mocks.cancelRun }));
vi.mock("./run-recovery-worker.js", () => ({ cancelRunRecovery: mocks.cancelRunRecovery }));
vi.mock("../lib/safe-fetch.js", () => ({ internalFetch: async () => Response.json({ data: { state: mocks.providerState } }) }));
vi.mock("../lib/service-assertion.js", () => ({ serviceAuthHeaders: () => ({}) }));
vi.mock("../acl/identity.js", () => ({
  userPrincipal: async (userId: string, orgId: string) => ({ kind: "user", userId, ids: [userId], orgId }),
  agentPrincipal: (orgId: string, agentSlug: string, sessionId: string, workspaceId?: string) =>
    ({ kind: "run", userId: "agent", ids: ["agent"], orgId, sessionId, agentSlug, workspaceId }),
}));

import { cancelRetryByToken, expectProviderRetry, initProviderRetryWorker, rerun, retryNowByToken, scheduleProviderRetry, stopProviderRetries } from "./provider-retry-worker.js";
import { signNote } from "../lib/session-note.js";
import { currentPrincipal } from "../acl/principal.js";

const redispatch = { userId: "claw-user-1", task: "hi", agentSlug: "a", orgId: "o", conversationId: "c-1", channelId: "ch" };
function stored(extra: Record<string, unknown> = {}): void {
  mocks.store.set(
    "sealed:capacity-retry-ctx:tok",
    signNote("sealed:capacity-retry-ctx:tok", { retryToken: "tok", provider: "spaces", automation: false, redispatch: { ...redispatch, ...extra } }),
  );
}

describe("Retry now", () => {
  beforeEach(() => {
    mocks.store.clear();
    mocks.runFor.mockReset();
  });

  it("starts the run again with the user's device signature from the original run", async () => {
    mocks.runFor.mockResolvedValue({ ok: true, sessionId: "s" });
    stored({ runApproval: "dev.payload.sig", message: "msg-1", spacesAgent: "word", workspaceId: "ws-1" });
    expect(await retryNowByToken("tok", ["spaces-user-1", "claw-user-1"])).toBe("started");
    expect(mocks.runFor).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "c-1", userId: "claw-user-1", workspaceId: "ws-1" }),
      { userId: "claw-user-1", spacesAgent: "word", browser: { deviceSignature: "dev.payload.sig", signed: { message: "msg-1", spacesAgent: "word" } } },
    );
    // Started once: a second click, or the poller, finds nothing to start.
    expect(await retryNowByToken("tok", ["claw-user-1"])).toBe("ended");
    expect(mocks.runFor).toHaveBeenCalledOnce();
  });

  it("is over when the user's approval ran out: no retry can start it", async () => {
    mocks.runFor.mockResolvedValue({ ok: false, status: 403, error: "approval-required" });
    stored();
    expect(await retryNowByToken("tok", ["claw-user-1"])).toBe("ended");
    expect(mocks.store.has("capacity-retry-cancel:tok")).toBe(true);
  });

  it("is over when Spaces' note for the agent's own run is refused", async () => {
    mocks.runFor.mockResolvedValue({ ok: false, status: 403, error: "Spaces' note for this agent run is missing or no longer valid" });
    stored({ userId: "agent", eventType: "automation", spacesAgent: "spaces-note" });
    expect(await retryNowByToken("tok", ["agent"])).toBe("ended");
  });

  it("leaves the automatic retries running after a failure that may pass", async () => {
    mocks.runFor.mockResolvedValue({ ok: false, status: 503, error: "Could not start the run" });
    stored();
    expect(await retryNowByToken("tok", ["claw-user-1"])).toBe("failed");
    expect(mocks.store.has("capacity-retry-cancel:tok")).toBe(false);
    expect(mocks.store.has("sealed:capacity-retry-ctx:tok")).toBe(true);
  });
});

describe("the worker's redispatch acts as the retried run", () => {
  beforeEach(() => {
    mocks.store.clear();
    mocks.runFor.mockReset();
  });

  it("an agent-owned automation runs as the agent's own run principal, in the agent's org", async () => {
    let seen: unknown;
    mocks.runFor.mockImplementation(async () => { seen = currentPrincipal(); return { ok: true, sessionId: "s" }; });
    stored({ userId: "agent", eventType: "automation", workspaceId: "ws-1", spacesAgent: "spaces-note" });
    expect(await retryNowByToken("tok", ["agent"])).toBe("started");
    expect(mocks.runFor.mock.calls[0]![1]).toMatchObject({ userId: "agent", spacesAgent: "spaces-note" });
    expect(seen).toMatchObject({ kind: "run", userId: "agent", ids: ["agent"], orgId: "o", agentSlug: "a", workspaceId: "ws-1" });
  });

  it("a person's run runs as that person in the run's org; a run that names no org doesn't run", async () => {
    let seen: unknown;
    mocks.runFor.mockImplementation(async () => { seen = currentPrincipal(); return { ok: true, sessionId: "s" }; });
    stored();
    expect(await retryNowByToken("tok", ["claw-user-1"])).toBe("started");
    expect(seen).toMatchObject({ kind: "user", userId: "claw-user-1", orgId: "o" });
    mocks.runFor.mockClear();
    stored({ userId: "agent", orgId: undefined });
    expect(await retryNowByToken("tok", ["agent"])).toBe("ended");
    expect(mocks.runFor).not.toHaveBeenCalled();
  });
});

describe("rerun", () => {
  beforeEach(() => {
    mocks.runFor.mockReset();
    mocks.startRetry.mockReset();
    mocks.order = [];
  });

  it("writes the retry's row, the failed run's binding copied, before dispatching it", async () => {
    mocks.startRetry.mockImplementation(async () => void mocks.order.push("row"));
    mocks.runFor.mockImplementation(async () => (mocks.order.push("dispatch"), { ok: true, sessionId: "s" }));
    await rerun({ ...redispatch, fromSessionId: "sess-failed" });
    const body = mocks.runFor.mock.calls[0]![0] as { sessionId: string; conversationId: string };
    expect(mocks.startRetry).toHaveBeenCalledWith("sess-failed", body.sessionId, body.conversationId);
    expect(mocks.order).toEqual(["row", "dispatch"]);
  });

  it("marks the retry's row failed when its start is refused", async () => {
    mocks.startRetry.mockResolvedValue({ id: "row" });
    mocks.failIfRunning.mockClear();
    mocks.runFor.mockResolvedValue({ ok: false, status: 403, error: "signature-expired" });
    const started = await rerun({ ...redispatch, fromSessionId: "sess-failed" });
    expect(started.ok).toBe(false);
    const body = mocks.runFor.mock.calls[0]![0] as { sessionId: string };
    expect(mocks.failIfRunning).toHaveBeenCalledWith(body.sessionId, "signature-expired");
  });

  it("dispatches nothing when the row can't be written", async () => {
    mocks.startRetry.mockRejectedValue(new Error("db down"));
    await expect(rerun({ ...redispatch, fromSessionId: "sess-failed" })).rejects.toThrow("db down");
    expect(mocks.runFor).not.toHaveBeenCalled();
  });

  it("starts the card's run with the signature the browser just made, for the message it names", async () => {
    mocks.runFor.mockResolvedValue({ ok: true, sessionId: "s" });
    await rerun({ ...redispatch, message: "msg-1", runApproval: "old.sig.x" }, "dev.payload.sig");
    expect(mocks.runFor.mock.calls[0]?.[1]).toEqual({
      userId: "claw-user-1",
      browser: { deviceSignature: "dev.payload.sig", signed: { message: "msg-1" } },
    });
  });
});

describe("a retry token is its run's person's only", () => {
  beforeEach(() => {
    mocks.store.clear();
    mocks.runFor.mockReset();
  });

  it("neither starts nor stops another person's retry, and leaves it running", async () => {
    stored();
    // claw-user-2 is in the same org, claw-user-3 in another: neither is the retried run's person.
    for (const ids of [["claw-user-2"], ["claw-user-3", "spaces-user-3"]]) {
      expect(await retryNowByToken("tok", ids)).toBe("ended");
      expect(await cancelRetryByToken("tok", ids)).toBe(false);
    }
    expect(mocks.runFor).not.toHaveBeenCalled();
    expect(mocks.store.has("capacity-retry-cancel:tok")).toBe(false);
  });

  it("stops the person's own retry", async () => {
    stored();
    expect(await cancelRetryByToken("tok", ["claw-user-1"])).toBe(true);
    expect(mocks.store.has("capacity-retry-cancel:tok")).toBe(true);
  });
});

describe("the retry card", () => {
  it("is updated as the person whose run it is", async () => {
    const seen: unknown[] = [];
    mocks.findBySlug.mockImplementation(async () => { seen.push(currentPrincipal()); return { id: "agent-1" }; });
    mocks.getAgentBotAuth.mockImplementation(async () => { seen.push(currentPrincipal()); return { token: "t", botUserId: "bot-1", appId: "app-1", workspaceId: "ws-1" }; });
    mocks.spacesBot.mockImplementation(async () => { seen.push(currentPrincipal()); return {}; });
    initProviderRetryWorker();
    const id = "capacity-retry:tok-card:1";
    const job = { retryToken: "tok-card", provider: "spaces", automation: false, attempt: 1, startedAt: 0, card: { messageId: "m1" }, redispatch: { ...redispatch, workspaceId: "ws-1" } };
    // Only a job this service queued, under its own id, is taken.
    await mocks.process!({ id, data: job });
    await mocks.process!({ id: "capacity-retry:other:1", data: { sealed: signNote(id, job) } });
    expect(seen).toEqual([]);
    await mocks.process!({ id, data: { sealed: signNote(id, job) } });
    expect(mocks.getAgentBotAuth).toHaveBeenCalledWith("agent-1", "ws-1");
    expect(mocks.spacesBot).toHaveBeenCalledWith("chat/updateMessage", expect.anything(), { clawAgentId: "agent-1", workspaceId: "ws-1" });
    expect(seen).toEqual([expect.objectContaining({ userId: "claw-user-1" }), expect.objectContaining({ userId: "claw-user-1" }), expect.objectContaining({ userId: "claw-user-1" })]);
  });
});

describe("a step that waits for the run's result", () => {
  const giveUp = async (over: Record<string, unknown>, resultForwardUrl = "http://spaces/cb") => {
    initProviderRetryWorker();
    mocks.deliver.mockClear();
    const id = "capacity-retry:tok-step:1";
    const job = { retryToken: "tok-step", provider: "spaces", automation: true, attempt: 1, startedAt: 0, redispatch: { ...redispatch, resultForwardUrl, fromSessionId: "s-1" }, ...over };
    await mocks.process!({ id, data: { sealed: signNote(id, job) } });
  };

  it("is told once the retry is over, not before", async () => {
    mocks.store.clear();
    await giveUp({ startedAt: Date.now() });
    expect(mocks.deliver).not.toHaveBeenCalled();
    await giveUp({});
    expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith(new URL("http://spaces/cb"), expect.objectContaining({ sessionId: "s-1", status: "failed" }), { slug: "a", orgId: "o" });
  });

  it("is not looked for at another caller's URL", async () => {
    mocks.store.clear();
    await giveUp({}, "https://example.org/cb");
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});

it("a retry forwards its result where the first run's went", async () => {
  contexts.clear();
  contexts.set("sess-failed", { agentSlug: "a", agentOrgId: "o" });
  mocks.runFor.mockReset().mockImplementation(async ({ sessionId }: { sessionId: string }) => {
    expect(contexts.get(sessionId)).toEqual({ agentSlug: "a", agentOrgId: "o", resultForwardUrl: "http://spaces/cb", isAutomation: true });
    return { ok: true, sessionId };
  });
  expect(await rerun({ ...redispatch, fromSessionId: "sess-failed", resultForwardUrl: "http://spaces/cb" })).toMatchObject({ ok: true });
  // Nothing says where it goes: it isn't started.
  await expect(rerun({ ...redispatch, fromSessionId: "sess-gone", resultForwardUrl: "http://spaces/cb" })).rejects.toThrow("no context for the retry");
});

it("a message that is in the conversation already isn't stored again", async () => {
  mocks.runFor.mockReset().mockResolvedValue({ ok: true, sessionId: "s" });
  await rerun({ ...redispatch, alreadyPersisted: true }, undefined);
  await rerun(redispatch, undefined);
  expect(mocks.runFor.mock.calls.map(([body]) => (body as Record<string, unknown>)["__skipUserMessagePersist"])).toEqual([true, undefined]);
});

it("a message's recordings are named to its new run", async () => {
  mocks.runFor.mockReset().mockResolvedValue({ ok: true, sessionId: "s" });
  const recordingRefs = [{ attachmentId: "att-1", fileName: "demo.mp4", mimeType: "video/mp4", fileSize: 10 }];
  await rerun({ ...redispatch, recordingRefs });
  expect(mocks.runFor).toHaveBeenCalledWith(expect.objectContaining({ recordingRefs }), expect.anything());
});

it("a retry that started answers as the run before it did", async () => {
  mocks.runFor.mockReset().mockResolvedValueOnce({ ok: false, status: 503, error: "busy" }).mockResolvedValue({ ok: true, sessionId: "s" });
  await rerun({ ...redispatch, responseMode: "conversation" });
  expect(mocks.answersAsBefore).not.toHaveBeenCalled();
  await rerun({ ...redispatch, responseMode: "conversation" });
  expect(mocks.answersAsBefore).toHaveBeenCalledExactlyOnceWith("s", { agentSlug: "a", responseMode: "conversation" });
});

describe("a scheduled retry", () => {
  it("is queued and kept closed, for this release's worker only, and its button starts it", async () => {
    mocks.store.clear();
    await scheduleProviderRetry({ retryToken: "tok-new", provider: "spaces", automation: false, redispatch, stoppedIn: "c-1" });
    expect(JSON.stringify([mocks.added, [...mocks.store.values()]])).not.toContain("claw-user-1");
    expect(mocks.added.at(-1)!.id).toBe("capacity-retry:tok-new:0");
    initProviderRetryWorker();
    expect(new Set(mocks.queues)).toEqual(new Set(["provider-capacity-retry-sealed"]));
    mocks.runFor.mockReset().mockResolvedValue({ ok: true, sessionId: "s" });
    expect(await retryNowByToken("tok-new", ["claw-user-1"])).toBe("started");
    // The queued job itself opens too, under the id it was queued with.
    mocks.store.clear();
    await mocks.process!(mocks.added.at(-1)!);
    expect(mocks.added.at(-1)!.id).toBe("capacity-retry:tok-new:1");
  });
});

describe("/stop while the provider has room again", () => {
  const schedule = (retryToken: string) => scheduleProviderRetry({ retryToken, provider: "spaces", automation: false, redispatch, stoppedIn: "c-1" });
  beforeEach(() => {
    mocks.store.clear();
    mocks.waiting.clear();
    mocks.providerState = "available";
    mocks.runFor.mockReset().mockResolvedValue({ ok: true, sessionId: "started" });
    mocks.cancelRun.mockClear();
    mocks.cancelRunRecovery.mockClear();
    initProviderRetryWorker();
  });

  it("ends the retries that wait in the conversation for that agent, once", async () => {
    await schedule("tok-stop");
    const job = mocks.added.at(-1)!;
    expect(await stopProviderRetries("c-1", "other")).toBe(0);
    expect(await stopProviderRetries("c-2", "a")).toBe(0);
    expect(await stopProviderRetries("c-1", "a")).toBe(1);
    expect(await stopProviderRetries("c-1", "a")).toBe(0);
    await mocks.process!(job);
    expect(mocks.runFor).not.toHaveBeenCalled();
    expect(mocks.added.at(-1)).toBe(job);
  });

  it("cancels a run that was being started", async () => {
    await schedule("tok-late");
    mocks.runFor.mockImplementation(async () => {
      expect(await stopProviderRetries("c-1", "a")).toBe(1);
      return { ok: true, sessionId: "started" };
    });
    await mocks.process!(mocks.added.at(-1)!);
    expect(mocks.cancelRunRecovery).toHaveBeenCalledWith("started");
    expect(mocks.cancelRun).toHaveBeenCalledWith("started", "claw-user-1");
  });

  it("is not undone by the card's button, before or while that starts the run", async () => {
    await schedule("tok-click");
    const job = mocks.added.at(-1)!;
    mocks.runFor.mockImplementation(async () => {
      await stopProviderRetries("c-1", "a");
      return { ok: false, error: "busy" };
    });
    expect(await retryNowByToken("tok-click", ["claw-user-1"])).toBe("ended");
    expect(await retryNowByToken("tok-click", ["claw-user-1"])).toBe("ended");
    await mocks.process!(job);
    expect(mocks.runFor).toHaveBeenCalledTimes(1);
  });

  it("finds a retry whose card is just being shown", async () => {
    await expectProviderRetry("tok-early", "c-1", "a");
    expect(await stopProviderRetries("c-1", "a")).toBe(1);
    await schedule("tok-early");
    await mocks.process!(mocks.added.at(-1)!);
    expect(mocks.runFor).not.toHaveBeenCalled();
  });

  it("does not count a retry that its card ended", async () => {
    await schedule("tok-card");
    expect(await cancelRetryByToken("tok-card", ["claw-user-1"])).toBe(true);
    expect(await stopProviderRetries("c-1", "a")).toBe(0);
  });
});

it("a retry plans first when the run before it did", async () => {
  mocks.runFor.mockReset().mockResolvedValue({ ok: true, sessionId: "s" });
  mocks.answersAsBefore.mockClear();
  await rerun({ ...redispatch, mode: "plan", responseMode: "conversation" });
  expect(mocks.runFor.mock.calls[0]![0]).toMatchObject({ mode: "plan" });
  expect(mocks.answersAsBefore).toHaveBeenCalledExactlyOnceWith("s", { agentSlug: "a", responseMode: "conversation", mode: "plan" });
});
