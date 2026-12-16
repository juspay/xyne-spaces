import express, { type Application, type CookieOptions, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { IncomingHttpHeaders } from 'node:http';
import { Readable, pipeline } from 'node:stream';
import { z } from 'zod';
import { isCiphertextValue, isTransitCiphertextValue } from '@xyne/shared';
import { deriveFactsFromPlaintext } from '@/services/encryption/facts';
import { fieldsWithFacts, recordApiBodyForm, recordApiBodyWrapped, recordApiContractApplied, recordApiFactsDerived, recordApiFactsError, runWithRoute } from '@/services/otel/apiMetrics';
import {
  UnreadableString,
  derivedNames,
  makeUnreadable,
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
  internalRouteNames,
  routeNames,
} from '@xyne/spec';
import { config } from '@/config/env';
import { authMiddleware } from '@/middleware/auth';
import { internalServiceAuth } from '@/middleware/internalServiceAuth';
import { verifySamCallback } from '@/middleware/samCallbackAuth';
import { requireYSweetServerToken } from '@/middleware/ysweetServerAuth';
import { verifyTranscriptionAgent } from '@/middleware/transcriptionAgentAuth';
import { validateS2SKey } from '@/middleware/validateS2SKey';
import { authenticateClawService } from '@/claw/serviceAuth';
import { inWorkspaceRoute } from '@/bypassAcl/base';
import { encryptedAnswer, encryptedRoute } from '@/middleware/encryptedRoute';
import { isDekPassthrough } from '@/services/encryption/dekPassthrough';
import { getEncryptionProvider } from '@/services/encryption';
import { recordEncTransformRefused, recordEncTransformSkipped } from '@/services/otel/transformRequestMetrics';
import { encryptResponseBodyMiddleware, leaveBodyForRoute, transitCaller } from '@/middleware/decryptionMiddleware';
import type { RequestRule, TransitCaller } from '@/services/encryption/types';
import { AppError, errorHandler } from '@/middleware/errorHandler';
import multer from 'multer';
import { authenticateApp } from '@/apps/middelware/authenticator';
import { slackAuthenticateApp } from '@/apps/platform-adapters/slack/middleware';
import { requireTransitProxyIngress } from '@/apps/middelware/requireTransitProxy';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import { clawAppAddress, clawUserLogin, clawUserPath } from './clawUser';
import { API_PREFIX, INTERNAL_API_PREFIX, ROUTER_OPTIONS, registerContract } from './contractGate';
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
 * - `internal-service`: `x-internal-service-secret` against INTERNAL_SERVICE_SECRET
 *   (internalServiceAuth).
 * - `sam-service`: the SAM service's callbacks, `Authorization: Basic <SAM_API_KEY>`
 *   (verifySamCallback).
 * - `ysweet-token`: the y-sweet server, `Authorization: Bearer <Y_SWEET_SERVER_TOKEN>`
 *   (requireYSweetServerToken; 401 `{ error: 'Unauthorized' }` without it).
 * - `claw-service`: claw-auth (xyne-claw-auth), its signed one-shot service assertion in
 *   `x-service-assertion`, bound to the request's method and path (authenticateClawService,
 *   claw/serviceAuth.ts; 401 `{ error: 'Unauthorized' }`, 503 `{ error: 'Service unavailable' }`
 *   when the replay check cannot run). Sets req.clawService, no user.
 * - `public`: nobody; the route checks the caller itself (webhook secret, signed state...).
 */
/** The login a route needs (the API's auth map gives each route its own). */
export type RouteAuth = SharedRouteAuth;

/**
 * The login a mounted route runs: its own, or `claw-user` for a Claw route's copy at
 * /internal/claw/user/... (framework/clawUser.ts), which the auth map never names.
 */
type MountAuth = RouteAuth | 'claw-user';

const AUTH_STEPS: Record<RouteAuth, RequestHandler[]> = {
  session: [authMiddleware.authenticate as RequestHandler],
  app: [authenticateApp as RequestHandler],
  'slack-app': [slackAuthenticateApp as RequestHandler],
  's2s': [validateS2SKey as RequestHandler],
  'transcription-agent': [verifyTranscriptionAgent as RequestHandler],
  'internal-service': [internalServiceAuth as RequestHandler],
  'sam-service': [verifySamCallback as RequestHandler],
  'ysweet-token': [requireYSweetServerToken as RequestHandler],
  'claw-service': [authenticateClawService as RequestHandler],
  public: [] };

