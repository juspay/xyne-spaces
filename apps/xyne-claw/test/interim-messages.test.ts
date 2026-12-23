import { afterEach, describe, expect, it, vi } from "vitest";

// A progress URL is only posted to on claw-auth's origin (config.ts isAllowedCallbackUrl).
vi.hoisted(() => { process.env["XYNE_CLAW_AUTH_URL"] = "http://auth"; });

import { endedInToolCalls, pushInterimMessage } from "../src/agent.js";
import { OPTIMIZATIONS } from "../src/optimizations.js";

afterEach(() => vi.unstubAllGlobals());

describe("pushInterimMessage", () => {
  it("posts the turn's text to the progress endpoint as an interim message", async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    pushInterimMessage("http://auth/progress", "sess-1", "2 of your 3 PRs have failing CI");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("http://auth/progress");
    const init = fetchMock.mock.calls[0]?.[1] as { body: string };
    expect(JSON.parse(init.body)).toEqual({ sessionId: "sess-1", kind: "interim", text: "2 of your 3 PRs have failing CI" });
  });

  it("does not post to a progress URL on another origin", async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    pushInterimMessage("http://elsewhere/progress", "sess-1", "hi");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caps very long text and skips runs without an HTTP progress endpoint", async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    pushInterimMessage("http://auth/progress", "sess-1", "x".repeat(5_000));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body).text).toHaveLength(1_500);
    pushInterimMessage(undefined as never, "sess-1", "hi");
    pushInterimMessage({ invocation: vi.fn() } as never, "sess-1", "hi");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fires on the stop reason pi actually reports for a tool-calling turn", () => {
    // pi-ai's StopReason is "toolUse"; matching only "tool_use" meant no
    // interim line was ever sent.
    expect(endedInToolCalls("toolUse")).toBe(true);
    expect(endedInToolCalls("tool_use")).toBe(true);
    expect(endedInToolCalls("stop")).toBe(false);
    expect(endedInToolCalls("aborted")).toBe(false);
    expect(endedInToolCalls(undefined)).toBe(false);
  });

  it("is off unless a run asks for it", () => {
    expect(OPTIMIZATIONS.interim_messages.defaultOn).toBe(false);
  });
});
