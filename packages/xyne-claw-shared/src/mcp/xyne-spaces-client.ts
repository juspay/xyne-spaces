/**
 * HTTP client for the Xyne Spaces backend.
 *
 * Default auth/base URL are read from env:
 * - XYNE_SPACES_URL (legacy)
 * - SPACES_BACKEND_URL (preferred fallback)
 * - XYNE_SPACES_TOKEN
 * - XYNE_SPACES_SESSION_ID
 * - XYNE_SPACES_WORKSPACE_ID
 *
 * Callers can override auth per request for user-scoped routes.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { callEnv } from "./call-env.js";
import type { SpacesAnswer, SpacesBodyEntry, SpacesCall, SpacesCallRecord, SpacesFileNeed, SpacesGetEntry, SpacesHostEntry, SpacesHostOp, SpacesNeeds, SpacesSealed, SpacesSealNeed } from "./protocol.js";
import { bodyHash, SPACES_MAX_FILE_BYTES } from "./protocol.js";
import { SPACES_LANE_HEADER } from "./spaces-transit-lane.js";
import { errMsg } from "./errors.js";
import { configuredFetch } from "./safe-fetch.js";

/** Attachments come back whole; a cap well above Spaces' upload limit. */
const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024;

export interface SpacesAuthContext {
  /** Legacy: a user's Spaces session token. Being removed (agent tokens replace it). */
  token?: string;
  /** Legacy: a user's Spaces session id. Being removed. */
  sessionId?: string;
  workspaceId?: string;
  baseUrl?: string;
  /**
   * claw-auth's own service identity (parent process only): signs a one-shot
   * service assertion for each request's exact method + path. Passed in by the
   * caller (lib/service-assertion.ts) so this module never holds a key and an
   * MCP child can never sign.
   */
  serviceSigner?: (method: string, path: string) => Record<string, string>;
  /**
   * Spaces agent token (lib/spaces-agent-client.ts): the agent as itself, or
   * on behalf of a user. Sent as the only credential; read queries go to
   * /api/agent-query and `/claw` path variants are not used.
   */
  agentToken?: string;
  /**
   * The signed-in user's Claw session token (claw-auth only, with `serviceSigner`): Spaces takes
   * the pair on the routes it opens to claw-auth calling for a user.
   */
  clawSession?: string;
}

/**
 * Auth headers for one Spaces request, by mode (first match wins):
 *   agent token → Bearer only;  an app token (an agent's bot, isAppToken) → Bearer only;
 *   Claw session token → that token, with the service signer's assertion;
 *   service signer → a per-request service assertion (no user token alongside it);
 *   legacy user session → token + session cookies (being removed).
 * In an MCP child (no `auth`), the same modes come from XYNE_SPACES_* env vars.
 */
export function resolveSpacesAuth(auth?: SpacesAuthContext): { headers: Record<string, string>; agent: boolean; app: boolean } {
  const workspaceId = auth ? (auth.workspaceId ?? "") : (callEnv("XYNE_SPACES_WORKSPACE_ID") ?? "");
  const ws: Record<string, string> = workspaceId ? { "x-workspace-id": workspaceId } : {};
  const agentToken = auth ? (auth.agentToken ?? "") : (callEnv("XYNE_SPACES_AGENT_TOKEN") ?? "");
  if (agentToken) return { agent: true, app: false, headers: { Authorization: `Bearer ${agentToken}`, ...ws } };
  // An agent's bot (workflow and other agent-owned runs): its app token is a Bearer token, never a
  // session cookie, and only the app-token routes accept it (appTokenPath).
  const appToken = auth?.token ?? callEnv("XYNE_SPACES_TOKEN") ?? "";
  if (appToken && isAppToken(appToken)) return { agent: true, app: true, headers: { Authorization: `Bearer ${appToken}`, ...ws } };
  if (auth?.clawSession) return { agent: false, app: false, headers: { "x-xyne-claw-session": auth.clawSession, ...ws } };
  // Signed per attempt by the fetch functions (an assertion is single-use and path-bound).
  if (auth?.serviceSigner) return { agent: false, app: false, headers: { ...ws } };

  const token = auth?.token ?? callEnv("XYNE_SPACES_TOKEN") ?? "";
  const sessionId = auth?.sessionId ?? callEnv("XYNE_SPACES_SESSION_ID") ?? "";
  if (!token) throw new Error("Spaces auth token is missing for this request.");
  const cookieParts: string[] = [];
  if (sessionId) cookieParts.push(`xyne_session=${sessionId}`, `user_session_id=${sessionId}`);
  if (workspaceId) cookieParts.push(`xyne_last_workspace=${workspaceId}`);
  // Spaces reads the user JWT only from the `xyne_ws_<workspaceId>_token` cookie.
  const tokenCookie = userTokenCookie(token);
  if (tokenCookie) cookieParts.push(tokenCookie);
  return {
    agent: false,
    app: false,
    headers: {
      ...(sessionId ? { "x-session-id": sessionId } : {}),
      ...ws,
      ...(cookieParts.length ? { Cookie: cookieParts.join("; ") } : {}),
    },
  };
}

