/**
 * Each stdio MCP server in its own sandbox (bubblewrap), so servers can't reach each other or
 * this service: all of them run as one uid in one container, and the environments, launch files
 * and memory of the others (another person's tokens, this service's keys and its HTTP sessions'
 * headers) would otherwise be one /proc read away.
 *
 * Always on. Each server gets its own user, PID, IPC, UTS and cgroup namespaces (and can make no
 * more user namespaces), a fresh /proc (only its own processes), a fresh /tmp holding only its
 * own launch files, its own HOME and caches (each tmpfs capped), and the image read-only. The
 * network is shared (the HTTP host allow-list and Squid still apply). The service checks at start
 * that a sandbox runs and refuses to start if not: no server ever runs unsandboxed.
 *
 * Needs a pod that can make user namespaces and mount a fresh procfs: GKE Sandbox (gVisor,
 * runtimeClassName: gvisor). A runc pod can't, even with seccomp and AppArmor relaxed: its masked
 * /proc stops a new procfs mount.
 */

import { spawnSync } from "node:child_process";

/** The image's bubblewrap (Dockerfile). */
const BWRAP = "/usr/bin/bwrap";
/** The size of each of a server's tmpfs mounts. */
const TMPFS_BYTES = 256 * 1024 * 1024;

/** Directories a child writes to (its HOME and caches): each gets a fresh tmpfs of its own. */
const WRITABLE_ENV = ["HOME", "XDG_CACHE_HOME", "npm_config_cache", "UV_CACHE_DIR", "PIP_CACHE_DIR"] as const;

/**
 * The command and arguments that start `command args` for one child inside bwrap, with only
 * `filesDir` (its launch files) visible beside a fresh /tmp.
 */
export function sandboxed(
  command: string,
  args: string[],
  opts: { env: Record<string, string>; filesDir?: string | undefined },
): { command: string; args: string[] } {
  const tmpfs = (dir: string) => ["--size", String(TMPFS_BYTES), "--tmpfs", dir];
  // Parents before children, so a later mount never hides an earlier one; /tmp is already fresh.
  const writable = [...new Set(WRITABLE_ENV.map((k) => opts.env[k]).filter(isOwnDir))]
    .filter((d) => d.replace(/\/+$/, "") !== "/tmp")
    .sort((a, b) => a.length - b.length);
  return {
    command: BWRAP,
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

/**
 * The same for a reader process (xyne-claw-shared reader/), without the network or any environment.
 * bwrap writes the reader's pid to fd 3, so its memory can be watched.
 */
export function sandboxedReader(command: string, args: string[]): { command: string; args: string[] } {
  const run = sandboxed(command, args, { env: {} });
  return { command: run.command, args: ["--unshare-net", "--clearenv", "--as-pid-1", "--info-fd", "3", ...run.args] };
}

/** A per-user writable place (a HOME or a cache), never the image's own paths (/app, /opt/mcp …). */
function isOwnDir(d: string | undefined): d is string {
  return !!d && /^\/(home|root|tmp|var\/tmp|var\/cache)(\/|$)/.test(d) && !d.split("/").includes("..");
}

/** Runs a sandboxed `node -e 0`: undefined when it ends well, else bwrap's own error. */
function failureOf(run: { command: string; args: string[] }, env: Record<string, string>): string | undefined {
  const out = spawnSync(run.command, run.args, { env, encoding: "utf8", timeout: 10_000, stdio: ["ignore", "ignore", "pipe", "pipe"] });
  return out.status === 0 ? undefined : (out.error?.message ?? (out.stderr.trim() || `exit ${String(out.status)}`));
}

const NOTHING = ["-e", "0"];

/**
 * Start one sandboxed `node -e 0` as a server would start; throws with bwrap's own error when it
 * can't run (no binary, no user namespaces, no procfs), so the service stops at its first pod
 * instead of failing every session.
 */
export function checkChildSandbox(env: Record<string, string>): void {
  const why = failureOf(sandboxed(process.execPath, NOTHING, { env }), env);
  if (why) throw new Error(`MCP servers need a sandbox and none can start: ${why}`);
}

/**
 * The same for a reader, which has no network: why none can start, if so. The connectors don't
 * need it, so the service goes on without reading files and pages.
 */
export function readerSandboxFailure(): string | undefined {
  return failureOf(sandboxedReader(process.execPath, NOTHING), {});
}
