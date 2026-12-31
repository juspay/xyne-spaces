import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../src/config.js";
import type { MeetState } from "../src/meetPage.js";
import { NoRunnerError } from "../src/runner.js";
import { endReasonFor, MAX_STATUS_MESSAGE, MeetSession, statusMessage, type SessionBackend } from "../src/session.js";

const inCall: MeetState = {
  inCall: true,
  nameInput: false,
  blocked: false,
  denied: false,
  notAdmitted: false,
  removed: false,
  ended: false,
  notFound: false,
  participants: 3,
  aloneMessage: false,
  speaker: null,
  mediaLost: null,
};
const limits = { aloneTimeoutMs: 120_000, nobodyJoinedTimeoutMs: 900_000, maxMeetingMs: 4 * 3_600_000 };
const tracker = () => ({ outOfCallPolls: 0, aloneSince: null as number | null, startedAt: 0 });

describe("endReasonFor", () => {
  it("keeps going during a normal meeting", () => {
    expect(endReasonFor(inCall, tracker(), 60_000, limits)).toBeNull();
  });

  it("leaves when removed or the meeting ends", () => {
    for (const [notice, reason] of [["removed", "removed"], ["ended", "meeting_ended"]] as const) {
      const t = tracker();
      expect(endReasonFor({ ...inCall, inCall: false, [notice]: true }, t, 1, limits)).toBeNull();
      expect(endReasonFor({ ...inCall, inCall: false, [notice]: true }, t, 2, limits)).toBe(reason);
    }
  });

  it("stays when someone only makes the page say it is over, or that nobody is here", () => {
    const t = { ...tracker(), othersSeen: true };
    const claimed = { ...inCall, removed: true, ended: true, aloneMessage: true };
    for (let i = 0; i < 100; i++) expect(endReasonFor(claimed, t, i * 2_000, limits)).toBeNull();
  });

  it("needs several polls without the call UI before calling it left", () => {
    const t = tracker();
    const out = { ...inCall, inCall: false };
    for (let i = 0; i < 4; i++) expect(endReasonFor(out, t, i, limits)).toBeNull();
    expect(endReasonFor(out, t, 5, limits)).toBe("left_call");
  });

  it("leaves after being alone for the timeout, and resets when someone returns", () => {
    const t = tracker();
    const alone = { ...inCall, participants: 1 };
    expect(endReasonFor(alone, t, 1_000, limits)).toBeNull();
    expect(endReasonFor(inCall, t, 60_000, limits)).toBeNull();
    expect(endReasonFor(alone, t, 70_000, limits)).toBeNull();
    expect(endReasonFor(alone, t, 190_000, limits)).toBe("alone");
  });

  it("waits longer for the first person than after everyone has left", () => {
    const t = tracker();
    const alone = { ...inCall, participants: 1 };
    expect(endReasonFor(alone, t, 0, limits)).toBeNull();
    expect(endReasonFor(alone, t, 5 * 60_000, limits)).toBeNull();
    expect(endReasonFor(alone, t, limits.nobodyJoinedTimeoutMs, limits)).toBe("nobody_joined");
  });

  it("treats Meet's empty-meeting message as alone even when tiles can't be counted", () => {
    const t = { ...tracker(), othersSeen: true };
    const alone = { ...inCall, participants: 0, aloneMessage: true };
    expect(endReasonFor(alone, t, 1_000, limits)).toBeNull();
    expect(endReasonFor(alone, t, 1_000 + limits.aloneTimeoutMs, limits)).toBe("alone");
  });

  it("doesn't treat an unknown participant count as alone", () => {
    expect(endReasonFor({ ...inCall, participants: 0 }, tracker(), 10 * 60_000, limits)).toBeNull();
  });

  it("stops when the audio can no longer be transcribed or the meeting runs too long", () => {
    expect(endReasonFor({ ...inCall, mediaLost: "relay_disconnected" }, tracker(), 1, limits)).toBe("relay_disconnected");
    expect(endReasonFor(inCall, tracker(), limits.maxMeetingMs, limits)).toBe("max_duration");
  });
});

describe("statusMessage", () => {
  it("passes short messages through", () => {
    expect(statusMessage("Chrome could not start")).toBe("Chrome could not start");
  });

  it("cuts long ones (a Chrome launch log runs to thousands of characters) to the backend's limit", () => {
    const cut = statusMessage("x".repeat(5_000));
    expect(cut).toHaveLength(MAX_STATUS_MESSAGE);
    expect(cut.endsWith("…")).toBe(true);
  });
});

describe("MeetSession", () => {
  // A relay that accepts the ticket.
  class RelaySocket extends EventTarget {
    static readonly OPEN = 1;
    readyState = 1;
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    send() {
      const access = { url: "turn:10.0.0.7:3024?transport=tcp", username: "u", credential: "c", fingerprint: "AA" };
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(access) }));
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    }
  }
  beforeEach(() => void vi.stubGlobal("WebSocket", RelaySocket));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const config = { ...limits, sso: {}, meetRelayUrl: "ws://relay", waitingRoomTimeoutMs: 600_000, botDisplayName: "Bot" } as unknown as Config;
  const request = { sessionId: "call-1", meetingUrl: "https://meet.google.com/abc-defg-hij" };
  const backend = (leave = () => false) => ({
    meetTicket: async () => "sealed",
    reportStatus: vi.fn<SessionBackend["reportStatus"]>(async () => ({ leave: leave() })),
  });
  /** A Chrome whose page never answers, until the browser is given back. */
  function hungBrowser() {
    let fail = (_: Error) => {};
    const hung = new Promise<never>((_resolve, reject) => (fail = reject));
    hung.catch(() => undefined);
    const context = { browser: () => null, exposeBinding: async () => {}, addInitScript: async () => {}, newPage: () => hung };
    return { context: context as never, giveBack: vi.fn(() => fail(new Error("Target closed"))) };
  }
  const reports = (b: ReturnType<typeof backend>) => b.reportStatus.mock.calls.map(([event]) => event);

  it("goes where the relay is, and says it is busy when no browser is free", async () => {
    const b = backend();
    const borrow = vi.fn(async () => Promise.reject(new NoRunnerError("Every browser is in a meeting")));
    await new MeetSession(request, config, b, borrow).run();
    expect(borrow).toHaveBeenCalledWith(config, "call-1", "10.0.0.7");
    expect(reports(b).at(-1)).toMatchObject({ status: "failed", reason: "bot_busy" });
  });

  it("leaves when the backend says so, even from a page that hangs", async () => {
    vi.useFakeTimers();
    let stopped = false;
    const b = backend(() => stopped);
    const browser = hungBrowser();
    const done = new MeetSession(request, config, b, async () => browser).run();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(reports(b).filter(({ status }) => status === "joining").length).toBeGreaterThan(2);
    stopped = true;
    await vi.advanceTimersByTimeAsync(36_000);
    await done;
    expect(browser.giveBack).toHaveBeenCalled();
    expect(reports(b).at(-1)).toEqual({ status: "ended", reason: "cancelled" });
  });

  it("never outlasts its time, whatever the page does", async () => {
    vi.useFakeTimers();
    const b = backend();
    const browser = hungBrowser();
    const done = new MeetSession(request, config, b, async () => browser).run();
    await vi.advanceTimersByTimeAsync(limits.maxMeetingMs + 16 * 60_000);
    await done;
    expect(reports(b).at(-1)).toEqual({ status: "ended", reason: "max_duration" });
  });
});
