import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkChildSandbox, childSandboxFromEnv, sandboxed, type ChildSandbox } from "./child-sandbox.js";

const bwrap: ChildSandbox = { mode: "bwrap", bwrap: "/usr/bin/bwrap", tmpfsBytes: 1024 };

describe("stdio MCP servers in a sandbox each", () => {
  it("is off unless MCP_CHILD_SANDBOX=bwrap, and refuses an unknown mode or a bad path or size", () => {
    expect(childSandboxFromEnv({})).toEqual({ mode: "off" });
    expect(childSandboxFromEnv({ MCP_CHILD_SANDBOX: "BWRAP", MCP_BWRAP_PATH: "/opt/bwrap", MCP_CHILD_TMPFS_MB: "64" })).toEqual({ mode: "bwrap", bwrap: "/opt/bwrap", tmpfsBytes: 64 * 1024 * 1024 });
    expect(childSandboxFromEnv({ MCP_CHILD_SANDBOX: "bwrap" })).toEqual({ mode: "bwrap", bwrap: "/usr/bin/bwrap", tmpfsBytes: 256 * 1024 * 1024 });
    expect(() => childSandboxFromEnv({ MCP_CHILD_SANDBOX: "yes" })).toThrow(/bwrap/);
    expect(() => childSandboxFromEnv({ MCP_CHILD_SANDBOX: "bwrap", MCP_BWRAP_PATH: "bwrap" })).toThrow(/absolute/);
    expect(() => childSandboxFromEnv({ MCP_CHILD_SANDBOX: "bwrap", MCP_CHILD_TMPFS_MB: "0.5" })).toThrow(/whole number/);
    expect(sandboxed({ mode: "off" }, "node", ["server.mjs"], { env: {} })).toEqual({ command: "node", args: ["server.mjs"] });
  });

  it("runs the server in its own namespaces, with its own /proc, capped /tmp and HOME, its launch files, the image read-only", () => {
    const run = sandboxed(bwrap, "node", ["server.mjs", "--flag"], {
      env: { HOME: "/home/nonroot", XDG_CACHE_HOME: "/home/nonroot/.cache", npm_config_cache: "/opt/mcp/npm", UV_CACHE_DIR: "/tmp/uv", PATH: "/usr/bin" },
      filesDir: "/tmp/mcp-files-abc",
    });
    expect(run.command).toBe("/usr/bin/bwrap");
    expect(run.args).toEqual([
      "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try",
      "--disable-userns",
      "--die-with-parent", "--new-session",
      "--ro-bind", "/", "/",
      "--dev", "/dev",
      "--proc", "/proc",
      "--size", "1024", "--tmpfs", "/tmp",
      // HOME before the cache inside it; /tmp/uv under the fresh /tmp; the image's /opt/mcp as built.
      "--size", "1024", "--tmpfs", "/tmp/uv",
      "--size", "1024", "--tmpfs", "/home/nonroot",
      "--size", "1024", "--tmpfs", "/home/nonroot/.cache",
      "--ro-bind", "/tmp/mcp-files-abc", "/tmp/mcp-files-abc",
      "--setenv", "TMPDIR", "/tmp",
      "--chdir", "/tmp",
      "--",
      "node", "server.mjs", "--flag",
    ]);
  });

  it("never gives a fresh tmpfs over the root or a system path, nor /tmp twice", () => {
    for (const HOME of ["/", "/usr", "/app", "/opt/mcp", "/home/../etc", "relative", "/tmp", "/tmp/"]) {
      const args = sandboxed(bwrap, "node", [], { env: { HOME } }).args;
      expect(args.filter((_, i) => args[i - 1] === "--tmpfs")).toEqual(["/tmp"]);
    }
  });

  it("refuses to start the service when a sandbox can't run, and checks nothing when it is off", () => {
    expect(() => checkChildSandbox({ ...bwrap, bwrap: "/nonexistent/bwrap" }, {})).toThrow(/can't start/);
    expect(() => checkChildSandbox({ mode: "off" }, {})).not.toThrow();
  });

  // Where a sandbox actually runs (Linux with bubblewrap and user namespaces: the image, CI); the
  // probe uses the real arguments, so a host that can't run them skips rather than fails.
  const real: ChildSandbox = { mode: "bwrap", bwrap: "/usr/bin/bwrap", tmpfsBytes: 16 * 1024 * 1024 };
  const live = existsSync(real.bwrap) && (() => {
    try {
      checkChildSandbox(real, {});
      return true;
    } catch {
      return false;
    }
  })();
  it.runIf(live)("two servers at once see neither each other's processes nor files; /tmp is theirs, launch files read-only", async () => {
    const a = mkdtempSync(path.join("/tmp", "mcp-files-"));
    writeFileSync(path.join(a, "token"), "secret-of-user-a", { mode: 0o600 });
    const b = mkdtempSync(path.join("/tmp", "mcp-files-"));
    writeFileSync(path.join(b, "token"), "secret-of-user-b", { mode: 0o600 });
    // B stays up while A looks around.
    const other = sandboxed(real, process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { env: {}, filesDir: b });
    const sleeper = spawn(other.command, other.args, { stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 300));
    const probe = `
      const fs = require("node:fs");
      const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
      const cmds = fs.readdirSync("/proc").filter((d) => /^\\d+$/.test(d)).map((p) => read("/proc/" + p + "/cmdline") ?? "");
      let tmpWritable = false, filesWritable = false;
      try { fs.writeFileSync("/tmp/x", "1"); tmpWritable = true; } catch {}
      try { fs.writeFileSync(${JSON.stringify(path.join(a, "x"))}, "1"); filesWritable = true; } catch {}
      console.log(JSON.stringify({ cmds, own: read(${JSON.stringify(path.join(a, "token"))}), other: read(${JSON.stringify(path.join(b, "token"))}), tmpWritable, filesWritable }));`;
    const run = sandboxed(real, process.execPath, ["-e", probe], { env: {}, filesDir: a });
    const out = spawnSync(run.command, run.args, { encoding: "utf8" });
    sleeper.kill();
    expect(out.status, out.stderr).toBe(0);
    const seen = JSON.parse(out.stdout) as { cmds: string[]; own: string | null; other: string | null; tmpWritable: boolean; filesWritable: boolean };
    expect(seen.own).toBe("secret-of-user-a");
    expect(seen.other).toBeNull();
    expect(seen.cmds.some((c) => c.includes("setTimeout"))).toBe(false);
    expect(seen.cmds.some((c) => c.includes("vitest"))).toBe(false);
    expect(seen.tmpWritable).toBe(true);
    expect(seen.filesWritable).toBe(false);
  });
});
