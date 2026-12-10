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

import { callEnv } from "./call-env.js";
import { spacesTransitLaneHeaders } from "./spaces-transit-lane.js";
import { serversHost } from "./spaces-tools/host.js";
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
  /** The signed-in user's own Spaces cookie, forwarded from their browser request. */
  cookie?: string;
}

/**
 * Auth headers for one Spaces request, by mode (first match wins):
 *   agent token → Bearer only;  an app token (an agent's bot, isAppToken) → Bearer only;
 *   forwarded cookie → Cookie only;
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
  if (auth?.cookie) return { agent: false, app: false, headers: { Cookie: auth.cookie, ...ws } };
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
  "/api/query/claw",
  "/api/tickets/claw",
  "/api/conversations/claw",
  "/api/calls/claw",
  "/api/canvas/claw",
  "/api/vespaSearch/claw",
  "/api/dashboard/claw",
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
/** Credentials a Claw user call never sends: the envelope is its only one, and its answer is always for Claw. */
const NOT_ON_USER_CALLS = new Set(["authorization", "cookie", "x-claw-transit-lane"]);

/**
 * A Claw route called as the run's user (Spaces framework/clawUser.ts), when the call carries the
 * user's token (XYNE_SPACES_CLAW_USER_TOKEN) and the host can seal: `/api/<area>/claw/...` goes to
 * `/internal/claw/user/<area>/...` with a fresh envelope of the token, as the JSON body
 * `{ envelope }` (the real body its payload) or, without a JSON body, in the
 * `x-xyne-claw-envelope` header (the body as it is). Undefined for any other call, which goes as before.
 */
async function clawUserRequest(
  resolved: { agent: boolean; app: boolean },
  url: string,
  init: RequestInit | undefined,
  headers: Record<string, string>,
): Promise<{ url: string; headers: Record<string, string>; body?: string } | undefined> {
  const jwt = callEnv("XYNE_SPACES_CLAW_USER_TOKEN") ?? "";
  const seal = serversHost().sealClawUserEnvelope;
  // Only in place of the agent's own token: a call with any other identity keeps it. And only in
  // the data plane's lane: Spaces always encrypts this door's answer to the data plane.
  if (!jwt || !seal || !resolved.agent || resolved.app || !Object.keys(spacesTransitLaneHeaders()).length) return undefined;
  const target = new URL(url);
  const route = CLAW_ROUTE.exec(target.pathname);
  if (!route) return undefined;
  target.pathname = `/internal/claw/user/${route[1]}${route[2] ?? ""}`;
  const own = Object.fromEntries(Object.entries(headers).filter(([k]) => !NOT_ON_USER_CALLS.has(k.toLowerCase())));
  const method = (init?.method ?? "GET").toUpperCase();
  const json = typeof init?.body === "string" && method !== "GET" && method !== "HEAD" ? init.body : undefined;
  let payload: unknown;
  if (json !== undefined) {
    try {
      payload = JSON.parse(json);
    } catch {
      throw new Error("Spaces call as the user: the request body is not JSON.");
    }
  }
  let envelope: string;
  try {
    envelope = json !== undefined ? await seal(jwt, payload) : await seal(jwt);
  } catch (err) {
    // Never on to the agent's own token: the call fails instead.
    throw new Error(`Spaces call as the user failed: the request could not be sealed (${errMsg(err).split(jwt).join("[token]").slice(0, 300)}).`);
  }
  return json !== undefined
    ? { url: target.toString(), headers: { ...own, "Content-Type": "application/json" }, body: JSON.stringify({ envelope }) }
    : { url: target.toString(), headers: { ...own, "x-xyne-claw-envelope": envelope } };
}

/** The user id in the call's Spaces token (XYNE_SPACES_TOKEN), or "". */
export function currentUserId(): string {
  return extractUserIdFromToken(callEnv("XYNE_SPACES_TOKEN") ?? "");
}

