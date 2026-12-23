/**
 * Who is acting: one principal per request (or per job), set once by the auth gate that verified
 * it and carried through every await in an AsyncLocalStorage. Routes, stores and the Prisma
 * backstop (acl/backstop.ts) read it from here; nothing reads `x-user-id` to decide access.
 *
 * Why AsyncLocalStorage: the backstop runs inside a Prisma extension, which gets only the query,
 * so the principal can't be passed down as an argument; and a module-level variable would be
 * overwritten by an overlapping request, so one request's queries would run as another person.
 * AsyncLocalStorage keeps one value per async chain: concurrent requests each see their own.
 *
 *   user     a person, from a Spaces session or a Spaces delegation token
 *   run       a person's (or an agent's own) run, from its session token
 *   service   another service, by its signed assertion, naming no person
 *
 * There is no "system" principal: a worker acts as the person or run its job is for (`runAs`),
 * and the few jobs that sweep many people's rows hold a named service principal whose rights are
 * listed per model in acl/models.ts.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Request } from "express";

export type ServicePrincipalName =
  | "xyne-spaces" | "xyne-claw" | "xyne-claw-data-plane"
  /** Workers that sweep rows across people (schedulers, recovery, retention). */
  | "scheduler"
  /** Finds whose run a session is, or which agent a checked token names, before there is a principal to act as (identity.ts). */
  | "run-lookup"
  /** Slack events and commands, once their Slack signature is checked; they act as the linked person. */
  | "slack-ingress";

export type Principal =
  | { kind: "user"; userId: string; ids: readonly string[]; orgId: string | undefined }
  | {
      kind: "run";
      userId: string;
      ids: readonly string[];
      orgId: string | undefined;
      sessionId: string;
      agentSlug: string | undefined;
      /** The workspace recorded when the run started (its token's `ws`); none: org-only access. */
      workspaceId?: string | undefined;
    }
  | { kind: "service"; name: ServicePrincipalName };

/** A person's (or a run's person's) principal: the ones that own rows. */
export type PersonPrincipal = Extract<Principal, { kind: "user" | "run" }>;

interface Grant {
  where: object;
  /** Opened for reading only: updates and deletes don't see these rows. */
  read: boolean;
}

interface Context {
  principal: Principal;
  /** Rows a policy decision opened for this request beyond the principal's own (acl/grants). */
  grants: Map<string, Grant[]>;
  /** Answers worked out once per request or job (an org role), by key. */
  memo: Map<string, Promise<unknown>>;
}

const store = new AsyncLocalStorage<Context>();
const byRequest = new WeakMap<Request, Principal>();

/**
 * Run `fn` as `principal`, with no grants. A worker uses it for each job it runs. A returned
 * thenable is resolved inside the context: a Prisma query is lazy and runs only when awaited, so
 * `runAs(p, () => prisma.x.findUnique(…))` would otherwise run as no one.
 */
export function runAs<T>(principal: Principal, fn: () => T): T {
  return store.run({ principal, grants: new Map(), memo: new Map() }, () => {
    const out = fn();
    return (isThenable(out) ? Promise.resolve(out) : out) as T;
  });
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return !!value && (typeof value === "object" || typeof value === "function") && typeof (value as { then?: unknown }).then === "function";
}

/** The acting principal, or undefined outside any request or job. */
export function currentPrincipal(): Principal | undefined {
  return store.getStore()?.principal;
}

/** The request's principal (set by its auth gate, enterAs), for code that has the request at hand; undefined when no gate ran. */
export function principalOf(req: Request): Principal | undefined {
  return byRequest.get(req) ?? currentPrincipal();
}

/**
 * Set by an auth gate once it has verified who is calling; the rest of the request runs as it. Every
 * gate ends here (requireAuth, requireAgentRun, requireService, a signed Spaces event, ...), so a
 * search for `enterAs(` finds every place a request's principal comes from.
 */
export function enterAs(req: Request, principal: Principal, next: () => void): void {
  byRequest.set(req, principal);
  runAs(principal, next);
}

export function isPerson(p: Principal | undefined): p is PersonPrincipal {
  return p?.kind === "user" || p?.kind === "run";
}

/** A person's principal acting in an org: the only ones that reach org-owned rows. */
export type PersonInOrg = PersonPrincipal & { orgId: string };

export function isPersonInOrg(p: Principal | undefined): p is PersonInOrg {
  return isPerson(p) && !!p.orgId;
}

/** The org of the acting person or run, for a row it creates; none for a service or outside a request. */
export function actingOrg(): string | undefined {
  const p = currentPrincipal();
  return isPersonInOrg(p) ? p.orgId : undefined;
}

/** The request's principal when it is a person in an org. */
export function personInOrg(req: Request): PersonInOrg | undefined {
  const p = principalOf(req);
  return isPersonInOrg(p) ? p : undefined;
}

/**
 * `fn()` once per request or job for `key` (an org role): later calls in the same context get the
 * first answer. Outside any context, `fn()` each time.
 */
export function memoized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const memo = store.getStore()?.memo;
  if (!memo) return fn();
  let hit = memo.get(key) as Promise<T> | undefined;
  if (!hit) {
    hit = fn();
    memo.set(key, hit);
  }
  return hit;
}

/** Whether `userId` is one of the person's ids (canonical, Spaces, workspace aliases). */
export function isSelf(p: Principal | undefined, userId: string | null | undefined): boolean {
  return isPerson(p) && !!userId && p.ids.includes(userId);
}

/** Whether `value` has an undefined anywhere (Prisma drops it, so the grant would match more). */
function hasUndefined(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== "object") return false;
  return Object.values(value).some(hasUndefined);
}

/**
 * Open `where` rows of `model` to this request, beyond the principal's own. `{ read: true }` opens
 * them for reads only (a view); otherwise updates and deletes in this request reach them too.
 * Every field must be set: Prisma drops an undefined one, which would widen the grant.
 */
export function addGrant(model: string, where: object, opts: { read?: boolean } = {}): void {
  const ctx = store.getStore();
  if (!ctx) throw new Error("acl: a grant needs a principal");
  if (Object.keys(where).length === 0 || hasUndefined(where)) throw new Error(`acl: a ${model} grant with an empty or undefined field`);
  const list = ctx.grants.get(model) ?? [];
  list.push({ where, read: !!opts.read });
  ctx.grants.set(model, list);
}

/**
 * Run one lookup that may also read `where` rows of `model`, still as the acting principal. The rows
 * are open to `fn` only, not to the rest of the request: a policy uses it to learn what it needs
 * before it decides (which conversation an artifact is in). Select only that.
 */
export function peek<T>(model: string, where: object, fn: () => T): T {
  const principal = currentPrincipal();
  if (!principal) throw new Error("acl: a peek needs a principal");
  return runAs(principal, () => {
    addGrant(model, where, { read: true });
    return fn();
  });
}

/** The grants on `model` for a read, or (`write`) only those that also open writes. */
export function grantsFor(model: string, mode: "read" | "write" = "read"): readonly object[] {
  const list = store.getStore()?.grants.get(model) ?? [];
  return list.filter((g) => mode === "read" || !g.read).map((g) => g.where);
}
