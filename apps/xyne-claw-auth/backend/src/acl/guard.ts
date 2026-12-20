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
 * is checked when present; `required` lists the ones that must be.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { principalOf, type Principal, type ServicePrincipalName } from "./principal.js";
import { createLogger } from "../logger.js";

const log = createLogger("acl");

/** "public": anyone, signed in or not (a health check, an OAuth callback the provider redirects to). */
export type Who = "public" | "user" | "run" | `service:${ServicePrincipalName}`;

/** Whether the principal may act on this id (a policy, acl/policies). May open grants for the request. */
export type Check = (p: Principal, id: string, req: Request) => boolean | Promise<boolean>;

export interface GuardSpec {
  who: readonly Who[];
  params?: Record<string, Check>;
  query?: Record<string, Check>;
  body?: Record<string, Check>;
  /** Body or query ids that must be present. */
  required?: readonly string[];
  /** A check on the request as a whole (an org admin route, a role), after the ids. */
  check?: (p: Principal, req: Request) => boolean | Promise<boolean>;
}

export const GUARDED = Symbol.for("xyne.acl.guarded");

function admits(who: readonly Who[], p: Principal | undefined): boolean {
  if (who.includes("public")) return true;
  if (!p) return false;
  return p.kind === "service" ? who.includes(`service:${p.name}`) : who.includes(p.kind);
}

function value(source: unknown, key: string): string | undefined | null {
  const v = (source as Record<string, unknown> | undefined)?.[key];
  if (v === undefined || v === null || v === "") return undefined;
  return typeof v === "string" ? v : null;
}

export function guard(spec: GuardSpec): RequestHandler {
  const handler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const p = principalOf(req);
      if (!admits(spec.who, p)) {
        res.status(403).json({ success: false, error: "Not allowed" });
        return;
      }
      const sources: Array<[Record<string, Check> | undefined, unknown]> = [
        [spec.params, req.params],
        [spec.query, req.query],
        [spec.body, req.body],
      ];
      for (const key of spec.required ?? []) {
        if (value(req.body, key) === undefined && value(req.query, key) === undefined && value(req.params, key) === undefined) {
          res.status(400).json({ success: false, error: `${key} is required` });
          return;
        }
      }
      for (const [checks, source] of sources) {
        for (const [key, check] of Object.entries(checks ?? {})) {
          const id = value(source, key);
          if (id === null) {
            res.status(400).json({ success: false, error: `${key} must be a string` });
            return;
          }
          if (id === undefined) continue;
          if (!p || !(await check(p, id, req))) {
            log.info(`[acl] refused ${req.method} ${req.originalUrl ?? req.url}: ${key}`);
            res.status(404).json({ success: false, error: "Not found" });
            return;
          }
        }
      }
      if (spec.check && (!p || !(await spec.check(p, req)))) {
        res.status(404).json({ success: false, error: "Not found" });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
  return Object.assign(handler, { [GUARDED]: spec });
}
