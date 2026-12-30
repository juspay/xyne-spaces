/**
 * The route contract: every mounted route declares, with `guard()`, which principals may call it
 * and the policy (acl/policies) for each object id it takes. acl/coverage.test.ts fails on a route
 * without one.
 *
 *   router.post("/:slug/chat",
 *     guard({ who: ["user"], params: { slug: agent.invoke }, body: { conversationId: conversation.write } }),
 *     handler)
 *
 * A principal the route doesn't take gets 403; an id its policy refuses gets 404, the same answer
 * as an id that doesn't exist, so a route can't be used to learn what exists. A body or query id
 * is checked when present; `required` lists the ones that must be. A policy may pass with a claim
 * (a conversation's owner row), made only once every check passed and every claim of the request
 * can be (a claim lost to a race still answers 404), and with a value (the row it loaded), which the handler reads with `checked()`.
 */
import { requestPath } from "../lib/request-path.js";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { principalOf, type Principal, type ServicePrincipalName } from "./principal.js";
import { createLogger } from "../logger.js";

const log = createLogger("acl");

/** "public": anyone, signed in or not (a health check, an OAuth callback the provider redirects to). */
export type Who = "public" | "user" | "run" | `service:${ServicePrincipalName}`;

/** A claim a policy makes for a request (a conversation's owner row). */
export interface Claim {
  /** Whether it can be made now: nobody else holds it. */
  possible: () => Promise<boolean>;
  /** Make it: true when the caller holds it afterwards. */
  make: () => Promise<boolean>;
}

/** A policy's answer: refused, passed, or passed with a claim to make and a value for the handler. */
export type Verdict<V = unknown> = boolean | { ok: true; claim?: Claim; value?: V };

/** Whether the principal may act on this id (a policy, acl/policies). May open grants for the request. */
export type Check<V = unknown> = (p: Principal, id: string, req: Request) => Verdict<V> | Promise<Verdict<V>>;

export interface GuardSpec {
  who: readonly Who[];
  params?: Record<string, Check>;
  query?: Record<string, Check>;
  body?: Record<string, Check>;
  /**
   * Ids the request must send, or it gets 400 and the handler never runs. Without this, a missing id
   * is allowed and its policy is skipped: right for a chat's `conversationId` (none means a new
   * conversation), wrong when the handler isn't safe without the id.
   */
  required?: readonly string[];
  /** A check on the request as a whole (an org admin route, a role), after the ids. */
  check?: (p: Principal, req: Request) => boolean | Promise<boolean>;
}

export const GUARDED = Symbol.for("xyne.acl.guarded");

/** The request's ACL context: what its guard's policies found, by id key (a policy's `value`). */
const contexts = new WeakMap<Request, Map<string, unknown>>();

/**
 * The value the policy on `key` passed with (the row it loaded), for the handler after the guard.
 * Throws when the guard didn't check `key` with a policy that gives one.
 */
export function checked<V>(req: Request, key: string): V {
  const acl = contexts.get(req);
  if (!acl?.has(key)) throw new Error(`acl: no checked value for ${key}`);
  return acl.get(key) as V;
}

/** A verdict reached outside a guard (a handler's own check): its claim, if any, is made now. */
export async function settle(verdict: Verdict): Promise<boolean> {
  if (typeof verdict === "boolean") return verdict;
  return !verdict.claim || (await makeAll([verdict.claim]));
}

/**
 * Make every claim once each is checked possible; a claim lost to a race refuses the request. A
 * claim already made stays: it is the requester's, and opens nothing to anyone else.
 */
async function makeAll(claims: readonly Claim[]): Promise<boolean> {
  for (const claim of claims) if (!(await claim.possible())) return false;
  for (const claim of claims) if (!(await claim.make())) return false;
  return true;
}

/** Whether the route takes this kind of caller. Which person or run it is, the ids' policies decide. */
function admits(who: readonly Who[], p: Principal | undefined): boolean {
  if (who.includes("public")) return true;
  if (!p) return false;
  return p.kind === "service" ? who.includes(`service:${p.name}`) : who.includes(p.kind);
}

/** The id at `key`: undefined when missing or empty, null when it isn't a string (answered 400). */
function value(source: unknown, key: string): string | undefined | null {
  const v = (source as Record<string, unknown> | undefined)?.[key];
  if (v === undefined || v === null || v === "") return undefined;
  return typeof v === "string" ? v : null;
}

/**
 * The middleware for one route's rules. `guard(spec)` runs once, when the route is registered; the
 * function it returns keeps `spec` and runs on every request, after the auth middleware and before
 * the route's handler, which it reaches only through `next()`.
 */
export function guard(spec: GuardSpec): RequestHandler {
  const middleware = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    // `why` is only logged: the caller isn't told which id was refused.
    const refuse = (status: 400 | 403 | 404, error: string, why?: string): void => {
      if (why) log.info(`[acl] refused ${req.method} ${requestPath(req)}: ${why}`);
      res.status(status).json({ success: false, error });
    };
    try {
      // Who is calling: the auth middleware before this one verified them and saved it (enterAs).
      // Undefined when none did (a public route).
      const p = principalOf(req);
      if (!admits(spec.who, p)) return refuse(403, "Not allowed");
      // Each set of policies with the part of the request it reads.
      const sources: Array<[Record<string, Check> | undefined, unknown]> = [
        [spec.params, req.params],
        [spec.query, req.query],
        [spec.body, req.body],
      ];
      for (const key of spec.required ?? []) {
        // It must be sent where its policy reads it. With `body: { conversationId: conversation.write }`,
        // a `?conversationId=` in the query doesn't count: the policy reads only the body, so that id
        // would go unchecked. A key with no policy may be anywhere.
        const declared = sources.filter(([checks]) => checks && key in checks);
        const where = declared.length ? declared : sources;
        if (!where.some(([, source]) => value(source, key) !== undefined)) return refuse(400, `${key} is required`);
      }
      // The checks to run: [key, policy, id], for each id the request carries.
      const ids: Array<[string, Check, string]> = [];
      for (const [checks, source] of sources) {
        for (const [key, check] of Object.entries(checks ?? {})) {
          const id = value(source, key);
          if (id === null) return refuse(400, `${key} must be a string`);
          if (id !== undefined) ids.push([key, check, id]);
        }
      }
      if (ids.length && !p) return refuse(404, "Not found", ids[0]![0]);
      // The ids' policies are independent of each other: checked together. `verdicts[i]` is `ids[i]`'s.
      const verdicts = await Promise.all(ids.map(([, check, id]) => check(p!, id, req)));
      const refused = verdicts.findIndex((v) => v === false);
      if (refused !== -1) return refuse(404, "Not found", ids[refused]![0]);
      if (spec.check && (!p || !(await spec.check(p, req)))) return refuse(404, "Not found");
      // Everything passed: keep the policies' values for checked(), then make their claims. Policies only
      // return a claim, so a request refused above has claimed nothing.
      const acl = new Map<string, unknown>();
      const claims: Claim[] = [];
      verdicts.forEach((v, i) => {
        if (typeof v !== "object") return;
        if (v.claim) claims.push(v.claim);
        if ("value" in v) acl.set(ids[i]![0], v.value);
      });
      if (!(await makeAll(claims))) return refuse(404, "Not found", "lost a claim");
      contexts.set(req, acl);
    } catch (err) {
      next(err);
      return;
    }
    // Outside the try: an error thrown by next() would otherwise call next a second time.
    next();
  };
  // Tagged, so the route check (acl/route-guards.ts) can tell a guard from any other middleware.
  return Object.assign(middleware, { [GUARDED]: spec });
}
