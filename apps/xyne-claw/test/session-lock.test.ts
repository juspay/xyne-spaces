/** The runtime's lock calls: what they carry to claw-auth, and what each answer means. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ fetch: vi.fn(), warn: vi.fn() }));
process.env["SESSION_LOCK_WAIT_MS"] = "2000";
vi.mock("../src/safe-fetch.js", () => ({ internalFetch: m.fetch }));
vi.mock("../src/logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: m.warn, error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../src/service-assertion.js", () => ({
  serviceSigningConfigured: () => true,
  serviceAuthHeaders: (_m: string, _u: string, o: { sessionToken?: string }) => (o.sessionToken ? { "x-session-token": o.sessionToken } : {}),
}));

const { acquireSessionLock, refreshSessionLock, SessionLockedError, SessionLockRefusedError } = await import("../src/session-lock.js");
const { withRunSessionToken } = await import("../src/run-credentials.js");
const REFUSED = { success: false, error: "Not found" }; // claw-auth's acl/guard.ts
const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

beforeEach(() => vi.clearAllMocks());

describe("session lock client", () => {
  it("asks for the lock with the current run's token", async () => {
    m.fetch.mockResolvedValue(reply(200, { acquired: true }));
    expect(await withRunSessionToken("tok-1", () => acquireSessionLock("conv-1_helper"))).toBe(true);
    const [url, init] = m.fetch.mock.calls[0]!;
    expect(url).toMatch(/\/internal\/sessions\/lock\/conv-1_helper$/);
    expect(init.headers).toMatchObject({ "x-session-token": "tok-1" });
  });

  it("fails at once, not as a locked session to wait for, when the session isn't the run's", async () => {
    m.fetch.mockResolvedValue(reply(404, REFUSED));
    const err = await acquireSessionLock("conv-2_helper").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionLockRefusedError);
    expect(err).not.toBeInstanceOf(SessionLockedError);
    expect(m.fetch).toHaveBeenCalledTimes(1);
  });

  it("tries again after a 404 that isn't claw-auth's refusal", async () => {
    m.fetch.mockResolvedValueOnce(new Response("<h1>no route</h1>", { status: 404 })).mockResolvedValueOnce(reply(200, { acquired: true }));
    expect(await acquireSessionLock("conv-1_helper")).toBe(true);
  });

  it("waits for a lock another pod holds", async () => {
    m.fetch.mockResolvedValueOnce(reply(200, { acquired: false })).mockResolvedValueOnce(reply(200, { acquired: true }));
    expect(await acquireSessionLock("conv-1_helper")).toBe(true);
  });

  it("logs a refresh that didn't extend the lock", async () => {
    m.fetch.mockResolvedValueOnce(reply(200, { refreshed: true }));
    await refreshSessionLock("conv-1_helper");
    expect(m.warn).not.toHaveBeenCalled();
    m.fetch.mockResolvedValueOnce(reply(404)).mockResolvedValueOnce(reply(200, { refreshed: false })).mockRejectedValueOnce(new Error("down"));
    for (let i = 0; i < 3; i++) await refreshSessionLock("conv-1_helper");
    expect(m.warn).toHaveBeenCalledTimes(3);
  });
});
