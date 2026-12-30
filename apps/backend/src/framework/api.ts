import express, { type Application, type CookieOptions, type ErrorRequestHandler, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { IncomingHttpHeaders } from 'node:http';
import { Readable, pipeline } from 'node:stream';
import { z } from 'zod';
import { isCiphertextValue } from '@xyne/shared';
import { deriveFactsFromPlaintext } from '@/services/encryption/facts';
import { fieldsWithFacts, recordApiBodyForm, recordApiBodyWrapped, recordApiContractApplied, recordApiFactsDerived, recordApiFactsError, runWithRoute } from '@/services/otel/apiMetrics';
import {
  UnreadableString,
  copyAtPath,
  coversPath,
  derivedNames,
  forEachLeaf,
  formatRequestPath,
  makeUnreadable,
  requestPathsOf,
  mapAtPath,
  parseRequestPath,
  requestContractOf,
  routeAllowsCookie,
  type AnyRouteContract,
  type RequestContract,
  type RouteBody,
  type RouteDerived,
  type RouteParams,
  type RouteTable,
  type RouteQuery,
  type RouteResponse,
  type RouteAuth as SharedRouteAuth,
  type RouteAuths,
  internalAuth,
  auth as apiAuth,
  clawSessionRoutes,
  internalRouteNames,
  routeNames,
  sdkApiAuth,
  sdkRouteNames,
} from '@xyne/spec';
import { config } from '@/config/env';
import { authMiddleware } from '@/middleware/auth';
import { rateLimitStep, type RateLimitName } from '@/middleware/rateLimiters';
import { authenticateSdk } from '@/middleware/sdkAuth';
import { verifySamCallback } from '@/middleware/samCallbackAuth';
import { requireYSweetServerToken } from '@/middleware/ysweetServerAuth';
import { verifyTranscriptionAgent } from '@/middleware/transcriptionAgentAuth';
import { validateS2SKey } from '@/middleware/validateS2SKey';
import { authenticateClawService, authenticateService } from '@/claw/serviceAuth';
import { typedRouteGuestCallWorkspace, typedRouteWorkspaceScope } from '@/bypassAcl/requestAuthServices';
import { clawTransitLane } from '@/claw/agentApps';
import { clawDoorTransform, encryptedRoute } from '@/middleware/encryptedRoute';
import { getEncryptionProvider } from '@/services/encryption';
import { recordEncTransformRefused, recordEncTransformSkipped } from '@/services/otel/transformRequestMetrics';
import { encryptResponseBodyMiddleware, transitCaller } from '@/middleware/decryptionMiddleware';
import type { TransitCaller } from '@/services/encryption/types';
import { runWithScopeParent } from '@/services/scopeContext';
import { workspaceOfParent, type Parent, type ParentKind } from '@/services/scopeParent';
import { AppError, errorHandler } from '@/middleware/errorHandler';
import multer from 'multer';
import { authenticateApp, parseTransitProxyHeader, TRANSIT_PROXY_HEADER } from '@/apps/middelware/authenticator';
import { slackAuthenticateApp } from '@/apps/platform-adapters/slack/middleware';
import { requireTransitProxyIngress } from '@/apps/middelware/requireTransitProxy';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import { clawUserLogin, clawUserPath } from './clawUser';
import { API_PREFIX, INTERNAL_API_PREFIX, ROUTER_OPTIONS, SDK_API_PREFIX, findContract, productRouteOf, registerContract, registerCopyOf } from './contractGate';
import { isAllowedRedirect } from './redirectTargets';
import { openResponseFields, UnreadableResponseError } from './unreadableResponse';
import { answerForCaller } from './answerEncryption';

/**
 * A cookie an answer sets or clears, with Express's cookie options. Only the cookies the route's
 * contract lists (`cookies`) may be set or cleared; any other is refused when the answer is sent.
 */
export type CookieOp =
  | { readonly set: string; readonly value: string; readonly options: CookieOptions }
  | { readonly clear: string; readonly options?: CookieOptions };

/**
 * A handler's (or an access check's) answer when it is not the success response: the status
 * and the JSON body, sent as they are. Thrown instead of writing to `res`, which they never get.
 */
export class ContractError extends Error {
  /**
   * `error` is the message, or a structured one where the API has always answered that way (a
   * zod `flatten()` of the field errors, for example); an API that has always answered only a
   * `message` keeps doing so. `cookies` are set or cleared with the error (a failed refresh
   * clears the login cookies), as are the cookies the controller set on its reply before.
   */
  constructor(
    readonly status: number,
    readonly body: ({ error: string | Record<string, unknown> } | { message: string }) & { code?: string } & Record<string, unknown>,
    readonly cookies?: readonly CookieOp[],
    /** Headers sent with this refusal only (e.g. `Retry-After` on a 429). */
    readonly headers?: Record<string, string>,
  ) {
    super(typeof body.error === 'string' ? body.error : body.error !== undefined ? JSON.stringify(body.error) : String(body.message));
    this.name = 'ContractError';
  }
}

/**
 * An Express route's answer from a core it shares with a typed route: what `run` returns, as JSON
 * with `status` (nothing, `undefined`: 204), or the ContractError it throws (its status, body and
 * headers). Anything else goes on to the app's error handler.
 */
export async function sendCoreAnswer(res: Response, run: () => Promise<unknown>, status = 200): Promise<void> {
  let body: unknown;
  try {
    body = await run();
  } catch (error) {
    if (!(error instanceof ContractError)) throw error;
    if (error.headers) res.set(error.headers);
    res.status(error.status).json(error.body);
    return;
  }
  if (body === undefined) res.status(204).end();
  else res.status(status).json(body);
}

/**
 * An answer that sends the browser elsewhere (OAuth and login flows): `return redirect(url)`.
 * Only for a contract with `redirect: true`, and only to an allowed target (redirectTargets.ts).
 * Cookies go on the reply (`reply.cookie(...)`).
 */
export class Redirect {
  constructor(
    readonly url: string,
    readonly status: number,
  ) {}
}
export const redirect = (url: string, options: { status?: 301 | 302 | 303 | 307 | 308 } = {}): Redirect => new Redirect(url, options.status ?? 302);

/** An answer that is an HTML page: `return html(markup)`. Only for a contract with `html: true`. */
export class Html {
  constructor(
    readonly markup: string,
    readonly status: number,
  ) {}
}
export const html = (markup: string, options: { status?: number } = {}): Html => new Html(markup, options.status ?? 200);

/**
 * An answer that is a file (a download, an image, a PDF): `return file(buffer | stream)`. Only for a
 * contract with `file: true`. Its headers (Content-Type, Content-Disposition, Range) and status are
 * set on the reply, e.g. with utils/safeAttachmentDownload's helpers: `setSafeDownloadHeaders(reply, …)`.
 * Without a Content-Type it is sent as `application/octet-stream`. A stream is piped and destroyed
 * if the client goes away.
 */
export class FileAnswer {
  constructor(readonly body: Buffer | Readable) {}
}
export const file = (body: Buffer | Readable): FileAnswer => new FileAnswer(body);

/**
 * An answer the controller writes itself, as it goes: server-sent events, or a long-running
 * answer. `return stream(async (res) => { … })`. Only for a contract with `stream: true`. The
 * reply's status, headers and cookies are set first; `write` then owns the response (its
 * headers, every write, and `res.end()`). A throw before anything is sent answers 500; after,
 * the response is ended.
 */
export class StreamAnswer {
  constructor(readonly write: (res: Response) => Promise<void>) {}
}
export const stream = (write: (res: Response) => Promise<void>): StreamAnswer => new StreamAnswer(write);

/** Sets and clears the answer's cookies; refuses (throws) a cookie the contract does not list. */
function applyCookies(res: Response, contract: AnyRouteContract, cookies: readonly CookieOp[]): void {
  for (const op of cookies) {
    const name = 'set' in op ? op.set : op.clear;
    if (!routeAllowsCookie(contract, name)) {
      throw new Error(`[api] ${contract.key} may not set or clear cookie "${name}": add it to the contract's cookies`);
    }
  }
  for (const op of cookies) {
    if ('set' in op) res.cookie(op.set, op.value, op.options);
    else res.clearCookie(op.clear, op.options);
  }
}

/**
 * How the caller logs in. Default `session`; anything else is written on the route, so a
 * `public` route stands out in review.
 * - `session`: a dashboard user (authMiddleware.authenticate).
 * - `app`: a Xyne App's bot token (authenticateApp).
 * - `slack-app`: the same bot token, for the Slack-compatible API (/apps/slack/...):
 *   slackAuthenticateApp, which also answers every error the Slack way (HTTP 200,
 *   `{ ok: false, error }`), as Slack SDKs expect.
 * - `s2s`: another Xyne service, `x-s2s-key` against INTERNAL_S2S_KEY (validateS2SKey: the
 *   key the Claw callbacks use). Sets no user; a route that acts as one resolves it itself.
 * - `transcription-agent`: the Python transcription agent, `x-api-key` against
 *   TRANSCRIPTION_AGENT_API_KEY (verifyTranscriptionAgent).
 * - `mtls-service`: the mTLS certificate service, its signed one-shot service assertion, as
 *   `claw-service`.
 * - `sam-service`: the SAM service's callbacks, `Authorization: Basic <SAM_API_KEY>`
 *   (verifySamCallback).
 * - `ysweet-token`: the y-sweet server, its signed service assertion
 *   (requireYSweetServerToken; 401 `{ error: 'Unauthorized' }` without it).
 * - `claw-service`: claw-auth (xyne-claw-auth), its signed one-shot service assertion in
 *   `x-service-assertion`, bound to the request's method and path (authenticateClawService,
 *   claw/serviceAuth.ts; 401 `{ error: 'Unauthorized' }`, 503 `{ error: 'Service unavailable' }`
 *   when the replay check cannot run). Sets req.clawService, no user.
 * - `claw-result`: claw-auth, as `claw-service`, bringing a run's result that Claw's data plane
 *   encrypted on its lane (clawResultLane). No user: the route's access check finds the run and
 *   names its workspace.
 * - `guest`: someone without an account (the call lobby's guests), through the ingress transit
 *   proxy, which encrypts their requests and decrypts their answers as it does for bots
 *   (guestGatewayCaller). No user: the route checks the guest itself (lobby cookie).
 * - `public`: nobody; the route checks the caller itself (webhook secret, signed state...).
 */
/** The login a route needs (the API's auth map gives each route its own). */
export type RouteAuth = SharedRouteAuth;

/**
 * The login a mounted route runs: its own, `claw-user` for a Claw route's copy at
 * /internal/claw/user/... (framework/clawUser.ts), or `sdk` for an SDK API route at
 * /api/sdk/v3/... (authenticateSdk: a session as a cookie or a Bearer header, or an app guest
 * token). The auth maps never name the last two.
 */
type MountAuth = RouteAuth | 'claw-user' | 'sdk';

/**
 * The `guest` login: its caller is the ingress transit proxy that relayed the guest's request
 * (requireTransitProxyIngress runs first), whose key the answer is encrypted for. Without the proxy
 * (TRANSIT_PROXY_ENABLED off) there is no header and the guest sends plaintext, as before.
 */
function guestGatewayCaller(req: Request, _res: Response, next: NextFunction): void {
  const proxyClient = parseTransitProxyHeader(req.headers[TRANSIT_PROXY_HEADER]);
  if (proxyClient) req.proxyClient = proxyClient;
  next();
}

/**
 * The lane of a `claw-result` call: Claw's data plane encrypted its fields. Without one the call is
 * refused while encryption is on.
 */
function clawResultLane(req: Request, res: Response, next: NextFunction): void {
  const lane = clawTransitLane(req);
  if (lane) req.proxyClient = lane;
  else if (config.enc.enableDbEncryption) {
    res.status(400).json({ error: 'Bad request', code: 'CLAW_LANE_REQUIRED' });
    return;
  }
  next();
}

/** The `session` routes claw-auth may also call for a signed-in user (the spec's clawSessionRoutes). */
const CLAW_SESSION_ROUTES: ReadonlySet<AnyRouteContract> = new Set<AnyRouteContract>(clawSessionRoutes);
/** Their login: the session cookie, or claw-auth's assertion with the user's Claw session token. */
const SESSION_OR_CLAW: RequestHandler[] = [authMiddleware.authenticateSessionOrClaw(authenticateClawService as RequestHandler)];

const AUTH_STEPS: Record<RouteAuth, RequestHandler[]> = {
  session: [authMiddleware.authenticate as RequestHandler],
  app: [authenticateApp as RequestHandler],
  'slack-app': [slackAuthenticateApp as RequestHandler],
  's2s': [validateS2SKey as RequestHandler],
  'transcription-agent': [verifyTranscriptionAgent as RequestHandler],
  'mtls-service': [authenticateService('xyne-mtls-auth') as RequestHandler],
  'sam-service': [verifySamCallback as RequestHandler],
  'ysweet-token': [requireYSweetServerToken as RequestHandler],
  'claw-service': [authenticateClawService as RequestHandler],
  'claw-result': [authenticateClawService as RequestHandler, clawResultLane],
  'claw-session': [authenticateClawService as RequestHandler, authMiddleware.authenticateClawSession as RequestHandler],
  guest: [guestGatewayCaller],
  public: [] };

/**
 * The limit a route gets when it names none, by its login. Our own services are left out ('none')
 * because one caller stands for everybody (the canvas server alone makes about 1,600 calls a
 * minute). Being a full Record, a new kind of login does not compile until someone picks its limit.
 */
const DEFAULT_RATE_LIMIT: Record<MountAuth, RateLimitName | 'none'> = {
  session: 'default',
  sdk: 'default',
  'claw-user': 'claw',
  'claw-session': 'claw',
  app: 'app',
  'slack-app': 'app',
  guest: 'public',
  public: 'public',
  s2s: 'none',
  'transcription-agent': 'none',
  'mtls-service': 'none',
  'sam-service': 'none',
  'ysweet-token': 'none',
  'claw-service': 'none',
  'claw-result': 'none',
};

/** A route's own answer to a request that breaks its contract, given the contract's issues. */
export type InvalidRequest = (issues: z.core.$ZodIssue[]) => ContractError;

/**
 * Where an `app` / `slack-app` route finds the id of the record it acts on: `params.X`, `query.X`,
 * `body.X` (the checked request), or `access.<check>.<field>` (an id an access check resolved,
 * e.g. the channel a `channelName` names).
 */
export type ParentSource = { kind: ParentKind; from: `${'params' | 'query' | 'body' | 'access'}.${string}` };

/**
 * The record an `app` / `slack-app` route acts on: every internal call the route makes is for it
 * (services/scopeHeaders.ts). A list is tried in order: the first entry whose id is present is used.
 * `'none'`: the route names no one record (a list, a search, a create): its calls are for the
 * caller's own user row, the app's bot user in the login's workspace.
 */
export type RouteParent = ParentEntry | readonly ParentEntry[] | 'none';
export type ParentEntry = ParentSource;

/** The Xyne App behind an `app` route's bot token (authenticateApp). */
export type AppCaller = {
  appId: string;
  installedAppId: string;
  /** The permission scopes granted to the install, e.g. `chat:write`. */
  permissions: string[];
  /** The app's permissions changed and await a reinstall. */
  permissionsStale: boolean;
};

/** What an access check gets: the checked request, never the raw one. */
export type CheckInput<C> = {
  params: RouteParams<C>;
  query: RouteQuery<C>;
  body: RouteBody<C>;
  user: AuthenticatedUser | undefined;
  app: AppCaller | undefined;
  /** The request's method and full path (no query string), for checks that decide by route (the route ACL). */
  route: { method: string; path: string };
  /** The request headers (read only): device and app-version headers a few routes record. */
  headers: Readonly<IncomingHttpHeaders>;
  /** The request cookies (read only, cookie-parser): the pending-login cookie of the invitation routes. */
  cookies: Readonly<Record<string, string | undefined>>;
  /** The request's protocol (`http` / `https`, Express's req.protocol): the URL helpers' fallback behind the forwarded one. */
  protocol: string;
  /**
   * Whom the request's transit operations are for (transitCaller): the access token the login
   * verified, from the cookie or, on the SDK API, a Bearer header; or the transit proxy.
   */
  transitCaller: TransitCaller;
  /**
   * The request body exactly as sent, for signature checks: the whole body with the `rawBody`
   * option, the JSON body's bytes with `keepRawBody`; else undefined.
   */
  rawBody: Buffer | undefined;
};

/**
 * One access check: runs after the request is checked against its contract, before the
 * encryption pipeline and the handler. Throws ContractError to refuse; what it returns, the
 * handler gets under `access.<name>` (e.g. the channel it resolved).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AccessCheck<T = unknown> = (input: CheckInput<any>) => Promise<T>;
export type AccessChecks = Record<string, AccessCheck>;
type AccessResults<A extends AccessChecks> = { [K in keyof A]: Awaited<ReturnType<A[K]>> };

/** What the handler gets. No `req`, no `res`: everything it may read is here, checked. */
export type HandlerInput<C, A extends AccessChecks> = CheckInput<C> & {
  /** Facts the encryption service derived from the encrypted fields; absent when none. */
  derived: RouteDerived<C>;
  /** What the route's access checks returned, by name. */
  access: AccessResults<A>;
  /** Uploaded files (the route's `upload` step), else undefined. */
  files: Express.Multer.File[] | undefined;
  ip: string | undefined;
  userAgent: string | undefined;
};

/**
 * The workspace whose DEK a route's encrypted fields are stored under: the caller's login's, as a
 * mutator's args are stored under its context's workspace.
 */
async function loginWorkspace(req: Request): Promise<string> {
  const workspaceId = req.user?.workspaceId;
  if (!workspaceId) throw new Error('[api] encrypted route: the login set no workspace');
  return workspaceId;
}

/**
 * A `guest` route's workspace: a guest has no user, so it is the one the route's access check
 * resolved (a check result's `workspaceId`, e.g. the call lobby's call session). None for a route
 * without one: transform-request then gets no workspace, which only a field stored under the
 * workspace DEK needs.
 */
async function guestWorkspace(req: Request): Promise<string | undefined> {
  for (const result of Object.values(checked.get(req)?.access ?? {})) {
    const workspaceId = (result as { workspaceId?: unknown } | null)?.workspaceId;
    if (typeof workspaceId === 'string' && workspaceId) return workspaceId;
  }
  return undefined;
}

/**
 * What cookie helpers write to: `res` itself on an untyped route, a typed route's `reply`. The two
 * calls of Express's Response the helpers use.
 */
export type CookieWriter = {
  cookie(name: string, value: string, options?: CookieOptions): unknown;
  clearCookie(name: string, options?: CookieOptions): unknown;
};

/**
 * What a controller may set on its answer, at runtime, as Express's `res` does: the success
 * status (default 200), response headers, and cookies (only those the contract lists). Refusals
 * are thrown ContractErrors, not set here.
 *
 *   reply.status(201);                               // created
 *   reply.header('Cache-Control', 'private, no-cache');
 *   reply.cookie('xyne_session', token, options);    // a login (the contract lists the cookie)
 */
export type Reply = CookieWriter & {
  /** The success status: a 2xx (default 200). */
  status(code: number): Reply;
  /** A response header, sent with the answer: the success, or a ContractError thrown after it. */
  header(name: string, value: string): Reply;
  /** Sets a cookie with the answer (the success, a redirect, a page, or a ContractError thrown after it). */
  cookie(name: string, value: string, options?: CookieOptions): Reply;
  /** Clears a cookie with the answer, as `cookie` sets one. */
  clearCookie(name: string, options?: CookieOptions): Reply;
};

type ReplyState = { status: number; headers: Record<string, string>; cookies: CookieOp[] };

function newReply(contract: AnyRouteContract): { reply: Reply; state: ReplyState } {
  const state: ReplyState = { status: 200, headers: {}, cookies: [] };
  const reply: Reply = {
    status(code) {
      if (!Number.isInteger(code) || code < 200 || code > 299) {
        throw new Error(`[api] ${contract.key}: reply.status(${code}) is not a success status; refuse with a ContractError`);
      }
      state.status = code;
      return reply;
    },
    header(name, value) {
      state.headers[name] = value;
      return reply;
    },
    cookie(name, value, options = {}) {
      state.cookies.push({ set: name, value, options });
      return reply;
    },
    clearCookie(name, options) {
      state.cookies.push(options ? { clear: name, options } : { clear: name });
      return reply;
    } };
  return { reply, state };
}

/**
 * What a controller may answer: the contract's JSON, and, only when the contract says so, a
 * `redirect(...)` or an `html(...)` page.
 */
export type RouteAnswer<C> =
  | RouteResponse<C>
  | (C extends { readonly redirect: true } ? Redirect : never)
  | (C extends { readonly html: true } ? Html : never)
  | (C extends { readonly file: true } ? FileAnswer : never)
  | (C extends { readonly stream: true } ? StreamAnswer : never);

/** A route's controller: the checked input and the reply in, the answer out (or a thrown ContractError). */
export type ControllerFn<C, A extends AccessChecks> = (input: HandlerInput<C, A>, reply: Reply) => Promise<RouteAnswer<C>>;

/**
 * A controller's own steps, when it has any: access checks (they run in this order, after the
 * request is checked; their results are the input's `access`), upload parsing, and the answer to a request that
 * breaks the contract when the API's wire format is not the default 400 `{ error: 'Validation
 * error', code: 'VALIDATION_ERROR', details }` (e.g. Slack's 200 `{ ok: false, error:
 * 'invalid_arguments' }`). No login: the API's auth map has every route's.
 */
export type ControllerOptions<_C, A extends AccessChecks> = {
  checks?: A;
  /**
   * Whether the route is mounted at all, decided once at startup (a deployment setting: the SDK's
   * SSO when the SDK is on, the test login only in tests). When false it is not mounted, so it
   * answers as an unknown address.
   */
  enabled?: () => boolean;
  /** Upload parsing (multer): the only step allowed to fill the body before it is checked. */
  upload?: RequestHandler;
  /**
   * Rate limiting: the name of a row in RATE_LIMITS (middleware/rateLimiters.ts). It runs right
   * after the login, so a limit keyed by user sees the user. Without one the route gets its
   * login's default; 'none' switches it off and needs a comment at the route saying why.
   */
  rateLimit?: RateLimitName | 'none';
  /**
   * The body is kept as the exact bytes sent (a Buffer in the input's `rawBody`) instead of being
   * parsed: for webhooks that check a signature over the body. Such a contract has no `body`.
   */
  rawBody?: { limit?: string };
  /**
   * The body is parsed as JSON / urlencoded (each with its own size limit) and the JSON body's
   * exact bytes are kept as well, in the input's `rawBody`, as an Express route's
   * `express.json({ verify })` kept them: for a webhook that checks a signature over the bytes and
   * reads the parsed body. A urlencoded body has no `rawBody`. Not with `rawBody` or `bodyLimit`.
   */
  keepRawBody?: { jsonLimit: string; urlencodedLimit: string };
  /**
   * The JSON / urlencoded body size limit, when the route had a smaller one than the default 10mb
   * (a public webhook's `express.json({ limit: '16kb' })`). A larger body answers 413 as before.
   */
  bodyLimit?: string;
  /**
   * The route acts FOR the workspace (admin sweeps, group and call administration): after login,
   * database access is scoped to the workspace instead of the caller's own rows, while the caller
   * stays the actor (bypassAcl/base.ts).
   */
  workspaceScoped?: boolean;
  invalidRequest?: InvalidRequest;
  /**
   * The record the route acts on (RouteParent). Every `app` and `slack-app` route declares one, its
   * own or its group's, or `'none'` (the caller's own user row): startup stops without it. Other routes have none.
   */
  parent?: RouteParent;
  /**
   * The answer carries stored content (rows, search hits) but the request has no encrypted field.
   * The answer step converts any DEK ciphertext in it to the caller's key, as for every route.
   * `seal` lists answer fields that hold stored-encrypted content as plaintext under a name the
   * encryption service does not know (search hits' `context`, a transcript): for those calls they
   * are encrypted under the workspace DEK first, so the re-encryption covers them too.
   */
  encryptAnswer?: boolean | { seal: readonly SealPath[] };
};

/** Everything one mounted route runs: its login (from the auth map), its steps, its controller. */
type RouteImpl = {
  auth: MountAuth;
  workspaceScoped?: boolean;
  upload?: RequestHandler;
  rateLimit?: RateLimitName | 'none';
  rawBody?: { limit?: string };
  keepRawBody?: { jsonLimit: string; urlencodedLimit: string };
  bodyLimit?: string;
  checks?: AccessChecks;
  invalidRequest?: InvalidRequest;
  parent?: RouteParent;
  encryptAnswer?: boolean | { seal: readonly SealPath[] };
  /** An SDK API route's own steps (mountSdkApi, mountSdkCopy). */
  sdk?: SdkRouteSteps;
  run: ControllerFn<AnyRouteContract, AccessChecks>;
};

/**
 * What an SDK API route (/api/sdk/v3/...) runs besides a typed route's own steps. The SDK's code
 * (api/sdk/) supplies them; the route is built like every other (build).
 */
export type SdkRouteSteps = {
  /** First, after the response encryption step: the request's id and call log, and the SDK's error envelope for every refusal a later step writes. */
  readonly start: readonly RequestHandler[];
  /** After the login, the rate limit and upload parsing, before the request is checked against its contract: the SDK's own checks and adjustments. */
  readonly before: readonly RequestHandler[];
  /** The JSON answer in the SDK's shape, after it is checked against the contract. */
  readonly unwrap?: (body: unknown) => unknown;
  /** The answer to an error any step passes on, in place of typedRouteErrors. */
  readonly errors: ErrorRequestHandler;
};

declare const mountedBrand: unique symbol;
/** A route built for contract `C`, ready to mount. Only `router` makes one. */
export type MountedRoute<C extends AnyRouteContract> = {
  readonly contract: C;
  readonly handlers: RequestHandler[];
  readonly [mountedBrand]: true;
};

/**
 * The typed router: every typed route, and nothing else. Strict, case-sensitive. Not exported:
 * only createApp mounts it (mountTypedRoutes), right after the contract gate and the steps
 * every request gets, before any route app.ts adds.
 */
const typedRouter = express.Router(ROUTER_OPTIONS);
/** The Claw user routes (/internal/claw/user/...): mounted at the app's root, not under /api. */
const clawUserRouter = express.Router(ROUTER_OPTIONS);

/** The internal API's typed router (`/internal/...` addresses), mounted at the app's root. */
const internalTypedRouter = express.Router(ROUTER_OPTIONS);

/**
 * The SDK API's routes (/api/sdk/v3/...): its own (`sdkApi`) and its copies of product routes,
 * mounted only when the SDK API is on (mountSdkApi, mountSdkCopy).
 */
const sdkRouter = express.Router(ROUTER_OPTIONS);

/** Where a tree of routes is mounted: its router, the prefix the gate matches it with, and its auth map. */
type Mounting = {
  router: express.Router;
  prefix: string;
  auth: RouteAuths;
  /** The SDK API's routes: each runs the SDK API's login and these steps (mountSdkApi). */
  sdk?: (contract: AnyRouteContract) => SdkRouteSteps;
};

/** Body parsing as app.ts does it for its routes (same limits), on typed routes only. */
const parseBody: RequestHandler[] = [express.json({ limit: '10mb' }), express.urlencoded({ extended: true, limit: '10mb' })];

/** The request body exactly as sent, where the route keeps it (`rawBody`, `keepRawBody`). */
const rawBodies = new WeakMap<object, Buffer>();

/** `rawBody`: the body as bytes, unparsed (any content type). */
function rawBodyParser(limit: string): RequestHandler[] {
  return [
    express.raw({ type: () => true, limit }),
    (req, _res, next) => {
      if (Buffer.isBuffer(req.body)) rawBodies.set(req, req.body);
      next();
    },
  ];
}

/** `keepRawBody`: JSON / urlencoded parsed, the JSON body's bytes kept too. */
function keepRawBodyParser(limits: { jsonLimit: string; urlencodedLimit: string }): RequestHandler[] {
  return [
    express.json({
      limit: limits.jsonLimit,
      verify: (req, _res, buf) => {
        rawBodies.set(req, buf);
      },
    }),
    express.urlencoded({ extended: true, limit: limits.urlencodedLimit }),
  ];
}

/**
 * The checked request parts. `body` is the checked body the access checks read; the handler reads
 * `req.body` (for a contract with encrypted fields, the encryption service's checked answer).
 */
type Checked = { params: unknown; query: unknown; body: unknown; access: Record<string, unknown> };
const checked = new WeakMap<Request, Checked>();

function appCaller(req: Request): AppCaller | undefined {
  const auth = (req as Request & { auth?: Partial<AppCaller> }).auth;
  if (!auth?.appId) return undefined;
  return {
    appId: auth.appId,
    installedAppId: auth.installedAppId ?? '',
    permissions: Array.isArray(auth.permissions) ? auth.permissions : [],
    permissionsStale: auth.permissionsStale === true };
}

/** The refusal of a request that breaks its contract: the route's own wire format, else the default. */
function refusal(issues: z.core.$ZodIssue[], invalidRequest?: InvalidRequest): ContractError {
  if (invalidRequest) return invalidRequest(issues);
  // The shape the Xyne Apps controllers have always answered with.
  return new ContractError(400, { error: 'Validation error', code: 'VALIDATION_ERROR', details: issues });
}

type RequestParts = { params: unknown; query: unknown; body: unknown };

/**
 * Params, query and body checked against the contract (the checked copies), or the refusal as a
 * ContractError. The one request check: the typed route's `validate` step uses it.
 */
function checkRequest(contract: AnyRouteContract, raw: RequestParts, invalidRequest?: InvalidRequest): RequestParts {
  const params = contract.params ? (contract.params as z.ZodType).safeParse(raw.params) : undefined;
  if (params && !params.success) throw refusal(params.error.issues, invalidRequest);
  const query = contract.query ? (contract.query as z.ZodType).safeParse(raw.query) : undefined;
  if (query && !query.success) throw refusal(query.error.issues, invalidRequest);
  let body: unknown = raw.body;
  if (contract.body) {
    const parsed = checkBody(contract, raw.body);
    if (!parsed.success) throw refusal(parsed.issues, invalidRequest);
    body = parsed.body;
  }
  return { params: params?.data, query: query?.data, body };
}

/**
 * The body checked against the contract: the parsed body, except the encrypted fields, which keep
 * their value as sent (plaintext, or ciphertext) for the encryption service and the facts step;
 * they are wrapped in UnreadableString after the encryption steps (makeUnreadable).
 */
function checkBody(
  contract: AnyRouteContract,
  rawBody: unknown,
): { success: true; body: Record<string, unknown> } | { success: false; issues: z.core.$ZodIssue[] } {
  const sent = (rawBody ?? {}) as Record<string, unknown>;
  const parsed = (contract.body as z.ZodType).safeParse(sent);
  if (!parsed.success) return { success: false, issues: parsed.error.issues };
  let data = parsed.data as Record<string, unknown>;
  for (const field of requestContractOf(contract)?.unreadableFields ?? []) {
    data = copyAtPath(data, sent, parseRequestPath(field) ?? [field]) as Record<string, unknown>;
  }
  return { success: true, body: data };
}

/** Runs the access checks in order; their results by name, or the first refusal thrown. */
async function runChecks(checks: AccessChecks, input: CheckInput<AnyRouteContract>): Promise<Record<string, unknown>> {
  const results: Record<string, unknown> = {};
  for (const [name, check] of Object.entries(checks)) {
    results[name] = await check(input);
  }
  return results;
}

/** Only the contract the gate matched may serve the request: a typed route is never reached past the gate. */
function throughGate(contract: AnyRouteContract): RequestHandler {
  return function throughGateMiddleware(req, res, next) {
    if (req.apiContract !== contract) {
      logger.error('[api] typed route reached without the contract gate matching it', {
        route: contract.key,
        matched: req.apiContract?.key ?? null });
      res.status(404).json({ error: 'Not found' });
      return;
    }
    next();
  };
}

/** Checks params, query and body against the contract; everything after gets the checked copies. */
function validate(contract: AnyRouteContract, invalidRequest?: InvalidRequest): RequestHandler {
  return function validateMiddleware(req, res, next) {
    let parts: RequestParts;
    try {
      parts = checkRequest(contract, { params: req.params, query: req.query, body: req.body }, invalidRequest);
    } catch (error) {
      if (!(error instanceof ContractError)) return next(error);
      res.status(error.status).json(error.body);
      return;
    }
    // A body with encrypted fields goes to the encryption service as sent: the service's answer,
    // not the client's body, is what the contract finally holds (contractFieldsAndFacts).
    // Every other body is the checked copy from here on.
    if (contract.body && !requestContractOf(contract)) req.body = parts.body;
    checked.set(req, { params: parts.params, query: parts.query, body: parts.body, access: {} });
    next();
  };
}

/**
 * The method and path a route's checks and controller see. For a copy of a product route (an SDK
 * API address, mountSdkCopy) that is the product route, with this request's ids
 * (`POST /api/tickets/t1` for `PATCH /api/sdk/v3/tickets/t1`), so a check keyed by the URL (the
 * route ACL, which names the resource after the path's first segment) decides as it does for the
 * product's own callers. Any other route sees its request's own method and path.
 */
function routeOf(req: Request, params: unknown): { method: string; path: string } {
  const product = req.apiContract ? productRouteOf(req.apiContract) : undefined;
  if (!product) return { method: req.method, path: req.originalUrl.split('?')[0] ?? '' };
  const values = (params ?? req.params) as Record<string, unknown>;
  const path = product.path.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(String(values[name] ?? '')));
  return { method: product.method, path: `${API_PREFIX}${path}` };
}