export async function spacesFetch(path: string, init?: RequestInit, auth?: SpacesAuthContext): Promise<unknown> {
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

  type Attempt =
    | { ok: true; json: unknown }
    | { ok: false; status: number | null; text: string };

  const attempt = async (p: string): Promise<Attempt> => {
    const url = new URL(p, `${baseUrl}/`).toString();
    // Outside the try: a call as the user that can't be sealed fails, never as a network error.
    const asUser = await clawUserRequest(resolved, url, init, headers);
    try {
      // Fresh timeout signal per attempt (unless the caller supplied one) so a
      // first-attempt timeout doesn't instantly fail the fallback.
      const response = await configuredFetch(asUser?.url ?? url, {
        ...init,
        ...(asUser?.body ? { body: asUser.body } : {}),
        headers: asUser?.headers ?? (auth?.serviceSigner
          ? { ...headers, ...auth.serviceSigner(init?.method ?? "GET", new URL(url).pathname) }
          : headers),
        signal: init?.signal ?? AbortSignal.timeout(30_000),
      }, { origins: [baseUrl] });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        return { ok: false, status: response.status, text };
      }
      return { ok: true, json: await response.json() };
    } catch (err) {
      // Network error / timeout — the endpoint is unreachable.
      return { ok: false, status: null, text: errMsg(err) };
    }
  };

  let res = await attempt(resolved.app ? appTokenPath(path) : path);

  // Resilience: the `/claw` endpoints are newer and may not exist (or be
  // method-mismatched) in every environment / deploy. Fall back to the original
  // (non-/claw) endpoint — battle-tested and also user-token-capable — on any
  // signal that the /claw ROUTE itself is the problem:
  //   - network error / timeout  (status null) — unreachable
  //   - 404 Not Found            — the /claw route isn't mounted
  //   - 405 Method Not Allowed   — route exists but not for this verb
  //   - 502 / 503 / 504          — gateway down / rolling
  // This is SAFE for 404: if it's a route-missing 404 the original serves the
  // request; if it's a genuine resource-not-found the original ALSO 404s, so we
  // just return the same result (one extra request, no behaviour change).
  // We do NOT fall back on 400/401/403 — those are real request-level responses
  // (validation/auth) the original would return identically. Strips the `/claw`
  // segment wherever it sits, e.g. /api/query/claw → /api/query,
  // /api/memory/claw/search → /api/memory/search.
  // Not for the agent's own calls: the route without `/claw` reads only a user's session.
  const clawless = path.replace(/\/claw(?=\/|$)/, "");
  if (
    !res.ok &&
    !resolved.agent &&
    clawless !== path &&
    (res.status === null ||
      res.status === 404 ||
      res.status === 405 ||
      res.status === 502 ||
      res.status === 503 ||
      res.status === 504)
  ) {
    const safePath = sanitizeForLog(path);
    const safeClawless = sanitizeForLog(clawless);
    console.warn(
      `[spaces-client] /claw route unavailable (${res.status ?? "network"}) for ${safePath} — falling back to ${safeClawless}`,
    );
    res = await attempt(clawless);
  }

  if (!res.ok) {
    throw new SpacesApiError(res.status ?? 0, `Spaces API ${res.status ?? "network error"}: ${res.text.slice(0, 500)}`);
  }
  return res.json;
}

/**
 * Binary download variant of spacesFetch. Same auth handling, but returns
 * the raw response body as a Buffer + content-type for attachment downloads.
 */
