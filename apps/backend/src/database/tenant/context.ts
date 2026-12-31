/**
 * Request-scoped tenant context ("the whiteboard").
 *
 * An AsyncLocalStorage scope carries the authenticated principal for the
 * lifetime of a request / job so the workspaceId stamper can read who is asking
 * without threading it through every call.
 *
 * Auth-agnostic: `tenantScopeMiddleware` mounts ONCE, globally, before routes.
 * It stores a reference to `req` and resolves workspaceId LAZILY from `req.user`
 * at DB-call time — after whichever per-route auth populated it. Adding a new
 * auth path later needs no wiring here.
 *
 * For non-HTTP entry points (workers, cron, sockets) with no `req`, open a scope
 * through bypassAcl/base.ts (inWorkspace, asService, asSystem).
 */
import { AsyncLocalStorage } from 'async_hooks';
import type { Request, Response, NextFunction } from 'express';

/**
 * Who is asking. Exactly one per context, ordered by privilege.
 *
 * `user`    — a principal serving their own request: workspace scope PLUS the table's
 *             per-user ACL. Opened by `tenantScopeMiddleware` on every HTTP request.
 * `service` — work done on behalf of the workspace rather than one member — jobs, workers,
 *             webhooks, maintenance sweeps: workspace scope only, per-table ACLs skipped.
 *             Opened by `runAsServiceActor` or `runInWorkspace` (bypassAcl asService /
 *             inWorkspace), or by a request marked with `markRequestInWorkspace`.
 * `system`  — cross-workspace maintenance: no scope applied at all. Opened by `runAsSystem`.
 *
 * Decide the actor ONCE, where the context is opened. A controller answering a request is
 * `user`; a job or sweep declares `service` at its entry point. Prefer one declaration per
 * routine over one per query — the actor is a property of the work, not of a single read.
 */
export type ActorKind = 'user' | 'service' | 'system';

/**
 * The one thing a system app's run is about. Rules that grant a system scope reach only rows
 * related to it (see database/acl/app-principal.ts). Taken from trusted job data, never from a
 * request body.
 *
 * `call` is the call's externalId (the id call head messages carry in `metadata.callId`).
 * `meetConversation` is the conversation a Google Meet result is posted in: the ticket thread or
 * chat conversation SAM's authenticated callback names.
 * `automationRun` is an automation step's run (see AutomationRunSubject).
 */
export type AppSubject =
  | { call: string }
  | { meetConversation: string }
  | { flowRun: string }
  | { telephonyEvent: string }
  | { automationRun: AutomationRunSubject };

/**
 * An automation step run by the automations app. From the run's stored context (never a request):
 * the automation and its author (`createdById`), with the author's identity as an HTTP request
 * would carry it. With system.automation_run:write the run reaches what the app may reach or what
 * the author may (database/acl/either-acl.ts), so it can never reach past its author.
 */
export type AutomationRunSubject = {
  automationId: string;
  author: { userId: string; role?: string; orgRole?: string; memberId?: string };
};

/**
 * An app acting as its own user. Set for external apps by the app-token authenticator
 * (`req.auth`) and for system apps by `runAsApp` (apps/system/runAsApp.ts).
 */
export type AppPrincipal = {
  appId: string;
  installedAppId: string;
  /** Effective scopes, "name:type" (e.g. "chat:write"). */
  permissions: readonly string[];
  /** A seeded system app (apps.scope = 'SYSTEM'): only these may use system scopes. */
  system: boolean;
  subject?: AppSubject;
};

export type TenantCtx = {
  userId: string;
  workspaceId: string;
  role?: string;
  orgRole?: string;
  memberId?: string;
  /** Required: every construction site must state the privilege level it is opening. */
  actor: ActorKind;
  /**
   * The real user a workspace-scope context (`service`) acts for, recorded as the audit actor.
   * Set by runInWorkspace and by a route marked with markRequestInWorkspace; absent for service
   * actors with synthetic ids (asService).
   */
  auditUserId?: string;
  /** Present when the user is an app's user acting as the app (request contexts only). */
  app?: AppPrincipal;
};

