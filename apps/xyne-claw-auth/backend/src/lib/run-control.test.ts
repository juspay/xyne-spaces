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
vi.mock("./data-plane.js", () => ({ cancelDataPlaneRun: m.cancelDataPlaneRun, copyRefs: vi.fn() }));
vi.mock("./run-bridge.js", () => ({
  armHeadlessFinalizeCheck: m.armHeadlessFinalizeCheck,
  isScheduledOrAutomationEvent: (t?: string) => t === "scheduled",
  postBrokenSseTerminalCallback: m.postBrokenSseTerminalCallback,
}));

const { runFor, openRunStream, cancelRun } = await import("./run-control.js");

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

  it("runFor without an actor passes NO actor key — the field is inert for every existing caller", async () => {
    m.startRun.mockResolvedValue({ ok: true, sessionId: "s1" });
    await runFor({ task: "hi" }, { userId: "u1" });
    const input = m.startRun.mock.calls[0]![0] as Record<string, unknown>;
    expect("actor" in input).toBe(false);
    expect(Object.keys(input).sort()).toEqual(["authenticatedUserId", "body", "isInternalRun", "wantsSse"]);
  });

  it("runFor with no options at all passes no actor either", async () => {
    m.startRun.mockResolvedValue({ ok: true, sessionId: "s1" });
    await runFor({ task: "hi" });
    expect("actor" in (m.startRun.mock.calls[0]![0] as Record<string, unknown>)).toBe(false);
  });

  it("runFor carries an actor through when one is given", async () => {
    m.startRun.mockResolvedValue({ ok: true, sessionId: "s1" });
    const actor = Object.freeze({ kind: "continuation", userId: "u1", orgId: "o1", agentSlug: "a", parentSessionId: "s0" });
    await runFor({ task: "hi" }, { userId: "u1", actor: actor as never });
    expect((m.startRun.mock.calls[0]![0] as Record<string, unknown>)["actor"]).toBe(actor);
  });

  it("the body still travels through JSON, so undefined fields are dropped", async () => {
    m.startRun.mockResolvedValue({ ok: true, sessionId: "s1" });
    await runFor({ task: "hi", dropped: undefined, kept: null }, { userId: "u1", actor: undefined });
    const body = (m.startRun.mock.calls[0]![0] as { body: Record<string, unknown> }).body;
    expect("dropped" in body).toBe(false);
    expect(body).toEqual({ task: "hi", kept: null, userId: "u1" });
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

  it("cancelRun stops both halves for the run's owner", async () => {
    m.internalFetch.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    m.findFirst.mockResolvedValueOnce({ sessionId: "s1", userId: "u1" });
    await expect(cancelRun("s1", "u1")).resolves.toEqual({ status: 200, body: { success: true } });
    // The row is fetched by session alone and ownership compared in code; the
    // old query folded the owner into the WHERE, which is why a non-match still
    // let the runtime cancel through.
    expect(m.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { sessionId: "s1" } }));
    expect(m.cancelDataPlaneRun).toHaveBeenCalledWith("s1");
  });

  it("cancelRun refuses another user's run WITHOUT telling the runtime", async () => {
    // Bug ONE (#3536): the stop used to be sent first and ownership gated only
    // the data plane, so this halted someone else's run at the runtime.
    m.findFirst.mockResolvedValueOnce({ sessionId: "s2", userId: "u-owner" });
    await expect(cancelRun("s2", "u9")).resolves.toMatchObject({ status: 404 });
    expect(m.internalFetch).not.toHaveBeenCalled();
    expect(m.cancelDataPlaneRun).not.toHaveBeenCalled();
  });

  it("cancelRun answers the same 404 when no run row exists", async () => {
    m.findFirst.mockResolvedValueOnce(null);
    await expect(cancelRun("s3", "u1")).resolves.toMatchObject({ status: 404 });
    expect(m.internalFetch).not.toHaveBeenCalled();
  });

  it("cancelRun still cancels a run that has no user", async () => {
    // Bug TWO (#3536): a blank user hit controlRun's 400 and the owner lookup
    // could never match one, so this stopped nothing at all.
    m.internalFetch.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    m.findFirst.mockResolvedValueOnce({ sessionId: "s4", userId: null });
    await expect(cancelRun("s4", " ")).resolves.toMatchObject({ status: 200 });
    expect(m.cancelDataPlaneRun).toHaveBeenCalledWith("s4");
  });

  it("cancelRun needs a session id", async () => {
    await expect(cancelRun("", "u1")).resolves.toMatchObject({ status: 400 });
    expect(m.internalFetch).not.toHaveBeenCalled();
  });
});
