import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();
const m = vi.hoisted(() => ({ internalFetch: vi.fn(), callbackFetch: vi.fn(), marker: vi.fn() }));
vi.mock("../src/safe-fetch.js", async (original) => ({ ...(await original<object>()), internalFetch: m.internalFetch, callbackFetch: m.callbackFetch }));
vi.mock("../src/storage.js", async (original) => ({ ...(await original<object>()), gcsDownloadResultMarker: m.marker }));

const { SERVER } = await import("../src/config.js");
const { executeRunFromPayload } = await import("../src/run-execution.js");
const { abortRunForOwnershipLoss, ensureActiveRun } = await import("../src/routes/run.js");

const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const payload = { sessionId: "s1", sessionToken: "token", userId: "u1", task: "x", callbackUrl: `${SERVER.authServiceUrl}/result` };
const run = () => executeRunFromPayload(payload);
const active = () => ensureActiveRun("s1", payload);
const callsTo = (path: string) => m.internalFetch.mock.calls.filter(([url]) => String(url).endsWith(path)).length;
const tickets = () => callsTo("/data-plane/ticket");
const answers = () => m.callbackFetch.mock.calls.map(([, init]) => JSON.parse(init.body));

it("a queued run whose ids or cwd aren't allowed is refused before anything is asked", async () => {
  m.internalFetch.mockReset();
  for (const bad of [{ piSessionConversationId: "../x" }, { idempotencyKey: "../x" }, { agentSlug: "a/b" }, { cwd: "/etc" }]) {
    expect(await executeRunFromPayload({ ...payload, ...bad })).toBe("failed");
  }
  expect(m.internalFetch).not.toHaveBeenCalled();
});

describe("a run that gets no claim ticket", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    m.internalFetch.mockReset().mockImplementation(async () => reply(503, { error: "Service authentication unavailable" }));
    m.callbackFetch.mockReset().mockImplementation(async () => reply(200));
    m.marker.mockReset().mockResolvedValue(null);
  });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ["claw-auth is unavailable", async () => reply(503, { error: "Service authentication unavailable" })],
    ["claw-auth can't be reached", async () => { throw new TypeError("fetch failed"); }],
  ])("asks again, then answers that it could not start: %s", async (_name, answer) => {
    m.internalFetch.mockImplementation(answer);
    const outcome = run();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await outcome).toBe("failed");
    expect(tickets()).toBeGreaterThan(5);
    const proofs = m.internalFetch.mock.calls.map(([, init]) => JSON.stringify(init.headers));
    expect(new Set(proofs).size).toBe(proofs.length); // claw-auth takes each signed call once
    expect(answers()).toEqual([expect.objectContaining({ sessionId: "s1", status: "failed", error: "The run could not be started. Please try again." })]);
  });

  it("answers when the data plane fails the claim itself", async () => {
    m.internalFetch.mockImplementation(async (url: string) =>
      String(url).endsWith("/data-plane/ticket")
        ? reply(200, { success: true, data: { runId: "r1", claimTicket: "t", platformCredentialRef: "", classifierCredentialRef: "" } })
        : reply(500));
    expect(await run()).toBe("failed");
    expect(callsTo("/v1/runs/claim")).toBe(1);
    // The claim carries no run proof: its service assertion names the body.
    const [, init] = m.internalFetch.mock.calls.find(([url]) => String(url).endsWith("/v1/runs/claim"))!;
    const claims = JSON.parse(Buffer.from(init.headers["x-service-assertion"].split(".")[1], "base64url").toString());
    expect(claims).toMatchObject({ aud: "xyne-claw-data-plane", htu: "/v1/runs/claim", bh: createHash("sha256").update(init.body).digest("base64url") });
    expect(answers()).toEqual([expect.objectContaining({ status: "failed" })]);
  });

  it("stays silent when another pod holds the run, or an earlier delivery finished it", async () => {
    m.internalFetch.mockImplementation(async () => reply(409, { error: "run is held by another pod or has ended" }));
    expect(await run()).toBe("failed");
    expect(tickets()).toBe(1);

    m.internalFetch.mockImplementation(async () => reply(503));
    m.marker.mockResolvedValue(Buffer.from("{}"));
    const outcome = run();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await outcome).toBe("failed");
    expect(answers()).toEqual([]);

    // Another run's marker says nothing about this one.
    m.marker.mockResolvedValue(Buffer.from(JSON.stringify({ userId: "u2" })));
    const other = run();
    await vi.advanceTimersByTimeAsync(60_000);
    await other;
    expect(answers()).toEqual([expect.objectContaining({ status: "failed" })]);
  });

  it("takes the ids of a branch, a slash command and a message", async () => {
    for (const ids of [{ piSessionConversationId: "c1__branch__m.1" }, { idempotencyKey: "slash:T1:C1:1.2" }, { idempotencyKey: "whatsapp:a:3EB0/x+y=" }]) {
      m.internalFetch.mockClear();
      const outcome = executeRunFromPayload({ ...payload, ...ids });
      await vi.advanceTimersByTimeAsync(60_000);
      await outcome;
      expect(tickets()).toBeGreaterThan(0);
    }
  });

  it("stops asking and answers cancelled once the user stops it", async () => {
    const outcome = run();
    await vi.advanceTimersByTimeAsync(4_000);
    active().userCancelled = true;
    active().abortController.abort();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await outcome).toBe("cancelled");
    expect(tickets()).toBe(2);
    expect(answers()).toEqual([expect.objectContaining({ status: "cancelled" })]);
  });

  it("answers for a new message that interrupts it, and not when this pod gave it up", async () => {
    const interrupted = run();
    await vi.advanceTimersByTimeAsync(1_000);
    active().gracefulInterruptRequested = true;
    active().abortController.abort();
    await vi.advanceTimersByTimeAsync(3_000);
    await interrupted;
    expect(answers()).toEqual([expect.objectContaining({ status: "completed", result: expect.stringContaining("new message") })]);

    m.callbackFetch.mockClear();
    const givenUp = run();
    await vi.advanceTimersByTimeAsync(1_000);
    abortRunForOwnershipLoss("s1");
    await vi.advanceTimersByTimeAsync(3_000);
    await givenUp;
    expect(answers()).toEqual([]);
  });
});
