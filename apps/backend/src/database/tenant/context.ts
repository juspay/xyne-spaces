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
 *
 * Inside a Bull job, every scope opened here must be for the job's own workspace (its token's `wid`,
 * tenant/jobWorkspace.ts), unless it is opened inside an asSystem block.
 */
import { AsyncLocalStorage } from 'async_hooks';
import type { Request, Response, NextFunction } from 'express';
import { currentJobWorkspace, JobWorkspaceError } from './jobWorkspace';
import { scopeCompat } from '@/utils/scopeCompat';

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
};

/**
 * Placeholders for a `runAsSystem` context. Not real ids — no row has them. They mark rows
 * written by a system flow so those are greppable in prod.
 *
 * Enforcement never sees these: `currentWorkspaceId()` returns null under `system`. Only
 * direct `getContextOrNull()` readers observe them, and must treat them as "no workspace".
 */
export const SYSTEM_USER_ID = 'system';
export const SYSTEM_WORKSPACE_ID = 'system';

/**
 * An explicit context may carry the HTTP request it was opened inside (see runInWorkspace).
 * `crossWorkspace` marks an asSystem block and every scope opened inside it: there a job may open
 * another workspace's scope.
 */
type CtxSource = ({ kind: 'explicit'; ctx: TenantCtx; req?: Request } | { kind: 'request'; req: Request }) & { crossWorkspace?: true };

const storage = new AsyncLocalStorage<CtxSource>();

/**
 * Inside a Bull job, refuses a scope for another workspace than the job's, unless the scope is opened
 * inside an asSystem block (`outer` crosses workspaces). Outside jobs, and in a job with no workspace
 * pin (an org-wide token), it does nothing.
 */
function checkJobWorkspace(workspaceId: string, outer: CtxSource | undefined, opener: string): void {
  const pin = currentJobWorkspace();
  if (!pin || workspaceId === pin.workspaceId || outer?.crossWorkspace) return;
  // SCOPE-COMPAT: the scope opens, as it did before a job's token named its workspace.
  scopeCompat('job-other-workspace', pin.queue, () => new JobWorkspaceError(pin, workspaceId, opener));
}

/** A scope opened inside an asSystem block keeps its mark, so what it calls may cross workspaces too. */
const keepCrossWorkspace = (outer: CtxSource | undefined): { crossWorkspace?: true } => (outer?.crossWorkspace ? { crossWorkspace: true } : {});

/** Marks a request whose route works FOR the workspace (see `markRequestInWorkspace`). */
const WORKSPACE_SCOPED = Symbol('workspaceScoped');

function resolve(source: CtxSource | undefined): TenantCtx | null {
  if (!source) return null;
  if (source.kind === 'explicit') return source.ctx;
  const user = source.req.user;
  if (!user?.id || !user?.workspaceId) return null;
  // The request's user resolves lazily, so its workspace is checked against a job's here.
  checkJobWorkspace(user.workspaceId, source, 'a request context');
  // A route marked with markRequestInWorkspace works FOR the workspace: workspace scope only.
  const inWorkspace = (source.req as unknown as Record<symbol, boolean>)[WORKSPACE_SCOPED] === true;
  return {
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
  const outer = storage.getStore();
  checkJobWorkspace(scope.workspaceId, outer, 'inWorkspace');
  const req = outer?.req;
  const auditUserId = scope.auditUserId === undefined ? scope.userId : scope.auditUserId;
  const ctx: TenantCtx = {
    userId: scope.userId,
    workspaceId: scope.workspaceId,
    actor: 'service',
    ...(auditUserId ? { auditUserId } : {}),
  };
  return storage.run({ kind: 'explicit', ctx, ...(req ? { req } : {}), ...keepCrossWorkspace(outer) }, fn);
}

/**
 * Open a scope for a background actor with no ambient context. Bound to one workspace; the
 * per-table user ACLs are skipped because `userId` is synthetic.
 *
 * Wrap the narrowest span you can — ids taken from a job payload and resolved inside are
 * resolved without the ACL that would have rejected them.
 */
export function runAsServiceActor<T>(userId: string, workspaceId: string, fn: () => T): T {
  const outer = storage.getStore();
  checkJobWorkspace(workspaceId, outer, 'asService');
  return storage.run({ kind: 'explicit', ctx: { userId, workspaceId, actor: 'service' }, ...keepCrossWorkspace(outer) }, fn);
}

/**
 * Cross-workspace scope. Takes no workspace on purpose: one would be ignored by
 * enforcement but still visible to `getContextOrNull()` readers. Inside a job, scopes opened
 * within it may name another workspace than the job's.
 */
export function runAsSystem<T>(fn: () => T): T {
  return storage.run(
    { kind: 'explicit', ctx: { userId: SYSTEM_USER_ID, workspaceId: SYSTEM_WORKSPACE_ID, actor: 'system' }, crossWorkspace: true },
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
  return storage.run({ kind: 'request', req, ...keepCrossWorkspace(storage.getStore()) }, fn);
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
