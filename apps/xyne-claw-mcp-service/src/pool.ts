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
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { childBaseEnv } from "./child-env.js";
import { sandboxed } from "./child-sandbox.js";
import { resolveStdioCommand } from "./installed.js";
import { numberSetting } from "./number-setting.js";
import { createLogger } from "xyne-claw-shared";
import { BUNDLED, builtinServerPath } from "./servers/index.js";
import { policyFromEnv } from "xyne-claw-mcp-common/launch-policy";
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

/** How long a new server waits for a place. */
const PLACE_WAIT_MS = 5_000;
/** The SDK's close asks a process to end, and kills it after 4 seconds; then this long for its exit. */
const CLOSE_MS = 4_000;
const EXIT_WAIT_MS = 2_000;

/**
 * A stdio server's largest message. Not higher: the SDK copies and scans its whole buffer for each
 * chunk, and every session here waits meanwhile.
 */
const MAX_STDIO_MESSAGE_BYTES = 20 * 1024 * 1024;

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
  /** Its server sent more than MAX_STDIO_MESSAGE_BYTES in one message, and is being closed. */
  tooLarge?: boolean;
  /** A stdio server's place among MAX_STDIO_SESSIONS. */
  place?: Place;
  /** Per-session dir holding launch files (e.g. a key file); removed on close. */
  filesDir?: string;
}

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

/** Every stdio server the pool may hold is busy: the caller can ask again. */
export class PoolBusyError extends Error {
  constructor() {
    super("Too many connector calls are running at the moment. Try again shortly.");
    this.name = "PoolBusyError";
  }
}

const TOO_LARGE = `The connector's server sent a reply larger than ${MAX_STDIO_MESSAGE_BYTES / 1024 / 1024} MB and was restarted. Ask for less at once; a call that asks for little can be sent again.`;
const CUT = "The connection was closed while its server was starting. Try again.";

/** A server's stderr into this service's debug log (it may hold what its tools read), each line (capped) marked with its session, without its credentials. */
function logStderr(stream: Stream | null, key: string, hide: Hide): void {
  if (!stream) return;
  let rest = "";
  stream.on("data", (chunk: Buffer | string) => {
    const lines = (rest + chunk.toString()).split("\n");
    rest = lines.pop() ?? "";
    if (rest.length > 4000) rest = hide(rest).slice(0, 4000);
    for (const line of lines) if (line.trim()) log.debug(`[mcp-pool] ${key} stderr: ${JSON.stringify(hide(line).slice(0, 2000))}`);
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
  /** Its session was closed before it was there: no call uses it. */
  cut?: boolean;
}
const inflight = new Map<string, Start>();
// Sessions that no new call uses, whose last calls still run.
const draining = new Set<PoolSession>();

const slotOf = (owner: string, key: string) => `${owner}\n${key}`;

/** One stdio server's place, from before its start until its process is gone. */
interface Place {
  closing: boolean;
  /** A process was started for it. */
  process?: boolean;
}
const places = new Set<Place>();
/** Starts waiting for a place, the first one first. */
const waiting: Array<(place: Place) => void> = [];

function newPlace(): Place {
  const place: Place = { closing: false };
  places.add(place);
  return place;
}

function freePlace(place: Place): void {
  if (places.delete(place)) waiting.shift()?.(newPlace());
}

/** Frees the place of a server that was told to end: its exit does (startSession), or `limitMs`. */
function freeAfterExit(place: Place, name: string, limitMs: number): void {
  if (!place.process) return freePlace(place);
  setTimeout(() => {
    if (!places.has(place)) return;
    log.warn(`[mcp-pool] the server of ${name} did not exit in time: its place is used again`);
    freePlace(place);
  }, limitMs).unref();
}

/** Closes the longest idle stdio servers, one for each start that waits; none that runs a call. */
function makeRoom(): void {
  let missing = waiting.length - [...places].filter((place) => place.closing).length;
  if (missing <= 0) return;
  const idle = [...sessions.values()].filter((session) => session.place && session.running === 0).sort((a, b) => a.lastUsedAt - b.lastUsedAt);
  for (const session of idle) if (missing-- > 0) void closeSession(session, "session cap");
}

function takePlace(): Place | Promise<Place> {
  if (places.size < MAX_STDIO_SESSIONS) return newPlace();
  return new Promise((resolve, reject) => {
    const take = (place: Place) => {
      clearTimeout(timer);
      resolve(place);
    };
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(take), 1);
      reject(new PoolBusyError());
    }, PLACE_WAIT_MS);
    waiting.push(take);
    makeRoom();
  });
}

function forget(session: PoolSession): void {
  const slot = slotOf(session.owner, session.key);
  if (sessions.get(slot) === session) sessions.delete(slot);
  draining.delete(session);
}