/**
 * The app principal a request carries on `req.auth`, built once per request so per-run caches in
 * the ACL helpers can key on it. Null for a person's request.
 */
const appPrincipals = new WeakMap<Request, AppPrincipal | null>();

function appPrincipalOf(req: Request): AppPrincipal | null {
  const cached = appPrincipals.get(req);
  if (cached !== undefined) return cached;
  const auth = (req as unknown as { auth?: Partial<AppPrincipal> }).auth;
  const principal: AppPrincipal | null =
    auth?.appId && auth.installedAppId
      ? {
          appId: auth.appId,
          installedAppId: auth.installedAppId,
          permissions: Array.isArray(auth.permissions) ? auth.permissions : [],
          system: auth.system === true,
          ...(auth.subject ? { subject: auth.subject } : {}),
        }
      : null;
  appPrincipals.set(req, principal);
  return principal;
}

/**
 * Placeholders for a `runAsSystem` context. Not real ids — no row has them. They mark rows
 * written by a system flow so those are greppable in prod.
 *
 * Enforcement never sees these: `currentWorkspaceId()` returns null under `system`. Only
 * direct `getContextOrNull()` readers observe them, and must treat them as "no workspace".
 */
export const SYSTEM_USER_ID = 'system';
export const SYSTEM_WORKSPACE_ID = 'system';

/** An explicit context may carry the HTTP request it was opened inside (see runInWorkspace). */
type CtxSource = { kind: 'explicit'; ctx: TenantCtx; req?: Request } | { kind: 'request'; req: Request };

const storage = new AsyncLocalStorage<CtxSource>();

/** Marks a request whose route works FOR the workspace (see `markRequestInWorkspace`). */
const WORKSPACE_SCOPED = Symbol('workspaceScoped');

function resolve(source: CtxSource | undefined): TenantCtx | null {
  if (!source) return null;
  if (source.kind === 'explicit') return source.ctx;
  const user = source.req.user;
  if (!user?.id || !user?.workspaceId) return null;
  // A route marked with markRequestInWorkspace works FOR the workspace: workspace scope only.
  const inWorkspace = (source.req as unknown as Record<symbol, boolean>)[WORKSPACE_SCOPED] === true;
  const app = inWorkspace ? null : appPrincipalOf(source.req);
  return {
    ...(app ? { app } : {}),
    userId: user.id,
    workspaceId: user.workspaceId,
    role: user.role,
    orgRole: user.orgRole,
    memberId: user.memberId,
    actor: inWorkspace ? 'service' : 'user',
    ...(inWorkspace ? { auditUserId: user.id } : {}),
  };
}

/**
 * True only while an HTTP request's own context is open — i.e. a principal is asking on
 * their own behalf, so the table's per-user ACL applies on top of workspace scope.
 *
 * Everything else (jobs, workers, webhooks, sync side effects, maintenance sweeps) opens an
 * explicit context and gets workspace scope alone: those callers act FOR the workspace, not
 * as one of its members, so a per-user predicate would match nothing.
 */
export function isRequestContext(): boolean {
  const source = storage.getStore();
  if (!source || source.kind !== 'request') return false;
  return !(source.req as unknown as Record<symbol, boolean>)[WORKSPACE_SCOPED];
}

/**
 * The request whose scope is open, or null outside one (jobs, workers, explicit contexts). A
 * workspace scope opened inside a request (runInWorkspace) still answers with that request.
 */
export function currentRequest(): Request | null {
  return storage.getStore()?.req ?? null;
}

/** Read the current tenant context, or null when none is open / resolvable. */
export function getContextOrNull(): TenantCtx | null {
  return resolve(storage.getStore());
}

/**
 * The workspace to enforce, or null for "do not scope" (no context, or a `system` bypass).
 * The stamper and the ACL extension both derive their scope from here — keep it that way so
 * `system` has one definition.
 */
