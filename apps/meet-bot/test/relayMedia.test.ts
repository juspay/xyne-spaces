import type { BrowserContext, Page } from "playwright";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { relayHost, RelayMedia } from "../src/relayMedia.js";

const access = { url: "turn:10.0.0.7:3023?transport=tcp", username: "u", credential: "c", fingerprint: "AA:BB" };

/** The gateway's end of the WebSocket. */
class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static last: FakeSocket;
  readyState = FakeSocket.OPEN;
  readonly sent: unknown[] = [];

  constructor(readonly url: string) {
    super();
    FakeSocket.last = this;
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }

  send(text: string): void {
    this.sent.push(JSON.parse(text));
    if (this.sent.length === 1) this.answer(access);
  }

  answer(message: unknown): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
  }

  close(): void {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

/** A page or browser context that keeps what the bot exposes to it. */
function fakePage() {
  const bindings = new Map<string, (...args: unknown[]) => void>();
  const scripts: string[] = [];
  const page = {
    mainFrame: () => "main",
    evaluate: vi.fn(async () => undefined),
    exposeBinding: async (name: string, callback: (...args: unknown[]) => void) => void bindings.set(name, callback),
    addInitScript: async ({ content }: { content: string }) => void scripts.push(content),
  };
  const call = (name: string, frame: string, ...args: unknown[]) => bindings.get(name)!({ page, frame }, ...args);
  return { page, scripts, call };
}

const open = () => new RelayMedia("call-1", { meetTicket: async () => "sealed" }, "ws://gateway:3023/meet");

describe("RelayMedia", () => {
  beforeEach(() => vi.stubGlobal("WebSocket", FakeSocket));
  afterEach(() => vi.unstubAllGlobals());

  it("shows its ticket, and has Chrome reach the relay without the proxy", async () => {
    expect(await open().prepare()).toEqual(["10.0.0.7"]);
    expect(FakeSocket.last.url).toBe("ws://gateway:3023/meet");
    expect(FakeSocket.last.sent).toEqual([{ ticket: "sealed" }]);
    expect(relayHost("turn:[fd00::7]:3023?transport=tcp")).toBe("[fd00::7]");
  });

  it("passes on what Meet's page says, and nothing the frames in it say", async () => {
    const media = open();
    await media.prepare();
    const { page, scripts, call } = fakePage();
    await media.install(page as unknown as BrowserContext);
    expect(scripts[0]).toContain(`window.__xyneRelay = ${JSON.stringify(access)};`);
    await media.start(page as unknown as Page);
    call("__xyneRelaySignal", "main", { chrome: ["AA"] });
    call("__xyneRelaySignal", "embedded", { chrome: ["evil"] });
    call("__xyneSpeaker", "main", "p1", "Asha");
    call("__xyneSpeaker", "embedded", "p2", "Evil");
    call("__xyneSpeaker", "main", "p3", null);
    call("__xynePeople", "main", ["Asha", 7]);
    expect(FakeSocket.last.sent.slice(1)).toEqual([
      { signal: { chrome: ["AA"] } },
      { speaker: { id: "p1", name: "Asha" } },
      { speaker: null },
      { people: ["Asha"] },
    ]);
  });

  it("counts what the gateway heard since the last look, and notices when it is gone", async () => {
    const media = open();
    await media.prepare();
    FakeSocket.last.answer({ audioPackets: 50 });
    expect(media.stats()).toEqual({ relayedPackets: 50 });
    FakeSocket.last.answer({ audioPackets: 80 });
    expect(media.stats()).toEqual({ relayedPackets: 30 });
    expect(media.lost).toBeNull();
    FakeSocket.last.close();
    expect(media.lost).toBe("relay_disconnected");
  });

  it("fails when the gateway refuses the ticket", async () => {
    vi.spyOn(FakeSocket.prototype, "answer").mockImplementationOnce(function (this: FakeSocket) {
      this.close();
    });
    await expect(open().prepare()).rejects.toThrow("The gateway refused the meeting");
  });
});
