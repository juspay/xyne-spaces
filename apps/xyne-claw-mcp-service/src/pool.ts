/**
 * Session pool: starts stdio MCP servers or connects to HTTP ones, keeps one
 * session per key, and passes tools/list and tools/call through.
 */
import path from "node:path";
import type { Stream } from "node:stream";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { childBaseEnv } from "./child-env.js";
import { sandboxed } from "./child-sandbox.js";
import { resolveStdioCommand } from "./installed.js";
import { createLogger } from "xyne-claw-shared";
import { BUNDLED, builtinServerPath } from "./servers/index.js";
import { policyFromEnv } from "xyne-claw-mcp-common/launch-policy";
import { givePlaces } from "xyne-claw-shared/mcp/file-places";
import { createStreamingFetch } from "xyne-claw-shared/mcp/safe-fetch";
import {
  BUILTIN_SERVER_CMD,
  evictMatches,
  LaunchRequiredError,
  MCP_REQUEST_TIMEOUT_MS,
  type EvictRequest, type LaunchSpec, type SessionTarget, type ToolDescriptor } from "xyne-claw-shared/mcp/protocol";
import type { Hide } from "./hide-values.js";

const log = createLogger("mcp-pool");

/**
 * No-op validator for MCP tool output schemas. Client.listTools() compiles a
 * validator per tool with an outputSchema on every list; with Ajv that grew the
 * heap without bound (XYNE-65482). Callers only read `result.content`, so output
 * validation protects nothing here.
 */
const passThroughSchemaValidator: Pick<AjvJsonSchemaValidator, "getValidator"> = {
  getValidator: () => (input: unknown) => ({ valid: true as const, data: input as never, errorMessage: undefined }),
};

// Absolute file:// URL of this process's tsx loader, used in place of the bare
// `tsx/esm` specifier (children run with cwd=/tmp).
const TSX_ESM_PATH = path.join(process.cwd(), "node_modules", "tsx", "dist", "esm", "index.mjs");
const TSX_ESM_URL = `file://${TSX_ESM_PATH}`;
// The production build runs builtin servers as plain JS and ships no tsx.
if (!BUNDLED) log.info(`[mcp-pool] tsx loader path=${TSX_ESM_PATH} exists=${existsSync(TSX_ESM_PATH)} cwd=${process.cwd()}`);

/** Per-request ceiling for tools/call and tools/list (10 minutes). */

/** `initialize` handshake timeout. */
const MCP_CONNECT_TIMEOUT_MS = Number(process.env["MCP_CONNECT_TIMEOUT_MS"] ?? 180_000);

const SESSION_IDLE_TTL_MS = Number(process.env["MCP_SESSION_IDLE_TTL_MS"] ?? 20 * 60 * 1000);
const SESSION_SWEEP_INTERVAL_MS = Number(process.env["MCP_SESSION_SWEEP_INTERVAL_MS"] ?? 5 * 60 * 1000);

/** Cap on live sessions in one process; the oldest idle one is closed first. */
const MAX_SESSIONS = Number(process.env["MCP_MAX_SESSIONS"] ?? 0);

interface PoolSession {
  client: Client;
  transport: StdioClientTransport | StreamableHTTPClientTransport;
  /** The session key the caller named, and the caller that started it (app.ts CALLER_ROUTES). */
  key: string;
  owner: string;
  serverType: string;
  fingerprint: string;
  lastUsedAt: number;
  /** Per-session dir holding launch files (e.g. a key file); removed on close. */
  filesDir?: string;
  /** It asks for places for the files it reads (FILE_SERVERS); its calls end with their caller. */
  readsFiles: boolean;
}

/** Builtin servers that read people's files, in a process each (xyne-claw-shared mcp/file-places.ts). */
const FILE_SERVERS = new Set(["google-server", "microsoft-server"]);

function removeDir(dir: string | undefined): void {
  if (!dir) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // best-effort
  }
}

