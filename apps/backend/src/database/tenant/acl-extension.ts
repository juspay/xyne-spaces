/**
 * The tenant filter. This IS the `db` every caller uses (see client.ts).
 *
 * Reads: the table's getWhereClause() is ANDed onto the query.
 * Writes: canCreate() gates inserts, getMutateWhere() gates updates/deletes.
 * Either falling back to plain `{ workspaceId }` when the table has no opinion.
 *
 * Scoping is applied per query, from the tenant context open at call time.
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { AsyncLocalStorage } from 'async_hooks';
import { getContextOrNull, currentWorkspaceId, isRequestContext, type TenantCtx } from './context';
import { currentRawTables, transactionName } from './query-labels';
import { rawSqlHooks } from '@/bypassAcl/rawSqlHooks';
import { ACLFactory } from '@/database/acl';
import { BaseQueryACL, type ACLContext } from '@/database/acl/base-acl';
import { EitherACL } from '@/database/acl/either-acl';
import { onBehalfOfContext } from '@/database/acl/app-principal';
import { UnscopedACL } from '@/database/acl/tables/unscoped-acl';
import { ORG_SCOPED_MODELS, TENANT_KEY_EXCLUDED_MODELS } from './tenant-key-exclusions';
import { recordAclNotAttached, type AclNotAttachedReason } from '@/services/otel/aclMetrics';
import { setQueryCategory, withoutQueryMetrics } from './queryMetrics';
import type { Db } from '@/database/db';
import { logger } from '@/utils/logger';

/** `denied` holds the first refusal raised inside it; the transaction rolls back on it. */
type TransactionFrame = { tx: Prisma.TransactionClient; name: string; open: boolean; denied?: Error };
const txStorage = new AsyncLocalStorage<TransactionFrame>();

/**
 * The client of the interactive transaction the caller is running in, or undefined outside
 * one. Work scheduled inside a transaction keeps its frame, so the frame is closed once the
 * transaction callback settles.
 */
export function currentTransactionClient(): Prisma.TransactionClient | undefined {
  const frame = txStorage.getStore();
  return frame?.open ? frame.tx : undefined;
}

/**
 * Queries inside an interactive transaction are scoped and checked exactly as outside one.
 * A refusal throws and rolls the whole transaction back, even if the caller catches it.
 *
 * Set while the extension runs its own lookups on a transaction client. That client is the
 * extended one, so without this the lookups would re-enter the hook and recurse.
 */
const internalLookup = new AsyncLocalStorage<true>();

/** A refusal raised by this file, as opposed to a database or caller error. */
export class AclDeniedError extends Error {}

/** Model names (lowercased) with a scalar workspaceId column. */
const WORKSPACE_MODELS = new Set(
  Prisma.dmmf.datamodel.models
    .filter((m) => m.fields.some((f) => f.name === 'workspaceId' && f.kind === 'scalar'))
    .map((m) => m.name.toLowerCase()),
);

/**
 * True when a model carries a scalar workspaceId. There is no opt-out list — a table that
 * must not be scoped says so by extending `UnscopedACL`, so policy lives with the table.
 */
export function isWorkspaceScopedModel(name: string): boolean {
  return WORKSPACE_MODELS.has(name.toLowerCase());
}

/** Model names (lowercased) with a scalar orgId and no workspaceId, from the Prisma metadata. */
const ORG_MODELS = new Set(
  Prisma.dmmf.datamodel.models
    .filter((m) => m.fields.some((f) => f.name === 'orgId' && f.kind === 'scalar'))
    .map((m) => m.name.toLowerCase())
    .filter((name) => !WORKSPACE_MODELS.has(name)),
);

const ORG_SCOPED = new Set<string>(ORG_SCOPED_MODELS);
const TENANT_KEY_EXCLUDED = new Set<string>(TENANT_KEY_EXCLUDED_MODELS);

/** Org-scoped when the Prisma metadata says orgId-without-workspaceId AND the model is on ORG_SCOPED_MODELS. */
function isOrgScopedModel(name: string): boolean {
  return ORG_MODELS.has(name.toLowerCase()) && ORG_SCOPED.has(name);
}