export function currentWorkspaceId(): string | null {
  const ctx = getContextOrNull();
  return ctx && ctx.actor !== 'system' ? ctx.workspaceId : null;
}

/**
 * The user and workspace a workspace scope opens with. `auditUserId` is who the audit log records
 * (default: `userId`); null when there is no real user to record (a synthetic service actor).
 */
export type WorkspaceScope = { userId: string; workspaceId: string; auditUserId?: string | null };

/**
 * The current context's user and workspace, to open a workspace scope from inside a request or
 * job. Null with no context, or under `system` (no single workspace; it must not be narrowed).
 */
export function currentWorkspaceScope(): WorkspaceScope | null {
  const ctx = getContextOrNull();
  if (!ctx || ctx.actor === 'system') return null;
  // Keep whoever the current context records: the user itself, or none for a synthetic actor.
  return {
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
    auditUserId: ctx.actor === 'user' ? ctx.userId : (ctx.auditUserId ?? null),
  };
}

/**
 * Workspace scope only: every query is filtered and stamped with `scope.workspaceId`, and no
 * table's per-user ACL applies. Works with or without a current context, and keeps the HTTP
 * request (if any) so currentRequest() still finds it. Reached only through bypassAcl/base.ts's
 * inWorkspace (the validator fences this call).
 */
export function runInWorkspace<T>(scope: WorkspaceScope, fn: () => T): T {
  const req = storage.getStore()?.req;
  const auditUserId = scope.auditUserId === undefined ? scope.userId : scope.auditUserId;
  const ctx: TenantCtx = {
    userId: scope.userId,
    workspaceId: scope.workspaceId,
    actor: 'service',
    ...(auditUserId ? { auditUserId } : {}),
  };
  return storage.run({ kind: 'explicit', ctx, ...(req ? { req } : {}) }, fn);
}

/**
 * Open a scope for a background actor with no ambient context. Bound to one workspace; the
 * per-table user ACLs are skipped because `userId` is synthetic.
 *
 * Wrap the narrowest span you can — ids taken from a job payload and resolved inside are
 * resolved without the ACL that would have rejected them.
 */
export function runAsServiceActor<T>(userId: string, workspaceId: string, fn: () => T): T {
  return storage.run({ kind: 'explicit', ctx: { userId, workspaceId, actor: 'service' } }, fn);
}

/**
 * Cross-workspace scope. Takes no workspace on purpose: one would be ignored by
 * enforcement but still visible to `getContextOrNull()` readers.
 */
export function runAsSystem<T>(fn: () => T): T {
  return storage.run(
    { kind: 'explicit', ctx: { userId: SYSTEM_USER_ID, workspaceId: SYSTEM_WORKSPACE_ID, actor: 'system' } },
    fn,
  );
}

/** True when `workspaceId` is the system sentinel rather than a real tenant. */
export function isSystemWorkspaceId(workspaceId: string | null | undefined): boolean {
  return workspaceId === SYSTEM_WORKSPACE_ID;
}

/**
 * Express middleware: open a request-backed tenant scope. Mount ONCE, globally,
 * before any route. Auth-agnostic — resolves req.user lazily at DB-call time.
 */
export function tenantScopeMiddleware(req: Request, _res: Response, next: NextFunction): void {
  runInRequestContext(req, next);
}

/**
 * Re-enter `req`'s scope from a callback a library runs off the request's async chain — e.g.
 * a multer storage engine, which busboy calls from socket data events.
 */
export function runInRequestContext<T>(req: Request, fn: () => T): T {
  return storage.run({ kind: 'request', req }, fn);
}

/**
 * Marks a request as working FOR the workspace: once its user resolves, every query gets workspace
 * scope only (no per-user ACL), and the audit records that user. A marker rather than a scope so it
 * can be mounted before the sub-router's own auth: the user is read when a query runs. Reached only
 * through bypassAcl/base.ts's inWorkspaceRoute (the validator fences this call).
 */
export function markRequestInWorkspace(req: Request): void {
  (req as unknown as Record<symbol, boolean>)[WORKSPACE_SCOPED] = true;
}
