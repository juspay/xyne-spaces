import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();
const callbackFetch = vi.hoisted(() => vi.fn());
vi.mock("../src/safe-fetch.js", async (original) => ({ ...(await original<object>()), callbackFetch }));

const { SERVER } = await import("../src/config.js");
const { abortRunForOwnershipLoss, ensureActiveRun, finishActiveRun, sendCallback } = await import("../src/routes/run.js");
const { fenceSession, unfenceSession } = await import("../src/run-ownership.js");

const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const unavailable = () => reply(503, { success: false, error: "Service authentication unavailable" });
const send = () => sendCallback(`${SERVER.authServiceUrl}/result`, "token", { sessionId: "s1", status: "completed" });

describe("sendCallback while claw-auth is unavailable", () => {
  beforeEach(() => { vi.useFakeTimers(); callbackFetch.mockReset(); });
  afterEach(() => { vi.useRealTimers(); unfenceSession("s1"); });

  it("offers the result again until it is taken", async () => {
    const start = Date.now();
    callbackFetch.mockImplementation(async () => (Date.now() - start < 120_000 ? unavailable() : reply(200)));
    const sent = send();
    await vi.advanceTimersByTimeAsync(130_000);
    expect(await sent).toBe(true);
    // claw-auth takes each signed call once, so every try signs its own.
    const proofs = callbackFetch.mock.calls.map(([, init]) => JSON.stringify(init.headers));
    expect(new Set(proofs).size).toBe(proofs.length);
  });

  it("gives up in the end", async () => {
    callbackFetch.mockImplementation(async () => unavailable());
    const sent = send();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(await sent).toBe(false);
  });

  it("stops once another pod owns the run", async () => {
    callbackFetch.mockImplementation(async () => unavailable());
    const sent = send();
    await vi.advanceTimersByTimeAsync(1_000);
    fenceSession("s1");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await sent).toBe(false);
    expect(callbackFetch).toHaveBeenCalledTimes(1);
  });

  it("tries any other server error three times", async () => {
    callbackFetch.mockImplementation(async () => reply(503, { error: "busy" }));
    const sent = send();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(await sent).toBe(false);
    expect(callbackFetch).toHaveBeenCalledTimes(3);
  });

  it("stops at the run's time limit, whose own notice still goes out", async () => {
    const active = ensureActiveRun("s1", {});
    active.abortController.abort(); // as after an answer given by a tool
    callbackFetch.mockImplementation(async () => unavailable());
    const sent = send();
    await vi.advanceTimersByTimeAsync(1_000);
    abortRunForOwnershipLoss("s1");
    const start = Date.now();
    callbackFetch.mockImplementation(async () => (Date.now() - start < 20_000 ? unavailable() : reply(200)));
    const notice = sendCallback(`${SERVER.authServiceUrl}/result`, "token", { sessionId: "s1", status: "failed" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect([await sent, await notice]).toEqual([false, true]);
    expect(JSON.parse(callbackFetch.mock.calls.at(-1)![1].body).status).toBe("failed");
    finishActiveRun("s1", active);
  });

  it("answers cancelled when the user stops the run meanwhile", async () => {
    const active = ensureActiveRun("s1", {});
    callbackFetch.mockImplementationOnce(async () => unavailable()).mockImplementation(async () => reply(200));
    const sent = sendCallback(`${SERVER.authServiceUrl}/result`, "token", { sessionId: "s1", status: "completed", result: "answer" });
    await vi.advanceTimersByTimeAsync(1_000);
    active.userCancelled = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await sent).toBe(true);
    expect(JSON.parse(callbackFetch.mock.calls[1]![1].body)).toEqual({ sessionId: "s1", status: "cancelled" });
    finishActiveRun("s1", active);
  });
});
