import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { currentPrincipal, runAs, type Principal } from "../acl/principal.js";

/**
 * The pod-wide Redis subscribers (panel signals, live bus, device push) are opened lazily by the
 * first request that listens. They must not run as that request: the connection is created with
 * no principal, and each listener runs as the request that registered it, whichever request (or
 * none) the message arrives under.
 */

vi.hoisted(async () => {
  const { randomBytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= randomBytes(32).toString("hex");
});
const subs = vi.hoisted(() => [] as Array<{ createdAs: unknown; emitter: import("node:events").EventEmitter }>);

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../redis.js", async () => {
  const { currentPrincipal: who } = await import("../acl/principal.js");
  return {
    redisService: {
      getConnection: () => ({
        publish: vi.fn(async () => 1),
        duplicate: () => {
          const emitter = Object.assign(new EventEmitter(), { psubscribe: vi.fn(async () => 1), subscribe: vi.fn(async () => 1), disconnect: vi.fn() });
          subs.push({ createdAs: who(), emitter });
          return emitter;
        },
      }),
    },
  };
});

const { sealEvent } = await import("./channel-events.js");
const { inRootContext } = await import("./root-context.js");
const { onPageCall } = await import("./panel-signals.js");
const { subscribeLive } = await import("./live-conversation-bus.js");
const { onDeviceWake } = await import("./device-push.js");

const A: Principal = { kind: "user", userId: "a", ids: ["a"], orgId: "org-1" };
const B: Principal = { kind: "user", userId: "b", ids: ["b"], orgId: "org-1" };
const PAGE = "sealed:claw:page-panel:wake:run-1";
const LIVE = "sealed:claw:live:conv-1";
const DEVICE = "sealed:claw:device-push:dev-1";

describe("inRootContext", () => {
  it("runs with no principal, even when called inside a request", () => {
    expect(runAs(A, () => inRootContext(() => currentPrincipal()))).toBeUndefined();
  });
});

describe("pod-wide subscribers", () => {
  it("are created with no principal, and each listener runs as the request that registered it", async () => {
    const seen: Array<[string, unknown]> = [];
    runAs(A, () => {
      onPageCall("run-1", () => seen.push(["page", currentPrincipal()]));
      subscribeLive("conv-1", () => seen.push(["live", currentPrincipal()]));
      onDeviceWake("dev-1", () => seen.push(["device", currentPrincipal()]));
    });
    expect(subs).toHaveLength(3);
    expect(subs.map((s) => s.createdAs)).toEqual([undefined, undefined, undefined]);

    // Messages arrive in whatever context the socket fires in: here, another person's request.
    runAs(B, () => {
      for (const { emitter } of subs) {
        emitter.emit("pmessage", "*", PAGE, sealEvent(PAGE, 1));
        emitter.emit("pmessage", "*", LIVE, sealEvent(LIVE, { type: "done" }));
        emitter.emit("pmessage", "*", DEVICE, sealEvent(DEVICE, "wake"));
      }
    });
    expect(seen.map(([kind]) => kind).sort()).toEqual(["device", "live", "page"]);
    for (const [, p] of seen) expect(p).toBe(A);
  });
});
