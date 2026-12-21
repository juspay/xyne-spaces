import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  startRun: vi.fn(),
  prepareRun: vi.fn(),
  persistRunStart: vi.fn(async () => undefined),
  fetchClawRunWithRetry: vi.fn(),
  internalFetch: vi.fn(),
  cancelDataPlaneRun: vi.fn(async () => undefined),
  findFirst: vi.fn(),
  armHeadlessFinalizeCheck: vi.fn(),
  postBrokenSseTerminalCallback: vi.fn(async () => undefined),
}));

vi.mock("../config.js", () => ({ CONFIG: { xyneClawUrl: "http://claw.local" } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../db.js", () => ({ prisma: { agentRun: { findFirst: m.findFirst } } }));
vi.mock("./start-run.js", () => ({ startRun: m.startRun, prepareRun: m.prepareRun, persistRunStart: m.persistRunStart }));
vi.mock("./claw-fetch.js", () => ({ fetchClawRunWithRetry: m.fetchClawRunWithRetry }));
vi.mock("./safe-fetch.js", () => ({ internalFetch: m.internalFetch }));
vi.mock("./service-assertion.js", () => ({ serviceAuthHeaders: () => ({ "x-service-assertion": "a" }) }));
vi.mock("./data-plane.js", () => ({ cancelDataPlaneRun: m.cancelDataPlaneRun }));
vi.mock("./run-bridge.js", () => ({
  armHeadlessFinalizeCheck: m.armHeadlessFinalizeCheck,
  isScheduledOrAutomationEvent: (t?: string) => t === "scheduled",
  postBrokenSseTerminalCallback: m.postBrokenSseTerminalCallback,
}));

const { runFor, openRunStream, consumeRunStream, cancelRun, cloneSession, RunRefusedError } = await import("./run-control.js");

const sse = (...frames: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const f of frames) c.enqueue(new TextEncoder().encode(f));
      c.close();
    },
  });

async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