function checkInput(req: Request): CheckInput<AnyRouteContract> {
  const state = checked.get(req);
  return {
    params: state?.params as never,
    query: state?.query as never,
    body: (state ? state.body : req.body) as never,
    user: req.user,
    app: appCaller(req),
    route: routeOf(req, state?.params),
    headers: req.headers,
    cookies: (req.cookies ?? {}) as Record<string, string | undefined>,
    protocol: req.protocol,
    transitCaller: transitCaller(req),
    rawBody: rawBodies.get(req) };
}

function runAccess(checks: AccessChecks, contract: AnyRouteContract): RequestHandler {
  return async function accessMiddleware(req, res, next) {
    const state = checked.get(req);
    try {
      const results = await runChecks(checks, checkInput(req));
      if (state) state.access = results;
    } catch (error) {
      if (error instanceof ContractError) {
        // A refusal's own cookies and headers go with it, as a controller's do (respond).
        try {
          applyCookies(res, contract, error.cookies ?? []);
        } catch (cookieError) {
          next(cookieError);
          return;
        }
        if (error.headers) res.set(error.headers);
        try {
          await sendJson(req, res, error.status, error.body);
        } catch (sendError) {
          next(sendError);
        }
        return;
      }
      next(error);
      return;
    }
    next();
  };
}

