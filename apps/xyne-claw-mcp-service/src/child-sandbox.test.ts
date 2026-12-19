import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { childSandboxFromEnv, sandboxed } from "./child-sandbox.js";

const bwrap = { mode: "bwrap" as const, bwrap: "/usr/bin/bwrap" };

describe("stdio MCP servers in a sandbox each", () => {
  it("is off unless MCP_CHILD_SANDBOX=bwrap, and refuses an unknown mode", () => {
    expect(childSandboxFromEnv({})).toEqual({ mode: "off", bwrap: "/usr/bin/bwrap" });
    expect(childSandboxFromEnv({ MCP_CHILD_SANDBOX: "BWRAP", MCP_BWRAP_PATH: "/opt/bwrap" })).toEqual({ mode: "bwrap", bwrap: "/opt/bwrap" });
    expect(() => childSandboxFromEnv({ MCP_CHILD_SANDBOX: "yes" })).toThrow(/bwrap/);
    expect(sandboxed(childSandboxFromEnv({}), "node", ["server.mjs"], { env: {} })).toEqual({ command: "node", args: ["server.mjs"] });
  });

  it("runs the server in its own namespaces, with its own /proc, /tmp, HOME and launch files, the image read-only", () => {
    const run = sandboxed(bwrap, "node", ["server.mjs", "--flag"], {
      env: { HOME: "/home/nonroot", XDG_CACHE_HOME: "/home/nonroot/.cache", npm_config_cache: "/opt/mcp/npm", PATH: "/usr/bin" },
      filesDir: "/tmp/mcp-files-abc",
    });
    expect(run.command).toBe("/usr/bin/bwrap");
    expect(run.args).toEqual([
      "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try",
      "--die-with-parent", "--new-session",
      "--ro-bind", "/", "/",
      "--dev", "/dev",
      "--proc", "/proc",
      "--tmpfs", "/tmp",
      // HOME and a cache under it are private; the image's own dirs (/opt/mcp) stay as built.
      "--tmpfs", "/home/nonroot",
      "--tmpfs", "/home/nonroot/.cache",
      "--ro-bind", "/tmp/mcp-files-abc", "/tmp/mcp-files-abc",
      "--chdir", "/tmp",
      "--",
      "node", "server.mjs", "--flag",
    ]);
  });

  it("never gives a fresh tmpfs over the root or a system path", () => {
    for (const HOME of ["/", "/usr", "/app", "/opt/mcp", "/home/../etc", "relative"]) {
      const args = sandboxed(bwrap, "node", [], { env: { HOME } }).args;
      expect(args.filter((a, i) => args[i - 1] === "--tmpfs")).toEqual(["/tmp"]);
    }
  });

  // Linux with bubblewrap and user namespaces only (CI, the image); skipped elsewhere.
  const live = existsSync("/usr/bin/bwrap") && spawnSync("/usr/bin/bwrap", ["--unshare-user", "--ro-bind", "/", "/", "true"]).status === 0;
  it.runIf(live)("a sandboxed server sees neither another one's processes and files nor this service", () => {
    const files = mkdtempSync(path.join(tmpdir(), "mcp-files-"));
    writeFileSync(path.join(files, "token"), "secret-of-user-a", { mode: 0o600 });
    const other = mkdtempSync(path.join(tmpdir(), "mcp-files-"));
    writeFileSync(path.join(other, "token"), "secret-of-user-b", { mode: 0o600 });
    const probe = `
      const fs = require("node:fs");
      const pids = fs.readdirSync("/proc").filter((d) => /^\\d+$/.test(d));
      const seen = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
      console.log(JSON.stringify({ pids, own: seen(${JSON.stringify(path.join(files, "token"))}), other: seen(${JSON.stringify(path.join(other, "token"))}), parent: seen("/proc/${process.pid}/environ") }));`;
    const run = sandboxed(bwrap, process.execPath, ["-e", probe], { env: {}, filesDir: files });
    const out = spawnSync(run.command, run.args, { encoding: "utf8" });
    expect(out.status).toBe(0);
    const seen = JSON.parse(out.stdout) as { pids: string[]; own: string | null; other: string | null; parent: string | null };
    expect(seen.own).toBe("secret-of-user-a");
    expect(seen.other).toBeNull();
    expect(seen.parent).toBeNull();
    expect(seen.pids.length).toBeLessThanOrEqual(2);
  });
});