/** A route's own answer to a request that breaks its contract, given the contract's issues. */
export type InvalidRequest = (issues: z.core.$ZodIssue[]) => ContractError;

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
   * Rate limiting (an express-rate-limit limiter, as the Express route had): it runs right after
   * the login, so a limiter keyed by user sees the user.
   */
  rateLimit?: RequestHandler;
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
   * stays the actor (bypassAcl/base.ts inWorkspaceRoute).
   */
  workspaceScoped?: boolean;
  invalidRequest?: InvalidRequest;
  /**
   * The answer carries stored content (rows, search hits) but the request has no encrypted field:
   * a call through the ingress transit proxy runs with DEK passthrough and gets its answer
   * re-encrypted for the proxy (encryptedAnswer). Other calls are answered as before.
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
  rateLimit?: RequestHandler;
  rawBody?: { limit?: string };
  keepRawBody?: { jsonLimit: string; urlencodedLimit: string };
  bodyLimit?: string;
  checks?: AccessChecks;
  invalidRequest?: InvalidRequest;
  encryptAnswer?: boolean | { seal: readonly SealPath[] };
  run: ControllerFn<AnyRouteContract, AccessChecks>;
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

/** Where a tree of routes is mounted: its router, the prefix the gate matches it with, and its auth map. */
type Mounting = { router: express.Router; prefix: string; auth: RouteAuths };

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
 * ContractError. The one request check: the typed route's `validate` step and `callTyped` use it.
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
  const data = parsed.data as Record<string, unknown>;
  for (const field of requestContractOf(contract)?.unreadableFields ?? []) {
    if (field in sent) data[field] = sent[field];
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

function checkInput(req: Request): CheckInput<AnyRouteContract> {
  const state = checked.get(req);
  return {
    params: state?.params as never,
    query: state?.query as never,
    body: (state ? state.body : req.body) as never,
    user: req.user,
    app: appCaller(req),
    route: { method: req.method, path: req.originalUrl.split('?')[0] },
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

/** The refusal of an answer that must be encrypted for its caller when the request names no key to encrypt it to. */
const TRANSIT_KEY_REQUIRED = {
  error: 'This answer is encrypted for its caller, and the request names no transit key',
  code: 'TRANSIT_KEY_REQUIRED',
};

/**
 * Sends a JSON body through the answer step (answerEncryption.ts): storage (DEK) ciphertext in
 * it is re-encrypted to the caller's key first, or the request is refused when it names no key.
 * Every JSON body a typed route sends goes through here: answers and refusals alike. Throws when
 * the encryption service fails; nothing is sent then.
 */
async function sendJson(req: Request, res: Response, status: number, body: unknown): Promise<void> {
  const answer = await answerForCaller(req, body);
  // Always JSON: a reply header a controller set for a file answer (an upload's own MIME type,
  // e.g. text/html) must never become the type of a JSON answer or refusal that echoes input.
  res.set('Content-Type', 'application/json; charset=utf-8');
  if (answer.kind === 'no-key') {
    logger.warn('[api] answer holds stored ciphertext but the request names no transit key; refused', { route: req.apiContract?.key });
    res.status(400).json(TRANSIT_KEY_REQUIRED);
    return;
  }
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
 * - Form: a field the contract keeps plain must not hold ciphertext, at any depth; an
 *   `unreadableString()` field must be ciphertext once the encryption service transformed the
 *   body (DEK passthrough). Without the transform (no gateway, encryption off) everything is
 *   plaintext and is encrypted at rest on write.
 * - Facts: when the encryption service extracted none (it did not run, or the body was plain),
 *   they are computed here from the plaintext with the same shared extractors, so a handler
 *   always decides on `derived` and never reads the text.
 */
function contractFieldsAndFacts(contract: AnyRouteContract, encryption: RequestContract): RequestHandler {
  const factNames = derivedNames(encryption);
  return function contractFieldsAndFactsMiddleware(req, res, next) {
    // The encryption service's answer (or, where it did not run, the body as sent) against the
    // contract. The body as sent already passed the same check (validate), so an answer that
    // does not fit is the service's doing: a server error, logged with the issues.
    const checkedBody = checkBody(contract, req.body);
    if (!checkedBody.success) {
      logger.error('[api] the encryption service\'s request body does not match the contract', { route: contract.key, issues: checkedBody.issues });
      refusedAfterTransform(res, 'ENC_TRANSFORM_CONTRACT_VIOLATION');
      res.status(500).json({ error: 'Internal server error', code: 'ENC_TRANSFORM_CONTRACT_VIOLATION' });
      return;
    }
    const body = checkedBody.body;
    req.body = body;
    const transformed = isDekPassthrough();
    for (const [field, value] of Object.entries(body)) {
      const unreadable = encryption.unreadableFields.includes(field);
      const problem =
        !unreadable && containsCiphertext(value)
          ? 'is plaintext in the contract but arrived encrypted'
          : unreadable && transformed && typeof value === 'string' && value.length > 0 && !isCiphertextValue(value)
            ? 'is encrypted in the contract but arrived as plaintext'
            : undefined;
      if (problem) {
        recordApiBodyForm(field, unreadable ? 'plaintext_in_encrypted' : 'ciphertext_in_plain');
        logger.error('[api] request field does not match its type in the contract', { field, problem, path: req.path });
        refusedAfterTransform(res, 'ENC_CONTRACT_VIOLATION');
        res.status(400).json({ error: 'Request body does not match its contract', code: 'ENC_CONTRACT_VIOLATION', field, message: problem });
        return;
      }
    }
    if (!req.derived) {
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
  return routeNames.of(contract) ?? internalRouteNames.of(contract);
}

/** A refusal of the encryption service's answer, counted only when transform-request ran (encryptedRoute marks it). */
function refusedAfterTransform(res: Response, code: string): void {
  const name: unknown = res.locals.encTransformRequest;
  if (typeof name === 'string') recordEncTransformRefused({ kind: 'api', name, stage: 'after', code });
}

/** Where the ingress transit proxy is not deployed, a bot route's body does not go through transform-request. */
function skippedWithoutProxy(contract: AnyRouteContract, name: string | undefined): RequestHandler {
  return (_req, _res, next) => {
    recordEncTransformSkipped({ kind: 'api', name: name ?? contract.key, reason: 'transit_proxy_off' });
    next();
  };
}

/** Whether `value` is, or holds at any depth, a ciphertext string. */
function containsCiphertext(value: unknown): boolean {
  if (typeof value === 'string') return isCiphertextValue(value);
  if (Array.isArray(value)) return value.some(containsCiphertext);
  if (value && typeof value === 'object') return Object.values(value).some(containsCiphertext);
  return false;
}

type ZodDef = { type?: string; innerType?: unknown; options?: unknown[] };
const defOf = (schema: unknown): ZodDef | undefined => (schema as { _zod?: { def?: ZodDef } } | undefined)?._zod?.def;

/**
 * Whether a body's fields are known: an object, an object that may be absent (`.optional()`), or
 * one of several objects (a union). A `record`, `unknown` or transformed body has no field list.
 */
function hasTypedFields(body: unknown): boolean {
  const def = defOf(body);
  if (def?.type === 'object') return true;
  if (def?.type === 'optional') return defOf(def.innerType)?.type === 'object';
  if (def?.type === 'union') return (def.options ?? []).every((option) => defOf(option)?.type === 'object');
  return false;
}

/**
 * Whether transform-request can take the route's body: one with named fields, or none at all (every
 * GET goes through its rule too, an empty plaintext list, so a field added later without a rule is
 * refused). An upload with no body type still has untyped form fields.
 */
function transformableBody(contract: AnyRouteContract, upload: boolean): boolean {
  return hasTypedFields(contract.body) || (contract.body === undefined && !upload);
}

/**
 * The client manifest tag whose REQUEST rules a route follows, as the encryption service picks it
 * for transform-request (encryption-rust api.rs `manifest_tag`): a call through the ingress transit
 * proxy, or Claw calling as a user (both name a `proxyClient`), takes `apps`; any other caller
 * `default`. The route's login decides here: `app` and `slack-app` routes are the proxy's, and the
 * manifest keeps their rules (skipTransform ones too) under `apps`.
 */
function manifestTagOf(auth: MountAuth): 'apps' | 'default' {
  return auth === 'app' || auth === 'slack-app' || auth === 'claw-user' ? 'apps' : 'default';
}

/** A request's manifest rule, read once per request and shared by every step after it. */
const REQUEST_RULE = Symbol('requestRule');
/** The gate's verdict, read by every encryption step after it. */
const RUN_ENCRYPTION_STEPS = Symbol('runEncryptionSteps');
/** `loaded: false`: no rules (API client encryption off, the public build). */
type RuleLookup = { loaded: false } | { loaded: true; rule: RequestRule | undefined };
type GatedRequest = Request & { [REQUEST_RULE]?: RuleLookup; [RUN_ENCRYPTION_STEPS]?: boolean };

/**
 * The request's rule, by tag and name. Read from the provider once per request: the login step
 * (deferBodyDecrypt) and the gate must agree on it, and a cache refresh between them must not
 * change it.
 */
async function requestRuleOf(req: Request, tag: string, name: string): Promise<RuleLookup> {
  const gated = req as GatedRequest;
  if (gated[REQUEST_RULE]) return gated[REQUEST_RULE];
  const rules = await getEncryptionProvider().getRequestRules();
  const lookup: RuleLookup = rules ? { loaded: true, rule: rules.get(tag)?.rules.get(name) } : { loaded: false };
  gated[REQUEST_RULE] = lookup;
  return lookup;
}

/** Every gated route, for the boot check (checkRequestRules). */
type GatedRoute = { route: string; tag: 'apps' | 'default'; name: string; encrypted: boolean; transformable: boolean };
const gatedRoutes: GatedRoute[] = [];

/**
 * Every API through its client manifest rule (private apps/encryption/manifest.json; the encryption
 * service serves each tag's REQUEST rules, cached by the provider): per request, the route's rule
 * (by tag and name) decides whether its encryption steps run.
 *   - no rules loaded (API client encryption off, the public build): the steps run as built; they
 *     do nothing but wrap and derive facts locally with encryption off.
 *   - a `skipTransform` rule: no step runs, the handler gets the request as sent. A typed body
 *     holding transit ciphertext is refused (its client encrypted for a rule that does not skip:
 *     the handler would take ciphertext for text).
 *   - any other rule: the steps run (transform-request, then the checks).
 *   - no rule: refused, 400 ENC_NO_MANIFEST_RULE, before the handler (fail closed, as the
 *     encryption service refuses it).
 * A rule that is not skipTransform on a body transform-request cannot take (untyped), or a
 * skipTransform rule on a contract with encrypted fields (its handler expects UnreadableString), is
 * the manifest's error: refused too. Boot checks all three for every route (checkRequestRules).
 * `name` is the route's name (`routeNames` / `internalRouteNames`); a route with none (only a test's
 * own contract) keeps its steps as built.
 */
function requestRuleGate(contract: AnyRouteContract, auth: MountAuth, name: string | undefined, steps: RequestHandler[] | undefined): RequestHandler[] {
  if (name === undefined) return steps ?? [];
  const tag = manifestTagOf(auth);
  const encrypted = requestContractOf(contract) !== undefined;
  gatedRoutes.push({ route: contract.key, tag, name, encrypted, transformable: steps !== undefined });
  const refuse = (res: Response, code: string, message: string): void => {
    recordEncTransformRefused({ kind: 'api', name, stage: 'before', code });
    res.status(400).json({ error: 'Bad request', code, message });
  };
  const gate: RequestHandler = async function requestRuleGateMiddleware(req, res, next) {
    try {
      const lookup = await requestRuleOf(req, tag, name);
      if (!lookup.loaded) {
        (req as GatedRequest)[RUN_ENCRYPTION_STEPS] = true;
        return next();
      }
      const { rule } = lookup;
      if (!rule) {
        logger.error('[api] no client manifest rule for this route', { route: contract.key, tag, name });
        return refuse(res, 'ENC_NO_MANIFEST_RULE', 'No client encryption manifest rule for this request');
      }
      if (rule.skipTransform) {
        if (encrypted) {
          logger.error('[api] a skipTransform rule on a route with encrypted fields', { route: contract.key, tag, name });
          return refuse(res, 'ENC_SKIP_TRANSFORM_ENCRYPTED', 'The route has encrypted fields: its manifest rule cannot skip transform-request');
        }
        // Only a typed body: an untyped one (Zero's push, a webhook) may carry ciphertext by design.
        if (steps !== undefined && containsTransitCiphertext(req.body)) {
          logger.error('[api] transit ciphertext in the body of a skipTransform route', { route: contract.key, tag, name });
          return refuse(res, 'ENC_SKIP_TRANSFORM_CIPHERTEXT', 'This route takes its body as sent: encrypted fields are not accepted');
        }
        recordEncTransformSkipped({ kind: 'api', name, reason: 'skip_transform' });
        return next();
      }
      if (!steps) {
        logger.error('[api] a transform-request rule on a route with an untyped body', { route: contract.key, tag, name });
        return refuse(res, 'ENC_UNTYPED_BODY', 'The route\'s body has no field list: its manifest rule must be skipTransform');
      }
      (req as GatedRequest)[RUN_ENCRYPTION_STEPS] = true;
      next();
    } catch (error) {
      next(error);
    }
  };
  const gated = (steps ?? []).map((step): RequestHandler => (req, res, next) => ((req as GatedRequest)[RUN_ENCRYPTION_STEPS] ? step(req, res, next) : next()));
  return [gate, ...gated];
}

/**
 * Boot: every mounted route against the loaded rules, the three ways the gate would refuse it.
 * A route the manifest misses (a new API without its rule, an encryption service on an older
 * manifest version, a tag it does not serve) fails boot with the whole list, instead of a 400 on
 * every call. Nothing to check without rules (API client encryption off, the public build).
 */
export async function checkRequestRules(): Promise<void> {
  const rules = await getEncryptionProvider().getRequestRules();
  if (!rules) return;
  const problems: string[] = [];
  for (const { route, tag, name, encrypted, transformable } of gatedRoutes) {
    const rule = rules.get(tag)?.rules.get(name);
    if (!rule) problems.push(`${tag} ${name} (${route}): no REQUEST rule`);
    else if (rule.skipTransform && encrypted) problems.push(`${tag} ${name} (${route}): skipTransform on a route with encrypted fields`);
    else if (!rule.skipTransform && !transformable) problems.push(`${tag} ${name} (${route}): untyped body, its rule must be skipTransform`);
  }
  if (problems.length > 0) {
    const versions = [...rules].map(([tag, { version }]) => `${tag} v${version}`).join(', ');
    throw new Error(`The client manifest's REQUEST rules (${versions}) do not cover the mounted routes; fix apps/encryption/manifest.json or CLIENT_MANIFEST_VERSIONS:\n${problems.join('\n')}`);
  }
  logger.info('[api] every typed route has its client manifest rule', { routes: gatedRoutes.length, versions: Object.fromEntries([...rules].map(([tag, { version }]) => [tag, version])) });
}

const leaveBodyStep: RequestHandler = (req, _res, next) => {
  leaveBodyForRoute(req);
  next();
};

/**
 * The login leaves the body as sent (deferBodyDecrypt) only for a request whose route runs
 * transform-request itself: a route with steps and, where rules are loaded, a rule that does not
 * skip it. Any other request keeps the login's decrypt (TEMPORARY, decryptRequestBodyMiddleware).
 * The rule read here is the one the gate uses (requestRuleOf).
 */
function deferBodyDecrypt(auth: MountAuth, name: string | undefined, hasSteps: boolean): RequestHandler[] {
  if (auth !== 'session' || !hasSteps) return [];
  if (name === undefined) return [leaveBodyStep];
  const tag = manifestTagOf(auth);
  return [
    async function deferBodyDecryptMiddleware(req, _res, next) {
      try {
        const lookup = await requestRuleOf(req, tag, name);
        if (!lookup.loaded || (lookup.rule && !lookup.rule.skipTransform)) leaveBodyForRoute(req);
        next();
      } catch (error) {
        next(error);
      }
    },
  ];
}

/** Whether `value` is, or holds at any depth, ciphertext under a client's transit key (`ENC:v1|tk-…`). */
function containsTransitCiphertext(value: unknown): boolean {
  if (typeof value === 'string') return isTransitCiphertextValue(value);
  if (Array.isArray(value)) return value.some(containsTransitCiphertext);
  if (value && typeof value === 'object') return Object.values(value).some(containsTransitCiphertext);
  return false;
}

/**
 * The encryption pipeline (encryptedRoute) with the field check and facts step after its
 * transform; where the pipeline does not run (an `app` route without the ingress proxy), the
 * check and facts step alone, so the handler gets the same `derived` and wrapped fields.
 */
function encryptionSteps(contract: AnyRouteContract, auth: MountAuth, upload: boolean, name: string | undefined): RequestHandler[] | undefined {
  const requestContract = requestContractOf(contract);
  if (!requestContract) return transformableBody(contract, upload) ? plainBodySteps(contract, auth, name) : undefined;
  const fieldsAndFacts = contractFieldsAndFacts(contract, requestContract);
  const steps = encryptedRoute(requestContract, {
    resolveWorkspaceId: loginWorkspace,
    transitProxyIngress: auth === 'app' || auth === 'slack-app',
    afterTransform: fieldsAndFacts,
    operation: name,
    // The answer step (sendJson) re-encrypts the answer as it is sent.
    transformAnswer: false,
    // A Claw user call is encrypted like the proxy's calls to the Claw app route; the rules name that route.
    ...(auth === 'claw-user' ? { ruleAddress: (req: Request) => clawAppAddress(req.originalUrl) } : {}) });
  return steps.length > 0 ? steps : [skippedWithoutProxy(contract, name), fieldsAndFacts];
}

/**
 * The encryption service's answer for a body with no encrypted field must hold no ciphertext: one
 * there means the route's rule does not list that field as plaintext (the contract and the rule
 * disagree), and the handler would take ciphertext for text. Only when the encryption service
 * transformed the body; with client encryption off the body is the client's plaintext.
 */
function plainFieldsOnly(contract: AnyRouteContract): RequestHandler {
  return function plainFieldsOnlyMiddleware(req, res, next) {
    if (!config.enc.apiClientEncryptionEnabled || !config.enc.enableDbEncryption) return next();
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const field = Object.keys(body).find((key) => containsCiphertext(body[key]));
    if (field === undefined) return next();
    const problem = 'is plaintext in the contract but arrived encrypted: list it as plaintext in its manifest rule, or mark it unreadableString()';
    recordApiBodyForm(field, 'ciphertext_in_plain');
    logger.error('[api] request field does not match its type in the contract', { route: contract.key, field, problem });
    refusedAfterTransform(res, 'ENC_CONTRACT_VIOLATION');
    res.status(400).json({ error: 'Request body does not match its contract', code: 'ENC_CONTRACT_VIOLATION', field, message: problem });
  };
}

/**
 * A body with no encrypted field: the encryption service checks it
 * against its REQUEST rule (no rule, or a body made with another manifest, is refused there) and
 * hands it back. No DEK passthrough: the handler reads rows as before.
 */
function plainBodySteps(contract: AnyRouteContract, auth: MountAuth, name: string | undefined): RequestHandler[] {
  // The typed framework has already checked the body against its contract; this is the shape check
  // encryptedRoute repeats (any object, for an optional or union body).
  const schema = defOf(contract.body)?.type === 'object' ? (contract.body as z.ZodObject) : z.object({});
  const plain: RequestContract = { kind: 'REQUEST', schema, sourceToDerived: {}, unreadableFields: [] };
  const steps = encryptedRoute(plain, {
    resolveWorkspaceId: loginWorkspace,
    transitProxyIngress: auth === 'app' || auth === 'slack-app',
    afterTransform: plainFieldsOnly(contract),
    transformAnswer: false,
    dekPassthrough: false,
    operation: name,
    ...(auth === 'claw-user' ? { ruleAddress: (req: Request) => clawAppAddress(req.originalUrl) } : {}) });
  return steps.length > 0 ? steps : [skippedWithoutProxy(contract, name)];
}

/**
 * encryptAnswer: the call runs with DEK passthrough and its answer is re-encrypted for its
 * caller's pinned key. On an `app` route that is the ingress transit proxy: where the proxy is not
 * deployed (TRANSIT_PROXY_ENABLED off) bots call directly and the answer is sent as before, as
 * encryptedRoute does for requests, except a Claw-lane call (an agent token asking for Claw's
 * lane), which is answered for Claw's key; with it on, the proxy check refuses any call that
 * skipped it. On a Claw user route (`claw-user`) it is Claw's own key, always; a `session` route's
 * Claw user copy has the steps and its own callers are answered as before.
 */
function answerSteps(contract: AnyRouteContract, auth: MountAuth, seal: readonly SealPath[]): RequestHandler[] {
  if (requestContractOf(contract)) {
    throw new Error(`[api] ${contract.key}: encryptAnswer is for routes without encrypted request fields (their encryption already covers the answer)`);
  }
  if (auth === 'session' && clawUserPath(contract.path)) return [];
  if (auth !== 'app' && auth !== 'claw-user') {
    throw new Error(`[api] ${contract.key}: encryptAnswer is for \`app\` routes (their callers come through the ingress transit proxy)`);
  }
  // Without `seal`: DEK passthrough, then re-encryption (rows keep their stored ciphertext). With
  // it: no passthrough (the handler may need plaintext, e.g. search highlighting refilled hits),
  // the listed fields sealed and the whole answer re-encrypted for the proxy.
  // Without `seal`, only the passthrough here: the answer step (sendJson) re-encrypts the answer as
  // it is sent, as it does for every answer under passthrough.
  const steps: RequestHandler[] = seal.length > 0 ? [sealAnswerFields(seal)] : encryptedAnswer({ transformAnswer: false });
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
          return provider.transformResponse(body, transitCaller(req));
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
        recordApiBodyWrapped(requestContract.unreadableFields.filter((field) => (body as Record<string, unknown>)[field] instanceof UnreadableString));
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
      await sendAnswer(req, res, contract, result, state);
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
async function sendAnswer(req: Request, res: Response, contract: AnyRouteContract, result: unknown, state: ReplyState): Promise<void> {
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
  applyCookies(res, contract, state.cookies);
  res.set(state.headers);
  await sendJson(req, res, state.status, shaped);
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
 * dashboard's /automations/claw/agents, is not one). With the proxy deployed every call must
 * come through it (requireTransitProxyIngress), as infra routes these addresses to the proxy.
 */
function behindTransitProxy(path: string, auth: MountAuth): boolean {
  return path === '/apps' || path.startsWith('/apps/') || (auth === 'app' && /^\/[^/]+\/claw(\/|$)/.test(path));
}

/**
 * The handlers of one typed route, in this order and no other:
 * gate check → transit proxy check (/apps and the Claw app routes) → body parsing (or the raw
 * body) → response encryption (encryptResponseBodyMiddleware) → login (the Claw user login for a
 * Claw route's /internal/claw/user copy) → rate limit → workspace scope → upload parsing →
 * validation → access checks →
 * the route's manifest rule (requestRuleGate: skip, transform-request, or refused) → encryption
 * pipeline → handler → response (its stored ciphertext re-encrypted for the caller:
 * answerEncryption.ts), and the error answer for anything a step passes on.
 */
function build<C extends AnyRouteContract>(contract: C, impl: RouteImpl, ruleName: string | undefined = nameOf(contract)): MountedRoute<C> {
  const auth = impl.auth;
  const steps = encryptionSteps(contract, auth, impl.upload !== undefined, ruleName);
  if (impl.keepRawBody && (impl.rawBody || impl.bodyLimit)) {
    throw new Error(`[api] ${contract.key}: keepRawBody parses the body itself; it cannot be combined with rawBody or bodyLimit`);
  }
  const handlers: RequestHandler[] = [
    // Every step after this one (and what it calls) counts its metrics under this route.
    (_req, _res, next) => runWithRoute(contract.key, () => next()),
    throughGate(contract),
    ...(behindTransitProxy(contract.path, auth) ? [requireTransitProxyIngress] : []),
    ...(impl.rawBody
      ? rawBodyParser(impl.rawBody.limit ?? '10mb')
      : impl.keepRawBody
        ? keepRawBodyParser(impl.keepRawBody)
        : impl.bodyLimit
        ? [express.json({ limit: impl.bodyLimit }), express.urlencoded({ extended: true, limit: impl.bodyLimit })]
        : parseBody),
    // Before encryptedRoute's transformResponse, as it was before every route in app.ts.
    encryptResponseBodyMiddleware as RequestHandler,
    // The login leaves the body as sent when the route's own encryption step sends it to the
    // encryption service (its manifest rule does not skip transform-request).
    ...deferBodyDecrypt(auth, ruleName, steps !== undefined && steps.length > 0),
    ...(auth === 'claw-user' ? [clawUserLogin(requestContractOf(contract)?.unreadableFields ?? [])] : AUTH_STEPS[auth]),
    ...(impl.rateLimit ? [impl.rateLimit] : []),
    ...(impl.workspaceScoped ? [inWorkspaceRoute(`typed route ${contract.key} declared workspaceScoped`)] : []),
    ...(impl.upload ? [impl.upload] : []),
    validate(contract, impl.invalidRequest),
    ...(impl.checks && Object.keys(impl.checks).length > 0 ? [runAccess(impl.checks, contract)] : []),
    ...requestRuleGate(contract, auth, ruleName, steps),
    ...(impl.encryptAnswer ? answerSteps(contract, auth, impl.encryptAnswer === true ? [] : impl.encryptAnswer.seal) : []),
    respond(contract, impl),
    // Last: an error any step passes on (anything not a ContractError) is answered here, in the
    // route itself, so a typed request never reaches anything app.ts adds.
    typedRouteErrors as unknown as RequestHandler,
  ];
  return { contract, handlers, impl } as unknown as MountedRoute<C>;
}

/**
 * The answer to an error a typed route did not decide (anything not a ContractError). A
 * deliberate client error keeps the app's answer (errorHandler): an AppError, an upload the client
 * got wrong (uploadClientError), or a body-parser error that is safe to show (bad JSON, a body over
 * the limit). Anything else is logged in full
 * and answers a fixed message, in the app's error shape: an exception's own text (a database
 * error, an internal check) never reaches the client.
 */
/** busboy's own errors for a broken multipart body; multer passes them on unwrapped. */
const MALFORMED_MULTIPART = new Set(['Unexpected end of form', 'Malformed part header', 'Multipart: Boundary not found']);

/**
 * An upload step's error that the caller caused, as the AppError to answer with: a multer limit or
 * field error (413 for a file over the size limit, else 400) or a broken multipart body (400), with
 * the error's own message. Undefined for anything else (a storage failure stays a 500).
 */
function uploadClientError(err: unknown): AppError | undefined {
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
  const uploadError = uploadClientError(err);
  if (uploadError) {
    errorHandler(uploadError, req, res, next);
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

/** Every mounted route's setup, with its routers' defaults merged in (access checks included), for callTyped. */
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
  // The copy follows the Claw app route's rule (its name, under `apps`), as the encryption service does.
  clawUserRouter[method](path, ...build(copy, { ...impl, auth: 'claw-user' }, nameOf(contract)).handlers);
}

// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
// /** A typed route's answer for another caller of the same API: status, the shaped body, headers. */
// export type TypedAnswer = { status: number; body: unknown; headers?: Record<string, string> };

// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
// /**
//  * A mounted typed route's rate limit, for another caller of the same route (the SDK dispatcher),
//  * which runs it as Express middleware before `callTyped`. Undefined when the route has none.
//  */
// export function typedRateLimit(contract: AnyRouteContract): RequestHandler | undefined {
//   return mountedImpls.get(contract)?.rateLimit;
// }

/**
 * express-rate-limit's `handler` for a typed route's limiter: the limiter's own 429 answer, unless
 * the request's other caller set `res.locals.onRateLimited` (the SDK API, which answers in its
 * own error envelope).
 */
export const rateLimitRefusal = (_req: Request, res: Response, next: NextFunction, options: { statusCode: number; message: unknown }): void => {
  const onRateLimited = (res.locals as { onRateLimited?: (next: NextFunction) => void }).onRateLimited;
  if (onRateLimited) {
    onRateLimited(next);
    return;
  }
  res.status(options.statusCode).send(options.message);
};

// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
// /**
//  * Runs a mounted typed route's own steps for another caller of the same API (the SDK
//  * dispatcher), so the two cannot drift: the request check, the route's access checks (its
//  * routers' included), its controller, and the answer check. The caller has already logged the
//  * user in and passes the raw params, query and body. A ContractError is the route's refusal.
//  * A workspace-scoped route is scoped here as it is when mounted.
//  *
//  * Not for routes with encrypted fields (their encryption pipeline is Express middleware), for
//  * app-token routes (`app`, `slack-app`), or for the SAM login: those throw, so
//  * they fail loudly instead of running without their steps. Nor for a route with a rate limit
//  * unless the caller ran it first (`typedRateLimit`) and says so with `rateLimited`.
//  */
// export function callTyped(
//   contract: AnyRouteContract,
//   req: Request,
//   raw: RequestParts,
//   options: { rateLimited?: boolean } = {},
// ): Promise<TypedAnswer> {
//   return runWithRoute(contract.key, () => callTypedRoute(contract, req, raw, options));
// }

// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
// async function callTypedRoute(
//   contract: AnyRouteContract,
//   req: Request,
//   raw: RequestParts,
//   options: { rateLimited?: boolean },
// ): Promise<TypedAnswer> {
//   const impl = mountedImpls.get(contract);
//   if (!impl) throw new Error(`[api] ${contract.key} is not a mounted typed route`);
//   if (impl.rateLimit && !options.rateLimited) {
//     throw new Error(`[api] ${contract.key} has a rate limit; run typedRateLimit(contract) before callTyped and pass rateLimited`);
//   }
//   if (requestContractOf(contract)) throw new Error(`[api] ${contract.key} has encrypted fields; callTyped has no encryption step`);
//   if (impl.auth === 'app' || impl.auth === 'slack-app') throw new Error(`[api] ${contract.key} is an app-token route; callTyped serves user routes`);
//   if (impl.auth !== 'session' && impl.auth !== 'public') {
//     throw new Error(`[api] ${contract.key} is a ${impl.auth} route; callTyped serves user routes`);
//   }
//   if (impl.rawBody || impl.keepRawBody) throw new Error(`[api] ${contract.key} reads the raw body; callTyped has none`);
//   if (impl.workspaceScoped) inWorkspaceRoute(`typed route ${contract.key} declared workspaceScoped`)(req, undefined as never, () => undefined);
//
//   const parts = checkRequest(contract, raw, impl.invalidRequest);
//   const input: CheckInput<AnyRouteContract> = {
//     params: parts.params as never,
//     query: parts.query as never,
//     body: parts.body as never,
//     user: req.user,
//     app: appCaller(req),
//     route: { method: req.method, path: req.originalUrl.split('?')[0] },
//     headers: req.headers,
//     cookies: (req.cookies ?? {}) as Record<string, string | undefined>,
//     protocol: req.protocol,
//     transitCaller: transitCaller(req),
//     rawBody: undefined,
//   };
//   const access = impl.checks ? await runChecks(impl.checks, input) : {};
//   const { reply, state } = newReply(contract);
//   const result = await impl.run({ ...input, derived: undefined as never, access, files: undefined, rawBody: undefined, ip: req.ip, userAgent: req.get('user-agent') }, reply);
//   // The SDK answers JSON only: a redirect, a page or a cookie would be lost, so it fails loudly.
//   if (result instanceof Redirect || result instanceof Html || result instanceof FileAnswer || result instanceof StreamAnswer || state.cookies.length > 0) {
//     throw new Error(`[api] ${contract.key} answered a redirect, a page, a file, a stream or cookies; callTyped serves JSON answers only`);
//   }
//   // The answer step, as sendJson: the caller sends this body as it is.
//   const answer = await answerForCaller(req, shapeAnswer(contract, result));
//   if (answer.kind === 'no-key') throw new ContractError(400, TRANSIT_KEY_REQUIRED);
//   return {
//     status: state.status,
//     body: answer.body,
//     ...(Object.keys(state.headers).length > 0 ? { headers: state.headers } : {}),
//   };
// }

// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
// /**
//  * A typed route's answer step alone (its contract's sealed fields opened, the answer checked,
//  * then re-encrypted for the caller), for an Express handler that answers with the same contract
//  * where callTyped cannot run the route (the SDK's multipart upload: callTyped has no files).
//  */
// export async function answerAsContract(contract: AnyRouteContract, req: Request, result: unknown): Promise<unknown> {
//   const answer = await runWithRoute(contract.key, () => answerForCaller(req, shapeAnswer(contract, result)));
//   if (answer.kind === 'no-key') throw new ContractError(400, TRANSIT_KEY_REQUIRED);
//   return answer.body;
// }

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
  const merged = mergeDefaults(defaults, { checks: options.checks, invalidRequest: options.invalidRequest, workspaceScoped: options.workspaceScoped }, ctrl.contract.key);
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
    const impl = implOf(entry, routeAuth, defaults);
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

/** Mount one controller outside the routes file (tests), with its login given here. */
export function mountRoute<C extends AnyRouteContract>(ctrl: Controller<C>, auth: RouteAuth): void {
  mount(build(ctrl.contract, implOf(ctrl as unknown as Controller<AnyRouteContract>, auth, {})));
}

/** Whether `router` is one of the typed routers, whose every route has its contract: checkNoExpressRoutes skips them. */
export function isTypedRouter(router: unknown): boolean {
  return router === typedRouter || router === internalTypedRouter || router === clawUserRouter;
}

/**
 * createApp only: mounts the typed routers, the API's at /api, and the internal API's and the
 * Claw user routes (/internal/claw/user/...) at the root.
 */
export function mountTypedRoutes(app: Application): void {
  app.use('/api', typedRouter);
  app.use(internalTypedRouter);
  app.use(clawUserRouter);
}

