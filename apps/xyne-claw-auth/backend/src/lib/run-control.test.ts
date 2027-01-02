import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  startRun: vi.fn(),
  prepareRun: vi.fn(),
  persistRunStart: vi.fn(async () => true),
  failRunStart: vi.fn(async () => undefined),
  persistUserMessage: vi.fn(async () => undefined),
  fetchClawRunWithRetry: vi.fn(),
  internalFetch: vi.fn(),
  cancelDataPlaneRun: vi.fn(async (_sessionId: string, _owners?: readonly string[]) => true),
  findFirst: vi.fn(),
  claim: vi.fn(async (_c: unknown) => true),
  armHeadlessFinalizeCheck: vi.fn(),
  postBrokenSseTerminalCallback: vi.fn(async () => undefined),
}));

vi.mock("../config.js", () => ({ CONFIG: { xyneClawUrl: "http://claw.local" } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../db.js", () => ({ prisma: { agentRun: { findFirst: m.findFirst } } }));
// A worker's run acts as its person (lib/act-as.ts); the principal is built without a user lookup here.
vi.mock("../acl/identity.js", () => ({
  userPrincipal: async (userId: string) => ({ kind: "user", userId, ids: [userId], orgId: "org-1" }),
}));
vi.mock("../acl/policies/conversation.js", () => ({ claimAtCreation: m.claim, ownerOf: (p: { userId: string; ids: string[]; orgId: string; agentSlug?: string }) => ({ userId: p.userId, ids: p.ids, orgId: p.orgId, agentSlug: p.agentSlug }) }));
vi.mock("./start-run.js", () => ({ startRun: m.startRun, prepareRun: m.prepareRun, persistRunStart: m.persistRunStart, failRunStart: m.failRunStart, persistUserMessage: m.persistUserMessage }));
vi.mock("./claw-fetch.js", () => ({ fetchClawRunWithRetry: m.fetchClawRunWithRetry }));
vi.mock("./safe-fetch.js", () => ({ internalFetch: m.internalFetch }));
vi.mock("./service-assertion.js", () => ({
  SERVICE_ASSERTION_HEADER: "x-service-assertion",
  serviceAuthHeaders: () => ({ "x-service-assertion": "a" }),
  signServiceAssertion: (aud: string, method: string, path: string, claims: Record<string, string>) => `${aud} ${method} ${path} ${JSON.stringify(claims)}`,
}));
vi.mock("./data-plane.js", () => ({ cancelDataPlaneRun: m.cancelDataPlaneRun }));
vi.mock("./encryption-scope-token.js", () => ({
  signedRequestScopeToken: (a: { id: string; orgId: string }, userId: string, conv: string) => `scope ${a.orgId}/${userId}/${a.id}/${conv}`,
  encryptionTransferToken: (org: string, o: { userId: string; agentId: string }, from: string, to: string) => `transfer ${org}/${o.userId}/${o.agentId} ${from} ${to}`,
}));
vi.mock("./run-bridge.js", () => ({
  armHeadlessFinalizeCheck: m.armHeadlessFinalizeCheck,
  isScheduledOrAutomationEvent: (t?: string) => t === "scheduled",
  postBrokenSseTerminalCallback: m.postBrokenSseTerminalCallback,
}));

const { consumeRunStream, runFor, openRunStream, cancelRun, clearSession, cloneSession, interruptRun } = await import("./run-control.js");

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
    await expect(runFor({ task: "hi", userId: "someone-else" }, { userId: "u1", background: true })).resolves.toEqual({ ok: true, sessionId: "s1" });
    expect(m.startRun).toHaveBeenCalledWith({
      body: { task: "hi", userId: "u1" },
      isInternalRun: true,
      wantsSse: false,
      authenticatedUserId: "u1",
    });
  });

  it("runFor says whose message started the run only when its caller does", async () => {
    m.startRun.mockResolvedValue({ ok: true, sessionId: "s1" });
    await runFor({ task: "hi" }, { userId: "u1", background: true, startedByPerson: true });
    await runFor({ task: "hi", startedByPerson: true, eventType: "APP_MENTIONED" }, { userId: "u1", background: true });
    expect(m.startRun.mock.calls.map(([input]) => input.startedByPerson)).toEqual([true, undefined]);
  });

  it("runFor runs as the named person, and refuses to switch persons inside a request", async () => {
    const { currentPrincipal, runAs } = await import("../acl/principal.js");
    m.startRun.mockImplementation(async () => ({ ok: true, sessionId: (currentPrincipal() as { userId: string }).userId }));
    await expect(runFor({ task: "hi" }, { userId: "u1", background: true })).resolves.toEqual({ ok: true, sessionId: "u1" });
    // No principal and not a worker's run (a request that lost its context): refused.
    await expect(runFor({ task: "hi" }, { userId: "u1" })).rejects.toThrow(/only background work/);
    const other = { kind: "user" as const, userId: "u2", ids: ["u2"], orgId: "org-1" };
    await expect(runAs(other, () => runFor({ task: "hi" }, { userId: "u1" }))).rejects.toThrow(/may not act as another person/);
  });

  it("an agent-owned run starts only from that agent's own run principal", async () => {
    const { currentPrincipal, runAs } = await import("../acl/principal.js");
    m.startRun.mockImplementation(async () => ({ ok: true, sessionId: (currentPrincipal() as { agentSlug?: string }).agentSlug ?? "?" }));
    const helperRun = { kind: "run" as const, userId: "agent", ids: ["agent"], orgId: "org-1", sessionId: "s-h", agentSlug: "helper" };
    await expect(runAs(helperRun, () => runFor({ task: "hi", agentSlug: "helper" }, { userId: "agent" }))).resolves.toEqual({ ok: true, sessionId: "helper" });
    // Its own conversation gets the agent as its owner; one someone else holds starts nothing.
    const own = () => runAs(helperRun, () => runFor({ task: "hi", agentSlug: "helper", conversationId: "automation-1" }, { userId: "agent" }));
    await own();
    expect(m.claim).toHaveBeenCalledWith({ userId: "agent", ids: ["agent"], orgId: "org-1", agentSlug: "helper", id: "automation-1", kind: "automation" });
    m.claim.mockResolvedValueOnce(false);
    await expect(own()).rejects.toThrow(/not this agent's/);
    // Another agent's slug, a person, or a worker with no principal: never a person principal named "agent".
    await expect(runAs(helperRun, () => runFor({ task: "hi", agentSlug: "other" }, { userId: "agent" }))).rejects.toThrow(/agent's own run/);
    const person = { kind: "user" as const, userId: "u1", ids: ["u1"], orgId: "org-1" };
    await expect(runAs(person, () => runFor({ task: "hi", agentSlug: "helper" }, { userId: "agent" }))).rejects.toThrow(/agent's own run/);
    await expect(runFor({ task: "hi", agentSlug: "helper" }, { userId: "agent" })).rejects.toThrow(/agent's own run/);
    expect(m.startRun).toHaveBeenCalledTimes(2);
  });

  it("another member's approval runs the card owner's continuation as the owner, only on their signed click, in their org", async () => {
    const { currentPrincipal, runAs } = await import("../acl/principal.js");
    m.startRun.mockImplementation(async () => ({ ok: true, sessionId: (currentPrincipal() as { userId: string }).userId }));
    const approver = { kind: "user" as const, userId: "dave", ids: ["dave"], orgId: "org-1" };
    const click = { deviceSignature: "dev.payload.sig", signed: { message: "msg-1", card: { action: "approve-write", values: {} } } };
    await expect(runAs(approver, () => runFor({ task: "continue" }, { userId: "carol", browser: click, ownerCardApproved: true })))
      .resolves.toEqual({ ok: true, sessionId: "carol" });
    // No signed click on the card, or not flagged as an approval: refused, nothing starts.
    await expect(runAs(approver, () => runFor({ task: "continue" }, { userId: "carol", browser: { deviceSignature: "dev.payload.sig" }, ownerCardApproved: true })))
      .rejects.toThrow(/signed click/);
    await expect(runAs(approver, () => runFor({ task: "continue" }, { userId: "carol", browser: click }))).rejects.toThrow(/may not act as another person/);
    // An approver in another org than the owner's.
    const outsider = { ...approver, orgId: "org-2" };
    await expect(runAs(outsider, () => runFor({ task: "continue" }, { userId: "carol", browser: click, ownerCardApproved: true }))).rejects.toThrow(/approver's org/);
    // A run principal never approves for someone else.
    const run = { kind: "run" as const, userId: "dave", ids: ["dave"], orgId: "org-1", sessionId: "s", agentSlug: "x" };
    await expect(runAs(run, () => runFor({ task: "continue" }, { userId: "carol", browser: click, ownerCardApproved: true }))).rejects.toThrow(/signed-in person/);
    expect(m.startRun).toHaveBeenCalledTimes(1);
  });

  it("runFor passes the browser's key and signature beside the body, never inside it", async () => {
    m.startRun.mockResolvedValue({ ok: true, sessionId: "s1" });
    const browser = { transitKey: { id: "k", publicKey: "p" }, deviceSignature: "d.p.s" };
    await runFor({ task: "hi" }, { userId: "u1", browser, background: true });
    expect(m.startRun.mock.calls[0]![0]).toMatchObject({ body: { task: "hi", userId: "u1" }, browser });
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
    const opened = await openRunStream({ task: "hi" }, { userId: "u1", background: true });
    if (!opened.ok) throw new Error("expected ok");
    expect(await drain(opened.stream)).toContain("event: done");
    expect(m.persistRunStart).toHaveBeenCalledOnce();
    expect(m.persistRunStart.mock.invocationCallOrder[0]!).toBeLessThan(m.fetchClawRunWithRetry.mock.invocationCallOrder[0]!);
    expect(m.persistUserMessage).toHaveBeenCalledOnce();
    expect(m.failRunStart).not.toHaveBeenCalled();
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

  it("openRunStream closes the run's row when the runtime refuses or can't be reached", async () => {
    m.prepareRun.mockResolvedValue(prepared());
    m.fetchClawRunWithRetry.mockResolvedValue(new Response("busy", { status: 503 }));
    await expect(openRunStream({ task: "hi" })).resolves.toEqual({ ok: false, status: 503, code: "runtime-refused", error: "busy", raw: true });
    expect(m.failRunStart).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: "s1" }), "busy");
    expect(m.persistUserMessage).not.toHaveBeenCalled();
    expect(m.cancelDataPlaneRun).toHaveBeenCalledExactlyOnceWith("s1");
  });

  it("consumeRunStream passes a refusal's text on to the page, and keeps the runtime's own reply for the log", async () => {
    const { publicError } = await import("./http.js");
    const start = () => consumeRunStream({ task: "hi" }, {}, { handlers: {} as never }).catch((err: unknown) => err);
    m.prepareRun.mockResolvedValueOnce({ ok: false, status: 403, error: "approval-required" });
    expect(publicError(await start())).toContain("approval-required");
    m.prepareRun.mockResolvedValueOnce({ ok: true, prepared: { sessionId: "s1", forwardBody: {} } });
    m.fetchClawRunWithRetry.mockResolvedValueOnce(new Response("stack at worker.ts", { status: 500 }));
    const failed = await start();
    expect(String(failed)).toContain("stack at worker.ts");
    expect(publicError(failed, "Internal error")).toBe("Internal error");
  });

  it("openRunStream ends the run at the data plane when the runtime can't be reached", async () => {
    m.prepareRun.mockResolvedValue(prepared());
    m.fetchClawRunWithRetry.mockRejectedValue(Object.assign(new Error("refused"), { code: "ECONNREFUSED" }));
    await expect(openRunStream({ task: "hi" })).resolves.toMatchObject({ ok: false, status: 502 });
    expect(m.failRunStart).toHaveBeenCalledOnce();
    expect(m.cancelDataPlaneRun).toHaveBeenCalledExactlyOnceWith("s1");
  });

  it("openRunStream ends a run whose caller cancelled while it was prepared, without a row or sending it", async () => {
    m.prepareRun.mockResolvedValue(prepared());
    await expect(openRunStream({ task: "hi" }, { signal: AbortSignal.abort() })).resolves.toMatchObject({ ok: false, status: 502 });
    expect(m.persistRunStart).not.toHaveBeenCalled();
    expect(m.fetchClawRunWithRetry).not.toHaveBeenCalled();
    expect(m.cancelDataPlaneRun).toHaveBeenCalledExactlyOnceWith("s1");
  });

  it("openRunStream starts nothing when the run's row can't be written", async () => {
    m.prepareRun.mockResolvedValue(prepared());
    m.persistRunStart.mockResolvedValueOnce(false);
    await expect(openRunStream({ task: "hi" })).resolves.toMatchObject({ ok: false, status: 503 });
    expect(m.fetchClawRunWithRetry).not.toHaveBeenCalled();
    expect(m.cancelDataPlaneRun).toHaveBeenCalledExactlyOnceWith("s1");
  });

  it("openRunStream ends the run when the connection was lost after it was sent", async () => {
    m.prepareRun.mockResolvedValue(prepared());
    m.fetchClawRunWithRetry.mockRejectedValue(new Error("socket hang up"));
    await expect(openRunStream({ task: "hi" })).resolves.toMatchObject({ ok: false, status: 502 });
    expect(m.failRunStart).toHaveBeenCalledOnce();
    expect(m.cancelDataPlaneRun).toHaveBeenCalledExactlyOnceWith("s1");
  });

  it("cancelRun stops the data-plane run only for its owner", async () => {
    m.internalFetch.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    m.findFirst.mockResolvedValueOnce({ sessionId: "s1" });
    await expect(cancelRun("s1", "u1")).resolves.toEqual({ status: 200, body: { success: true } });
    expect(m.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { sessionId: "s1", userId: { in: ["u1"] } } }));
    expect(m.cancelDataPlaneRun).toHaveBeenCalledWith("s1");

    m.findFirst.mockResolvedValueOnce(null);
    // No row: only a run whose token names the caller.
    await cancelRun("s2", "u9", ["u9", "u9-alias"]);
    expect(m.cancelDataPlaneRun).toHaveBeenLastCalledWith("s2", ["u9", "u9-alias"]);
  });

  it("cancelRun succeeds when the runtime can't be reached and the data plane ended the run", async () => {
    m.internalFetch.mockRejectedValue(new Error("refused"));
    m.findFirst.mockResolvedValue({ sessionId: "s1" });
    m.cancelDataPlaneRun.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(cancelRun("s1", "u1")).resolves.toEqual({ status: 200, body: { success: true, sessionId: "s1" } });
    await expect(cancelRun("s1", "u1")).resolves.toMatchObject({ status: 502 });
  });

  it("signs who a cancel or an interrupt is for", async () => {
    m.internalFetch.mockImplementation(async () => new Response("{}", { status: 200 }));
    m.findFirst.mockResolvedValue(null);
    await cancelRun("s1", "u1");
    await interruptRun("s1", " u2 ");
    expect(m.internalFetch.mock.calls.map(([, init]) => init.headers["x-service-assertion"])).toEqual([
      'xyne-claw POST /run/s1/cancel {"act":"u1"}',
      'xyne-claw POST /run/s1/interrupt-with-reply {"act":"u2"}',
    ]);
  });

  it("cancelRun without a user is refused before reaching the runtime", async () => {
    await expect(cancelRun("s1", " ")).resolves.toMatchObject({ status: 400 });
    expect(m.internalFetch).not.toHaveBeenCalled();
  });

  const copy = { agent: { id: "a1", orgId: "o1", slug: "helper" }, userId: "u1", conversationId: "chat-1", deviceSignature: "d.p.s" };
  const sent = () => JSON.parse(String(m.internalFetch.mock.calls.at(-1)![1].body));

  it("cloneSession asks for a chat's new branch with the turn's signature, also from a branch", async () => {
    m.internalFetch.mockImplementation(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
    expect(await cloneSession({ ...copy, source: "chat-1", target: "chat-1__branch__m2" })).toEqual({ success: true });
    expect(sent()).toEqual({
      sourceConversationId: "chat-1_helper", targetConversationId: "chat-1__branch__m2_helper", branchMode: "beforeLastUser",
      signed: { scopeToken: "scope o1/u1/a1/chat-1", deviceSignature: "d.p.s" },
    });
    await cloneSession({ ...copy, source: "chat-1__branch__m2", target: "chat-1__branch__m3" });
    expect(sent()).toMatchObject({ sourceConversationId: "chat-1__branch__m2_helper", targetConversationId: "chat-1__branch__m3_helper" });
  });

  it("cloneSession asks for a fork with the transfer to its target and the rows' references", async () => {
    m.internalFetch.mockResolvedValue(new Response(JSON.stringify({ success: true, targetExisted: true }), { status: 200 }));
    expect(await cloneSession({ ...copy, source: "chat-1", target: "chat-2", fork: { refs: ["r_1"] } })).toEqual({ success: true, targetExisted: true });
    expect(sent()).toEqual({
      sourceConversationId: "chat-1_helper", targetConversationId: "chat-2_helper", branchMode: "full",
      signed: { scopeToken: "scope o1/u1/a1/chat-1", deviceSignature: "d.p.s" },
      encryptionTransferToken: "transfer o1/u1/a1 chat-1 chat-2", refs: ["r_1"],
    });
  });

  it("waits for the bucket when a session is cleared or copied", async () => {
    m.internalFetch.mockImplementation(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
    await clearSession({ conversationId: "chat-1" });
    await cloneSession({ ...copy, source: "chat-1", target: "chat-2", fork: {} });
    expect(m.internalFetch.mock.calls.map(([url, , opts]) => [url, opts])).toEqual([
      ["http://claw.local/clear-session", { timeoutMs: 120_000 }],
      ["http://claw.local/clone-session", { timeoutMs: 120_000 }],
    ]);
  });

  it("cloneSession names a copy the person's device didn't approve as a run is named, and no other failure", async () => {
    const branch = { ...copy, source: "chat-1", target: "chat-1__branch__m2" };
    expect(await cloneSession({ ...branch, deviceSignature: undefined })).toEqual({ success: false, error: "approval-required" });
    expect(m.internalFetch).not.toHaveBeenCalled();
    for (const [status, error, shown] of [
      [403, "device-signature-required", "approval-required"],
      [403, "signature-expired", "approval-required"],
      [403, "agent-unknown", "agent-unknown"],
      [502, "signature not checked", "signature not checked"],
    ] as const) {
      m.internalFetch.mockResolvedValueOnce(new Response(JSON.stringify({ success: false, error }), { status }));
      expect(await cloneSession(branch)).toEqual({ success: false, error: shown });
    }
  });
});
