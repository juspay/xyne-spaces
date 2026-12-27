import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One Redis for every connection: what a subscription hears, and what was sent as it was sent. */
const redis = vi.hoisted(() => ({ subs: [] as Array<{ channels: string[]; on: import("node:events").EventEmitter }>, sent: [] as Array<{ channel: string; raw: string }> }));
vi.mock("../config.js", () => ({ CONFIG: { sessionSigningKey: Buffer.from(randomBytes(32)) } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
const deliver = (channel: string, raw: string) => {
  for (const { channels, on } of redis.subs) {
    for (const c of channels) {
      if (c === channel) on.emit("message", channel, raw);
      else if (c.endsWith("*") && channel.startsWith(c.slice(0, -1))) on.emit("pmessage", c, channel, raw);
    }
  }
};
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      publish: async (channel: string, raw: string) => (redis.sent.push({ channel, raw }), deliver(channel, raw), 1),
      duplicate: () => {
        const sub = { channels: [] as string[], on: new EventEmitter() };
        redis.subs.push(sub);
        const listen = async (...channels: string[]) => sub.channels.push(...channels);
        return Object.assign(sub.on, { subscribe: listen, psubscribe: listen, disconnect: vi.fn(), quit: async () => "OK" });
      },
    }),
  },
}));
const mcp = vi.hoisted(() => ({ restarted: [] as unknown[], evicted: [] as unknown[] }));
vi.mock("../mcp/runner.js", () => ({
  MCP_EVICT_CHANNEL: "sealed:claw:mcp:evict",
  restartMcpServers: async (serverType?: string) => void mcp.restarted.push(serverType ?? "all"),
  evictSessionLocal: async (...who: unknown[]) => void mcp.evicted.push(who),
}));

const { EVENT_WINDOW_MS, eventReader, sealEvent } = await import("./channel-events.js");
const { publishLiveEvent, subscribeLive } = await import("./live-conversation-bus.js");
const { onArtifacts, onPageCall, signalArtifacts, signalPageCall } = await import("./panel-signals.js");
const { onDeviceWake, wakeDevice } = await import("./device-push.js");
const { broadcastMcpRestart, startMcpRestartListener } = await import("./mcp-restart-signal.js");
const { publishControl, subscribeControl } = await import("../surfaces/messaging/placement.js");
const { CONTROL_CHANNEL } = await import("../surfaces/messaging/const.js");

const settle = () => new Promise((resolve) => setImmediate(resolve));
beforeEach(() => void (redis.sent.length = 0));
afterEach(() => vi.useRealTimers());

describe("a channel's messages", () => {
  it("arrive as they were sent, and are not readable on the way", () => {
    const raw = sealEvent("ch", { text: "the answer" });
    expect(raw).not.toContain("answer");
    expect(eventReader()("ch", raw)).toEqual({ text: "the answer" });
  });

  it("are taken once by a subscription, and by every subscription", () => {
    const raw = sealEvent("ch", 1);
    const [one, two] = [eventReader(), eventReader()];
    expect([one("ch", raw), one("ch", raw), two("ch", raw)]).toEqual([1, undefined, 1]);
    // The same content sent again is another message.
    expect(one("ch", sealEvent("ch", 1))).toBe(1);
  });

  it("are ignored when plain, from another channel or changed", () => {
    const read = eventReader();
    const raw = sealEvent("ch", 1);
    const other = raw.slice(0, -2) + (raw.endsWith("AA") ? "BB" : "AA");
    for (const [channel, message] of [["ch", "1"], ["ch", JSON.stringify({ id: "x", at: Date.now(), value: 1 })], ["ch-2", raw], ["ch", other]] as const) {
      expect(read(channel, message)).toBeUndefined();
    }
    expect(read("ch", raw)).toBe(1);
  });

  it("are ignored outside the window, and never taken twice inside it", () => {
    expect(EVENT_WINDOW_MS).toBe(60_000);
    vi.useFakeTimers();
    const t0 = Date.now();
    const read = eventReader();
    const raw = sealEvent("ch", 1);
    vi.setSystemTime(t0 - EVENT_WINDOW_MS);
    expect(read("ch", raw)).toBe(1);
    vi.setSystemTime(t0 + EVENT_WINDOW_MS);
    expect(read("ch", raw)).toBeUndefined();
    expect(eventReader()("ch", raw)).toBe(1);
    vi.setSystemTime(t0 + EVENT_WINDOW_MS + 1);
    expect(eventReader()("ch", raw)).toBeUndefined();
    vi.setSystemTime(t0 - EVENT_WINDOW_MS - 1);
    expect(eventReader()("ch", raw)).toBeUndefined();
  });
});

