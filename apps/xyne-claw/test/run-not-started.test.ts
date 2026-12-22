import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();
const m = vi.hoisted(() => ({ internalFetch: vi.fn(), callbackFetch: vi.fn() }));
vi.mock("../src/safe-fetch.js", async (original) => ({ ...(await original<object>()), ...m }));

const { SERVER } = await import("../src/config.js");
const { executeRunFromPayload } = await import("../src/run-execution.js");

const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const run = () => executeRunFromPayload({ sessionId: "s1", sessionToken: "token", userId: "u1", task: "x", callbackUrl: `${SERVER.authServiceUrl}/result` });
const tickets = () => m.internalFetch.mock.calls.filter(([url]) => String(url).endsWith("/data-plane/ticket")).length;

describe("a run that gets no claim ticket", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    m.internalFetch.mockReset();
    m.callbackFetch.mockReset().mockImplementation(async () => reply(200));
  });
  afterEach(() => { vi.useRealTimers(); });

  it("asks again, then answers that it could not start", async () => {
    m.internalFetch.mockImplementation(async () => reply(503, { error: "Service authentication unavailable" }));
    const outcome = run();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await outcome).toBe("failed");
    expect(tickets()).toBeGreaterThan(5);
    expect(m.callbackFetch).toHaveBeenCalledOnce();
    expect(JSON.parse(m.callbackFetch.mock.calls[0]![1].body)).toMatchObject({ sessionId: "s1", status: "failed" });
  });

  it("stays silent when another pod holds the run", async () => {
    m.internalFetch.mockImplementation(async () => reply(409, { error: "run is held by another pod or has ended" }));
    expect(await run()).toBe("failed");
    expect(tickets()).toBe(1);
    expect(m.callbackFetch).not.toHaveBeenCalled();
  });
});
