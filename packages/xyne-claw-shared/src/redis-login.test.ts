import { afterEach, describe, expect, it, vi } from "vitest";
import { connectRedis, onRedisToken, redisOptionsFromEnv, startRedisLogin } from "./redis-login.js";

const IAM = {
  REDIS_HOST: "redis.internal",
  REDIS_USERNAME: "claw@project.iam.gserviceaccount.com",
  REDIS_TLS: "true",
  REDIS_TLS_CA: "-----BEGIN-----\\nca\\n-----END-----",
  REDIS_IAM_AUTH: "true",
};

describe("redisOptionsFromEnv", () => {
  it("is null without a host", () => expect(redisOptionsFromEnv({})).toBeNull());

  it("leaves out what isn't set", () => {
    expect(redisOptionsFromEnv({ REDIS_HOST: "r", REDIS_TLS: "false" })).toEqual({ host: "r", port: 6379 });
  });

  it("checks the server's certificate when given its CA", () => {
    expect(redisOptionsFromEnv(IAM)?.tls).toEqual({ ca: "-----BEGIN-----\nca\n-----END-----" });
  });

  it.each(["REDIS_USERNAME", "REDIS_TLS", "REDIS_TLS_CA"])("needs %s with IAM", (name) => {
    expect(() => redisOptionsFromEnv({ ...IAM, [name]: "" })).toThrow("REDIS_IAM_AUTH needs");
  });

  it.each([IAM, { REDIS_HOST: "r" }])("refuses a password at boot", async (env) => {
    await expect(startRedisLogin({ ...env, REDIS_PASSWORD: "x" }, vi.fn())).rejects.toThrow("REDIS_PASSWORD");
  });
});

describe("logging in with IAM", () => {
  afterEach(() => vi.useRealTimers());

  it("gives every client, duplicates too, the newest token at its next connect", async () => {
    vi.useFakeTimers();
    expect(() => connectRedis({ lazyConnect: true }, IAM)).toThrow("startRedisLogin");
    let issued = "first";
    const seen: string[] = [];
    onRedisToken((token) => seen.push(token));
    await startRedisLogin(IAM, async () => issued);
    const client = connectRedis({ ...redisOptionsFromEnv(IAM), lazyConnect: true }, IAM);
    const copy = client.duplicate().duplicate({ connectionName: "worker" });
    expect([client.options.password, copy.options.password]).toEqual(["first", "first"]);
    issued = "second";
    await vi.advanceTimersByTimeAsync(60_000);
    expect([client.options.password, copy.options.password]).toEqual(["second", "second"]);
    expect(seen).toEqual(["first", "second"]);
  });

  it("asks for no token without IAM", async () => {
    const getToken = vi.fn();
    await startRedisLogin({ REDIS_HOST: "r" }, getToken);
    expect(getToken).not.toHaveBeenCalled();
  });
});