async function closeSession(session: PoolSession, reason: string): Promise<void> {
  forget(session);
  if (session.place?.closing) return;
  if (session.place) session.place.closing = true;
  log.info(`[mcp-pool] closing ${session.key} of ${session.owner} (${reason})`);
  await session.transport.close().catch(() => {});
  removeDir(session.filesDir);
  if (session.place) freeAfterExit(session.place, session.key, EXIT_WAIT_MS);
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
  if (evicted > 0) log.info(`[mcp-pool] idle sweep: evicted ${evicted} session(s) (${sessions.size} cached)`);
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

async function startSession(target: PoolTarget, owner: string, launch: LaunchSpec, starting: Start, place?: Place): Promise<PoolSession> {
  let transport: StdioClientTransport | StreamableHTTPClientTransport;
  let filesDir: string | undefined;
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
    transport = new StdioClientTransport({ command: run.command, args: run.args, env, cwd: "/tmp", stderr: "pipe", maxBufferSize: MAX_STDIO_MESSAGE_BYTES });
    // The server's stderr, line by line under its session: it can't write lines of its own here.
    logStderr(transport.stderr, `${target.key} of ${owner}`, target.hide);
    // The client keeps this handler beside its own: the process is gone, also when the start fails.
    if (place) transport.onclose = () => freePlace(place);
    log.info(`[mcp-pool] spawning stdio session for ${target.key} of ${owner}`);
  }

  const client = new Client(
    { name: "xyne-claw-mcp", version: "0.1.0" },
    { jsonSchemaValidator: passThroughSchemaValidator, capabilities: { tasks: {} } },
  );
  starting.transport = transport;
  try {
    const connected = client.connect(transport as Parameters<typeof client.connect>[0], { timeout: MCP_CONNECT_TIMEOUT_MS });
    if (place) place.process = (transport as StdioClientTransport).pid !== null;
    await connected;
    if (starting.cut) throw new Error(CUT);
  } catch (err) {
    // Closes the transport when connect fails.
    await transport.close().catch(() => {});
    removeDir(filesDir);
    throw err;
  }

  const session: PoolSession = {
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
  // The client's own handler fails the calls still waiting on it.
  const failPending = transport.onclose;
  transport.onclose = () => {
    failPending?.();
    forget(session);
    removeDir(session.filesDir);
  };
  client.onerror = (err) => {
    if (!err.message.startsWith("ReadBuffer exceeded")) return;
    session.tooLarge = true;
    void closeSession(session, "reply too large");
  };
  sessions.set(slotOf(owner, target.key), session);
  return session;
}

/**
 * Live session for `target`, started from `target.launch` when needed, with this caller already
 * counted in `running`. Throws LaunchRequiredError when a start is needed and no launch was sent.
 */
async function getSession(target: PoolTarget, owner: string): Promise<PoolSession> {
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
    if (pending.fingerprint === target.fingerprint) {
      pending.callers++;
      return pending.session;
    }
    await pending.session.catch(() => undefined);
    return getSession(target, owner);
  }
  if (!target.launch) throw new LaunchRequiredError(target.key);

  // Registers the start before any await.
  const launch = target.launch;
  if (existing) retire(existing);
  const starting = { key: target.key, serverType: target.serverType, fingerprint: target.fingerprint, callers: 1 } as Start;
  inflight.set(slot, starting);
  starting.session = (async () => {
    let place: Place | undefined;
    try {
      if (launch.transport === "stdio") place = await takePlace();
      if (starting.cut) throw new Error(CUT);
      return await startSession(target, owner, launch, starting, place);
    } catch (err) {
      if (place) freeAfterExit(place, target.key, CLOSE_MS + EXIT_WAIT_MS);
      throw starting.cut ? new Error(CUT) : err;
    } finally {
      if (inflight.get(slot) === starting) inflight.delete(slot);
    }
  })();
  return starting.session;
}

/** Runs `use` on the target's session, which is not idle meanwhile. */
async function withSession<T>(target: PoolTarget, owner: string, use: (client: Client) => Promise<T>): Promise<T> {
  const session = await getSession(target, owner);
  try {
    return await use(session.client);
  } catch (err) {
    // An HTTP server that no longer knows the session: the next call starts a new one.
    if (err instanceof StreamableHTTPError && err.code === 404) retire(session);
    throw session.tooLarge ? new Error(TOO_LARGE) : err;
  } finally {
    session.running--;
    session.lastUsedAt = performance.now();
    if (session.running === 0 && draining.has(session)) void closeSession(session, "replaced");
    else makeRoom();
  }
}

/** `owner`: the caller (app.ts), whose sessions alone this may use or start. */
export async function poolListTools(target: PoolTarget, owner: string): Promise<ToolDescriptor[]> {
  // Sets both timeout and signal; the SDK default timeout is 60 s.
  const result = await withSession(target, owner, (client) => client.listTools(undefined, {
    timeout: MCP_REQUEST_TIMEOUT_MS,
    signal: AbortSignal.timeout(MCP_REQUEST_TIMEOUT_MS),
  }));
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
): Promise<PoolCallResult> {
  const options = { timeout: MCP_REQUEST_TIMEOUT_MS, signal: AbortSignal.timeout(MCP_REQUEST_TIMEOUT_MS) };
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

/** Raw MCP tools/call result; the caller interprets content, isError and _meta. */
export async function poolCallTool(
  target: PoolTarget,
  owner: string,
  tool: string,
  args: Record<string, unknown>,
  meta?: Record<string, unknown>,
): Promise<PoolCallResult> {
  return withSession(target, owner, (client) => invokeToolCall(client, target.serverType, { name: tool, arguments: args, ...(meta ? { _meta: meta } : {}) }));
}

/** Closes every matching session and start; a call after this gets a new server. Returns how many sessions it closed. */
async function closeMatching(matches: (session: { key: string; serverType: string }) => boolean, reason: string): Promise<number> {
  const closing = [...sessions.values(), ...draining].filter(matches).map((session) => closeSession(session, reason));
  const starts = [...inflight].filter(([, starting]) => matches(starting)).map(([slot, starting]) => {
    starting.cut = true;
    inflight.delete(slot);
    return starting.transport?.close().catch(() => {});
  });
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
