/**
 * Connector OAuth sign-ins, bound to the person who started them.
 *
 *   start     startOAuth() keeps the flow (who, the data plane's flow id, return page) in Redis
 *             under a random `state`: single use, 10 minutes. The PKCE verifier and client secret
 *             stay in the data plane (its plane/connect.rs).
 *   callback  the provider sends the browser back with `code` and `state`. Spaces' session cookie
 *             is SameSite=Strict, so a redirect from the provider arrives without it and the
 *             callback can't tell who is there. It stores nothing: it parks the code under a new
 *             finish id, gives this browser that id in a cookie, and shows a page that goes on to
 *             /oauth/finish/<id>, a navigation from our own site, which carries the session cookie.
 *   finish    exchanges the code only in the browser that came back from the provider (the
 *             cookie) and only when it is signed in to Spaces as the person who started the flow.
 *             So a consent link sent to someone else can't put their account under the sender's
 *             Claw, and a finish link sent to someone else can't put the sender's account under
 *             theirs.
 *   app       the desktop app opens consent in the system browser, which has no Spaces session.
 *             When it starts a flow it sends the hash of a secret it keeps (`app.proof`). That
 *             browser's finish page then hands the sign-in back to the app by deep link, and the
 *             app finishes it with POST /oauth/finish/<id>: its own session, plus the secret. Only
 *             the app that started the flow holds it, so a crafted deep link finishes nothing.
 *
 * Redis, not process memory: the callback and the finish may land on another replica.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";
import { oauthLimiter } from "../middleware/rate-limiters.js";
import { signedInUserId, verifiedUser } from "../middleware/require-auth.js";
import { redisService } from "../redis.js";
import { errMsg } from "./errors.js";
import { HttpError, ok } from "./http.js";
import { htmlPage } from "./html-page.js";
import { defaultOAuthReturn, resolveOAuthReturn, withOAuthResult } from "./oauth-return.js";
import { resolveCanonicalUserIdOrSelf } from "./users-jit.js";
import { guard } from "../acl/guard.js";
import { runAs } from "../acl/principal.js";
import { userPrincipal } from "../acl/identity.js";
import { readNote, signNote } from "./session-note.js";

const log = createLogger("oauth-state");

const TTL_S = 10 * 60;
const STATE_PREFIX = "sealed:claw:oauth:state:";
const FINISH_PREFIX = "sealed:claw:oauth:finish:";
const ID_RE = /^[A-Za-z0-9_-]{43}$/;
const FINISH_PATH = "/claw/api/v1/oauth/finish";
const FINISH_COOKIE = "xyne_claw_oauth_finish";
/** RFC 6749 §4.1.2.1 errors; anything else a provider sends is reported as provider_error. */
const APP_SCHEME_RE = /^xyne-spaces(-dev|-sandbox)?$/;
const PROVIDER_ERRORS = new Set(["access_denied", "invalid_request", "unauthorized_client", "unsupported_response_type", "invalid_scope", "server_error", "temporarily_unavailable"]);

/** The desktop app that started a flow: its deep-link scheme and the hash of the secret it keeps. */
export interface AppHandback {
  scheme: string;
  proof: string;
}

interface Flow {
  type: string;
  /** Canonical Claw id of the person who started the flow. */
  userId: string;
  returnTo: string;
  app?: AppHandback;
  /** The data plane's flow, which finishes the sign-in with the code. */
  flow: string;
}

interface Parked extends Flow {
  code: string;
}

export type FinishResult = { ok: true } | { ok: false; error: string };
/** Has `code` exchanged and stores the connection for `userId`; `flow` is the one startOAuth began. */
export type Finisher = (userId: string, code: string, flow: string) => Promise<FinishResult>;

const finishers = new Map<string, Finisher>();

/** How a connector type finishes its sign-in; each provider registers one. */
export function onOAuthFinish(type: string, finish: Finisher): void {
  finishers.set(type, finish);
}

function newId(): string {
  return randomBytes(32).toString("base64url");
}

async function put(key: string, value: Flow | Parked): Promise<void> {
  await redisService.getConnection().set(key, signNote(key, value), "EX", TTL_S);
}

async function read<T>(key: string): Promise<T | null> {
  return readNote<T>(key, await redisService.getConnection().get(key));
}

/** Reads and deletes in one step, so a value is used at most once. */
async function take<T>(key: string): Promise<T | null> {
  const replies = await redisService.getConnection().multi().get(key).del(key).exec();
  const [err, raw] = replies?.[0] ?? [null, null];
  return !err && typeof raw === "string" ? readNote<T>(key, raw) : null;
}