/**
 * Thrown by every Spaces client fetch on a non-2xx response, carrying the HTTP
 * `status` as a NUMBER so callers can branch on `err.status === 403` instead of
 * regex-matching the message. `status` is 0 for a network-level failure (no
 * response). The message keeps the historical `Spaces API <status>: …` /
 * `Spaces app API <status>: …` shape so older string-matching callers still work.
 */
export class SpacesApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "SpacesApiError";
  }
}

/**
 * True when a Spaces `/chat/postMessage` rejected a FlowUI card because it used
 * a component type the deployed backend doesn't recognize — a 400 whose body is
 * an "Invalid flowJSON" discriminator error. The signal to retry with a card
 * built only from universally-supported components. Deliberately narrow: any
 * other 400 (channel validation, empty conversation) or status returns false.
 */
export function isFlowSchemaRejection(err: unknown): boolean {
  return (
    err instanceof SpacesApiError &&
    err.status === 400 &&
    /invalid\s*flowjson|flowjson|discriminator/i.test(err.message)
  );
}

// `??` alone is not enough here: the adapter always writes XYNE_SPACES_URL into
// the child's env, so a credential set without a `url` leaves it defined-but-
// empty, which shadows SPACES_BACKEND_URL and takes the whole server down with
// "Spaces base URL is not configured". Treat blank as unset at every level.
export function resolveBaseUrl(override?: string): string {
  const candidates = [override, callEnv("XYNE_SPACES_URL"), callEnv("SPACES_BACKEND_URL")];
  const raw = candidates.find((value) => typeof value === "string" && value.trim().length > 0) ?? "";
  return raw.trim().replace(/\/+$/, "");
}

function sanitizeForLog(value: unknown): string {
  return String(value).replace(/\n|\r/g, " ");
}