/** Write launch files 0600 into a fresh dir and swap `{{file:<name>}}` for their paths. */
function materialiseFiles(launch: Extract<LaunchSpec, { transport: "stdio" }>): {
  args: string[];
  env: Record<string, string>;
  dir?: string;
} {
  const files = Object.entries(launch.files ?? {});
  if (files.length === 0) return { args: launch.args, env: launch.env };
  // Always under /tmp: a sandboxed server sees a fresh /tmp, so no other server's files.
  const dir = mkdtempSync(path.join("/tmp", "mcp-files-"));
  const paths = new Map<string, string>();
  for (const [name, content] of files) {
    const filePath = path.join(dir, path.basename(name));
    writeFileSync(filePath, content, { mode: 0o600 });
    paths.set(name, filePath);
  }
  const swap = (v: string) => v.replace(/\{\{file:([^}]+)\}\}/g, (m, name: string) => paths.get(name) ?? m);
  return {
    args: launch.args.map(swap),
    env: Object.fromEntries(Object.entries(launch.env).map(([k, v]) => [k, swap(v)])),
    dir,
  };
}

/** A session to use or start; `hide` takes its credential values out of what is logged. */
export type PoolTarget = SessionTarget & { hide: Hide };

/** A server's stderr into this service's log, each line (capped) marked with its session, without its credentials. */
function logStderr(stream: Stream | null, key: string, hide: Hide): void {
  if (!stream) return;
  let rest = "";
  stream.on("data", (chunk: Buffer | string) => {
    const lines = (rest + chunk.toString()).split("\n");
    rest = lines.pop() ?? "";
    if (rest.length > 4000) rest = rest.slice(0, 4000);
    for (const line of lines) if (line.trim()) log.info(`[mcp-pool] ${key} stderr: ${JSON.stringify(hide(line).slice(0, 2000))}`);
  });
}

/** The service has no usable session for this key and needs the launch spec. */

/**
 * Sessions by the caller that started them and the key it named: one caller's call never reaches a
 * session another started, whatever key it names. So claw-auth can't drive a session the data plane
 * started with a person's opened credentials.
 */
const sessions = new Map<string, PoolSession>();
// Starts in progress, by slot, with the fingerprint they started with.
const inflight = new Map<string, { key: string; fingerprint: string; start: Promise<PoolSession> }>();

/** Whose session a key names: claw-auth starts it with the user's id (runner.ts sessionKey). */
export const personOf = (key: string): string => key.split(":", 1)[0] ?? key;

const slotOf = (owner: string, key: string) => `${owner}\n${key}`;

function closeSession(slot: string, session: PoolSession, reason: string): Promise<void> {
  if (sessions.get(slot) === session) sessions.delete(slot);
  log.info(`[mcp-pool] closing ${session.key} of ${session.owner} (${reason})`);
  return session.transport.close().catch(() => {}).finally(() => removeDir(session.filesDir));
}

function sweepIdleSessions(): void {
  const now = Date.now();
  let evicted = 0;
  for (const [slot, session] of sessions) {
    if (now - session.lastUsedAt <= SESSION_IDLE_TTL_MS) continue;
    evicted++;
    void closeSession(slot, session, "idle");
  }
  if (evicted > 0) log.info(`[mcp-pool] idle sweep: evicted ${evicted} session(s) (${sessions.size} cached)`);
}

const idleSweepTimer = setInterval(sweepIdleSessions, SESSION_SWEEP_INTERVAL_MS);
idleSweepTimer.unref();

function enforceCap(): void {
  if (!MAX_SESSIONS || sessions.size < MAX_SESSIONS) return;
  let oldest: [string, PoolSession] | undefined;
  for (const entry of sessions) {
    if (!oldest || entry[1].lastUsedAt < oldest[1].lastUsedAt) oldest = entry;
  }
  if (oldest) void closeSession(oldest[0], oldest[1], "session cap");
}

/**
 * HTTP MCP sessions connect through this: every connection re-checks the address it
 * dials, so a host that passed the launch check cannot rebind to a private address.
 * Hosts in MCP_ALLOWED_HTTP_HOSTS are trusted, as in the launch policy. A server may be
 * silent for as long as a tool call may take.
 */
const httpFetch = createStreamingFetch({ allowHosts: policyFromEnv().httpHosts, quietMs: MCP_REQUEST_TIMEOUT_MS + 60_000 });

