/**
 * Each stdio MCP server in its own sandbox (bubblewrap), so servers can't reach each other or
 * this service: all of them run as one uid in one container, and the environments, launch files
 * and memory of the others (another person's tokens, this service's keys and its HTTP sessions'
 * headers) would otherwise be one /proc read away.
 *
 *   MCP_CHILD_SANDBOX=bwrap   each child gets its own user, PID, IPC and UTS namespaces, a fresh
 *                             /proc (only its own processes), a fresh /tmp holding only its own
 *                             launch files, its own HOME and caches, and the image read-only. The
 *                             network is shared (the HTTP host allow-list and Squid still apply).
 *                             A start fails when bwrap can't run: no server runs unsandboxed.
 *   unset or "off"            children run directly, as before.
 *   MCP_BWRAP_PATH            the bwrap binary (default /usr/bin/bwrap).
 *
 * Needs unprivileged user namespaces in the pod (the pod's seccomp and AppArmor allow them, or a
 * gVisor runtime class).
 */

export interface ChildSandbox {
  mode: "bwrap" | "off";
  bwrap: string;
}

export function childSandboxFromEnv(env: NodeJS.ProcessEnv = process.env): ChildSandbox {
  const mode = (env["MCP_CHILD_SANDBOX"] ?? "").trim().toLowerCase();
  if (mode !== "" && mode !== "off" && mode !== "bwrap") throw new Error(`MCP_CHILD_SANDBOX must be "bwrap" or "off", not "${mode}"`);
  return { mode: mode === "bwrap" ? "bwrap" : "off", bwrap: env["MCP_BWRAP_PATH"]?.trim() || "/usr/bin/bwrap" };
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
  const writable = [...new Set(WRITABLE_ENV.map((k) => opts.env[k]).filter((d): d is string => isOwnDir(d)))];
  return {
    command: sandbox.bwrap,
    args: [
      "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try",
      "--die-with-parent", "--new-session",
      "--ro-bind", "/", "/",
      "--dev", "/dev",
      "--proc", "/proc",
      "--tmpfs", "/tmp",
      ...writable.flatMap((d) => ["--tmpfs", d]),
      ...(opts.filesDir ? ["--ro-bind", opts.filesDir, opts.filesDir] : []),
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