/** The record the entries name in this request: the first entry whose id is present, or undefined. */
function parentOf(entries: readonly ParentEntry[], req: Request): Parent | undefined {
  const parts = checked.get(req) as Record<string, unknown> | undefined;
  for (const entry of entries) {
    const id = entry.from.split('.').reduce<unknown>((at, key) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined), parts);
    if (typeof id === 'string' && id.trim() !== '') return { kind: entry.kind, id };
  }
  return undefined;
}

/**
 * An `app` / `slack-app` route's record (its `parent`): read from the request (400 in the route's
 * wire format when absent), it must be in the app's workspace (403), and every later step and
 * the handler run with it as the record their internal calls are for (runWithScopeParent).
 */
function parentStep(declared: Exclude<RouteParent, 'none'>, auth: MountAuth, invalidRequest?: InvalidRequest): RequestHandler {
  const entries = (Array.isArray(declared) ? declared : [declared]) as readonly ParentEntry[];
  const named = entries.map((entry) => entry.from).join(' or ');
  const forbidden = (kind: string) =>
    auth === 'slack-app'
      ? new ContractError(200, { ok: false, error: 'access_denied' })
      : new ContractError(403, { error: 'Forbidden', code: 'FORBIDDEN', message: `The ${kind} is not in this app's workspace` });
  return async function parentMiddleware(req, res, next) {
    let parent: Parent | undefined;
    try {
      const workspaceId = req.user?.workspaceId;
      if (!workspaceId) throw forbidden('request');
      parent = parentOf(entries, req);
      if (!parent) {
        throw refusal([{ code: 'custom', path: [], message: `${named} is required`, input: undefined } as z.core.$ZodIssue], invalidRequest);
      }
      if ((await workspaceOfParent(parent)) !== workspaceId) throw forbidden(parent.kind);
    } catch (error) {
      if (!(error instanceof ContractError)) return next(error);
      res.status(error.status).json(error.body);
      return;
    }
    runWithScopeParent(parent, () => next());
  };
}