async function startSession(target: PoolTarget, owner: string, launch: LaunchSpec): Promise<PoolSession> {
  let transport: StdioClientTransport | StreamableHTTPClientTransport;
  let filesDir: string | undefined;
  const readsFiles = launch.transport === "stdio" && launch.cmd === BUILTIN_SERVER_CMD && FILE_SERVERS.has(launch.args[0] ?? "");
  if (launch.transport === "http") {
    if (!launch.url) throw new Error(`Missing HTTP URL for ${target.serverType}`);
    transport = new StreamableHTTPClientTransport(new URL(launch.url), { fetch: httpFetch, requestInit: { headers: launch.headers } });
    log.info(`[mcp-pool] connecting HTTP session for ${target.key} of ${owner}`);
  } else {
    if (!launch.cmd) throw new Error(`Missing stdio command for ${target.serverType}`);
    const prepared = materialiseFiles(launch);
    filesDir = prepared.dir;
    // `xyne-mcp-server <name>` runs dist/servers/<name>.mjs with node, or
    // src/servers/<name>.ts with node + tsx outside the production build.
    const builtin = launch.cmd === BUILTIN_SERVER_CMD;
    const cmd = builtin ? "node" : launch.cmd;
    const serverPath = builtin ? builtinServerPath(prepared.args[0] ?? "") : "";
    const args = builtin ? (BUNDLED ? [serverPath] : ["--import", "tsx/esm", serverPath]) : prepared.args;
    const resolvedArgs = args.map((a) => (a === "tsx/esm" ? TSX_ESM_URL : a));
    // npx/uvx launches run the package installed in the image (installed.ts).
    let started: { command: string; args: string[] };
    try {
      started = resolveStdioCommand(cmd, resolvedArgs);
    } catch (err) {
      removeDir(filesDir);
      throw err;
    }
    // Only harmless parent variables, then the server's own.
    const env = { ...childBaseEnv(), ...prepared.env, ...(builtin ? { LOG_STREAM: "stderr" } : {}) };
    // Each in its own bubblewrap sandbox (child-sandbox.ts).
    const run = sandboxed(started.command, started.args, { env, filesDir });
    transport = new StdioClientTransport({ command: run.command, args: run.args, env, cwd: "/tmp", stderr: "pipe" });
    // The server's stderr, line by line under its session: it can't write lines of its own here.
    logStderr(transport.stderr, `${target.key} of ${owner}`, target.hide);
    log.info(`[mcp-pool] spawning stdio session for ${target.key} of ${owner}`);
  }

  const client = new Client(
    { name: "xyne-claw-mcp", version: "0.1.0" },
    { jsonSchemaValidator: passThroughSchemaValidator, capabilities: { tasks: {} } },
  );
  const places = readsFiles ? givePlaces(client, personOf(target.key)) : undefined;
  try {
    await client.connect(transport as Parameters<typeof client.connect>[0], { timeout: MCP_CONNECT_TIMEOUT_MS });
  } catch (err) {
    places?.close();
    // Closes the transport when connect fails.
    await transport.close().catch(() => {});
    removeDir(filesDir);
    throw err;
  }

  enforceCap();
  const slot = slotOf(owner, target.key);
  const session: PoolSession = {
    client,
    transport,
    key: target.key,
    owner,
    serverType: target.serverType,
    fingerprint: target.fingerprint,
    lastUsedAt: Date.now(),
    ...(filesDir ? { filesDir } : {}),
    readsFiles,
  };
  transport.onclose = () => {
    if (sessions.get(slot) === session) sessions.delete(slot);
    places?.close();
    removeDir(session.filesDir);
  };
  sessions.set(slot, session);
  return session;
}

/**
 * Live session for `target`, started from `target.launch` when needed.
 * Throws LaunchRequiredError when a start is needed and no launch was sent.
 */
async function getSession(target: PoolTarget, owner: string): Promise<PoolSession> {
  const slot = slotOf(owner, target.key);
  const existing = sessions.get(slot);
  // reused only with the very credentials it runs with: an empty fingerprint is a session with
  // none, never "any session"
  if (existing && existing.fingerprint === target.fingerprint) {
    existing.lastUsedAt = Date.now();
    return existing;
  }

  const pending = inflight.get(slot);
  if (pending) {
    // Joins a start with the same fingerprint; waits out one with another
    // fingerprint, then looks the session up again.
    if (pending.fingerprint === target.fingerprint) return pending.start;
    await pending.start.catch(() => undefined);
    return getSession(target, owner);
  }
  if (!target.launch) throw new LaunchRequiredError(target.key);

  // Registers the start, which first closes a stale session, before any await.
  const launch = target.launch;
  const start = (async () => {
    if (existing) await closeSession(slot, existing, "credentials changed");
    return startSession(target, owner, launch);
  })().finally(() => inflight.delete(slot));
  inflight.set(slot, { key: target.key, fingerprint: target.fingerprint, start });
  return start;
}