function finishCookie(req: Request): string | undefined {
  const pair = (req.headers.cookie ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith(`${FINISH_COOKIE}=`));
  return pair?.slice(FINISH_COOKIE.length + 1);
}

/** `app` from an authorize body, when it is a well-formed desktop app hand-back. */
export function appHandback(value: unknown): AppHandback | undefined {
  const { scheme, proof } = (value ?? {}) as { scheme?: unknown; proof?: unknown };
  return typeof scheme === "string" && APP_SCHEME_RE.test(scheme) && typeof proof === "string" && ID_RE.test(proof)
    ? { scheme, proof }
    : undefined;
}

/** Starts a sign-in for `userId`, begun by `begin` with the `state` made here: the consent URL. */
export async function startOAuth(
  type: string,
  userId: string,
  start: { returnTo?: unknown; app?: unknown },
  begin: (userId: string, state: string) => Promise<{ flow: string; url: string }>,
): Promise<string> {
  const state = newId();
  const app = appHandback(start.app);
  const canonicalUserId = await resolveCanonicalUserIdOrSelf(userId);
  const { flow, url } = await begin(canonicalUserId, state);
  await put(STATE_PREFIX + state, {
    type,
    userId: canonicalUserId,
    returnTo: resolveOAuthReturn(start.returnTo),
    ...(app ? { app } : {}),
    flow,
  });
  return url;
}

/** `GET /<type>/callback`, the provider's redirect back: parks the code for the finish step. */
export function oauthCallback(type: string) {
  return async (req: Request, res: Response): Promise<void> => {
    const { code, state, error } = req.query as { code?: unknown; state?: unknown; error?: unknown };
    try {
      const flow = typeof state === "string" && ID_RE.test(state) ? await take<Flow>(STATE_PREFIX + state) : null;
      if (!flow || flow.type !== type) {
        res.redirect(withOAuthResult(defaultOAuthReturn(), `${type}_error`, "invalid_state"));
        return;
      }
      if (typeof code !== "string" || !code) {
        // A refusal carries `error` instead of a code (RFC 6749 §4.1.2.1).
        const reason = error === undefined ? "missing_code" : typeof error === "string" && PROVIDER_ERRORS.has(error) ? error : "provider_error";
        log.warn(`[${type}-oauth] no code: ${reason}`);
        res.redirect(withOAuthResult(flow.returnTo, `${type}_error`, reason));
        return;
      }
      const id = newId();
      await put(FINISH_PREFIX + id, { ...flow, code });
      // Secure is honoured on http://localhost too, so dev keeps working.
      res.cookie(FINISH_COOKIE, id, { path: FINISH_PATH, httpOnly: true, secure: true, sameSite: "lax", maxAge: TTL_S * 1000 });
      htmlPage(res, 200, "Finishing sign-in", "One moment.", [{ href: `${FINISH_PATH}/${id}`, label: "Continue", follow: true }]);
    } catch (err) {
      log.error(`[${type}-oauth] callback failed: ${errMsg(err)}`);
      res.redirect(withOAuthResult(defaultOAuthReturn(), `${type}_error`, "internal_error"));
    }
  };
}

function spacesSignInUrl(): string {
  return `${(CONFIG.spacesAppUrl || defaultOAuthReturn()).replace(/\/+$/, "")}/auth`;
}

export const oauthFinishRouter = Router();