/**
 * An `app` / `slack-app` route that names no record (`parent: 'none'`): every later step and the
 * handler run with the caller's own user row as the record their internal calls are for.
 */
const callerParentStep: RequestHandler = (req, _res, next) => {
  const id = req.user?.id;
  if (!id) return next();
  runWithScopeParent({ kind: 'user', id }, () => next());
};

/**
 * Sends a JSON body through the answer step (answerEncryption.ts): storage (DEK) ciphertext in
 * it is re-encrypted to the caller's key first (a caller with no key gets it as stored).
 * Every JSON body a typed route sends goes through here: answers and refusals alike. Throws when
 * the encryption service fails; nothing is sent then.
 */
async function sendJson(req: Request, res: Response, status: number, body: unknown): Promise<void> {
  const answer = await answerForCaller(req, body, req.user?.workspaceId ?? (await guestWorkspace(req)));
  // Always JSON: a reply header a controller set for a file answer (an upload's own MIME type,
  // e.g. text/html) must never become the type of a JSON answer or refusal that echoes input.
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.status(status).json(answer.body);
}

/**
 * The answer exactly as its contract describes it, in every environment: fields the contract does
 * not list are removed (a controller handing back a whole row sends only the contract's fields),
 * and a missing or wrong-type field is a server error, logged with the issues, not sent. The
 * fields the contract marks `unreadableString()` are opened here, and only those
 * (unreadableResponse.ts): an UnreadableString anywhere else, or readable text in a marked field,
 * is a server error too.
 */
function shapeAnswer(contract: AnyRouteContract, answer: unknown): unknown {
  try {
    return openResponseFields(contract, answer, (opened) => {
      const parsed = (contract.response as z.ZodType).safeParse(opened);
      if (!parsed.success) {
        logger.error('[api] answer does not match its contract; not sent', { route: contract.key, issues: parsed.error.issues });
        throw new ContractError(500, { error: 'Internal server error', code: 'RESPONSE_CONTRACT_VIOLATION' });
      }
      return parsed.data;
    });
  } catch (error) {
    if (!(error instanceof UnreadableResponseError)) throw error;
    logger.error('[api] answer breaks its contract\'s encrypted fields; not sent', { route: contract.key, field: error.field, problem: error.problem });
    throw new ContractError(500, { error: 'Internal server error', code: 'RESPONSE_CONTRACT_VIOLATION' });
  }
}

/**
 * The encryption service's answer against the contract, then the encrypted fields' form, then
 * their facts, as for contracted mutators (the Zero validator on the transformed args,
 * assertArgsMatchContract, deriveLocally): runs after the encryption service transformed the
 * body and before the unreadable fields are wrapped.
 *
 * - Contract: the body the service answered is checked as the request was (checkBody) and is
 *   the body from here on. It cannot fail for a valid request unless the service changed it.
 *
 * - Contract: only a body with encrypted fields; validate left it as sent, every other body is
 *   validate's checked copy already. An answer that does not fit is the service's doing: a server
 *   error, logged with the issues.
 * - Form: a field the contract keeps plain must not hold ciphertext, at any depth; an
 *   `unreadableString()` field, and each text under an `encryptedTexts()` one, must be ciphertext once the encryption service transformed the
 *   body. Without the transform (client encryption off, a bot without the proxy) everything is
 *   plaintext and is encrypted at rest on write.
 * - Facts: only from encrypted fields. When the encryption service extracted none (it did not
 *   run), they are computed here from the plaintext with the same shared extractors, so a handler
 *   always decides on `derived` and never reads the text.
 */