/** A table with no workspaceId that runs unfiltered under bypassAcl: no org scope, and listed on TENANT_KEY_EXCLUDED_MODELS. */
function isListedUnscopedModel(name: string): boolean {
  return !isOrgScopedModel(name) && TENANT_KEY_EXCLUDED.has(name);
}

/** Workspace id → its org id. A workspace's org does not change, so entries never go stale. */
const workspaceOrg = new Map<string, string | null>();

/**
 * The org a query is scoped to: the caller's own org when the context carries a memberId (an
 * active member only), else the org of the context's workspace. Null when neither resolves.
 */
async function scopeOrgId(memberId: string | undefined, ws: string, lookup: Db): Promise<string | null> {
  if (memberId) {
    const member = await lookup.orgMember.findUnique({ where: { memberId }, select: { orgId: true, leftAt: true } });
    return member && !member.leftAt ? member.orgId : null;
  }
  if (workspaceOrg.has(ws)) return workspaceOrg.get(ws) ?? null;
  const workspace = await lookup.workspace.findUnique({ where: { id: ws }, select: { orgId: true } });
  const orgId = workspace?.orgId ?? null;
  if (workspaceOrg.size >= 5000) workspaceOrg.clear();
  workspaceOrg.set(ws, orgId);
  return orgId;
}

/** `{ orgId }` for the scope org; an unresolved org matches nothing (`in: []`). */
function orgWhere(orgId: string | null): Record<string, unknown> {
  return orgId ? { orgId } : { orgId: { in: [] } };
}

/** An explicit "no restriction" from a table's ACL (see UnscopedACL). */
function isUnrestricted(where: Record<string, unknown>): boolean {
  return Object.keys(where).length === 0;
}

/**
 * True when the filter is exactly the plain workspace scalar. Drives the transaction-safe
 * findUnique post-filter: a relational filter has to be redirected to findFirst on the base
 * client, so we only do that when we must.
 */
function isWorkspaceOnly(where: Record<string, unknown>, ws: string): boolean {
  const keys = Object.keys(where);
  return keys.length === 1 && keys[0] === 'workspaceId' && where.workspaceId === ws;
}

/** Models whose table ACL is UnscopedACL, by camelCase name; filled on first use. */
const unscopedTables = new Map<string, boolean>();

/** True when the table declared itself unscoped (its ACL extends UnscopedACL): allowed for every caller, not only requests. */
function declaresUnscoped(camel: string, base: Db): boolean {
  let unscoped = unscopedTables.get(camel);
  if (unscoped === undefined) {
    const probe = ACLFactory.getACL(camel as Uncapitalize<Prisma.ModelName>, { userId: '', workspaceId: '' }, base);
    unscoped = probe instanceof UnscopedACL;
    unscopedTables.set(camel, unscoped);
  }
  return unscoped;
}

/** Refuse a query the extension could not scope: logged before throwing, so it shows even where a caller swallows the error. */
function denyUnscoped(model: string | undefined, operation: string, reason: string): never {
  logger.error('[acl] refused a query with no tenant scope', { model, operation, reason, stack: new Error().stack });
  throw new AclDeniedError(`No tenant scope for ${model ?? 'query'}.${operation} (${reason})`);
}

/** Counts query shapes worth reviewing, deduped by tag:model:operation and capped at 500 entries. */
const patternSeen = new Set<string>();

function notePattern(tag: string, model: string | undefined, operation: string, detail: Record<string, unknown> = {}): void {
  const key = `${tag}:${model ?? '?'}:${operation}`;
  if (patternSeen.has(key) || patternSeen.size >= 500) return;
  patternSeen.add(key);
  logger.warn(tag, { model, operation, ...detail });
}

/** Counts a query no filter or check was applied to. */
function countNotAttached(table: string, operation: string, reason: AclNotAttachedReason): void {
  setQueryCategory('none');
  const frame = txStorage.getStore();
  recordAclNotAttached({ table, operation, reason, transaction: frame?.open ? frame.name : 'none' });
}

/** Counts a raw statement. They carry no model, so nothing is ever applied to them. */
function countRaw(): void {
  if (!internalLookup.getStore()) countNotAttached(currentRawTables(), 'raw', 'raw_sql');
}

