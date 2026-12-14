/**
 * Request and response shapes of the MCP service (apps/xyne-claw-mcp-service).
 * Every list or call is a dispatch: it carries the connector and the service builds the
 * launch. The data plane dispatches with stored credentials it opened; claw-auth only with
 * credentials it issued itself or a person just typed (`inline`), and evicts or restarts.
 */
import { createHash } from "node:crypto";
import type { ConnectorSpec } from "./connectors/launch.js";
import type { ShapedResult } from "./shape.js";

export const MCP_SERVICE_NAME = "xyne-claw-mcp";

/** Header carrying the session key of a request. */
export const MCP_SESSION_KEY_HEADER = "x-mcp-session-key";

/** Timeout of tools/list and tools/call inside the service. */
export const MCP_REQUEST_TIMEOUT_MS = 600_000;

export const MCP_SERVICE_PATHS = {
  /** A tool call or tool listing on a connection (DispatchRequest). */
  dispatch: "/v1/tools/dispatch",
  evict: "/v1/sessions/evict",
  restart: "/v1/sessions/restart",
} as const;

/** Command of a builtin server launch: `{ cmd: BUILTIN_SERVER_CMD, args: [<name>] }`. */
export const BUILTIN_SERVER_CMD = "xyne-mcp-server";

export type LaunchSpec =
  | { transport: "http"; url: string; headers: Record<string, string> }
  | {
      transport: "stdio";
      cmd: string;
      args: string[];
      env: Record<string, string>;
      /** name → content; written 0600 per session, `{{file:<name>}}` → its path. */
      files?: Record<string, string>;
    };

export interface SessionTarget {
  /** Session cache key computed by claw-auth (user × server × scope). */
  key: string;
  serverType: string;
  /**
   * Hash of the credentials the session runs with. A live session with a
   * different fingerprint is closed and restarted. Empty matches any session.
   */
  fingerprint: string;
  /** Built by the service from the dispatch's connector. */
  launch?: LaunchSpec;
}

/**
 * How the MCP service handles a dispatched call. claw-auth decides these; the
 * data plane passes them on unread.
 */
export interface DispatchFlags {
  /** Forward binary content as attachments (the connector's forwardFiles). */
  forwardFiles?: boolean;
  /** Per-session throttle, retry and real-status probe (bitbucket only). */
  throttle?: "bitbucket";
  /**
   * Add the upstream citation for the call (Grafana Explore / Bitbucket PR link),
   * built from the connection's URL, with its inline token on the first line.
   */
  upstreamCitation?: boolean;
}

/**
 * An MCP tool call (or tool listing) as claw-auth decided it (`data.dispatch` from
 * /sessions/:id/mcp/call). The data plane posts it to the MCP service as-is.
 */
export interface DispatchRequest {
  /** The session to use or start; never carries `launch`: the service builds it from `connector`. */
  session: Omit<SessionTarget, "launch">;
  /** The connection to start: its connector and credentials (stored ones by handle). */
  connector: ConnectorSpec;
  /** "call" (the default) runs `tool`; "list" returns the connection's tools (`ListResult`). */
  action?: "call" | "list";
  tool: string;
  arguments: Record<string, unknown>;
  meta?: Record<string, unknown>;
  flags: DispatchFlags;
  /** The call record of a Spaces call (docs/claw-spaces-tools.md). Set only by the data plane; never from claw-auth. */
  spaces?: SpacesCall;
}

/** Where claw-auth serves the Spaces tools' host operations (`/canvas/read`, `/canvas/edit`, `/attachments/ingest`). */
export const SPACES_HOST_RELAY_PATH = "/claw/api/v1/internal/spaces-tools";
/** Header carrying the host token claw-auth minted into the dispatch (`credentials.inline.hostToken`). */
export const SPACES_HOST_TOKEN_HEADER = "x-claw-spaces-host-token";
/** The only keys of a Spaces write's `facts`: values are short strings, never sealed text. */
export const SPACES_FACT_KEYS = ["id", "xyneId", "url", "kind", "count"] as const;
export const SPACES_FACT_MAX_CHARS = 512;
export type SpacesFacts = Partial<Record<(typeof SPACES_FACT_KEYS)[number], string>>;