function contractFieldsAndFacts(contract: AnyRouteContract, encryption: RequestContract): RequestHandler {
  const factNames = derivedNames(encryption);
  const encrypted = encryption.unreadableFields.length > 0;
  const unreadablePaths = [...encryption.unreadableFields, ...requestPathsOf(encryption.schema).encryptedTexts].map((field) => parseRequestPath(field) ?? [field]);
  return function contractFieldsAndFactsMiddleware(req, res, next) {
    let body: Record<string, unknown>;
    if (encrypted) {
      const checkedBody = checkBody(contract, req.body);
      if (!checkedBody.success) {
        logger.error('[api] the encryption service\'s request body does not match the contract', { route: contract.key, issues: checkedBody.issues });
        refusedAfterTransform(res, 'ENC_TRANSFORM_CONTRACT_VIOLATION');
        res.status(500).json({ error: 'Internal server error', code: 'ENC_TRANSFORM_CONTRACT_VIOLATION' });
        return;
      }
      body = checkedBody.body;
      req.body = body;
    } else {
      body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    }
    const transformed = res.locals.encTransformRequest !== undefined;
    // Every leaf, at any depth, against the contract: a leaf under an unreadableString() or encryptedTexts() path is encrypted, every other one plaintext.
    let mismatch: { field: string; unreadable: boolean; problem: string } | undefined;
    forEachLeaf(body, (path, value) => {
      if (mismatch) return;
      const unreadable = unreadablePaths.some((listed) => coversPath(listed, path));
      const problem =
        !unreadable && isCiphertextValue(value)
          ? 'is plaintext in the contract but arrived encrypted: list it as plaintext in its manifest rule, or mark it unreadableString()'
          : unreadable && transformed && typeof value === 'string' && value.length > 0 && !isCiphertextValue(value)
            ? 'is encrypted in the contract but arrived as plaintext'
            : undefined;
      if (problem) mismatch = { field: formatRequestPath(path), unreadable, problem };
    });
    if (mismatch) {
      const { field, unreadable, problem } = mismatch;
      recordApiBodyForm(field, unreadable ? 'plaintext_in_encrypted' : 'ciphertext_in_plain');
      logger.error('[api] request field does not match its type in the contract', { route: contract.key, field, problem });
      refusedAfterTransform(res, 'ENC_CONTRACT_VIOLATION');
      res.status(400).json({ error: 'Request body does not match its contract', code: 'ENC_CONTRACT_VIOLATION', field, message: problem });
      return;
    }
    if (encrypted && !req.derived) {
      let derived;
      try {
        derived = deriveFactsFromPlaintext(body, factNames);
      } catch (error) {
        recordApiFactsError({ side: 'body', source: 'local' });
        throw error;
      }
      recordApiFactsDerived({ side: 'body', source: 'local', columns: fieldsWithFacts(derived) });
      if (derived) req.derived = derived;
    }
    next();
  };
}

/** A route's name, which its manifest rule is keyed by: `tickets.update`, `internalApi.ysweet.validate`. */
function nameOf(contract: AnyRouteContract): string | undefined {
  return routeNames.of(contract) ?? internalRouteNames.of(contract) ?? sdkRouteNames.of(contract);
}

/** A refusal of the encryption service's answer, counted only when transform-request ran (encryptedRoute marks it). */
function refusedAfterTransform(res: Response, code: string): void {
  const name: unknown = res.locals.encTransformRequest;
  if (typeof name === 'string') recordEncTransformRefused({ kind: 'api', name, stage: 'after', code });
}

/** Whether an UnreadableString sits at the unreadable field `field` (a path, see makeUnreadable) of `body`. */
function holdsBoxAt(body: unknown, field: string): boolean {
  let found = false;
  mapAtPath(body, parseRequestPath(field) ?? [field], (value) => {
    if (value instanceof UnreadableString) found = true;
    return value;
  });
  return found;
}


type ZodDef = { type?: string };
const defOf = (schema: unknown): ZodDef | undefined => (schema as { _zod?: { def?: ZodDef } } | undefined)?._zod?.def;

/**
 * The client manifest tag whose REQUEST rules a route follows, as the encryption service picks it
 * for transform-request (encryption-rust api.rs `manifest_tag`): a call through the ingress transit
 * proxy takes `apps`, Claw calling as a user (`claw-user`) its own `claw` rules, any other caller
 * `default`. The route's login decides here: `app`, `slack-app` and `guest` routes are the proxy's,
 * and the manifest keeps their rules (skipTransform ones too) under `apps`.
 */
function manifestTagOf(auth: MountAuth): 'apps' | 'claw' | 'default' {
  if (auth === 'claw-user' || auth === 'claw-result') return 'claw';
  return viaTransitProxy(auth) ? 'apps' : 'default';
}

/** The logins whose callers come through the ingress transit proxy: bots, and guests. */
function viaTransitProxy(auth: MountAuth): boolean {
  return auth === 'app' || auth === 'slack-app' || auth === 'guest';
}

/** The gate's verdict, read by every encryption step after it. */
const RUN_ENCRYPTION_STEPS = Symbol('runEncryptionSteps');
type GatedRequest = Request & { [RUN_ENCRYPTION_STEPS]?: boolean };

/** Every gated route, for the boot check (checkRequestRules). */
type GatedRoute = { route: string; tag: 'apps' | 'claw' | 'default'; name: string; encrypted: boolean };
const gatedRoutes: GatedRoute[] = [];

/**
 * Every API through its client manifest rule (private apps/encryption/manifest.json; the encryption
 * service serves each tag's REQUEST rules, cached by the provider): per request, the route's rule
 * (by tag and name) decides whether its encryption steps (the same for every route:
 * encryptionSteps) run.
 *   - a `skipTransform` rule: no step runs, the handler gets the request as sent. Its body may
 *     hold `ENC:v1|tk-…` values by design (transit.register's `pop`, registerVerify's
 *     `sealedCode`, Zero's push): they are the handler's to open, not this gate's to refuse.
 *   - any other rule: the steps run (transform-request, then the field check).
 *   - no rule: refused, 400 ENC_NO_MANIFEST_RULE, before the handler (fail closed, as the
 *     encryption service refuses it).
 *   - no rules loaded (API client encryption off, the public build): the steps run only for a
 *     route with encrypted fields, where they derive facts and wrap them locally (transformRequest
 *     counts the skip); any other route's skip is counted here.
 * A skipTransform rule on a contract with encrypted fields (its handler expects UnreadableString)
 * is the manifest's error: boot lists it with the routes that have no rule (checkRequestRules).
 * `name` is the route's name (`routeNames` / `internalRouteNames`); a route with none (only a test's
 * own contract) is treated as one with no rules loaded.
 */
function requestRuleGate(contract: AnyRouteContract, auth: MountAuth, name: string | undefined, steps: RequestHandler[]): RequestHandler[] {
  const encrypted = requestContractOf(contract) !== undefined;
  if (name === undefined) return encrypted ? steps : [];
  const tag = manifestTagOf(auth);
  gatedRoutes.push({ route: contract.key, tag, name, encrypted });
  const refuse = (res: Response, code: string, message: string): void => {
    recordEncTransformRefused({ kind: 'api', name, stage: 'before', code });
    res.status(400).json({ error: 'Bad request', code, message });
  };
  const gate: RequestHandler = async function requestRuleGateMiddleware(req, res, next) {
    try {
      const rules = await getEncryptionProvider().getRequestRules();
      if (!rules) {
        (req as GatedRequest)[RUN_ENCRYPTION_STEPS] = encrypted;
        if (!encrypted) recordEncTransformSkipped({ kind: 'api', name, reason: 'encryption_off' });
        return next();
      }
      const rule = rules.get(tag)?.rules.get(name);
      if (!rule) {
        logger.error('[api] no client manifest rule for this route', { route: contract.key, tag, name });
        return refuse(res, 'ENC_NO_MANIFEST_RULE', 'No client encryption manifest rule for this request');
      }
      if (rule.skipTransform) {
        recordEncTransformSkipped({ kind: 'api', name, reason: 'skip_transform' });
        return next();
      }
      (req as GatedRequest)[RUN_ENCRYPTION_STEPS] = true;
      next();
    } catch (error) {
      next(error);
    }
  };
  const gated = steps.map((step): RequestHandler => (req, res, next) => ((req as GatedRequest)[RUN_ENCRYPTION_STEPS] ? step(req, res, next) : next()));
  return [gate, ...gated];
}

/**
 * Boot: every mounted route against the loaded rules, the two ways the gate would refuse it.
 * A route the manifest misses (a new API without its rule, an encryption service on an older
 * manifest version) is logged with the whole list; boot goes on, and only those routes are
 * refused (requestRuleGate). Nothing to check without rules (API client encryption off, the
 * public build).
 */
export async function checkRequestRules(): Promise<void> {
  const rules = await getEncryptionProvider().getRequestRules();
  if (!rules) return;
  const problems: string[] = [];
  for (const { route, tag, name, encrypted } of gatedRoutes) {
    const rule = rules.get(tag)?.rules.get(name);
    if (!rule) problems.push(`${tag} ${name} (${route}): no REQUEST rule`);
    else if (rule.skipTransform && encrypted) problems.push(`${tag} ${name} (${route}): skipTransform on a route with encrypted fields`);
  }
  const versions = Object.fromEntries([...rules].map(([tag, { version }]) => [tag, version]));
  if (problems.length > 0) {
    logger.warn('[api] routes the client manifest does not cover are refused until it does; fix apps/encryption/manifest.json or CLIENT_MANIFEST_VERSIONS', { versions, count: problems.length, problems });
    return;
  }
  logger.info('[api] every typed route has its client manifest rule', { routes: gatedRoutes.length, versions });
}

/**
 * The route's encryption contract: its encrypted fields and facts (requestContractOf), or, for a
 * route with none, an empty one, so every route goes through the same steps. Its schema is the
 * shape transformRequest checks: the body's, or any object for an optional, union or untyped body.
 */
function encryptionContractOf(contract: AnyRouteContract): RequestContract {
  return requestContractOf(contract) ?? {
    kind: 'REQUEST',
    schema: defOf(contract.body)?.type === 'object' ? (contract.body as z.ZodObject) : z.object({}),
    sourceToDerived: {},
    unreadableFields: [],
  };
}

/**
 * The steps a request runs when its manifest rule does not skip transform-request, the same for
 * every route (requestRuleGate decides whether they run): the encryption service's
 * transform-request (CEK → DEK), the field check and facts, then the encrypted fields wrapped as
 * UnreadableString.
 */
function encryptionSteps(contract: AnyRouteContract, auth: MountAuth, name: string | undefined): RequestHandler[] {
  const encryption = encryptionContractOf(contract);
  return encryptedRoute(encryption, {
    operation: name,
    resolveWorkspaceId: auth === 'guest' || auth === 'claw-result' ? guestWorkspace : loginWorkspace,
    transitProxyIngress: viaTransitProxy(auth),
    serviceLogin: serviceLogin(auth),
    afterTransform: contractFieldsAndFacts(contract, encryption),
  });
}

/** The logins of other Xyne services: they hold no transit key, so their encrypted fields arrive as plaintext. */
function serviceLogin(auth: MountAuth): boolean {
  return auth === 's2s' || auth === 'transcription-agent' || auth === 'mtls-service' || auth === 'sam-service'
    || auth === 'ysweet-token' || auth === 'claw-service' || auth === 'claw-session';
}

