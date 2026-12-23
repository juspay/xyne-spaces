import { afterEach, describe, expect, it, vi } from "vitest";
import { runQueueConnectionOptions } from "../src/run-queue-worker.js";

describe("the run queue's Redis user", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is REDIS_USERNAME when set", () => {
    vi.stubEnv("REDIS_HOST", "redis.internal");
    vi.stubEnv("REDIS_USERNAME", "runtime");
    expect(runQueueConnectionOptions()).toMatchObject({ host: "redis.internal", username: "runtime" });
  });

  it("is left out when unset, so the server's default user is used", () => {
    vi.stubEnv("REDIS_HOST", "redis.internal");
    vi.stubEnv("REDIS_USERNAME", "");
    expect(runQueueConnectionOptions()).not.toHaveProperty("username");
  });
});
