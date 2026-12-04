import { describe, expect, it } from "vitest";
import { installEnv } from "../src/mcp-provision.js";

describe("runtime MCP package install environment", () => {
  it("gives npm install only the allowed settings, never the runtime's secrets", () => {
    const env = installEnv({
      PATH: "/usr/bin", HOME: "/home/claw", HTTPS_PROXY: "http://proxy:3128", NO_PROXY: "localhost",
      NODE_EXTRA_CA_CERTS: "/etc/ssl/ca.pem", npm_config_cache: "/home/claw/.npm",
      CLAW_RUNTIME_PRIVATE_KEY: "x", CLAW_RUNTIME_KEY_ID: "x", LITELLM_API_KEY: "x", REDIS_PASSWORD: "x",
      REDIS_URL: "x", DATABASE_URL: "x", NPM_TOKEN: "x", OPENAI_API_KEY: "x", ANTHROPIC_API_KEY: "x",
      KATA_ROUTER_URL: "http://router", MCP_STORE_ROOT: "/data/.mcp-store",
    });
    expect(env).toEqual({
      PATH: "/usr/bin", HOME: "/home/claw", HTTPS_PROXY: "http://proxy:3128", NO_PROXY: "localhost",
      NODE_EXTRA_CA_CERTS: "/etc/ssl/ca.pem", npm_config_cache: "/home/claw/.npm",
      npm_config_update_notifier: "false",
    });
  });

  it("reads the runtime's own environment by default and still drops what is not allowed", () => {
    const names = ["CLAW_RUNTIME_PRIVATE_KEY", "SOME_OTHER_SECRET_FOR_TEST"];
    const before = names.map((name) => process.env[name]);
    for (const name of names) process.env[name] = "test-only-not-a-key";
    try {
      const env = installEnv();
      for (const name of names) expect(env[name]).toBeUndefined();
      expect(Object.values(env)).not.toContain("test-only-not-a-key");
      expect(env["PATH"]).toBe(process.env["PATH"]);
      expect(env["npm_config_update_notifier"]).toBe("false");
    } finally {
      names.forEach((name, i) => {
        if (before[i] === undefined) delete process.env[name];
        else process.env[name] = before[i];
      });
    }
  });
});