/** A Claw user route's door step: the route's transform-request, made before its login (clawUserLogin). */
function clawDoorStep(contract: AnyRouteContract, name: string | undefined) {
  const encryption = encryptionContractOf(contract);
  return clawDoorTransform(encryption, {
    operation: name,
    resolveWorkspaceId: loginWorkspace,
    transitProxyIngress: false,
    serviceLogin: false,
    afterTransform: contractFieldsAndFacts(contract, encryption),
  });
}

/**
 * encryptAnswer: the answer step converts any DEK ciphertext in the answer to the caller's key, as
 * for every route. `seal` first encrypts the listed plaintext fields under the workspace DEK, so the
 * conversion covers them too: for the ingress transit proxy (where it is not deployed, only for a
 * Claw-lane call, which is answered for Claw's key), and for Claw's own user routes. A `session`
 * route's Claw user copy has the steps; its own callers are answered as before.
 */
function answerSteps(contract: AnyRouteContract, auth: MountAuth, seal: readonly SealPath[]): RequestHandler[] {
  if (requestContractOf(contract)) {
    throw new Error(`[api] ${contract.key}: encryptAnswer is for routes without encrypted request fields (their encryption already covers the answer)`);
  }
  if (auth === 'session' && clawUserPath(contract.path)) return [];
  if (auth !== 'app' && auth !== 'claw-user') {
    throw new Error(`[api] ${contract.key}: encryptAnswer is for \`app\` routes (their callers come through the ingress transit proxy)`);
  }
  const steps: RequestHandler[] = seal.length > 0 ? [sealAnswerFields(seal)] : [];
  if (auth !== 'app' || config.internal.transitProxyEnabled) return steps;
  return steps.map((step): RequestHandler => (req, res, next) => (req.proxyClient?.role === 'claw' ? step(req, res, next) : next()));
}

/**
 * A field of an answer: its keys from the top, `[]` for every element of an array
 * (`['data', 'results', '[]', 'context']`). A path that is absent in an answer is skipped.
 */
export type SealPath = readonly string[];

/** The non-empty plaintext strings at `path` in `value`, as slots to write the sealed value back to. */
function sealSlots(value: unknown, path: SealPath, at: number, out: { holder: Record<string, unknown>; key: string; value: string }[]): void {
  if (!value || typeof value !== 'object') return;
  const segment = path[at];
  if (segment === '[]') {
    if (Array.isArray(value)) for (const item of value) sealSlots(item, path, at + 1, out);
    return;
  }
  const holder = value as Record<string, unknown>;
  if (at === path.length - 1) {
    const field = holder[segment];
    if (typeof field === 'string' && field.length > 0 && !isCiphertextValue(field)) out.push({ holder, key: segment, value: field });
    return;
  }
  sealSlots(holder[segment], path, at + 1, out);
}

/**
 * For a call the ingress proxy relayed: encrypts the answer's `paths` under the caller's workspace
 * DEK, then has the encryption service re-encrypt the whole answer for the proxy (transform-response:
 * those values, and plaintext fields its config names). Refusals (4xx/5xx) are sent as they are.
 */
function sealAnswerFields(paths: readonly SealPath[]): RequestHandler {
  return function sealAnswerFieldsMiddleware(req, res, next) {
    const workspaceId = req.user?.workspaceId;
    if (!workspaceId) {
      next();
      return;
    }
    const originalJson = res.json.bind(res);
    res.json = ((body?: unknown): Response => {
      if (res.statusCode >= 400 || !body || typeof body !== 'object') return originalJson(body);
      const slots: { holder: Record<string, unknown>; key: string; value: string }[] = [];
      for (const path of paths) sealSlots(body, path, 0, slots);
      const provider = getEncryptionProvider();
      void (slots.length > 0
        ? provider.encryptBatch(slots.map((slot) => ({ value: slot.value, entityId: workspaceId, entityType: 'WORKSPACE' })))
        : Promise.resolve([] as string[]))
        .then((sealed) => {
          sealed.forEach((ciphertext, i) => {
            slots[i].holder[slots[i].key] = ciphertext;
          });
          return provider.transformResponse(body, transitCaller(req), workspaceId);
        })
        .then((result) => originalJson(result.body))
        .catch((error: unknown) => {
          logger.error('[api] failed to seal answer fields', { route: req.apiContract?.key, error: error instanceof Error ? error.message : String(error) });
          if (!res.headersSent) {
            res.status(502);
            originalJson({ error: 'Failed to encrypt response body' });
          }
        });
      return res;
    }) as Response['json'];
    next();
  };
}

function respond(contract: AnyRouteContract, impl: RouteImpl): RequestHandler {
  return async function respondMiddleware(req: Request, res: Response, next: NextFunction) {
    const { reply, state } = newReply(contract);
    try {
      // Wrapped here as well as in encryptedRoute, so the handler gets UnreadableString
      // fields whether or not the encryption pipeline ran.
      const requestContract = requestContractOf(contract);
      const body = requestContract ? makeUnreadable(requestContract, req.body ?? {}) : req.body;
      if (requestContract) {
        recordApiContractApplied();
        recordApiBodyWrapped(requestContract.unreadableFields.filter((field) => holdsBoxAt(body, field)));
      }
      // multer: `.array()` / `.fields()` fill req.files, `.single()` fills req.file.
      const files = req.files ?? (req.file ? [req.file] : undefined);
      const result = await impl.run(
        {
          ...checkInput(req),
          body: body as never,
          derived: req.derived as never,
          access: checked.get(req)?.access ?? {},
          files: Array.isArray(files) ? files : files ? Object.values(files).flat() : undefined,
          ip: req.ip,
          userAgent: req.get('user-agent') },
        reply,
      );
      await sendAnswer(req, res, contract, result, state, impl.sdk?.unwrap);
    } catch (error) {
      if (error instanceof ContractError) {
        try {
          // What the controller set before refusing (a failed refresh clears the login cookies).
          applyCookies(res, contract, [...state.cookies, ...(error.cookies ?? [])]);
          res.set({ ...state.headers, ...(error.headers ?? {}) });
          await sendJson(req, res, error.status, error.body);
        } catch (sendError) {
          next(sendError);
        }
        return;
      }
      next(error);
    }
  };
}

/**
 * Sends a controller's answer: a redirect (to an allowed target), an HTML page, or the JSON shaped
 * by its contract, each with the reply's headers and cookies. A redirect or a page the contract
 * does not allow, an unlisted cookie or a disallowed target is a server error (thrown), never sent.
 * The JSON goes out through the answer step (sendJson): its stored ciphertext encrypted for the caller.
 */
