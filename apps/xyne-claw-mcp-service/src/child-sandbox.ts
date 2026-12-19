/**
 * Each stdio MCP server in its own sandbox (bubblewrap), so servers can't reach each other or
 * this service: all of them run as one uid in one container, and the environments, launch files
 * and memory of the others (another person's tokens, this service's keys and its HTTP sessions'
 * headers) would otherwise be one /proc read away.
 *
 *   MCP_CHILD_SANDBOX=bwrap   each child gets its own user, PID, IPC, UTS and cgroup namespaces
 *                             (and can make no more user namespaces), a fresh /proc (only its
 *                             own processes), a fresh /tmp holding only its own launch files, its
 *                             own HOME and caches (each tmpfs capped), and the image read-only.
 *                             The network is shared (the HTTP host allow-list and Squid still
 *                             apply). The service checks at start that a sandbox runs and refuses
 *                             to start if not: no server runs unsandboxed.
 *   unset or "off"            children run directly, as before.
 *   MCP_BWRAP_PATH            the bwrap binary (default /usr/bin/bwrap).
 *   MCP_CHILD_TMPFS_MB        the size of each of a child's tmpfs mounts (default 256).
 *
 * Needs a pod that can make user namespaces and mount a fresh procfs: GKE Sandbox (gVisor,
 * runtimeClassName: gvisor). A runc pod can't, even with seccomp and AppArmor relaxed: its masked
 * /proc stops a new procfs mount.
 */

import { spawnSync } from "node:child_process";

export type ChildSandbox = { mode: "off" } | { mode: "bwrap"; bwrap: string; tmpfsBytes: number };

export function childSandboxFromEnv(env: NodeJS.ProcessEnv = process.env): ChildSandbox {
  const mode = (env["MCP_CHILD_SANDBOX"] ?? "").trim().toLowerCase();
  if (mode === "" || mode === "off") return { mode: "off" };
  if (mode !== "bwrap") throw new Error(`MCP_CHILD_SANDBOX must be "bwrap" or "off", not "${mode}"`);
  const bwrap = env["MCP_BWRAP_PATH"]?.trim() || "/usr/bin/bwrap";
  if (!bwrap.startsWith("/")) throw new Error("MCP_BWRAP_PATH must be an absolute path");
  const mb = Number(env["MCP_CHILD_TMPFS_MB"] ?? 256);
  if (!Number.isInteger(mb) || mb < 1) throw new Error("MCP_CHILD_TMPFS_MB must be a positive whole number");
  return { mode: "bwrap", bwrap, tmpfsBytes: mb * 1024 * 1024 };
}

/** Directories a child writes to (its HOME and caches): each gets a fresh tmpfs of its own. */
const WRITABLE_ENV = ["HOME", "XDG_CACHE_HOME", "npm_config_cache", "UV_CACHE_DIR", "PIP_CACHE_DIR"] as const;

/**
 * The command and arguments that start `command args` for one child: as is when the sandbox is
 * off, else inside bwrap with only `filesDir` (its launch files) visible beside a fresh /tmp.
 */
export function sandboxed(
  sandbox: ChildSandbox,
  command: string,
  args: string[],
  opts: { env: Record<string, string>; filesDir?: string | undefined },
): { command: string; args: string[] } {
  if (sandbox.mode === "off") return { command, args };
  const tmpfs = (dir: string) => ["--size", String(sandbox.tmpfsBytes), "--tmpfs", dir];
  // Parents before children, so a later mount never hides an earlier one; /tmp is already fresh.
  const writable = [...new Set(WRITABLE_ENV.map((k) => opts.env[k]).filter(isOwnDir))]
    .filter((d) => d.replace(/\/+$/, "") !== "/tmp")
    .sort((a, b) => a.length - b.length);
  return {
    command: sandbox.bwrap,
    args: [
      "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try",
      "--disable-userns",
      "--die-with-parent", "--new-session",
      "--ro-bind", "/", "/",
      "--dev", "/dev",
      "--proc", "/proc",
      ...tmpfs("/tmp"),
      ...writable.flatMap(tmpfs),
      ...(opts.filesDir ? ["--ro-bind", opts.filesDir, opts.filesDir] : []),
      "--setenv", "TMPDIR", "/tmp",
      "--chdir", "/tmp",
      "--",
      command,
      ...args,
    ],
  };
}

/** A per-user writable place (a HOME or a cache), never the image's own paths (/app, /opt/mcp …). */
function isOwnDir(d: string | undefined): d is string {
  return !!d && /^\/(home|root|tmp|var\/tmp|var\/cache)(\/|$)/.test(d) && !d.split("/").includes("..");
}

/**
 * With the sandbox on, start one sandboxed `node -e 0` as a server would start; throws with
 * bwrap's own error when it can't run (no binary, no user namespaces, no procfs), so the service
 * stops at its first pod instead of failing every session.
 */
export function checkChildSandbox(sandbox: ChildSandbox, env: Record<string, string>): void {
  if (sandbox.mode === "off") return;
  const run = sandboxed(sandbox, process.execPath, ["-e", "0"], { env });
  const out = spawnSync(run.command, run.args, { env, encoding: "utf8", timeout: 10_000 });
  if (out.status !== 0) {
    const why = out.error?.message ?? (out.stderr.trim() || `exit ${String(out.status)}`);
    throw new Error(`MCP_CHILD_SANDBOX=bwrap but a sandbox can't start: ${why}`);
  }
}