function readTokenClaims(token: string): Record<string, unknown> {
  try {
    const parts = token.split(".");
    if (!parts[1]) return {};
    return JSON.parse(Buffer.from(parts[1], "base64url").toString()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

// Spaces userId from the JWT `sub` claim (user tokens) or `userId` claim (app tokens).
function extractUserIdFromToken(token: string): string {
  const claims = readTokenClaims(token);
  return String(claims.sub ?? claims.userId ?? "");
}

// The user JWT cookie is named after the workspace the token was minted for.
function userTokenCookie(token: string): string | null {
  const workspaceId = readTokenClaims(token).workspaceId;
  return typeof workspaceId === "string" && workspaceId ? `xyne_ws_${workspaceId}_token=${token}` : null;
}

/** An agent's app token (it names an `appId`), not a user's session JWT. */
export function isAppToken(token: string): boolean {
  const appId = readTokenClaims(token).appId;
  return typeof appId === "string" && appId.length > 0;
}

/**
 * Routes an app token can't use, and the app-token routes that do the same thing
 * (same Spaces handler or controller): attachment download, desk email reply, ticket
 * by id (`/api/tickets/claw` mounts the same router as `/api/tickets`).
 */
const APP_ROUTE_REWRITES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/api\/attachments\/([^/?]+)\/download(\?.*)?$/, "/api/apps/files/download/$1$2"],
  [/^\/api\/email\/([^/?]+)\/reply$/, "/api/apps/email/$1/reply"],
  [/^\/api\/tickets\/(?!claw(?:[/?]|$))([^/?]+)(\?.*)?$/, "/api/tickets/claw/$1$2"],
];

/**
 * Spaces mounts that accept an app token: the `/api/apps/*` routes (authenticateApp)
 * and the dual-auth `/claw` mounts (authenticateUserOrApp). Everything else reads only
 * the user's session cookie.
 */
const APP_ROUTE_MOUNTS = [
  "/api/apps",
  "/api/tickets/claw",
  "/api/conversations/claw",
  "/api/calls/claw",
  "/api/canvas/claw",
  "/api/messages/claw",
  "/api/attachments/claw",
  "/api/email/claw",
  "/api/channels/claw",
  "/api/users/claw",
  "/api/activity/claw",
  "/api/projects/claw",
  "/api/boards/claw",
  // Not all of /api/automations/claw: its /agents route reads only a user's session.
  "/api/automations/claw/workflows",
  "/api/automations/claw/workflow-stats",
  "/api/vespaSearch/claw",
  "/api/collections/claw",
  "/api/desk-metrics/claw",
  "/api/memory/claw",
];

/** A route that reads only a user's session, called with an app token. */
export class AppTokenRouteError extends SpacesApiError {
  constructor(path: string) {
    super(403, `Spaces route ${path.split("?")[0]} accepts only a user's session; it is not available to an agent running as an app.`);
    this.name = "AppTokenRouteError";
  }
}

/**
 * The path to call with an app token: rewritten to its app-token route when there is
 * one, refused when the route reads only a user's session (rather than letting Spaces
 * answer TOKEN_MISSING).
 */
export function appTokenPath(path: string): string {
  let p = path;
  for (const [from, to] of APP_ROUTE_REWRITES) {
    if (from.test(p)) {
      p = p.replace(from, to);
      break;
    }
  }
  const route = p.split("?")[0] ?? p;
  if (!APP_ROUTE_MOUNTS.some((m) => route === m || route.startsWith(`${m}/`))) throw new AppTokenRouteError(path);
  return p;
}

/** A Spaces Claw route, `/api/<area>/claw[/...]`. */
const CLAW_ROUTE = /^\/api\/([^/]+)\/claw(\/.*)?$/;
/** Credentials a Claw user call never sends: the door is its only one, and its answer is always for Claw. */
const NOT_ON_USER_CALLS = new Set(["authorization", "cookie", SPACES_LANE_HEADER]);
/** A whole JSON string value Spaces encrypted to the data plane's lane. */
const ENC_TOKEN = /^ENC:v1\|tk-(\d{1,9})\|([A-Za-z0-9+/]+={0,2})$/;
/** Where Claw's `claw` manifest is served, encrypted to the data plane's lane (Spaces transitProxy.controller.ts). */
const CLAW_MANIFEST_PATH = "/internal/claw/user/client-manifest";
/** The header a Claw user call carries its door in (Spaces auth/core/logins/clawUser.ts). */
const CLAW_DOOR_HEADER = "x-xyne-claw-envelope";
/** Asks Spaces for a stored file as a container encrypted to the caller (packages/crypto file-container.ts), which starts with the value. */
const FILE_ENCRYPTION_HEADER = "x-file-encryption";
const FILE_CONTAINER_MAGIC = "XEF1";

/**
 * A Spaces tool call's record (docs/claw-spaces-tools.md): the data plane runs the tool in rounds, and each round
 * replays what earlier rounds recorded, so a write is sent at most once and tools only see plaintext.
 */
interface CallRecordCtx {
  spaces: SpacesCall;
  gets: Map<string, SpacesGetEntry>;
  bodies: Map<number, SpacesBodyEntry>;
  host: Map<number, SpacesHostEntry>;
  clock?: SpacesHostEntry;
  /** This round's entries. */
  added: SpacesCallRecord;
  flights: Map<string, Promise<SpacesGetEntry>>;
  inFlight: Set<Promise<unknown>>;
  nextBody: number;
  nextHost: number;
  open: Set<string>;
  seal: SpacesSealNeed[];
  files: SpacesFileNeed[];
  door: boolean;
  /** Sticky: tools catch errors, so every later request of the round throws again. */
  stopped: boolean;
  failed?: Error;
}

const callRecord = new AsyncLocalStorage<CallRecordCtx>();

/** Ends a round early; the runner replies with `needs`. */
class RoundStopped extends Error {
  constructor() {
    super("Spaces call round stopped.");
    this.name = "RoundStopped";
  }
}

function stop(ctx: CallRecordCtx): never {
  ctx.stopped = true;
  throw new RoundStopped();
}

function check(ctx: CallRecordCtx): void {
  if (ctx.failed) throw ctx.failed;
  if (ctx.stopped) throw new RoundStopped();
}

function diverged(ctx: CallRecordCtx): never {
  ctx.failed = new Error("Spaces replay diverged after a write.");
  throw ctx.failed;
}

function track<T>(ctx: CallRecordCtx, p: Promise<T>): Promise<T> {
  ctx.inFlight.add(p);
  p.finally(() => ctx.inFlight.delete(p)).catch(() => {});
  return p;
}

/**
 * Run one Spaces tool call's round against its call record: `{ result }` when the tool finished,
 * `{ needs }` when it stopped for tokens to open, Claw user calls to seal or fresh doors (the
 * tool's own return value is then ignored). Throws when the replay diverged after a write.
 */
export async function runWithSpacesRecord<T>(spaces: SpacesCall, fn: () => Promise<T>): Promise<{ result: T } | { needs: SpacesNeeds }> {
  const clock = spaces.record.host.find((e) => e.op === "clock");
  const ctx: CallRecordCtx = {
    spaces,
    gets: new Map(spaces.record.gets.map((e) => [e.key, e])),
    bodies: new Map(spaces.record.bodies.map((e) => [e.k, e])),
    host: new Map(spaces.record.host.filter((e) => e.op !== "clock").map((e) => [e.k, e])),
    ...(clock ? { clock } : {}),
    added: { gets: [], bodies: [], host: [] },
    flights: new Map(),
    inFlight: new Set(),
    nextBody: 0,
    nextHost: 0,
    open: new Set(),
    seal: [],
    files: [],
    door: false,
    stopped: false,
  };
  let outcome: { result: T } | { error: unknown };
  try {
    outcome = { result: await callRecord.run(ctx, fn) };
  } catch (error) {
    outcome = { error };
  }
  while (ctx.inFlight.size) await Promise.allSettled([...ctx.inFlight]);
  if (ctx.failed) throw ctx.failed;
  if (ctx.stopped) return { needs: { open: [...ctx.open], seal: ctx.seal, door: ctx.door, ...(ctx.files.length ? { files: ctx.files } : {}), record: ctx.added } };
  if ("error" in outcome) throw outcome.error;
  return outcome;
}

/** `{ x-claw-transit-lane }` under a call record: Spaces encrypts its answer to the data plane's lane. */
function spacesTransitLaneHeaders(): Record<string, string> {
  const lane = callRecord.getStore()?.spaces.lane;
  return lane ? { [SPACES_LANE_HEADER]: lane } : {};
}

/** Host op numbers skip the clock's, which later rounds read from the record wherever the tool reads it. */
function nextHostK(ctx: CallRecordCtx): number {
  const k = ctx.nextHost++;
  return k === ctx.clock?.k ? ctx.nextHost++ : k;
}

/**
 * Now, for a time a tool puts into a Spaces request: frozen for the whole call under a call record,
 * or a new URL every round would bring fresh ciphertext every round and never converge.
 */
export function spacesNow(): number {
  const ctx = callRecord.getStore();
  if (!ctx) return Date.now();
  if (!ctx.clock) {
    ctx.clock = { k: nextHostK(ctx), op: "clock", status: 200, answer: Date.now() };
    ctx.added.host.push(ctx.clock);
  }
  return Number(ctx.clock.answer);
}

/** A copy of `answer` with opened values substituted; stops the round for any token not yet opened. */
function openAnswer(ctx: CallRecordCtx, answer: unknown): unknown {
  const missing: string[] = [];
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (!ENC_TOKEN.test(v)) return v;
      if (Object.hasOwn(ctx.spaces.opened, v)) return ctx.spaces.opened[v];
      missing.push(v);
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const copy = walk(answer);
  if (missing.length) {
    for (const t of missing) ctx.open.add(t);
    stop(ctx);
  }
  return copy;
}

/** Sends one request and keeps its answer; never throws. */
async function sendOnce(send: () => Promise<Response>): Promise<SpacesAnswer> {
  try {
    const res = await send();
    if (!res.ok) return { status: res.status, answer: (await res.text().catch(() => "")).slice(0, 500) };
    return { status: res.status, answer: await res.json() };
  } catch (err) {
    return { status: 0, answer: errMsg(err) };
  }
}

/** Spaces' Claw user login refuses an expired door with this answer (auth/core/logins/clawUser.ts refuse); it gives no reason. */
function doorRefused(a: SpacesAnswer): boolean {
  if (a.status !== 401 || typeof a.answer !== "string") return false;
  try {
    const body = JSON.parse(a.answer) as { error?: unknown; message?: unknown };
    return body.error === "Unauthorized" && body.message === "Authentication failed";
  } catch {
    return false;
  }
}

function doorExpired(ctx: CallRecordCtx): never {
  ctx.door = true;
  return stop(ctx);
}

/** The answer for the tool: a 2xx's JSON (opened, under a record), or the error it threw. */
function answerFor(ctx: CallRecordCtx | undefined, a: SpacesAnswer, label: string): unknown {
  if (a.status >= 200 && a.status < 300) return ctx ? openAnswer(ctx, a.answer) : a.answer;
  throw new SpacesApiError(a.status, `${label} ${a.status || "network error"}: ${String(a.answer)}`);
}

export interface SpacesRequest {
  method: string;
  /** Absolute, as sent. */
  url: string;
  /** What the write's digest binds: the JSON body as sent ("" for none), or a content string for a raw body. */
  bodyText: string;
  /** Error text prefix: `<label> <status>: …`. */
  label: string;
  /** Sends it. On the user door `sealed` is the call as the data plane sealed it: its door, and its body to send. */
  send: (sealed?: SpacesSealed) => Promise<Response>;
  /** On the user door: the JSON body whose fields the data plane seals (undefined for none), and Spaces' base URL (for the manifest). */
  door?: { body: unknown; baseUrl: string };
}

/**
 * One Spaces request. Under a call record a GET is answered from the record by its URL, or sent once
 * and recorded; any other method is body request k, sent at most once across rounds. Outside a
 * record it is simply sent. Returns the JSON answer; a non-2xx throws SpacesApiError.
 */
export async function recordedSpacesRequest(req: SpacesRequest): Promise<unknown> {
  const ctx = callRecord.getStore();
  if (!ctx) return answerFor(undefined, await sendOnce(() => req.send()), req.label);
  check(ctx);
  return req.method === "GET" ? recordedGet(ctx, req) : recordedBody(ctx, req);
}

async function recordedGet(ctx: CallRecordCtx, req: SpacesRequest): Promise<unknown> {
  return answerFor(ctx, await recordedGetEntry(ctx, req), req.label);
}

/** A GET's record entry: from the record by its URL, or sent once (on the user door, with its own door) and recorded. */
async function recordedGetEntry(ctx: CallRecordCtx, req: SpacesRequest): Promise<SpacesGetEntry> {
  const key = `GET ${req.url}`;
  let entry = ctx.gets.get(key);
  if (!entry) {
    const sealed = req.door ? await sealedCall(ctx, req, `gets ${key}`) : undefined;
    let flight = ctx.flights.get(key);
    if (!flight) {
      flight = track(
        ctx,
        sendOnce(() => req.send(sealed)).then((a) => {
          if (req.door && doorRefused(a)) doorExpired(ctx);
          const e = { key, ...a };
          ctx.gets.set(key, e);
          ctx.added.gets.push(e);
          return e;
        }),
      );
      ctx.flights.set(key, flight);
    }
    entry = await flight;
    check(ctx);
  }
  return entry;
}

async function recordedBody(ctx: CallRecordCtx, req: SpacesRequest): Promise<unknown> {
  const k = ctx.nextBody++;
  const { pathname, search } = new URL(req.url);
  const path = pathname + search;
  const digest = bodyHash(`${req.method} ${path}\n${req.bodyText}`);
  const done = ctx.bodies.get(k);
  if (done) {
    if (done.method !== req.method || done.path !== path || done.digest !== digest) diverged(ctx);
    return answerFor(ctx, done, req.label);
  }
  const sealed = req.door ? await sealedCall(ctx, req, `bodies ${k}`) : undefined;
  const entry = await track(
    ctx,
    sendOnce(() => req.send(sealed)).then((a) => {
      // A refused login ran nothing: the data plane seals call k afresh.
      if (req.door && doorRefused(a)) doorExpired(ctx);
      const e = { k, method: req.method, path, digest, ...a };
      ctx.bodies.set(k, e);
      ctx.added.bodies.push(e);
      return e;
    }),
  );
  check(ctx);
  return answerFor(ctx, entry, req.label);
}

/**
 * A Claw user call as the data plane sealed it (`id`: the record entry it becomes): its door, bound
 * to its method, path and body, and its body with the fields of its `claw` manifest rule sealed.
 * Stops the round to ask for it first; a call with a body names the manifest Spaces answered with
 * (fetched first, recorded like any GET; only the data plane opens it).
 */
async function sealedCall(ctx: CallRecordCtx, req: Pick<SpacesRequest, "method" | "url" | "bodyText" | "door">, id: string): Promise<SpacesSealed> {
  const { pathname, search } = new URL(req.url);
  const path = pathname + search;
  const digest = bodyHash(`${req.method} ${path}\n${req.bodyText}`);
  const sealed = ctx.spaces.sealed[id];
  if (sealed) {
    // A call sealed for another body is never sent.
    if (sealed.digest !== digest) diverged(ctx);
    return sealed;
  }
  const body = req.door?.body;
  const withBody = body === undefined || !req.door ? {} : { body, manifest: await clawManifest(ctx, req.door.baseUrl) };
  if (!ctx.seal.some((s) => s.id === id)) ctx.seal.push({ id, method: req.method, path, digest, ...withBody });
  return stop(ctx);
}

/** The `claw` manifest as Spaces answered it: encrypted to the data plane's lane, fetched once per call. */
async function clawManifest(ctx: CallRecordCtx, baseUrl: string): Promise<string> {
  const url = new URL(CLAW_MANIFEST_PATH, `${baseUrl}/`).toString();
  const entry = await recordedGetEntry(ctx, {
    method: "GET",
    url,
    bodyText: "",
    label: "Spaces claw manifest",
    send: () => configuredFetch(url, { headers: { "x-xyne-transit-proxy": `claw;${ctx.spaces.lane}` }, signal: AbortSignal.timeout(30_000) }, { origins: [baseUrl] }),
  });
  const token = (entry.answer as { clientManifest?: unknown } | null)?.clientManifest;
  if (entry.status < 200 || entry.status >= 300 || typeof token !== "string") {
    throw new SpacesApiError(entry.status, `Spaces claw manifest ${entry.status || "network error"}: ${String(typeof entry.answer === "string" ? entry.answer : "no manifest")}`);
  }
  return token;
}

/**
 * A host operation (canvas, attachment ingest) under a call record: like a body request, by its
 * order, run at most once across rounds. Outside a record it simply runs. A failure keeps its
 * HTTP `status`.
 */
export async function recordedHostOp<T>(op: SpacesHostOp, run: () => Promise<T>): Promise<T> {
  const ctx = callRecord.getStore();
  if (!ctx) return run();
  check(ctx);
  const k = nextHostK(ctx);
  let entry = ctx.host.get(k);
  if (entry && entry.op !== op) diverged(ctx);
  if (!entry) {
    entry = await track(
      ctx,
      run().then(
        (answer): SpacesHostEntry => ({ k, op, status: 200, answer: answer ?? null }),
        (e: unknown): SpacesHostEntry => {
          const status = (e as { status?: unknown } | null)?.status;
          return { k, op, status: typeof status === "number" && status >= 300 ? status : 0, answer: errMsg(e) };
        },
      ),
    );
    ctx.host.set(k, entry);
    ctx.added.host.push(entry);
    check(ctx);
  }
  if (entry.status >= 200 && entry.status < 300) return openAnswer(ctx, entry.answer) as T;
  throw entry.status ? Object.assign(new Error(String(entry.answer)), { status: entry.status }) : new Error(String(entry.answer));
}

/**
 * Under a call record, a Claw route called as the run's user (Spaces auth/core/logins/clawUser.ts), when the
 * call carries the user's token (XYNE_SPACES_CLAW_USER_TOKEN) in place of the agent's own:
 * `/api/<area>/claw/...` goes to `/internal/claw/user/<area>/...` with the door and body the data
 * plane sealed (the token itself is never sent). Undefined for any other call, which goes as before.
 */
function userDoor(resolved: { agent: boolean; app: boolean }, url: string, headers: Record<string, string>): { url: string; headers: Record<string, string> } | undefined {
  if (!callRecord.getStore() || !callEnv("XYNE_SPACES_CLAW_USER_TOKEN") || !resolved.agent || resolved.app) return undefined;
  const target = new URL(url);
  const route = CLAW_ROUTE.exec(target.pathname);
  if (!route) return undefined;
  target.pathname = `/internal/claw/user/${route[1]}${route[2] ?? ""}`;
  return { url: target.toString(), headers: Object.fromEntries(Object.entries(headers).filter(([k]) => !NOT_ON_USER_CALLS.has(k.toLowerCase()))) };
}

/** The user id in the call's Spaces token (XYNE_SPACES_TOKEN), or "". */
export function currentUserId(): string {
  return extractUserIdFromToken(callEnv("XYNE_SPACES_TOKEN") ?? "");
}

export async function spacesFetch(
  path: string,
  init?: RequestInit,
  auth?: SpacesAuthContext,
  /** sessionFallback false: a typed read route, which no `/claw`-less session route answers in the same shape. */
  opts: { sessionFallback?: boolean } = {},
): Promise<unknown> {
  const baseUrl = resolveBaseUrl(auth?.baseUrl);
  if (!baseUrl) {
    throw new Error("Spaces base URL is not configured. Set SPACES_BACKEND_URL (preferred) or XYNE_SPACES_URL.");
  }
  const resolved = resolveSpacesAuth(auth);
  const headers: Record<string, string> = {
    ...resolved.headers,
    // An agent's read for Claw's data plane comes back encrypted to it (lib/spaces-transit-lane.ts).
    // A bot's app-mode read stays as before: plaintext, like its /api/apps calls.
    ...(resolved.agent && !resolved.app ? spacesTransitLaneHeaders() : {}),
    "Content-Type": "application/json",
    ...(init?.headers as Record<string, string> | undefined),
  };
  const method = (init?.method ?? "GET").toUpperCase();
  const signed = (url: string) => (auth?.serviceSigner ? { ...headers, ...auth.serviceSigner(method, new URL(url).pathname) } : headers);

  // Under a call record: recorded, maybe through the user door, and no session fallback (it would renumber body requests).
  if (callRecord.getStore()) {
    const url = new URL(resolved.app ? appTokenPath(path) : path, `${baseUrl}/`).toString();
    const door = userDoor(resolved, url, headers);
    const hasBody = typeof init?.body === "string" && method !== "GET";
    let body: unknown;
    if (door && hasBody) {
      try {
        body = JSON.parse(init.body as string);
      } catch {
        throw new Error("Spaces call as the user: the request body is not JSON.");
      }
    }
    return recordedSpacesRequest({
      method,
      url: door?.url ?? url,
      bodyText: hasBody ? (init.body as string) : "",
      label: "Spaces API",
      ...(door ? { door: { body, baseUrl } } : {}),
      send: (sealed) =>
        configuredFetch(door?.url ?? url, {
          ...init,
          // The body exactly as sealed: its door's digest covers these bytes.
          ...(door && hasBody ? { body: sealed?.body ?? "" } : {}),
          headers: door ? { ...door.headers, [CLAW_DOOR_HEADER]: sealed?.door ?? "" } : signed(url),
          signal: init?.signal ?? AbortSignal.timeout(30_000),
        }, { origins: [baseUrl] }),
    });
  }

  const attempt = (p: string): Promise<SpacesAnswer> => {
    const url = new URL(p, `${baseUrl}/`).toString();
    // Fresh timeout signal per attempt (unless the caller supplied one) so a
    // first-attempt timeout doesn't instantly fail the fallback.
    return sendOnce(() => configuredFetch(url, {
      ...init,
      headers: signed(url),
      signal: init?.signal ?? AbortSignal.timeout(30_000),
    }, { origins: [baseUrl] }));
  };

  let res = await attempt(resolved.app ? appTokenPath(path) : path);

  // Resilience: the `/claw` endpoints are newer and may not exist (or be
  // method-mismatched) in every environment / deploy. Fall back to the original
  // (non-/claw) endpoint — battle-tested and also user-token-capable — on any
  // signal that the /claw ROUTE itself is the problem:
  //   - network error / timeout  (status 0) — unreachable
  //   - 404 Not Found            — the /claw route isn't mounted
  //   - 405 Method Not Allowed   — route exists but not for this verb
  //   - 502 / 503 / 504          — gateway down / rolling
  // This is SAFE for 404: if it's a route-missing 404 the original serves the
  // request; if it's a genuine resource-not-found the original ALSO 404s, so we
  // just return the same result (one extra request, no behaviour change).
  // We do NOT fall back on 400/401/403 — those are real request-level responses
  // (validation/auth) the original would return identically. Strips the `/claw`
  // segment wherever it sits, e.g. /api/vespaSearch/claw → /api/vespaSearch,
  // /api/memory/claw/search → /api/memory/search.
  // Not for the agent's own calls: the route without `/claw` reads only a user's session.
  const clawless = path.replace(/\/claw(?=\/|$)/, "");
  if (
    !(res.status >= 200 && res.status < 300) &&
    !resolved.agent &&
    opts.sessionFallback !== false &&
    clawless !== path &&
    (res.status === 0 ||
      res.status === 404 ||
      res.status === 405 ||
      res.status === 502 ||
      res.status === 503 ||
      res.status === 504)
  ) {
    const safePath = sanitizeForLog(path.split("?")[0]);
    const safeClawless = sanitizeForLog(clawless.split("?")[0]);
    console.warn(
      `[spaces-client] /claw route unavailable (${res.status || "network"}) for ${safePath} — falling back to ${safeClawless}`,
    );
    res = await attempt(clawless);
  }

  return answerFor(undefined, res, "Spaces API");
}

/** Stops the round for the data plane to open a downloaded container; refuses one that would not fit the next round. */
function openFile(ctx: CallRecordCtx, id: string, contentType: string, container: Buffer): never {
  const asked = [...Object.values(ctx.spaces.files ?? {}).map((f) => f.data), ...ctx.files.map((f) => f.container)];
  const bytes = asked.reduce((n, b64) => n + Buffer.byteLength(b64, "base64"), container.length);
  if (bytes > SPACES_MAX_FILE_BYTES) {
    throw new Error(`The files this call reads are over ${SPACES_MAX_FILE_BYTES / 1024 / 1024} MB together, the most one call can open.`);
  }
  ctx.files.push({ id, contentType, container: container.toString("base64") });
  return stop(ctx);
}

/**
 * Binary download variant of spacesFetch. Same auth handling, but returns
 * the raw response body as a Buffer + content-type for attachment downloads.
 * Under a call record a stored file comes encrypted to the data plane, which opens it for the next round.
 */
export async function spacesFetchBuffer(
  path: string,
  auth?: SpacesAuthContext,
  maxBytes = MAX_DOWNLOAD_BYTES,
): Promise<{ buffer: Buffer; contentType: string }> {
  const baseUrl = resolveBaseUrl(auth?.baseUrl);
  if (!baseUrl) throw new Error("Spaces base URL not configured");
  const resolved = resolveSpacesAuth(auth);

  const url = new URL(resolved.app ? appTokenPath(path) : path, `${baseUrl}/`).toString();
  // Not recorded (bytes re-run every round), but under a record it still goes through the user door.
  const ctx = callRecord.getStore();
  if (ctx) check(ctx);
  const door = userDoor(resolved, url, resolved.headers);
  const id = `download GET ${door?.url ?? url}`;
  const opened = ctx?.spaces.files?.[id];
  if (opened) return { buffer: Buffer.from(opened.data, "base64"), contentType: opened.contentType };
  // The person's calls (by door) and the agent's own are answered for the data plane, as in spacesFetch.
  const forDataPlane = ctx !== undefined && resolved.agent && !resolved.app;
  const headers: Record<string, string> = { ...(door?.headers ?? resolved.headers) };
  if (forDataPlane) headers[FILE_ENCRYPTION_HEADER] = FILE_CONTAINER_MAGIC;
  if (door && ctx) {
    // Its own door every round (never recorded, so the data plane keeps sealing it).
    const sealed = await sealedCall(ctx, { method: "GET", url: door.url, bodyText: "", door: { body: undefined, baseUrl } }, id);
    headers[CLAW_DOOR_HEADER] = sealed.door;
  } else if (forDataPlane) {
    Object.assign(headers, spacesTransitLaneHeaders());
  } else if (auth?.serviceSigner) {
    Object.assign(headers, auth.serviceSigner("GET", new URL(url).pathname));
  }
  const response = await configuredFetch(door?.url ?? url, {
    headers,
    signal: AbortSignal.timeout(30_000),
  }, { origins: [baseUrl], maxResponseBytes: maxBytes });

  if (!response.ok) {
    const text = (await response.text().catch(() => "")).slice(0, 300);
    if (ctx && door && doorRefused({ status: response.status, answer: text })) {
      doorExpired(ctx);
    }
    throw new SpacesApiError(response.status, `Spaces API ${response.status}: ${text}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const contentType = response.headers.get("content-type") ?? "application/octet-stream";
  if (forDataPlane && buffer.subarray(0, FILE_CONTAINER_MAGIC.length).toString("latin1") === FILE_CONTAINER_MAGIC) openFile(ctx, id, contentType, buffer);
  return { buffer, contentType };
}

/**
 * App-token variant of spacesFetch. Hits the `/api/apps/*` routes (gated by
 * Spaces' `authenticateApp` middleware) using the agent's app token as Bearer.
 *
 * Used by tool `appHandler`s when the spaces MCP runs in APP MODE — i.e. the
 * run is attributed to an agent's app user, which has no Spaces login session
 * but does have a valid app token. The app routes resolve the acting user from
 * the app token itself, so no session id / workspace id is needed.
 */
export async function appFetch(path: string, init?: RequestInit, auth?: SpacesAuthContext): Promise<unknown> {
  const token = auth?.token ?? callEnv("XYNE_SPACES_TOKEN") ?? "";
  const baseUrl = resolveBaseUrl(auth?.baseUrl);
  if (!baseUrl) throw new Error("Spaces base URL is not configured.");
  if (!token) throw new Error("Spaces app token is missing for this request.");

  const url = `${baseUrl}/api/apps${path}`;
  return recordedSpacesRequest({
    method: (init?.method ?? "GET").toUpperCase(),
    url,
    bodyText: typeof init?.body === "string" ? init.body : "",
    label: "Spaces app API",
    send: () =>
      configuredFetch(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(init?.headers as Record<string, string> | undefined),
        },
        signal: init?.signal ?? AbortSignal.timeout(30_000),
      }, { origins: [baseUrl] }),
  });
}

/**
 * Binary download over the APP-token surface (`/api/apps/*`). The app twin of
 * spacesFetchBuffer: authenticates with the agent's app token (Bearer) instead
 * of a user session, so it works in headless/automation runs where there is no
 * user JWT. Used by tools that must pull raw bytes (e.g. attachment download)
 * through an app endpoint such as `/api/apps/files/download/:attachmentId`.
 */
export async function appFetchBuffer(
  path: string,
  auth?: SpacesAuthContext,
  maxBytes = MAX_DOWNLOAD_BYTES,
): Promise<{ buffer: Buffer; contentType: string }> {
  const token = auth?.token ?? callEnv("XYNE_SPACES_TOKEN") ?? "";
  const baseUrl = resolveBaseUrl(auth?.baseUrl);
  if (!baseUrl) throw new Error("Spaces base URL is not configured.");
  if (!token) throw new Error("Spaces app token is missing for this request.");

  const url = `${baseUrl}/api/apps${path}`;
  const response = await configuredFetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  }, { origins: [baseUrl], maxResponseBytes: maxBytes });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new SpacesApiError(response.status, `Spaces app API ${response.status}: ${text.slice(0, 300)}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  return { buffer, contentType: response.headers.get("content-type") ?? "application/octet-stream" };
}

export async function search(params: Record<string, string>, auth?: SpacesAuthContext): Promise<unknown> {
  const qs = new URLSearchParams(params).toString();
  return spacesFetch(`/api/vespaSearch/claw?${qs}`, undefined, auth);
}

export async function memorySearch(body: Record<string, unknown>, auth?: SpacesAuthContext): Promise<unknown> {
  const payload = JSON.stringify(body);
  return spacesFetch("/api/memory/claw/search", {
    method: "POST",
    body: payload,
  }, auth);
}
