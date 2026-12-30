/**
 * Session pool: starts stdio MCP servers or connects to HTTP ones, keeps one
 * session per key, and passes tools/list and tools/call through.
 */
import path from "node:path";
import type { Readable, Stream } from "node:stream";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { childBaseEnv } from "./child-env.js";
import { sandboxed } from "./child-sandbox.js";
import { resolveStdioCommand } from "./installed.js";
import { numberSetting } from "./number-setting.js";
import { Places, type Place } from "./places.js";
import { createCheckedLogger } from "xyne-claw-shared";
import { logId, logMatch } from "xyne-claw-shared/log-values";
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

const log = createCheckedLogger("mcp-pool");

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
if (!BUNDLED) log.info`[mcp-pool] tsx loader path=${logId(TSX_ESM_PATH)} exists=${existsSync(TSX_ESM_PATH)} cwd=${logId(process.cwd())}`;

/** Per-request ceiling for tools/call and tools/list (10 minutes). */

/** `initialize` handshake timeout. */
const MCP_CONNECT_TIMEOUT_MS = numberSetting("MCP_CONNECT_TIMEOUT_MS", 180_000);

const SESSION_IDLE_TTL_MS = numberSetting("MCP_SESSION_IDLE_TTL_MS", 20 * 60 * 1000);
const SESSION_SWEEP_INTERVAL_MS = numberSetting("MCP_SESSION_SWEEP_INTERVAL_MS", 5 * 60 * 1000);

/**
 * How many stdio servers one process holds; the longest idle one is closed for a new one.
 * One of our own idle takes about 65 MB. HTTP sessions have no process: not counted.
 */
export const MAX_STDIO_SESSIONS = Number(process.env["MCP_MAX_SESSIONS"]?.trim() || 32);
if (!Number.isSafeInteger(MAX_STDIO_SESSIONS) || MAX_STDIO_SESSIONS < 1) {
  throw new Error(`MCP_MAX_SESSIONS must be a positive whole number, not "${process.env["MCP_MAX_SESSIONS"]}"`);
}

/** The SDK's close asks a process to end, and kills it after 4 seconds; then this long for its exit. */
const CLOSE_MS = 4_000;
const EXIT_WAIT_MS = 2_000;

/**
 * A server's largest message. Not higher: for a stdio server the SDK copies and scans its whole
 * buffer for each chunk, and every session here waits meanwhile.
 */
const MAX_MESSAGE_BYTES = 20 * 1024 * 1024;