/** `GET /oauth/finish/:id`: stores the connection only for the signed-in person who started it. */
oauthFinishRouter.get("/oauth/finish/:id", oauthLimiter, guard({ who: ["public"] }), async (req: Request, res: Response) => {
  const id = String(req.params["id"] ?? "");
  const key = FINISH_PREFIX + id;
  const again = { href: `${FINISH_PATH}/${encodeURIComponent(id)}`, label: "Finish connecting" };
  try {
    const parked = ID_RE.test(id) ? await read<Parked>(key) : null;
    if (!parked) {
      htmlPage(res, 410, "This sign-in has expired", "Start connecting again from Claw.");
      return;
    }
    if (finishCookie(req) !== id) {
      await redisService.getConnection().del(key);
      log.warn(`[${parked.type}-oauth] finish refused: opened in a browser that didn't come back from the provider`);
      htmlPage(res, 403, "This sign-in link was opened somewhere else",
        "Nothing was connected. Start connecting again from Claw, in this browser.");
      return;
    }
    const finish = finishers.get(parked.type);
    if (!finish) {
      log.error(`[${parked.type}-oauth] no finisher registered`);
      htmlPage(res, 500, "Couldn't finish the sign-in", "Start connecting again from Claw.");
      return;
    }
    const who = await signedInUserId(req);
    if (who === "unavailable") {
      htmlPage(res, 503, "Couldn't check who is signed in", "Try again in a moment.", [again]);
      return;
    }
    if (!who && parked.app) {
      const handback = `${parked.app.scheme}://oauth/finish?id=${encodeURIComponent(id)}&proof=${encodeURIComponent(parked.app.proof)}`;
      htmlPage(res, 401, "Finish in the Xyne app", "The app will finish connecting. You can close this tab afterwards.",
        [{ href: handback, label: "Open the Xyne app", follow: true }, { href: spacesSignInUrl(), label: "Or sign in to Spaces here" }, again]);
      return;
    }
    if (!who) {
      htmlPage(res, 401, "Sign in to Spaces to finish",
        "This browser isn't signed in to Spaces. Sign in as the person who started connecting, then come back here.",
        [{ href: spacesSignInUrl(), label: "Sign in to Spaces" }, again]);
      return;
    }
    if ((await resolveCanonicalUserIdOrSelf(who)) !== parked.userId) {
      await redisService.getConnection().del(key);
      log.warn(`[${parked.type}-oauth] finish refused: started by ${parked.userId}, signed in as ${who}`);
      htmlPage(res, 403, "This sign-in was started by someone else",
        "Nothing was connected. To connect your own account, start from your own Claw.");
      return;
    }
    const done = await complete(key, finish);
    res.clearCookie(FINISH_COOKIE, { path: FINISH_PATH, httpOnly: true, secure: true, sameSite: "lax" });
    // null: another request (a reload, a second tab) finished it first.
    res.redirect(done ? done.landing : parked.returnTo);
  } catch (err) {
    log.error(`[oauth-finish] failed: ${errMsg(err)}`);
    htmlPage(res, 500, "Couldn't finish the sign-in", "Start connecting again from Claw.");
  }
});

/**
 * Takes the parked sign-in and runs its finisher, as the person who started it (the callers checked
 * that it is the signed-in person): where to land, or null when already taken.
 */
async function complete(key: string, finish: Finisher): Promise<{ result: FinishResult; type: string; landing: string } | null> {
  const mine = await take<Parked>(key);
  if (!mine) return null;
  let result: FinishResult;
  try {
    const starter = await userPrincipal(mine.userId, undefined);
    result = await runAs(starter, () => finish(mine.userId, mine.code, mine.flow));
  } catch (err) {
    log.error(`[${mine.type}-oauth] finish failed for user ${mine.userId}: ${errMsg(err)}`);
    result = { ok: false, error: "internal_error" };
  }
  if (result.ok) log.info(`[${mine.type}-oauth] connected for user ${mine.userId}`);
  const landing = withOAuthResult(mine.returnTo, result.ok ? `${mine.type}_connected` : `${mine.type}_error`, result.ok ? "true" : result.error);
  return { result, type: mine.type, landing };
}

function sameProof(secret: string, proof: string): boolean {
  const hash = Buffer.from(createHash("sha256").update(secret).digest("base64url"));
  const want = Buffer.from(proof);
  return hash.length === want.length && timingSafeEqual(hash, want);
}

/**
 * `POST /oauth/finish/:id { secret }`, behind requireAuth: the desktop app finishing a sign-in it
 * started, handed back from the system browser. → { serverType, connected, error? }
 */
export async function finishFromApp(req: Request, res: Response): Promise<void> {
  const id = String(req.params["id"] ?? "");
  const key = FINISH_PREFIX + id;
  const secret = (req.body as { secret?: unknown } | undefined)?.secret;
  const parked = ID_RE.test(id) ? await read<Parked>(key) : null;
  if (!parked) throw new HttpError(410, "This sign-in has expired", "expired");
  if (!parked.app || typeof secret !== "string" || !sameProof(secret, parked.app.proof)) {
    throw new HttpError(403, "This sign-in wasn't started by this app", "not_this_app");
  }
  const user = verifiedUser(req);
  if (user?.via !== "session") throw new HttpError(401, "Sign in to finish", "unauthenticated");
  if ((await resolveCanonicalUserIdOrSelf(user.userId)) !== parked.userId) {
    await redisService.getConnection().del(key);
    log.warn(`[${parked.type}-oauth] app finish refused: started by ${parked.userId}, signed in as ${user.userId}`);
    throw new HttpError(403, "This sign-in was started by someone else", "wrong_user");
  }
  const finish = finishers.get(parked.type);
  if (!finish) throw new HttpError(500, "Couldn't finish the sign-in", "internal_error");
  const done = await complete(key, finish);
  if (!done) throw new HttpError(410, "This sign-in has expired", "expired");
  ok(res, { serverType: done.type, connected: done.result.ok, ...(done.result.ok ? {} : { error: done.result.error }) });
}