/** True when the table's ACL has its own canCreate (for an EitherACL: either side has one). */
function checksCreate(acl: BaseQueryACL): boolean {
  if (acl instanceof EitherACL) return !acl.createUnchecked;
  return acl.canCreate !== BaseQueryACL.prototype.canCreate;
}

/** Why an insert is not checked, or null if it is: by the table's canCreate, or its workspace stamp. */
function uncheckedCreate(acl: BaseQueryACL | null, model: string): AclNotAttachedReason | null {
  if (acl && checksCreate(acl)) return null;
  if (acl instanceof UnscopedACL) return 'table_opted_out';
  return isWorkspaceScopedModel(model) ? null : 'no_workspace_column';
}

/**
 * Build the error thrown when a row is out of the caller's scope, logging it first.
 * Every denial in this file goes through here or `denyCreate` so refusals are never silent.
 */
function deny(model: string, operation: string, reason: string): Error {
  logger.warn('[acl] blocked', { model, operation, reason });
  return new AclDeniedError(`No ${model} found for the current workspace`);
}

function denyCreate(model: string, operation: string): Error {
  logger.warn('[acl] blocked create', { model, operation, reason: 'canCreate returned false' });
  return new AclDeniedError(`Not authorized to create ${model}`);
}

/**
 * Report an insert that names a workspace other than the one being enforced.
 *
 * Diagnostic only. Workspace provisioning legitimately writes rows carrying a newly
 * created workspace's id while a different workspace is the enforced one, so this is
 * reported rather than rejected.
 *
 * Not deduped — a repeat is itself the signal.
 */
function reportForeignWorkspace(model: string, operation: string, row: unknown, ws: string): void {
  if (!row || typeof row !== 'object') return;
  const given = (row as { workspaceId?: unknown }).workspaceId;
  // undefined -> stamp fills it. null -> a deliberate row on a nullable column.
  if (typeof given !== 'string' || given === ws) return;
  logger.warn('[acl] create names a different workspace', { model, operation, given, enforced: ws });
}

/**
 * workspaceId is the tenant key: once a row exists it should not move between workspaces.
 *
 * Diagnostic only, matching reportForeignWorkspace above. Which callers write a foreign
 * workspaceId today is not answerable from the code, and the only place that can answer it
 * is an environment carrying real traffic, so this reports rather than refuses. Turn it into
 * a refusal once the log is quiet.
 *
 * Covers every write that carries a data payload, including the update half of upsert,
 * which the generic data path does not see.
 *
 * Not deduped -- a repeat is itself the signal.
 */
function reportWorkspaceReassignment(
  model: string,
  operation: string,
  data: unknown,
  ws: string,
): void {
  const rows: unknown[] = Array.isArray(data) ? data : data != null ? [data] : [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const given = (row as { workspaceId?: unknown }).workspaceId;
    if (given === undefined || given === null) continue;
    const value = typeof given === 'object' && given !== null && 'set' in given
      ? (given as { set?: unknown }).set
      : given;
    if (typeof value !== 'string' || value === ws) continue;
    logger.warn('[acl] update reassigns workspaceId', { model, operation, given: value, enforced: ws });
  }
}