export const SPACES_HOST_OPS = ["canvas-read", "canvas-edit", "attachments-ingest"] as const;
export type SpacesHostOp = (typeof SPACES_HOST_OPS)[number];

/**
 * One recorded answer. `status` is the HTTP status, 0 when there was no usable answer (network error,
 * timeout, a 2xx body that is not JSON). `answer`: a 2xx's JSON as returned, ENC tokens included;
 * otherwise the error text.
 */
export interface SpacesAnswer {
  status: number;
  answer: unknown;
}
export interface SpacesGetEntry extends SpacesAnswer {
  /** `GET <absolute URL as sent>` */
  key: string;
}
/** The k-th request with a body (counted from 0, in the order the tool issues them). */
export interface SpacesBodyEntry extends SpacesAnswer {
  k: number;
  method: string;
  /** path?query as sent */
  path: string;
  /** base64url(sha256(`${method} ${path}\n${bodyText}`)): binds the write to its exact body. */
  digest: string;
}
export interface SpacesHostEntry extends SpacesAnswer {
  k: number;
  op: SpacesHostOp | "clock";
}
export interface SpacesCallRecord {
  gets: SpacesGetEntry[];
  bodies: SpacesBodyEntry[];
  host: SpacesHostEntry[];
}

/** What the data plane sends with each round of a Spaces call. */
export interface SpacesCall {
  /** 1-based; logs and checks only. */
  round: number;
  /** The data plane's transit lane version (digits). */
  lane: string;
  /** Sealed `{ jwt, iat }`, present iff the dispatch carries a Claw user token; fresh every round. */
  doorEnvelope?: string;
  /** ENC token → plaintext. */
  opened: Record<string, string>;
  /** Body k (decimal) → its seal request's digest and the sealed `{ jwt, iat, payload: body }`; fresh every round. */
  sealed: Record<string, { digest: string; envelope: string }>;
  record: SpacesCallRecord;
}

export interface SpacesSealNeed {
  k: number;
  method: string;
  path: string;
  digest: string;
  body: unknown;
}

/** What a round needs before the next: tokens to open, bodies to seal, a fresh door envelope. */
export interface SpacesNeeds {
  open: string[];
  seal: SpacesSealNeed[];
  door: boolean;
  /** Only the entries added this round. */
  record: SpacesCallRecord;
}

/** The MCP service's reply to a Spaces call round. */
export type SpacesDispatchReply =
  | { ok: true; result: ShapedResult }
  | { ok: true; needs: SpacesNeeds }
  | Extract<ServiceResponse<never>, { ok: false }>;

/** What a dispatch with `action: "list"` returns. */
export interface ListResult {
  tools: ToolDescriptor[];
}

export interface EvictRequest {
  /** Close sessions whose key equals one of these or starts with `<key>:`. */
  scopedKeys?: string[];
  /** Close sessions whose key starts with one of these. */
  prefixes?: string[];
}

export interface RestartRequest {
  serverType?: string;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type ServiceErrorCode = "launch-required" | "launch-not-allowed" | "tool-error" | "bad-request" | "unauthorized";

export type ServiceResponse<T> =
  | { ok: true; result: T }
  /** httpStatus: a Spaces call's upstream status, when the tool set `_meta.httpStatus`. */
  | { ok: false; code: ServiceErrorCode; error: string; httpStatus?: number };

/** sha256 of the exact request body, base64url. Signed into the service assertion. */
export function bodyHash(body: string | Buffer): string {
  return createHash("sha256").update(body).digest("base64url");
}

/** True when a session key matches an evict request. */
export function evictMatches(key: string, req: EvictRequest): boolean {
  for (const scoped of req.scopedKeys ?? []) {
    if (key === scoped || key.startsWith(`${scoped}:`)) return true;
  }
  for (const prefix of req.prefixes ?? []) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

/** Thrown when the service needs the launch spec for a session (409 launch-required). */
export class LaunchRequiredError extends Error {
  constructor(key: string) {
    super(`launch required for session ${key}`);
    this.name = "LaunchRequiredError";
  }
}