describe("claw-auth's own channels", () => {
  /** Sends through `send`, then sends it again as it was and in plain: only the first counts. */
  async function once(send: () => unknown, heard: unknown[], expected: unknown, plain: { channel: string; raw: string }) {
    await settle();
    heard.length = 0;
    await send();
    await settle();
    expect(redis.sent).toHaveLength(1);
    expect(heard).toEqual([expected]);
    const [{ channel, raw }] = redis.sent as [{ channel: string; raw: string }];
    expect(channel).toBe(`sealed:${plain.channel}`);
    expect(raw.startsWith("n1.")).toBe(true);
    deliver(channel, raw);
    deliver(channel, plain.raw);
    deliver(plain.channel, plain.raw);
    await settle();
    expect(heard).toEqual([expected]);
  }

  it("carries live events of a conversation", async () => {
    const heard: unknown[] = [];
    subscribeLive("conv-1", (e) => heard.push(e));
    const event = { type: "done" as const, conversationId: "conv-1", userId: "u", status: "completed", ts: 1 };
    await once(() => publishLiveEvent("conv-1", event), heard, event, { channel: "claw:live:conv-1", raw: JSON.stringify(event) });
  });

  it("signals page calls and artifacts", async () => {
    const heard: unknown[] = [];
    onPageCall("run-1", () => heard.push("page"));
    onArtifacts("conv-1", () => heard.push("artifacts"));
    await once(() => signalPageCall("run-1"), heard, "page", { channel: "claw:page-panel:wake:run-1", raw: "1" });
    redis.sent.length = 0;
    await once(() => signalArtifacts("conv-1"), heard, "artifacts", { channel: "claw:page-panel:artifacts:conv-1", raw: "1" });
  });

  it("wakes a device", async () => {
    const heard: unknown[] = [];
    onDeviceWake("dev-1", () => heard.push("wake"));
    await once(() => wakeDevice("dev-1"), heard, "wake", { channel: "claw:device-push:dev-1", raw: "wake" });
  });

  it("restarts and evicts MCP servers", async () => {
    startMcpRestartListener();
    await once(() => broadcastMcpRestart(), mcp.restarted, "all", { channel: "claw:mcp:restart", raw: "{}" });
    redis.sent.length = 0;
    await once(() => broadcastMcpRestart("github"), mcp.restarted, "github", { channel: "claw:mcp:restart", raw: "{}" });
    const evict = "sealed:claw:mcp:evict";
    deliver(evict, JSON.stringify({ userId: "u", serverType: "github" }));
    deliver(evict, sealEvent(evict, { userId: "u", serverType: "github", agentSlug: "helper" }));
    expect(mcp.evicted).toEqual([["u", "github", "helper"]]);
  });

  it("tells the pods about a messaging account", async () => {
    const heard: unknown[] = [];
    subscribeControl((m) => heard.push(m));
    const message = { op: "logout" as const, accountId: "acc-1" };
    await once(() => publishControl(message), heard, message, { channel: CONTROL_CHANNEL.slice("sealed:".length), raw: JSON.stringify(message) });
  });
});