const WHERE_OPS = new Set(['findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);
const UNIQUE_OPS = new Set(['findUnique', 'findUniqueOrThrow']);
const BULK_MUTATE_OPS = new Set(['updateMany', 'updateManyAndReturn', 'deleteMany']);
const UNIQUE_MUTATE_OPS = new Set(['update', 'delete']);

/**
 * Per-model set of compound unique/PK accessor names (e.g. 'channelId_userId'). Their value is
 * an object of scalar fields — valid in a WhereUniqueInput but NOT in the WhereInput that
 * count()/findFirst() accept (they throw "Unknown argument 'channelId_userId'").
 */
const COMPOUND_UNIQUE_ACCESSORS = new Map<string, Set<string>>(
  Prisma.dmmf.datamodel.models.map((m) => {
    const names = new Set<string>();
    for (const u of m.uniqueIndexes ?? []) if (u.fields.length > 1) names.add(u.name ?? u.fields.join('_'));
    if (m.primaryKey && m.primaryKey.fields.length > 1) names.add(m.primaryKey.name ?? m.primaryKey.fields.join('_'));
    return [m.name.toLowerCase(), names] as const;
  }),
);

/** Rewrite a WhereUniqueInput into a count()/findFirst()-safe WhereInput by expanding any
 *  compound-unique accessor ({ channelId_userId: {...} }) into its scalar fields. */
function toWhereInput(model: string, where: unknown): Record<string, unknown> {
  const w = (where ?? {}) as Record<string, unknown>;
  const accessors = COMPOUND_UNIQUE_ACCESSORS.get(model.toLowerCase());
  if (!accessors || accessors.size === 0) return w;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(w)) {
    if (accessors.has(k) && v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function toCamel(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

/** Minimal shape of a Prisma model delegate on the base client, for the write pre-checks. */
type ModelDelegate = {
  count: (args: { where?: unknown }) => Promise<number>;
  findFirst: (args: unknown) => Promise<unknown>;
};

/**
 * The table's ACL for a request context. A system app run that acts within someone else's reach
 * (an automation step, within its author's) gets either rule: the app's own or that person's.
 */
function tableAcl(camel: string, ctx: TenantCtx, ws: string, lookup: Db): BaseQueryACL {
  const model = camel as Uncapitalize<Prisma.ModelName>;
  const aclCtx: ACLContext = {
    userId: ctx.userId,
    workspaceId: ws,
    role: ctx.role,
    orgRole: ctx.orgRole,
    memberId: ctx.memberId,
    ...(ctx.app ? { app: ctx.app } : {}),
  };
  const own = ACLFactory.getACL(model, aclCtx, lookup);
  const onBehalfOf = onBehalfOfContext(aclCtx);
  if (!onBehalfOf) return own;
  return new EitherACL(aclCtx, lookup, own, ACLFactory.getACL(model, onBehalfOf, lookup));
}

export function withAclExtension<T extends PrismaClient>(prisma: T): T {
  // `base` = the un-filtered client, reused for ACL construction and the pre-check/redirect
  // reads so neither recurses back through this extension. client.ts applies the unreadable
  // reads before this layer, so its rows carry sealed columns as UnreadableString: typed as `Db`.
  const base = prisma as unknown as Db;
  const queryExtended = prisma.$extends({
    query: {
      ...rawSqlHooks(countRaw),
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          // One of our own lookups, already inside a transaction: let it through untouched.
          if (internalLookup.getStore()) return query(args);

          const frame = txStorage.getStore();
          const inTx = !!frame?.open;
          // Inside a transaction every lookup has to run on the transaction's own connection:
          // another connection cannot see its uncommitted rows.
          const lookup = inTx ? (frame!.tx as unknown as Db) : base;
          // Async on purpose: a Prisma promise only fires when awaited, and that has to happen
          // inside the guarded scope.
          // Not counted in db_query_total: these are the ACL's own checks, not app queries.
          const internal = <R>(fn: () => PromiseLike<R>): Promise<R> =>
            withoutQueryMetrics(() => (inTx ? internalLookup.run(true, async () => await fn()) : Promise.resolve(fn())));

          const scoped = async () => {
          const ctx = getContextOrNull();
          const ws = currentWorkspaceId();
          // A global table (no workspaceId and no orgId) has nothing to scope by, so it needs no
          // context: listed in TENANT_KEY_EXCLUDED_MODELS or declaring UnscopedACL.
          if (
            !ctx &&
            model &&
            !isWorkspaceScopedModel(model) &&
            !ORG_MODELS.has(model.toLowerCase()) &&
            (isListedUnscopedModel(model) || declaresUnscoped(toCamel(model), base))
          ) {
            countNotAttached(model, operation, 'no_context');
            return query(args);
          }
          // Raw queries carry no model and are handled by their call sites.
          if (!ws || !model) {
            // `system` is intentional; anything else reaching here has no scope to apply. No context
            // at all is refused too: every caller must open one (request, inWorkspace, asService,
            // asSystem).
            if (!ctx || ctx.actor !== 'system')
              denyUnscoped(model, operation, ctx ? 'no-workspace' : 'no-context');
            countNotAttached(
              model ?? 'unknown',
              operation,
              !ctx ? 'no_context' : ctx.actor === 'system' ? 'system' : 'no_workspace',
            );
            return query(args);
          }

          // Prisma types `operation` as a partial union (omits create/upsert literals), so
          // compare against a plain string to classify every op the hook actually receives.
          const op: string = operation;
          const isRead = WHERE_OPS.has(op) || UNIQUE_OPS.has(op);
          const isCreate = op.startsWith('create');
          const isBulkMutate = BULK_MUTATE_OPS.has(op);
          const isUniqueMutate = UNIQUE_MUTATE_OPS.has(op);
          const isUpsert = op === 'upsert';
          if (!isRead && !isCreate && !isBulkMutate && !isUniqueMutate && !isUpsert) {
            countNotAttached(model, operation, 'unchecked_operation');
            return query(args);
          }

          const camel = toCamel(model);
          // The table's per-user ACL applies only to a principal asking on their own behalf.
          // Every other caller acts for the workspace and gets workspace scope alone.
          const acl = !isRequestContext() ? null : tableAcl(camel, ctx!, ws, lookup);

          if (isRead) {
            // Hand the caller's own `where` to the ACL so a single-entity read can scope by the
            // query's connectId/canvasId (Slack Connect canvas-child gate); most ACLs ignore it.
            const queryWhere = (args as { where?: Record<string, unknown> } | undefined)?.where;
            let aclWhere = acl ? ((await internal(() => acl.getWhereClause(queryWhere))) as Record<string, unknown> | null) : null;
            // A table ACL that returns only the workspace scalar scopes by workspace alone.
            if (aclWhere) setQueryCategory(isWorkspaceOnly(aclWhere, ws) ? 'workspace_only' : 'per_table_acl');
            if (!aclWhere) {
              // Reached when the table's ACL expressed no opinion, or the caller is a
              // service actor: fall back to plain workspace scope.
              if (isWorkspaceScopedModel(model)) {
                aclWhere = { workspaceId: ws };
                setQueryCategory('workspace_only');
              } else if (isOrgScopedModel(model)) {
                // No workspaceId column but an orgId one: scope to the org instead.
                const orgId = await internal(() => scopeOrgId(ctx?.memberId, ws, lookup));
                aclWhere = orgWhere(orgId);
                setQueryCategory('org_only');
              } else {
                // Not org-scoped. bypassAcl (asService / inWorkspace) runs a listed table as-is; a request context is refused here.
                if (!isRequestContext()) {
                  // Only a table listed on TENANT_KEY_EXCLUDED_MODELS; an unlisted one has to be added on purpose.
                  if (!isListedUnscopedModel(model)) denyUnscoped(model, operation, 'unlisted-no-workspace-table');
                  countNotAttached(model, operation, 'no_workspace_column');
                  return query(args);
                }
                if (declaresUnscoped(camel, base)) { countNotAttached(model, operation, 'table_opted_out'); return query(args); }
                denyUnscoped(model, operation, 'no-workspace-column');
                countNotAttached(model, operation, 'no_workspace_column');
                return query(args);
              }
            }
            // A table that declared itself unscoped (UnscopedACL) — pass straight through so
            // findUnique keeps its native, transaction-safe behaviour.
            if (isUnrestricted(aclWhere)) {
              // Only worth noting when the model has the column; global tables are expected.
              if (isWorkspaceScopedModel(String(model))) {
                notePattern('[acl] table opted out of scoping', model, operation, { side: 'read' });
              }
              countNotAttached(model, operation, 'table_opted_out');
              return query(args);
            } else if (isWorkspaceScopedModel(String(model)) && !isWorkspaceOnly(aclWhere, ws)) {
              // A model carrying workspaceId should resolve within the caller's workspace whatever
              // its own clause returned. Reported here rather than applied: a table that
              // legitimately spans workspaces would return nothing instead of erroring, and the
              // only environment that can say which tables those are is one carrying real traffic.
              notePattern('[acl] clause wider than the workspace', model, operation, { side: 'read' });
            }
            const scalarDefault = isWorkspaceOnly(aclWhere, ws);

            if (WHERE_OPS.has(operation)) {
              const a = (args ?? {}) as Record<string, unknown> & { where?: object };
              const where = a.where ? { AND: [a.where, aclWhere] } : aclWhere;
              return query({ ...a, where } as typeof args);
            }

            // findUnique cannot take our filter, so fetch the row and check it here instead.
            // Safe inside a transaction. workspaceId is forced into the projection (on a copy)
            // so a narrow `select` cannot hide the column we need, then removed if unasked for.
            if (scalarDefault) {
              const a = (args ?? {}) as Record<string, unknown> & {
                select?: Record<string, unknown>;
                omit?: Record<string, unknown>;
              };
              const wanted = a.select
                ? a.select.workspaceId === true
                : a.omit
                  ? a.omit.workspaceId !== true
                  : true;
              let patched: Record<string, unknown> = a;
              if (a.select) {
                patched = { ...a, select: { ...a.select, workspaceId: true } };
              } else if (a.omit) {
                const omit = { ...a.omit };
                delete omit.workspaceId;
                patched = { ...a, omit };
              }
              const row = (await query(patched as typeof args)) as { workspaceId?: string } | null;
              if (row && row.workspaceId !== ws) {
                if (operation === 'findUniqueOrThrow') throw deny(model, operation, 'row in another workspace');
                logger.warn('[acl] blocked', { model, operation, reason: 'row in another workspace' });
                return null;
              }
              if (row && !wanted) delete (row as { workspaceId?: string }).workspaceId;
              return row;
            }

            // A relational filter cannot go in a findUnique where at all, so re-run it as
            // findFirst on the base client.
            const a = (args ?? {}) as Record<string, unknown> & { where?: object };
            const where = a.where ? { AND: [toWhereInput(model, a.where), aclWhere] } : aclWhere;
            const delegate = (lookup as unknown as Record<
              string,
              { findFirst: (x: unknown) => Promise<unknown> }
            >)[camel];
            const row = await internal(() => delegate.findFirst({ ...a, where }));
            if (!row && operation === 'findUniqueOrThrow') {
              throw deny(model, operation, 'no row matched the relational ACL');
            }
            return row;
          }

          // Authorize every new row via the table's canCreate.
          if (isCreate) {
            const data = (args as { data?: unknown }).data;
            const rows: unknown[] = Array.isArray(data) ? data : data != null ? [data] : [];
            for (const row of rows) {
              reportForeignWorkspace(model, operation, row, ws);
              if (acl) {
                const ok = await internal(() => acl.canCreate(row as Record<string, unknown>));
                if (!ok) throw denyCreate(model, operation);
              }
            }
            const unchecked = uncheckedCreate(acl, model);
            if (unchecked) countNotAttached(model, operation, unchecked);
            // Checked by the table's own canCreate, or else by the workspace stamp (uncheckedCreate).
            else setQueryCategory(acl && checksCreate(acl) ? 'per_table_acl' : 'workspace_only');
            return query(args);
          }

          // workspaceId is immutable. Checked before the mutate filter so it holds even on
          // tables whose ACL opts out of scoping.
          if (ctx?.actor !== 'system' && isWorkspaceScopedModel(model)) {
            reportWorkspaceReassignment(model, operation, (args as { data?: unknown }).data, ws);
          }

          // Hand the caller's own `where` to the ACL so a single-entity write can scope by the
          // query's connectId/canvasId (Slack Connect canvas-child gate); most ACLs ignore it.
          const mutateQueryWhere = (args as { where?: Record<string, unknown> } | undefined)?.where;
          let mutateWhere = acl ? ((await internal(() => acl.getMutateWhere(mutateQueryWhere))) as Record<string, unknown> | null) : null;
          if (mutateWhere) setQueryCategory(isWorkspaceOnly(mutateWhere, ws) ? 'workspace_only' : 'per_table_acl');
          if (!mutateWhere) {
            // Service actors only — see the read branch.
            if (isWorkspaceScopedModel(model)) {
              mutateWhere = { workspaceId: ws };
              setQueryCategory('workspace_only');
            } else if (isOrgScopedModel(model)) {
              // Same org fallback as reads.
              const orgId = await internal(() => scopeOrgId(ctx?.memberId, ws, lookup));
              mutateWhere = orgWhere(orgId);
              setQueryCategory('org_only');
            } else {
              // Not org-scoped. bypassAcl (asService / inWorkspace) runs a listed table as-is; a request context is refused here.
              if (!isRequestContext()) {
                // Only a table listed on TENANT_KEY_EXCLUDED_MODELS; an unlisted one has to be added on purpose.
                if (!isListedUnscopedModel(model)) denyUnscoped(model, operation, 'unlisted-no-workspace-table');
                countNotAttached(model, operation, 'no_workspace_column');
                return query(args);
              }
              if (declaresUnscoped(camel, base)) { countNotAttached(model, operation, 'table_opted_out'); return query(args); }
              denyUnscoped(model, operation, 'no-workspace-column');
              countNotAttached(model, operation, 'no_workspace_column');
              return query(args);
            }
          }
          if (isUnrestricted(mutateWhere)) {
            if (isWorkspaceScopedModel(String(model))) {
              notePattern('[acl] table opted out of scoping', model, operation, { side: 'write' });
            }
            countNotAttached(model, operation, 'table_opted_out');
            return query(args);
          } else if (isWorkspaceScopedModel(String(model)) && !isWorkspaceOnly(mutateWhere, ws)) {
            // Same reporting rule as reads.
            notePattern('[acl] clause wider than the workspace', model, operation, { side: 'write' });
          }

          // Bulk ops accept a non-unique/relational where — AND the mutate filter directly.
          if (isBulkMutate) {
            const a = (args ?? {}) as Record<string, unknown> & { where?: object };
            const where = a.where ? { AND: [a.where, mutateWhere] } : mutateWhere;
            return query({ ...a, where } as typeof args);
          }

          const delegate = (lookup as unknown as Record<string, ModelDelegate>)[camel];

          // Upsert: create-or-update — authorize whichever branch will actually run.
          if (isUpsert) {
            const a = (args ?? {}) as { where?: object; create?: unknown; update?: unknown };
            // upsert carries its payload as create/update rather than data, so the generic
            // immutability check above does not see it.
            if (ctx?.actor !== 'system' && isWorkspaceScopedModel(model)) {
              reportWorkspaceReassignment(model, operation, a.update, ws);
            }
            const target = toWhereInput(model, a.where);
            const inScope = await internal(() => delegate.count({ where: { AND: [target, mutateWhere] } }));
            if (inScope === 0) {
              const exists = await internal(() => delegate.count({ where: target }));
              if (exists > 0) {
                // The row exists, but not in the caller's scope — an upsert would update it.
                throw deny(model, operation, 'upsert target in another workspace');
              }
              // Row doesn't exist → this upsert will insert; gate it like a create.
              reportForeignWorkspace(model, operation, a.create, ws);
              if (acl) {
                const ok = await internal(() => acl.canCreate((a.create ?? {}) as Record<string, unknown>));
                if (!ok) throw denyCreate(model, operation);
              }
            }
            return query(args);
          }

          // Single update/delete by unique key: Prisma forbids a non-unique/relational where
          // here, so pre-authorize the target row with a scoped count on the base client.
          const a = (args ?? {}) as { where?: object };
          const n = await internal(() => delegate.count({ where: { AND: [toWhereInput(model, a.where), mutateWhere] } }));
          if (n === 0) {
            throw deny(model, operation, 'target row not in the caller\'s scope');
          }
          return query(args);
          };

          if (!inTx) return scoped();
          try {
            return await scoped();
          } catch (err) {
            // Remember the refusal on the transaction so it rolls back even if the caller
            // swallows this error.
            if (err instanceof AclDeniedError) frame!.denied ??= err;
            throw err;
          }
        },
      },
    },
  });

  const runTransaction = queryExtended.$transaction.bind(queryExtended) as (...a: unknown[]) => unknown;
  return queryExtended.$extends({
    client: {
      $transaction(...args: unknown[]) {
        if (typeof args[0] === 'function') {
          const fn = args[0] as (tx: Prisma.TransactionClient) => unknown;
          return runTransaction(async (tx: Prisma.TransactionClient) => {
            const frame: TransactionFrame = { tx, name: transactionName(fn), open: true };
            try {
              const result = await txStorage.run(frame, () => fn(tx));
              // A refusal the callback caught must not commit: throwing here rolls back.
              if (frame.denied) throw frame.denied;
              return result;
            } finally {
              frame.open = false;
            }
          }, ...args.slice(1));
        }
        return runTransaction(...args);
      },
    },
  }) as unknown as T;
}