interface PoolSession {
  client: Client;
  transport: StdioClientTransport | StreamableHTTPClientTransport;
  /** The session key the caller named, and the caller that started it (app.ts CALLER_ROUTES). */
  key: string;
  owner: string;
  serverType: string;
  fingerprint: string;
  /** By performance.now(): two calls can end in one millisecond. */
  lastUsedAt: number;
  /** Listings and calls running on it now. */
  running: number;
  /** Its server sent more than MAX_MESSAGE_BYTES in one message, and is being closed. */
  tooLarge?: boolean;
  /** A stdio server's place among MAX_STDIO_SESSIONS. */
  place?: Place;
  /** Per-session dir holding launch files (e.g. a key file); removed on close. */
  filesDir?: string;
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

const TOO_LARGE = `The connector's server sent a reply larger than ${MAX_MESSAGE_BYTES / 1024 / 1024} MB and its session was closed. Ask for less at once; before sending a call that changes something again, check whether it was done.`;
const CUT = "The connection was closed while its server was starting. Try again.";

/** The longest line of a server's stderr kept in memory; of a longer one the rest is dropped. */
const MAX_LINE = 65_536;

/** Error codes of node, npm and the system. */
const STDERR_CODE = /\b(?:ERR_[A-Z_]{1,40}|MODULE_NOT_FOUND|E(?:NOENT|ACCES|PERM|NOMEM|ADDRINUSE|CONNREFUSED|CONNRESET|TIMEDOUT|NOTFOUND|AI_AGAIN))\b/;

/** That a server wrote to its stderr, with each line's length and the first error code in it, into this service's debug log: the text may hold what its tools read. */
function logStderr(stream: Stream | null, key: string, owner: string): void {
  if (!stream) return;
  let rest = "";
  // Characters split over two chunks stay whole.
  (stream as Readable).setEncoding("utf8").on("data", (chunk: string) => {
    if (!log.isLevelEnabled("debug")) return void (rest = "");
    const lines = (rest + chunk).split("\n");
    rest = (lines.pop() ?? "").slice(0, MAX_LINE);
    for (const line of lines) if (line.trim()) log.debug`[mcp-pool] ${logId(key)} of ${logId(owner)} stderr: ${line} ${logMatch(line, STDERR_CODE)}`;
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
interface Start {
  key: string;
  serverType: string;
  fingerprint: string;
  /** Listings and calls waiting for it. */
  callers: number;
  session: Promise<PoolSession>;
  transport?: PoolSession["transport"];
  /** The session, once it is there: `running` counts the callers from then on. */
  started?: PoolSession;
  /** Aborted when its session is closed before it is there, or no caller waits any more: no call uses it. */
  cut: AbortController;
}
const inflight = new Map<string, Start>();
// Sessions that no new call uses, whose last calls still run.
const draining = new Set<PoolSession>();

/** Whose session a key names: claw-auth starts it with the user's id (runner.ts sessionKey). */
export const personOf = (key: string): string => key.split(":", 1)[0] ?? key;

const slotOf = (owner: string, key: string) => `${owner}\n${key}`;

const places = new Places(MAX_STDIO_SESSIONS, (count) => {
  const idle = [...sessions.values()].filter((session) => session.place && session.running === 0).sort((a, b) => a.lastUsedAt - b.lastUsedAt);
  for (const session of idle.slice(0, count)) void closeSession(session, "session-cap");
});

function forget(session: PoolSession): void {
  const slot = slotOf(session.owner, session.key);
  if (sessions.get(slot) === session) sessions.delete(slot);
  draining.delete(session);
}

async function closeSession(session: PoolSession, reason: string): Promise<void> {
  forget(session);
  if (session.place?.closing) return;
  if (session.place) session.place.closing = true;
  log.info`[mcp-pool] closing ${logId(session.key)} of ${logId(session.owner)} (${logId(reason)})`;
  await session.transport.close().catch(() => {});
  removeDir(session.filesDir);
  if (session.place) places.freeAfterExit(session.place, session.key, EXIT_WAIT_MS);
}

/** Ends a session that no new call may use: now, or after the last call that runs on it. */
function retire(session: PoolSession): void {
  if (session.running === 0) return void closeSession(session, "replaced");
  forget(session);
  draining.add(session);
}

function sweepIdleSessions(): void {
  const now = performance.now();
  let evicted = 0;
  for (const session of [...sessions.values()]) {
    if (session.running > 0 || now - session.lastUsedAt <= SESSION_IDLE_TTL_MS) continue;
    evicted++;
    void closeSession(session, "idle");
  }
  if (evicted > 0) log.info`[mcp-pool] idle sweep: evicted ${evicted} session(s) (${sessions.size} cached)`;
}

const idleSweepTimer = setInterval(sweepIdleSessions, SESSION_SWEEP_INTERVAL_MS);
idleSweepTimer.unref();

/**
 * HTTP MCP sessions connect through this: every connection re-checks the address it
 * dials, so a host that passed the launch check cannot rebind to a private address.
 * Hosts in MCP_ALLOWED_HTTP_HOSTS are trusted, as in the launch policy. A server may be
 * silent for as long as a tool call may take.
 */
const httpFetch = createStreamingFetch({ allowHosts: policyFromEnv().httpHosts, quietMs: MCP_REQUEST_TIMEOUT_MS + 60_000 });

/** Counts a stream's bytes per event, also over its chunks: whether one event is over MAX_MESSAGE_BYTES. */
function eventCounter(): (chunk: Uint8Array) => boolean {
  let before = 0;
  let tail = "";
  return (chunk) => {
    // The end of an event may be split over two chunks.
    const text = tail + Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("latin1");
    let from = 0;
    for (const end of text.matchAll(/\r?\n\r?\n/g)) {
      if (before + end.index - from > MAX_MESSAGE_BYTES) return true;
      before = 0;
      from = end.index + end[0].length;
    }
    tail = text.slice(Math.max(from, text.length - 3));
    before += text.length - from - tail.length;
    return before > MAX_MESSAGE_BYTES;
  };
}

/** httpFetch, with `tooLarge` called once a reply, or one event of a stream, is over MAX_MESSAGE_BYTES. */
function limitedFetch(tooLarge: () => void): typeof fetch {
  return async (input, init) => {
    const res = await httpFetch(input, init);
    if (!res.body || (res.status >= 300 && res.status < 400)) return res;
    const events = (res.headers.get("content-type") ?? "").includes("event-stream");
    let bytes = 0;
    const over = events ? eventCounter() : (chunk: Uint8Array) => (bytes += chunk.byteLength) > MAX_MESSAGE_BYTES;
    const counted = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (!over(chunk)) return controller.enqueue(chunk);
        controller.error(new Error(TOO_LARGE));
        tooLarge();
      },
    });
    return new Response(res.body.pipeThrough(counted), { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

async function startSession(target: SessionTarget, owner: string, launch: LaunchSpec, starting: Start, place?: Place): Promise<PoolSession> {
  let transport: StdioClientTransport | StreamableHTTPClientTransport;
  let session: PoolSession | undefined;
  let large = false;
  // Closing ends the calls that wait, also one whose reply is a stream.
  const tooLarge = () => {
    large = true;
    if (!session) return void transport.close().catch(() => {});
    session.tooLarge = true;
    void closeSession(session, "reply-too-large");
  };
  let filesDir: string | undefined;
  const readsFiles = launch.transport === "stdio" && launch.cmd === BUILTIN_SERVER_CMD && FILE_SERVERS.has(launch.args[0] ?? "");
  if (launch.transport === "http") {
    if (!launch.url) throw new Error(`Missing HTTP URL for ${target.serverType}`);
    transport = new StreamableHTTPClientTransport(new URL(launch.url), { fetch: limitedFetch(tooLarge), requestInit: { headers: launch.headers } });
    log.info`[mcp-pool] connecting HTTP session for ${logId(target.key)} of ${logId(owner)}`;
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
    transport = new StdioClientTransport({ command: run.command, args: run.args, env, cwd: "/tmp", stderr: "pipe", maxBufferSize: MAX_MESSAGE_BYTES });
    // The server's stderr, line by line under its session: it can't write lines of its own here.
    logStderr(transport.stderr, target.key, owner);
    // The client keeps this handler beside its own: the process is gone, also when the start fails.
    if (place) transport.onclose = () => places.free(place);
    log.info`[mcp-pool] spawning stdio session for ${logId(target.key)} of ${logId(owner)}`;
  }

  const client = new Client(
    { name: "xyne-claw-mcp", version: "0.1.0" },
    { jsonSchemaValidator: passThroughSchemaValidator, capabilities: { tasks: {} } },
  );
  starting.transport = transport;
  const reading = readsFiles ? givePlaces(client, personOf(target.key)) : undefined;
  try {
    const connected = client.connect(transport as Parameters<typeof client.connect>[0], { timeout: MCP_CONNECT_TIMEOUT_MS });
    if (place) place.process = (transport as StdioClientTransport).pid !== null;
    await connected;
    if (starting.cut.signal.aborted) throw new Error(CUT);
  } catch (err) {
    reading?.close();
    // Closes the transport when connect fails.
    await transport.close().catch(() => {});
    removeDir(filesDir);
    throw large ? new Error(TOO_LARGE) : err;
  }

  const started: PoolSession = {
    client,
    transport,
    key: target.key,
    owner,
    serverType: target.serverType,
    fingerprint: target.fingerprint,
    lastUsedAt: performance.now(),
    running: starting.callers,
    ...(place ? { place } : {}),
    ...(filesDir ? { filesDir } : {}),
  };
  session = starting.started = started;
  // The client's own handler fails the calls still waiting on it.
  const failPending = transport.onclose;
  transport.onclose = () => {
    failPending?.();
    forget(started);
    reading?.close();
    removeDir(started.filesDir);
  };
  client.onerror = (err) => {
    if (err.message.startsWith("ReadBuffer exceeded")) tooLarge();
  };
  sessions.set(slotOf(owner, target.key), started);
  return started;
}

/** One caller less on a session: a replaced one closes after its last call, an idle one may make room. */
function release(session: PoolSession): void {
  session.running--;
  session.lastUsedAt = performance.now();
  if (session.running === 0 && draining.has(session)) void closeSession(session, "replaced");
  else places.makeRoom();
}

/** `work`, or the signal's reason once the caller is gone. */
function unlessGone<T>(work: Promise<T>, gone: AbortSignal | undefined): Promise<T> {
  if (!gone) return work;
  return new Promise((resolve, reject) => {
    const leave = () => reject(gone.reason as Error);
    work.then(resolve, reject).finally(() => gone.removeEventListener("abort", leave));
    if (gone.aborted) leave();
    else gone.addEventListener("abort", leave);
  });
}

/** Ends a start: its place goes to the next one, and a later call starts anew. */
function cutStart(slot: string, starting: Start): Promise<void> | undefined {
  starting.cut.abort();
  if (inflight.get(slot) === starting) inflight.delete(slot);
  return starting.transport?.close().catch(() => {});
}

/** The session of a start this caller waits for; the start ends when its last caller is gone. */
async function join(slot: string, starting: Start, gone: AbortSignal | undefined): Promise<PoolSession> {
  starting.callers++;
  let session: PoolSession | undefined;
  try {
    return (session = await unlessGone(starting.session, gone));
  } finally {
    if (!session && gone?.aborted) {
      if (starting.started) release(starting.started);
      else if (--starting.callers === 0) void cutStart(slot, starting);
    }
  }
}

/**
 * Live session for `target`, started from `target.launch` when needed, with this caller already
 * counted in `running`. Throws LaunchRequiredError when a start is needed and no launch was sent.
 */
async function getSession(target: SessionTarget, owner: string, gone?: AbortSignal): Promise<PoolSession> {
  const slot = slotOf(owner, target.key);
  const existing = sessions.get(slot);
  // reused only with the very credentials it runs with: an empty fingerprint is a session with
  // none, never "any session"
  if (existing && existing.fingerprint === target.fingerprint) {
    existing.running++;
    return existing;
  }

  const pending = inflight.get(slot);
  if (pending) {
    // Joins a start with the same fingerprint; waits out one with another
    // fingerprint, then looks the session up again.
    if (pending.fingerprint === target.fingerprint) return join(slot, pending, gone);
    await unlessGone(pending.session.catch(() => undefined), gone);
    return getSession(target, owner, gone);
  }
  if (!target.launch) throw new LaunchRequiredError(target.key);

  // Registers the start before any await.
  const launch = target.launch;
  if (existing) retire(existing);
  const starting = { key: target.key, serverType: target.serverType, fingerprint: target.fingerprint, callers: 0, cut: new AbortController() } as Start;
  inflight.set(slot, starting);
  starting.session = (async () => {
    let place: Place | undefined;
    try {
      if (launch.transport === "stdio") place = await places.take(starting.cut.signal);
      if (starting.cut.signal.aborted) throw new Error(CUT);
      return await startSession(target, owner, launch, starting, place);
    } catch (err) {
      if (place) places.freeAfterExit(place, target.key, CLOSE_MS + EXIT_WAIT_MS);
      throw starting.cut.signal.aborted ? new Error(CUT) : err;
    } finally {
      if (inflight.get(slot) === starting) inflight.delete(slot);
    }
  })();
  return join(slot, starting, gone);
}

/** Runs `use` on the target's session, which is not idle meanwhile. */
async function withSession<T>(target: SessionTarget, owner: string, gone: AbortSignal | undefined, use: (client: Client) => Promise<T>): Promise<T> {
  const session = await getSession(target, owner, gone);
  try {
    // A task's next poll may be a while off: a caller that left doesn't wait for it.
    return await unlessGone(use(session.client), gone);
  } catch (err) {
    // An HTTP server that no longer knows the session: the next call starts a new one.
    if (err instanceof StreamableHTTPError && err.code === 404) retire(session);
    throw session.tooLarge ? new Error(TOO_LARGE) : err;
  } finally {
    release(session);
  }
}

/** Both a timeout and a signal: the SDK's default timeout is 60 s. */
const requestOptions = (gone: AbortSignal | undefined) => {
  const limit = AbortSignal.timeout(MCP_REQUEST_TIMEOUT_MS);
  return { timeout: MCP_REQUEST_TIMEOUT_MS, signal: gone ? AbortSignal.any([limit, gone]) : limit };
};

/** `owner`: the caller (app.ts), whose sessions alone this may use or start. `gone`: it no longer waits for the answer. */
export async function poolListTools(target: SessionTarget, owner: string, gone?: AbortSignal): Promise<ToolDescriptor[]> {
  const result = await withSession(target, owner, gone, (client) => client.listTools(undefined, requestOptions(gone)));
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
  gone: AbortSignal | undefined,
): Promise<PoolCallResult> {
  const options = requestOptions(gone);
  const serverTasks = Boolean(client.getServerCapabilities()?.tasks?.requests?.tools?.call);
  if (!serverTasks) return client.callTool(args, undefined, options);

  let taskId: string | undefined;
  try {
    for await (const message of client.experimental.tasks.callToolStream(args, undefined, options)) {
      if (message.type === "taskCreated") {
        taskId = message.task.taskId;
        log.info`[mcp/task] server=${logId(serverType)} tool=${logId(args.name)} created task=${taskId} status=${logId(message.task.status)}`;
      } else if (message.type === "taskStatus") {
        log.info`[mcp/task] server=${logId(serverType)} tool=${logId(args.name)} task=${message.task.taskId} status=${logId(message.task.status)}`;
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

/** Raw MCP tools/call result; the caller interprets content, isError and _meta. `gone`: the caller no longer waits for the answer. */
export async function poolCallTool(
  target: SessionTarget,
  owner: string,
  tool: string,
  args: Record<string, unknown>,
  meta?: Record<string, unknown>,
  gone?: AbortSignal,
): Promise<PoolCallResult> {
  return withSession(target, owner, gone, (client) => invokeToolCall(client, target.serverType, { name: tool, arguments: args, ...(meta ? { _meta: meta } : {}) }, gone));
}

/** Closes every matching session and start; a call after this gets a new server. Returns how many sessions it closed. */
async function closeMatching(matches: (session: { key: string; serverType: string }) => boolean, reason: string): Promise<number> {
  const closing = [...sessions.values(), ...draining].filter(matches).map((session) => closeSession(session, reason));
  const starts = [...inflight].filter(([, starting]) => matches(starting)).map(([slot, starting]) => cutStart(slot, starting));
  await Promise.all([...closing, ...starts]);
  return closing.length;
}

export const poolEvict = (req: EvictRequest): Promise<number> => closeMatching((session) => evictMatches(session.key, req), "evicted");

export const poolRestart = (serverType?: string): Promise<number> => closeMatching((session) => !serverType || session.serverType === serverType, "restart");

export function poolStats(): { sessions: number; starting: number } {
  return { sessions: sessions.size + draining.size, starting: inflight.size };
}

/** Close everything (graceful shutdown). */
export async function poolCloseAll(): Promise<void> {
  await poolRestart();
}
