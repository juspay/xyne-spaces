import { afterEach, describe, expect, it } from "vitest";
import { CONFIG } from "./config.js";
import { redisService } from "./redis.js";

describe("the Redis user", () => {
  const before = CONFIG.redisUsername;
  const setUser = (name: string | undefined) => Object.assign(CONFIG, { redisUsername: name });
  afterEach(() => setUser(before));

  it("is REDIS_USERNAME when set", () => {
    setUser("claw-auth");
    expect(redisService.getRedisConfig()).toMatchObject({ username: "claw-auth" });
  });

  it("is left out when unset, so the server's default user is used", () => {
    setUser(undefined);
    expect(redisService.getRedisConfig()).not.toHaveProperty("username");
  });
});
