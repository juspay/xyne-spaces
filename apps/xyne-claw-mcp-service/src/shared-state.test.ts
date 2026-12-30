import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { memoryClaimOnce, parseClose, redisOptionsFromEnv, redisSharedState } from "./shared-state.js";

/** One Redis as several pods see it. */
function fakeRedis() {
  const keys = new Map<string, string>();
  const subscribers: EventEmitter[] = [];
  const connection = () => {
    const events = new EventEmitter();
    return Object.assign(events, {
      set: vi.fn(async (key: string, value: string) => (keys.has(key) ? null : (keys.set(key, value), "OK"))),
      get: vi.fn(async (key: string) => keys.get(key) ?? null),
      publish: vi.fn(async (channel: string, raw: string) => subscribers.map((s) => s.emit("message", channel, raw)).length),
      subscribe: vi.fn(async () => subscribers.push(events)),
      disconnect: vi.fn(),
    });
  };
  const pod = () => {
    const commands = connection();
    return { commands, ...redisSharedState(commands as never, connection() as never) };
  };
  return { pod, keys };
}

describe("claims", () => {
  it("are taken once across pods, for the time given", async () => {
    const redis = fakeRedis();
    const [a, b] = [redis.pod(), redis.pod()];
    expect([await a.claimOnce("j1", 150_000), await b.claimOnce("j1", 150_000), await b.claimOnce("j2", 150_000)]).toEqual(["fresh", "replay", "fresh"]);
    expect(a.commands.set).toHaveBeenCalledWith("claw-mcp:assertion:j1", expect.any(String), "PX", 150_000, "NX");
  });

  it("are fresh when the command was sent again after its answer was lost", async () => {
    const redis = fakeRedis();
    const pod = redis.pod();
    pod.commands.set.mockImplementationOnce(async (key, value) => (redis.keys.set(key, value), null));
    expect(await pod.claimOnce("j1", 1_000)).toBe("fresh");
  });

  it("are unavailable when Redis fails", async () => {
    const pod = fakeRedis().pod();
    pod.commands.set.mockRejectedValue(new Error("Command timed out"));
    expect([await pod.claimOnce("j1", 1_000), await pod.claimOnce("j1", 1_000)]).toEqual(["unavailable", "unavailable"]);
  });

  it("without Redis are taken once in this process, until they expire", async () => {
    const claim = memoryClaimOnce();
    expect([await claim("j1", 1_000), await claim("j1", 1_000), await claim("j2", -1), await claim("j2", 1_000)]).toEqual(["fresh", "replay", "fresh", "fresh"]);
  });
});

describe("closes", () => {
  it("reach every other pod, not the one that sent them", async () => {
    const redis = fakeRedis();
    const [a, b] = [redis.pod(), redis.pod()];
    const [closeA, closeB] = [vi.fn(async () => 0), vi.fn(async () => 0)];
    a.onClose(closeA);
    b.onClose(closeB);
    await a.announceClose({ evict: { scopedKeys: ["u1:github"], prefixes: [] } });
    await a.announceClose({ restart: {} });
    expect(closeB.mock.calls).toEqual([[{ evict: { scopedKeys: ["u1:github"], prefixes: [] } }], [{ restart: {} }]]);
    expect(closeA).not.toHaveBeenCalled();
  });

  it("are ignored when malformed", () => {
    for (const raw of ["", "{}", "null", '{"restart":{}}', '{"from":"a"}', '{"from":"a","restart":true}', '{"from":"a","restart":{"serverType":5}}', '{"from":"a","evict":{"scopedKeys":[""],"prefixes":[]}}']) {
      expect(parseClose(raw), raw).toBeNull();
    }
  });
});

it("logs the code of a Redis refusal, not its text", () => {
  const written: string[] = [];
  const { _stdout } = console as unknown as { _stdout: NodeJS.WriteStream };
  const spy = vi.spyOn(_stdout, "write").mockImplementation((chunk) => (written.push(String(chunk)), true));
  try {
    const commands = Object.assign(new EventEmitter(), { set: vi.fn(), get: vi.fn(), publish: vi.fn(), subscribe: vi.fn(), disconnect: vi.fn() });
    redisSharedState(commands as never, commands as never);
    commands.emit("error", Object.assign(new Error("WRONGPASS invalid username-password pair"), { name: "ReplyError" }));
  } finally {
    spy.mockRestore();
  }
  expect(written.join("")).toContain("[redis] commands: WRONGPASS");
  expect(written.join("")).not.toContain("username");
});

describe("redisOptionsFromEnv", () => {
  it("is null without a host, and takes the usual settings", () => {
    expect(redisOptionsFromEnv({})).toBeNull();
    expect(redisOptionsFromEnv({ REDIS_HOST: "r", REDIS_USERNAME: "mcp", REDIS_TLS: "true" })).toMatchObject({ host: "r", port: 6379, username: "mcp", tls: {} });
    expect(redisOptionsFromEnv({ REDIS_HOST: "r", REDIS_TLS: "false" })).not.toHaveProperty("tls");
  });

  it("leaves the login to the IAM hook, which needs a CA", () => {
    const env = { REDIS_HOST: "r", REDIS_USERNAME: "mcp", REDIS_PASSWORD: "p", REDIS_TLS: "true" };
    expect(redisOptionsFromEnv({ ...env, REDIS_IAM_AUTH: "false" })).toMatchObject({ username: "mcp", password: "p" });
    expect(() => redisOptionsFromEnv({ ...env, REDIS_IAM_AUTH: "true" })).toThrow("REDIS_TLS_CA");
    const iam = redisOptionsFromEnv({ ...env, REDIS_IAM_AUTH: "true", REDIS_TLS_CA: Buffer.from("-----BEGIN CERTIFICATE-----").toString("base64") });
    expect(iam).toMatchObject({ host: "r" });
    expect(iam).not.toHaveProperty("username");
    expect(iam).not.toHaveProperty("password");
  });
});