export async function spacesFetchBuffer(
  path: string,
  auth?: SpacesAuthContext,
): Promise<{ buffer: Buffer; contentType: string }> {
  const baseUrl = resolveBaseUrl(auth?.baseUrl);
  if (!baseUrl) throw new Error("Spaces base URL not configured");
  const resolved = resolveSpacesAuth(auth);

  const url = new URL(resolved.app ? appTokenPath(path) : path, `${baseUrl}/`).toString();
  const asUser = await clawUserRequest(resolved, url, undefined, resolved.headers);
  const response = await configuredFetch(asUser?.url ?? url, {
    headers: asUser?.headers ?? (auth?.serviceSigner ? { ...resolved.headers, ...auth.serviceSigner("GET", new URL(url).pathname) } : resolved.headers),
    signal: AbortSignal.timeout(30_000),
  }, { origins: [baseUrl], maxResponseBytes: MAX_DOWNLOAD_BYTES });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new SpacesApiError(response.status, `Spaces API ${response.status}: ${text.slice(0, 300)}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  return { buffer, contentType: response.headers.get("content-type") ?? "application/octet-stream" };
}

/** Plain-text variant of spacesFetch — returns the response body as a string. */
export async function spacesFetchText(path: string, auth?: SpacesAuthContext): Promise<string> {
  const baseUrl = resolveBaseUrl(auth?.baseUrl);
  if (!baseUrl) throw new Error("Spaces base URL not configured");
  const resolved = resolveSpacesAuth(auth);

  const url = new URL(resolved.app ? appTokenPath(path) : path, `${baseUrl}/`).toString();
  const asUser = await clawUserRequest(resolved, url, undefined, resolved.headers);
  const response = await configuredFetch(asUser?.url ?? url, {
    headers: asUser?.headers ?? (auth?.serviceSigner ? { ...resolved.headers, ...auth.serviceSigner("GET", new URL(url).pathname) } : resolved.headers),
    signal: AbortSignal.timeout(30_000),
  }, { origins: [baseUrl] });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new SpacesApiError(response.status, `Spaces API ${response.status}: ${text.slice(0, 300)}`);
  }
  return response.text();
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
  const response = await configuredFetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers as Record<string, string> | undefined),
    },
    signal: init?.signal ?? AbortSignal.timeout(30_000),
  }, { origins: [baseUrl] });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new SpacesApiError(response.status, `Spaces app API ${response.status}: ${text.slice(0, 500)}`);
  }
  return response.json();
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
): Promise<{ buffer: Buffer; contentType: string }> {
  const token = auth?.token ?? callEnv("XYNE_SPACES_TOKEN") ?? "";
  const baseUrl = resolveBaseUrl(auth?.baseUrl);
  if (!baseUrl) throw new Error("Spaces base URL is not configured.");
  if (!token) throw new Error("Spaces app token is missing for this request.");

  const url = `${baseUrl}/api/apps${path}`;
  const response = await configuredFetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  }, { origins: [baseUrl], maxResponseBytes: MAX_DOWNLOAD_BYTES });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new SpacesApiError(response.status, `Spaces app API ${response.status}: ${text.slice(0, 300)}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  return { buffer, contentType: response.headers.get("content-type") ?? "application/octet-stream" };
}

export interface QueryAST {
  model: string;
  operation: "findMany" | "count";
  where?: Record<string, unknown>;
  orderBy?: Record<string, string> | Array<Record<string, string>>;
  take?: number;
  skip?: number;
  include?: Record<string, unknown>;
  select?: Record<string, unknown>;
}

// Opt-in outbound-query tracing. Off by default so the hot path is silent; set
// SPACES_CLIENT_DEBUG=1 to see model/operation per query when diagnosing a
// specific run. Never logs where/param/body VALUES (PII) — shape only.
const SPACES_CLIENT_DEBUG = callEnv("SPACES_CLIENT_DEBUG") === "1";

export async function interact(ast: QueryAST, auth?: SpacesAuthContext): Promise<unknown> {
  const payload = JSON.stringify(ast);
  if (SPACES_CLIENT_DEBUG) {
    console.error(`[spaces-client] POST /api/query/claw model=${ast.model} op=${ast.operation}`);
  }
  const result = (await spacesFetch("/api/query/claw", {
    method: "POST",
    body: payload,
  }, auth)) as { data: unknown };
  return result.data;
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