/** `owner`: the caller (app.ts), whose sessions alone this may use or start. */
export async function poolListTools(target: PoolTarget, owner: string): Promise<ToolDescriptor[]> {
  const { client } = await getSession(target, owner);
  // Sets both timeout and signal; the SDK default timeout is 60 s.
  const result = await client.listTools(undefined, {
    timeout: MCP_REQUEST_TIMEOUT_MS,
    signal: AbortSignal.timeout(MCP_REQUEST_TIMEOUT_MS),
  });
  return result.tools.map((t) => ({
    name: t.name,
    description: t.description ?? "",
    inputSchema: t.inputSchema as Record<string, unknown>,
  }));
}

/** MCP `tools/call` result as the server returned it. */
export type PoolCallResult = Awaited<ReturnType<Client["callTool"]>>;

async function invokeToolCall(
  client: Client,
  serverType: string,
  args: Parameters<Client["callTool"]>[0],
  signal?: AbortSignal,
): Promise<PoolCallResult> {
  const timeout = AbortSignal.timeout(MCP_REQUEST_TIMEOUT_MS);
  const options = { timeout: MCP_REQUEST_TIMEOUT_MS, signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
  const serverTasks = Boolean(client.getServerCapabilities()?.tasks?.requests?.tools?.call);
  if (!serverTasks) return client.callTool(args, undefined, options);

  let taskId: string | undefined;
  try {
    for await (const message of client.experimental.tasks.callToolStream(args, undefined, options)) {
      if (message.type === "taskCreated") {
        taskId = message.task.taskId;
        log.info(`[mcp/task] server=${serverType} tool=${args.name} created task=${taskId} status=${message.task.status}`);
      } else if (message.type === "taskStatus") {
        log.info(`[mcp/task] server=${serverType} tool=${args.name} task=${message.task.taskId} status=${message.task.status}`);
      } else if (message.type === "result") {
        return message.result;
      } else if (message.type === "error") {
        throw message.error;
      }
    }
    throw new Error(`MCP task for ${serverType}/${args.name} ended without a result`);
  } catch (err) {
    if (taskId) await client.experimental.tasks.cancelTask(taskId).catch(() => undefined);
    throw err;
  }
}

/** Raw MCP tools/call result; the caller interprets content, isError and _meta. `signal` ends a call that may be reading a file. */
export async function poolCallTool(
  target: PoolTarget,
  owner: string,
  tool: string,
  args: Record<string, unknown>,
  meta: Record<string, unknown> | undefined,
  signal: AbortSignal,
): Promise<PoolCallResult> {
  const { client, readsFiles } = await getSession(target, owner);
  return invokeToolCall(client, target.serverType, { name: tool, arguments: args, ...(meta ? { _meta: meta } : {}) }, readsFiles ? signal : undefined);
}

export async function poolEvict(req: EvictRequest): Promise<number> {
  const closing: Promise<void>[] = [];
  for (const [slot, session] of [...sessions]) {
    if (evictMatches(session.key, req)) closing.push(closeSession(slot, session, "evicted"));
  }
  // One still starting closes once it has started.
  for (const [slot, { key, start }] of inflight) {
    if (evictMatches(key, req)) void start.then((session) => closeSession(slot, session, "evicted"), () => undefined);
  }
  await Promise.all(closing);
  return closing.length;
}

export async function poolRestart(serverType?: string): Promise<number> {
  const closing: Promise<void>[] = [];
  for (const [slot, session] of [...sessions]) {
    if (serverType && session.serverType !== serverType) continue;
    closing.push(closeSession(slot, session, "restart"));
  }
  await Promise.all(closing);
  return closing.length;
}

export function poolStats(): { sessions: number; starting: number } {
  return { sessions: sessions.size, starting: inflight.size };
}

/** Close everything (graceful shutdown). */
export async function poolCloseAll(): Promise<void> {
  await poolRestart();
}
