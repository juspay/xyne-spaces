import { describe, expect, it, vi } from "vitest";
vi.mock("../logger.js", () => ({ createLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }));

describe("MCP package install environment", () => {
  it("gives npm install only allowlisted parent variables, never claw-auth's secrets", async () => {
    const { installEnv } = await import("./provision.js");
    const env = installEnv({
      PATH: "/usr/bin", HOME: "/home/clawauth", HTTPS_PROXY: "http://proxy:3128", NO_PROXY: "localhost",
      NODE_EXTRA_CA_CERTS: "/etc/ssl/ca.pem", npm_config_cache: "/home/clawauth/.npm",
      CLAW_GIT_SCOPE_PRIVATE_KEY: "x", CLAW_GIT_SCOPE_KEY_ID: "x", ENCRYPTION_KEY: "x", CLAW_SERVICE_PRIVATE_KEY: "x",
      XYNE_CLAW_S2S_KEY: "x", INTERNAL_S2S_KEY: "x", DATABASE_URL: "x", SPACES_DB_URL: "x",
      LITELLM_API_KEY: "x", REDIS_PASSWORD: "x", NPM_TOKEN: "x", MCP_STORE_ROOT: "/home/clawauth/.mcp-store",
    });
    expect(env).toEqual({
      PATH: "/usr/bin", HOME: "/home/clawauth", HTTPS_PROXY: "http://proxy:3128", NO_PROXY: "localhost",
      NODE_EXTRA_CA_CERTS: "/etc/ssl/ca.pem", npm_config_cache: "/home/clawauth/.npm",
      npm_config_update_notifier: "false",
    });
  });

  it("reads the service's own environment by default and still drops its secrets", async () => {
    const { installEnv } = await import("./provision.js");
    const before = { key: process.env["CLAW_GIT_SCOPE_PRIVATE_KEY"], path: process.env["PATH"] };
    process.env["CLAW_GIT_SCOPE_PRIVATE_KEY"] = "test-only-not-a-key";
    try {
      const env = installEnv();
      expect(env["CLAW_GIT_SCOPE_PRIVATE_KEY"]).toBeUndefined();
      expect(Object.values(env)).not.toContain("test-only-not-a-key");
      expect(env["PATH"]).toBe(before.path);
      expect(env["npm_config_update_notifier"]).toBe("false");
    } finally {
      if (before.key === undefined) delete process.env["CLAW_GIT_SCOPE_PRIVATE_KEY"];
      else process.env["CLAW_GIT_SCOPE_PRIVATE_KEY"] = before.key;
    }
  });

  it("uses the same allowlist as a running MCP child", async () => {
    const { installEnv } = await import("./provision.js");
    const { childBaseEnv } = await import("./child-env.js");
    const source = { PATH: "/usr/bin", TMPDIR: "/tmp", LANG: "C", SPACES_BACKEND_URL: "http://spaces", SECRET_THING: "x" };
    expect(installEnv(source)).toEqual({ ...childBaseEnv(source), npm_config_update_notifier: "false" });
  });
});