async function sendAnswer(
  req: Request,
  res: Response,
  contract: AnyRouteContract,
  result: unknown,
  state: ReplyState,
  unwrap?: (body: unknown) => unknown,
): Promise<void> {
  if (result instanceof Redirect) {
    if (!contract.redirect) throw new Error(`[api] ${contract.key} answered a redirect, but its contract does not allow redirects`);
    if (!isAllowedRedirect(result.url, req)) {
      logger.error('[api] redirect to a target that is not allowed; not sent', { route: contract.key, target: result.url.split('?')[0] });
      throw new Error(`[api] ${contract.key} redirected to a target that is not allowed`);
    }
    applyCookies(res, contract, state.cookies);
    res.set(state.headers);
    res.redirect(result.status, result.url);
    return;
  }
  if (result instanceof Html) {
    if (!contract.html) throw new Error(`[api] ${contract.key} answered an HTML page, but its contract does not allow HTML`);
    applyCookies(res, contract, state.cookies);
    res.set(state.headers);
    res.status(result.status).type('html').send(result.markup);
    return;
  }
  if (result instanceof FileAnswer) {
    if (!contract.file) throw new Error(`[api] ${contract.key} answered a file, but its contract does not allow files`);
    applyCookies(res, contract, state.cookies);
    res.set(state.headers);
    if (!res.get('Content-Type')) res.type('application/octet-stream');
    res.status(state.status);
    if (Buffer.isBuffer(result.body)) {
      res.end(result.body);
      return;
    }
    pipeline(result.body, res, (error) => {
      if (error) logger.warn('[api] file answer stream ended early', { route: contract.key, error: error.message });
    });
    return;
  }
  if (result instanceof StreamAnswer) {
    if (!contract.stream) throw new Error(`[api] ${contract.key} answered a stream, but its contract does not allow streams`);
    applyCookies(res, contract, state.cookies);
    res.set(state.headers);
    res.status(state.status);
    void result.write(res).catch((error: unknown) => {
      logger.error('[api] stream answer failed', { route: contract.key, error: error instanceof Error ? error.message : String(error) });
      if (!res.headersSent) {
        res.status(500).json({ success: false, error: 'Internal server error', timestamp: new Date().toISOString() });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
    return;
  }
  const shaped = shapeAnswer(contract, result);
  // An SDK API route's answer in the SDK's shape (SdkRouteSteps.unwrap), once it fits its contract.
  const body = unwrap ? unwrap(shaped) : shaped;
  applyCookies(res, contract, state.cookies);
  res.set(state.headers);
  if (body === undefined) {
    res.status(state.status).end();
    return;
  }
  await sendJson(req, res, state.status, body);
}

/**
 * The encryption pipeline always runs for a contract with encrypted fields (its manifest rule
 * cannot skip it: requestRuleGate). Routes cannot turn it off. The one deployment-wide exception is encryptedRoute's own `transitProxyIngress` rule,
 * which the framework sets for every `app` route: on a stack without the Xyne Apps ingress
 * transit proxy (TRANSIT_PROXY_INGRESS_ENABLED=false, e.g. prod today) bots call the backend
 * directly and send plaintext, stored encrypted at rest as before.
 */

/**
 * Routes behind the ingress transit proxy: every Xyne Apps address (`/apps/...`), and the Claw
 * app routes (an `app` route under `/<area>/claw`; a session route there, such as the
 * dashboard's /automations/claw/agents, is not one), and every `guest` route. With the proxy
 * deployed every call must come through it (requireTransitProxyIngress), as infra routes these
 * addresses to the proxy.
 */
function behindTransitProxy(path: string, auth: MountAuth): boolean {
  return path === '/apps' || path.startsWith('/apps/') || (auth === 'app' && /^\/[^/]+\/claw(\/|$)/.test(path)) || auth === 'guest';
}

/**
 * The handlers of one typed route, in this order and no other:
 * gate check → transit proxy check (/apps and the Claw app routes) → body parsing (or the raw
 * body) → response encryption (encryptResponseBodyMiddleware) → (an SDK API route's start steps) →
 * login (the Claw user login for a Claw route's /internal/claw/user copy, the SDK API's login for
 * an SDK API route) → rate limit → workspace scope → upload parsing → (an SDK API route's own
 * checks) → validation → access checks → the record an `app` / `slack-app` route acts on
 * (parentStep: every later step runs with it) →
 * the route's manifest rule (requestRuleGate: skip, transform-request, or refused) → encryption
 * pipeline → handler → response (its stored ciphertext re-encrypted for the caller:
 * answerEncryption.ts), and the error answer for anything a step passes on.
 */
function build<C extends AnyRouteContract>(contract: C, impl: RouteImpl, ruleName: string | undefined = nameOf(contract)): MountedRoute<C> {
  const auth = impl.auth;
  const rateLimitName = impl.rateLimit ?? DEFAULT_RATE_LIMIT[auth];
  const steps = encryptionSteps(contract, auth, ruleName);
  if (impl.keepRawBody && (impl.rawBody || impl.bodyLimit)) {
    throw new Error(`[api] ${contract.key}: keepRawBody parses the body itself; it cannot be combined with rawBody or bodyLimit`);
  }
  const appRoute = auth === 'app' || auth === 'slack-app';
  if (appRoute && !impl.parent) {
    throw new Error(`[api] ${contract.key}: an \`${auth}\` route must declare the record it acts on, or \`'none'\` (\`parent\` in its controller's options or its group's)`);
  }
  const handlers: RequestHandler[] = [
    // Every step after this one (and what it calls) counts its metrics under this route.
    (_req, _res, next) => runWithRoute(contract.key, () => next()),
    throughGate(contract),
    ...(behindTransitProxy(contract.path, auth) ? [requireTransitProxyIngress] : []),
    ...(impl.rawBody
      ? rawBodyParser(impl.rawBody.limit ?? '10mb')
      : impl.keepRawBody || auth === 'claw-user'
        // A Claw user call's door digest covers the JSON body's bytes as sent. It is read, and sent to the encryption
        // service, before the call's login: a route that takes little sets its bodyLimit.
        ? keepRawBodyParser(impl.keepRawBody ?? { jsonLimit: impl.bodyLimit ?? '10mb', urlencodedLimit: impl.bodyLimit ?? '10mb' })
        : impl.bodyLimit
        ? [express.json({ limit: impl.bodyLimit }), express.urlencoded({ extended: true, limit: impl.bodyLimit })]
        : parseBody),
    encryptResponseBodyMiddleware as RequestHandler,
    ...(impl.sdk?.start ?? []),
    ...(auth === 'claw-user'
      ? clawUserLogin(clawDoorStep(contract, ruleName), (req) => rawBodies.get(req))
      : auth === 'sdk'
        ? [authenticateSdk as RequestHandler]
        : auth === 'session' && CLAW_SESSION_ROUTES.has(contract)
          ? SESSION_OR_CLAW
          : AUTH_STEPS[auth]),
    ...(rateLimitName === 'none' ? [] : [rateLimitStep(rateLimitName)]),
    ...(impl.workspaceScoped ? [typedRouteWorkspaceScope(contract.key)] : []),
    ...(impl.upload ? [impl.upload] : []),
    ...(impl.sdk?.before ?? []),
    validate(contract, impl.invalidRequest),
    ...(impl.checks && Object.keys(impl.checks).length > 0 ? [runAccess(impl.checks, contract)] : []),
    ...(appRoute && impl.parent ? [impl.parent === 'none' ? callerParentStep : parentStep(impl.parent, auth, impl.invalidRequest)] : []),
    ...(auth === 'guest' ? [typedRouteGuestCallWorkspace(contract.key)] : []),
    ...requestRuleGate(contract, auth, ruleName, steps),
    ...(impl.encryptAnswer ? answerSteps(contract, auth, impl.encryptAnswer === true ? [] : impl.encryptAnswer.seal) : []),
    respond(contract, impl),
    // Last: an error any step passes on (anything not a ContractError) is answered here, in the
    // route itself, so a typed request never reaches anything app.ts adds. An SDK API route
    // answers it in the SDK's error envelope.
    (impl.sdk?.errors ?? typedRouteErrors) as unknown as RequestHandler,
  ];
  return { contract, handlers, impl } as unknown as MountedRoute<C>;
}

/**
 * The answer to an error a typed route did not decide (anything not a ContractError). A
 * deliberate client error keeps the app's answer (errorHandler): an AppError, an upload the client
 * got wrong (bodyClientError), or a body-parser error that is safe to show (bad JSON, a body over
 * the limit). Anything else is logged in full
 * and answers a fixed message, in the app's error shape: an exception's own text (a database
 * error, an internal check) never reaches the client.
 */
/** busboy's own errors for a broken multipart body; multer passes them on unwrapped. */
const MALFORMED_MULTIPART = new Set(['Unexpected end of form', 'Malformed part header', 'Multipart: Boundary not found']);

/**
 * A body the caller sent wrong, as the AppError to answer with: one over the route's size limit (413), a multer limit or
 * field error (413 for a file over the size limit, else 400) or a broken multipart body (400), with
 * the error's own message. Undefined for anything else (a storage failure stays a 500).
 */
function bodyClientError(err: unknown): AppError | undefined {
  // body-parser's; errorHandler knows only an AppError's status.
  if ((err as { type?: unknown } | null)?.type === 'entity.too.large') return new AppError((err as Error).message, 413);
  if (err instanceof multer.MulterError) {
    // The client went away mid-upload: nobody is left to answer.
    // (multer 2 adds this code; its type definitions do not list it yet.)
    if ((err.code as string) === 'STREAM_DESTROYED') return undefined;
    return new AppError(err.message, err.code === 'LIMIT_FILE_SIZE' ? 413 : 400);
  }
  if (err instanceof Error && MALFORMED_MULTIPART.has(err.message)) return new AppError(err.message, 400);
  return undefined;
}

function typedRouteErrors(err: unknown, req: Request, res: Response, next: NextFunction): void {
  const bodyError = bodyClientError(err);
  if (bodyError) {
    errorHandler(bodyError, req, res, next);
    return;
  }
  const status = (err as { status?: unknown; statusCode?: unknown } | null)?.status ?? (err as { statusCode?: unknown } | null)?.statusCode;
  const clientError =
    err instanceof AppError ||
    ((err as { expose?: unknown } | null)?.expose === true && typeof status === 'number' && status < 500);
  if (clientError) {
    errorHandler(err as Error, req, res, next);
    return;
  }
  logger.error('[api] unexpected error in a typed route', {
    route: req.apiContract?.key,
    error: err instanceof Error ? { name: err.name, message: err.message, stack: err.stack } : err,
  });
  if (res.headersSent) return;
  res.status(500).json({ success: false, error: 'Internal server error', timestamp: new Date().toISOString() });
}

/** Every mounted route's setup, with its routers' defaults merged in (access checks included), for its copies (mountSdkCopy). */
const mountedImpls = new Map<AnyRouteContract, RouteImpl>();

function mount(route: MountedRoute<AnyRouteContract>, at: Pick<Mounting, 'router' | 'prefix'> = { router: typedRouter, prefix: API_PREFIX }): void {
  if (!registerContract(route.contract, at.prefix)) return;
  const method = route.contract.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  at.router[method](route.contract.path, ...route.handlers);
  mountedImpls.set(route.contract, (route as unknown as { impl: RouteImpl }).impl);
}

/**
 * A Claw route's copy for Claw calling as a user: the same contract and controller at
 * /internal/claw/user/<area>/..., with the Claw user login instead of the route's own.
 */
function mountClawUser(contract: AnyRouteContract, impl: RouteImpl): void {
  const path = clawUserPath(contract.path);
  if (!path) return;
  const copy = { ...contract, path, key: `${contract.method} ${path}` } as AnyRouteContract;
  if (!registerContract(copy, '')) return;
  const method = copy.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  // The copy follows the Claw app route's rule by its name, under the `claw` tag (manifestTagOf), as the encryption service does.
  clawUserRouter[method](path, ...build(copy, { ...impl, auth: 'claw-user' }, nameOf(contract)).handlers);
}

// ─── Controllers and the routes file ────────────────────────────────────────────

declare const controllerBrand: unique symbol;
/** A controller made for contract `C` (`controller(api.…, fn)`): what the routes file places at C's name. */
export type Controller<C extends AnyRouteContract> = {
  readonly kind: 'CONTROLLER';
  readonly contract: C;
  readonly options: ControllerOptions<C, AccessChecks>;
  readonly fn: ControllerFn<C, AccessChecks>;
  readonly [controllerBrand]: C;
};

/**
 * A route's controller, made from its contract: its input, its answer and `access` are typed from
 * the route (and its checks), so the controller writes no types.
 *
 *   export const channelMembers = controller(api.channels.members, async ({ params, user }) => { … });
 *
 *   export const createApp = controller(api.apps.create, { checks: xyneApps(AccessType.WRITE) }, async ({ body, user }, reply) => {
 *     …
 *     reply.status(201);
 *     return app;
 *   });
 */
export function controller<C extends AnyRouteContract>(contract: C, fn: ControllerFn<C, Record<never, never>>): Controller<C>;
export function controller<C extends AnyRouteContract, A extends AccessChecks = Record<never, never>>(
  contract: C,
  options: ControllerOptions<C, A>,
  fn: ControllerFn<C, A>,
): Controller<C>;
export function controller(contract: AnyRouteContract, optionsOrFn: unknown, maybeFn?: unknown): Controller<AnyRouteContract> {
  const [options, fn] = typeof optionsOrFn === 'function' ? [{}, optionsOrFn] : [optionsOrFn, maybeFn];
  return { kind: 'CONTROLLER', contract, options, fn } as unknown as Controller<AnyRouteContract>;
}

/**
 * What a group sets for every route in it, at any depth: access checks (they add up: the outer
 * group's run first, and an inner group or a controller cannot replace one) and the wire format
 * for a bad request (a controller's own wins).
 */
export type GroupDefaults = {
  checks?: AccessChecks;
  invalidRequest?: InvalidRequest;
  /** Whether the group's routes are mounted at all, decided once at startup (see ControllerOptions.enabled). */
  enabled?: () => boolean;
  /** Every route in the group acts for the workspace (see ControllerOptions.workspaceScoped). */
  workspaceScoped?: boolean;
  /** The record every route in the group acts on, unless the route names its own (see ControllerOptions.parent). */
  parent?: RouteParent;
};

declare const groupBrand: unique symbol;
/** A part of the routes file with shared settings (`group`). */
export type RouteGroupNode<T> = {
  readonly kind: 'ROUTE_GROUP';
  readonly defaults: GroupDefaults;
  readonly tree: RoutesTree<T>;
  readonly [groupBrand]: T;
};

/** The routes file's shape for API table `T`: a controller per contract, the same shape per nested route. */
export type RoutesTree<T> = {
  [K in keyof T]: T[K] extends AnyRouteContract ? Controller<T[K]> : RoutesTree<T[K]> | RouteGroupNode<T[K]>;
};

/** Settings shared by every route of a part of the API: `analytics: group({ checks: { … } }, { … })`. */
export function group<T>(defaults: GroupDefaults, tree: RoutesTree<T>): RouteGroupNode<T> {
  return { kind: 'ROUTE_GROUP', defaults, tree } as unknown as RouteGroupNode<T>;
}

declare const implementedBrand: unique symbol;
/** The API and its routes file, checked against each other; `mountApi` mounts it. */
export type ImplementedApi = { readonly api: RouteTable; readonly tree: unknown; readonly [implementedBrand]: true };

/**
 * The routes file: the controller of every route of the API, in the API's shape. No paths (the
 * API has them), no logins (the API's auth map has them). A missing route, an extra one, or a
 * controller made for another route is a type error, and stops startup.
 */
export function implement<T extends RouteTable>(apiTable: T, tree: RoutesTree<T>): ImplementedApi {
  return { api: apiTable, tree } as unknown as ImplementedApi;
}

function mergeDefaults(parent: GroupDefaults, child: GroupDefaults, where: string): GroupDefaults {
  const checks: AccessChecks = { ...(parent.checks ?? {}) };
  for (const [name, check] of Object.entries(child.checks ?? {})) {
    if (name in checks) {
      // An inner group or a controller must not replace an outer check.
      throw new Error(`[api] ${where}: access check "${name}" is already set by an outer group`);
    }
    checks[name] = check;
  }
  return {
    checks,
    invalidRequest: child.invalidRequest ?? parent.invalidRequest,
    workspaceScoped: child.workspaceScoped || parent.workspaceScoped,
    parent: child.parent ?? parent.parent,
  };
}

function isGroupNode(node: unknown): node is RouteGroupNode<RouteTable> {
  return !!node && typeof node === 'object' && (node as { kind?: unknown }).kind === 'ROUTE_GROUP';
}

function isController(node: unknown): node is Controller<AnyRouteContract> {
  return !!node && typeof node === 'object' && (node as { kind?: unknown }).kind === 'CONTROLLER';
}

/** A controller's route setup, with its login and its groups' settings. */
function implOf(ctrl: Controller<AnyRouteContract>, auth: RouteAuth, defaults: GroupDefaults): RouteImpl {
  const options = ctrl.options as ControllerOptions<AnyRouteContract, AccessChecks>;
  const merged = mergeDefaults(
    defaults,
    { checks: options.checks, invalidRequest: options.invalidRequest, workspaceScoped: options.workspaceScoped, parent: options.parent },
    ctrl.contract.key,
  );
  return {
    auth,
    workspaceScoped: merged.workspaceScoped,
    upload: options.upload,
    rateLimit: options.rateLimit,
    rawBody: options.rawBody,
    keepRawBody: options.keepRawBody,
    bodyLimit: options.bodyLimit,
    encryptAnswer: options.encryptAnswer,
    checks: merged.checks,
    invalidRequest: merged.invalidRequest,
    parent: merged.parent,
    run: ctrl.fn as RouteImpl['run'] };
}

/** Builds and mounts every route of `table`, in table order, with its groups' settings and its login from the auth map. */
function mountTree(table: RouteTable, node: unknown, inherited: GroupDefaults, where: string, at: Mounting): void {
  let entries = node as Record<string, unknown>;
  let defaults = inherited;
  while (isGroupNode(entries)) {
    const groupDefaults = (entries as unknown as RouteGroupNode<RouteTable>).defaults;
    // Off for this deployment: not mounted, so its routes answer as unknown addresses.
    if (groupDefaults.enabled && !groupDefaults.enabled()) return;
    defaults = mergeDefaults(defaults, groupDefaults, where);
    entries = (entries as unknown as RouteGroupNode<RouteTable>).tree as unknown as Record<string, unknown>;
  }
  for (const [name, contractOrTable] of Object.entries(table)) {
    const entry = entries?.[name];
    if (!entry) throw new Error(`[api] the routes file has no entry for ${where}.${name}`);
    if ((contractOrTable as { kind?: unknown }).kind !== 'ROUTE') {
      mountTree(contractOrTable as RouteTable, entry, defaults, `${where}.${name}`, at);
      continue;
    }
    const contract = contractOrTable as AnyRouteContract;
    if (!isController(entry) || entry.contract !== contract) {
      throw new Error(`[api] ${where}.${name}: the routes file must place the controller made for this route, controller(${where}.${name}, …)`);
    }
    const routeAuth = at.auth.of(contract);
    if (!routeAuth) throw new Error(`[api] ${contract.key} has no login in its auth map (packages/spec/src/contract/api/index.ts, packages/spec/src/contract/internal-api/index.ts)`);
    const enabled = (entry.options as { enabled?: () => boolean }).enabled;
    if (enabled && !enabled()) continue;
    const own = implOf(entry, routeAuth, defaults);
    if (at.sdk && routeAuth !== 'session') throw new Error(`[api] ${contract.key}: the SDK API's own routes are session routes`);
    const impl: RouteImpl = at.sdk ? { ...own, auth: 'sdk', sdk: at.sdk(contract) } : own;
    mount(build(contract, impl), at);
    // The API's Claw routes only: the internal API has no Claw user copies.
    if (at.router === typedRouter) mountClawUser(contract, impl);
  }
}

/** Mounts the whole routes file. Called once, at startup. */
export function mountApi(implemented: ImplementedApi): void {
  mountTree(implemented.api, implemented.tree, {}, 'api', { router: typedRouter, prefix: API_PREFIX, auth: apiAuth });
}

/** Mounts the internal API's routes file (`/internal/...`, the app's root). Called once, at startup. */
export function mountInternalApi(implemented: ImplementedApi): void {
  mountTree(implemented.api, implemented.tree, {}, 'internalApi', { router: internalTypedRouter, prefix: INTERNAL_API_PREFIX, auth: internalAuth });
}

/**
 * Mounts the SDK API's own routes file (`sdkApi`, at /api/sdk/v3/...), each with the SDK API's
 * login and its `steps`. Called once, at startup, when the SDK API is on.
 */
export function mountSdkApi(implemented: ImplementedApi, steps: (contract: AnyRouteContract) => SdkRouteSteps): void {
  mountTree(implemented.api, implemented.tree, {}, 'sdkApi', { router: sdkRouter, prefix: SDK_API_PREFIX, auth: sdkApiAuth, sdk: steps });
}

/**
 * Serves a product route at an SDK API address too (`POST /tickets` → /api/sdk/v3/tickets), as
 * mountClawUser serves the Claw routes: a copy of the contract at that method and path, built with
 * the product route's own steps (its rate limit, upload parsing, access checks, controller) and
 * the SDK API's login and `steps`. The copy follows the product route's manifest rule by its name,
 * under the `default` tag. The product route must be mounted already (mountApi), as a session route.
 */
export function mountSdkCopy(contract: AnyRouteContract, address: { method: AnyRouteContract['method']; path: string }, steps: SdkRouteSteps): void {
  const impl = mountedImpls.get(contract);
  if (!impl) throw new Error(`[api] ${contract.key} is not a mounted typed route: mount the API before the SDK API`);
  if (impl.auth !== 'session') throw new Error(`[api] ${contract.key} is a ${impl.auth} route; the SDK API serves session routes`);
  const ruleName = nameOf(contract);
  if (!ruleName) throw new Error(`[api] ${contract.key} has no name, so no manifest rule`);
  const copy = { ...contract, method: address.method, path: address.path, key: `${address.method} ${address.path}` } as AnyRouteContract;
  registerCopyOf(copy, contract);
  // encryptAnswer is for the transit proxy's and Claw's callers (answerSteps); an SDK caller is
  // answered by the answer step, as the product route's own callers are.
  mount(build(copy, { ...impl, auth: 'sdk', encryptAnswer: undefined, sdk: steps }, ruleName), { router: sdkRouter, prefix: SDK_API_PREFIX });
}

/**
 * Runs the SDK API route at `method` `path` (relative to /api/sdk/v3) on this request, from inside
 * another SDK API route (an operation id that resolves to a direct route): the request is
 * re-entered into the SDK API's router under that address, so the route's own steps all run. False
 * when no SDK API route serves the address.
 */
export function runSdkRoute(req: Request, res: Response, method: AnyRouteContract['method'], path: string, next: NextFunction): boolean {
  const contract = findContract(method, `${SDK_API_PREFIX}${path}`);
  if (!contract) return false;
  req.apiContract = contract;
  req.method = method;
  req.url = path;
  sdkRouter(req, res, next);
  return true;
}

/** Mount one controller outside the routes file (tests), with its login given here. */
export function mountRoute<C extends AnyRouteContract>(ctrl: Controller<C>, auth: RouteAuth): void {
  mount(build(ctrl.contract, implOf(ctrl as unknown as Controller<AnyRouteContract>, auth, {})));
}

/** Whether `router` is one of the typed routers, whose every route has its contract: checkNoExpressRoutes skips them. */
export function isTypedRouter(router: unknown): boolean {
  return router === typedRouter || router === internalTypedRouter || router === clawUserRouter || router === sdkRouter;
}

/**
 * createApp only: mounts the typed routers, the API's at /api, the internal API's and the
 * Claw user routes (/internal/claw/user/...) at the root, and the SDK API's at /api/sdk/v3.
 */
export function mountTypedRoutes(app: Application): void {
  app.use('/api', typedRouter);
  app.use(internalTypedRouter);
  app.use(clawUserRouter);
  // Empty unless the SDK API is on (mountSdkApi, mountSdkCopy).
  app.use(SDK_API_PREFIX, sdkRouter);
}