describe("run-control", () => {
  beforeEach(() => vi.clearAllMocks());

  it("runFor starts the run for the named user, as claw-auth itself", async () => {
    m.startRun.mockResolvedValue({ ok: true, sessionId: "s1" });
    await expect(runFor({ task: "hi", userId: "someone-else" }, { userId: "u1" })).resolves.toEqual({ ok: true, sessionId: "s1" });
    expect(m.startRun).toHaveBeenCalledWith({
      body: { task: "hi", userId: "u1" },
      isInternalRun: true,
      wantsSse: false,
      authenticatedUserId: "u1",
    });
  });

  it("runFor passes the browser's key and signature beside the body, never inside it", async () => {
    m.startRun.mockResolvedValue({ ok: true, sessionId: "s1" });
    const browser = { transitKey: { id: "k", publicKey: "p" }, deviceSignature: "d.p.s" };
    await runFor({ task: "hi" }, { userId: "u1", browser });
    expect(m.startRun.mock.calls[0]![0]).toMatchObject({ body: { task: "hi", userId: "u1" }, browser });
  });

  it("runFor passes the sealed-task hook and a named command beside the body", async () => {
    m.startRun.mockResolvedValue({ ok: true, sessionId: "s1" });
    const onTaskSealed = vi.fn(async () => undefined);
    await runFor({ task: "" }, { userId: "u1", onTaskSealed, taskCommand: "/design" });
    const input = m.startRun.mock.calls[0]![0] as Record<string, unknown>;
    expect(input["onTaskSealed"]).toBe(onTaskSealed);
    expect(input["taskCommand"]).toBe("/design");
    expect(input["body"]).toEqual({ task: "", userId: "u1" });
  });

  it("a refused start throws the status and error it was refused with", async () => {
    m.prepareRun.mockResolvedValue({ ok: false, status: 409, error: "intake-key-changed" });
    const refusal = await consumeRunStream({ task: "" }, { userId: "u1" }, { handlers: {} }).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(RunRefusedError);
    expect(refusal).toMatchObject({ status: 409, error: "intake-key-changed", message: "Claw SSE upstream returned 409: intake-key-changed" });
  });

  it("runFor with no user leaves the body as it is and names no authenticated user", async () => {
    m.startRun.mockResolvedValue({ ok: true, sessionId: "s1" });
    await runFor({ task: "hi" });
    expect(m.startRun.mock.calls[0]![0]).toMatchObject({ body: { task: "hi" }, authenticatedUserId: undefined });
  });

  const prepared = (extra: Record<string, unknown> = {}) => ({
    ok: true,
    prepared: {
      sessionId: "s1",
      sessionToken: "t",
      forwardBody: { task: "hi" },
      conversationId: "c1",
      agentSlug: "a",
      eventType: undefined,
      callbackUrl: "http://auth/cb",
      effectiveFastMode: false,
      ...extra,
    },
  });

  it("openRunStream relays the runtime's stream and records the run; a done frame needs no follow-up", async () => {
    m.prepareRun.mockResolvedValue(prepared());
    m.fetchClawRunWithRetry.mockResolvedValue(new Response(sse("event: started\ndata: {}\n\n", "event: done\ndata: {}\n\n")));
    const opened = await openRunStream({ task: "hi" }, { userId: "u1" });
    if (!opened.ok) throw new Error("expected ok");
    expect(await drain(opened.stream)).toContain("event: done");
    expect(m.persistRunStart).toHaveBeenCalledOnce();
    expect(m.armHeadlessFinalizeCheck).not.toHaveBeenCalled();
    expect(m.postBrokenSseTerminalCallback).not.toHaveBeenCalled();
  });

  it("a stream that ends without done leaves a callback run to finish headless", async () => {
    m.prepareRun.mockResolvedValue(prepared());
    m.fetchClawRunWithRetry.mockResolvedValue(new Response(sse("event: started\ndata: {}\n\n")));
    const opened = await openRunStream({ task: "hi" });
    if (!opened.ok) throw new Error("expected ok");
    await drain(opened.stream);
    expect(m.armHeadlessFinalizeCheck).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "s1", callbackUrl: "http://auth/cb" }));
  });

  it("a scheduled run whose stream ends without done is failed", async () => {
    m.prepareRun.mockResolvedValue(prepared({ eventType: "scheduled" }));
    m.fetchClawRunWithRetry.mockResolvedValue(new Response(sse("event: started\ndata: {}\n\n")));
    const opened = await openRunStream({ task: "hi" });
    if (!opened.ok) throw new Error("expected ok");
    await drain(opened.stream);
    expect(m.postBrokenSseTerminalCallback).toHaveBeenCalledOnce();
  });

  it("openRunStream reports the runtime's refusal without recording the run", async () => {
    m.prepareRun.mockResolvedValue(prepared());
    m.fetchClawRunWithRetry.mockResolvedValue(new Response("busy", { status: 503 }));
    await expect(openRunStream({ task: "hi" })).resolves.toEqual({ ok: false, status: 503, error: "busy" });
    expect(m.persistRunStart).not.toHaveBeenCalled();
  });

  it("cancelRun stops the data-plane run only for its owner", async () => {
    m.internalFetch.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    m.findFirst.mockResolvedValueOnce({ sessionId: "s1" });
    await expect(cancelRun("s1", "u1")).resolves.toEqual({ status: 200, body: { success: true } });
    expect(m.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { sessionId: "s1", userId: { in: ["u1"] } } }));
    expect(m.cancelDataPlaneRun).toHaveBeenCalledWith("s1");

    m.findFirst.mockResolvedValueOnce(null);
    await cancelRun("s2", "u9");
    expect(m.cancelDataPlaneRun).toHaveBeenCalledOnce();
  });

  it("cancelRun without a user is refused before reaching the runtime", async () => {
    await expect(cancelRun("s1", " ")).resolves.toMatchObject({ status: 400 });
    expect(m.internalFetch).not.toHaveBeenCalled();
  });

  it("cloneSession forks a sealed history only with the user's device asking, and hands the signature to the runtime", async () => {
    const fork = { sourceConversationId: "a", targetConversationId: "b", branchMode: "full" as const, encryptionTransferToken: "t" };
    expect(await cloneSession(fork)).toMatchObject({ success: false });
    expect(m.internalFetch).not.toHaveBeenCalled();

    m.internalFetch.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    expect(await cloneSession({ ...fork, forkSignature: "d.p.s" })).toEqual({ success: true });
    expect(JSON.parse(String(m.internalFetch.mock.calls[0]![1].body))).toEqual({
      sourceConversationId: "a", targetConversationId: "b", branchMode: "full", encryptionTransferToken: "t", forkSignature: "d.p.s",
    });
  });
});
