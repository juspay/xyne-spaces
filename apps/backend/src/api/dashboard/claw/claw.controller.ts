import { api, DashboardToolCallSchema, type DashboardToolCall, type UnreadableString } from '@xyne/shared';
import type { z } from 'zod';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { ContractError, controller } from '@/framework/api';
import {
  createDashboardComponent,
  deleteDashboardComponent,
  setDashboardMeta,
  updateDashboardComponent,
} from '@/services/dynamicDashboard/componentWrites';
import {
  renderRelationshipLine,
  renderTableIndexLine,
  renderTableLine,
  sanitizeDescriptionForPrompt,
} from '@/services/dynamicDashboard/promptRender';
import { executeQueryPlan } from '@/services/dynamicDashboard/queryEngine';
import { tableKey } from '@/services/dynamicDashboard/tableKeys';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import { unwrapForWrite } from '@/zero/unreadableTransaction';

// ─── Dashboard-ai Claw tools (/dashboard/claw/...) ──────────────────────────────
// Each MCP tool on the xyne-dashboard server calls one of these routes; the answer's `text` is
// what the model reads; a refusal is `{ error }`, whose message the model reads. Read tools answer
// schema exploration; emit tools validate AND persist the change server-side (the browser
// never applies tool calls, it refetches the dashboard).

const LIST_SCHEMA_PAGE_SIZE = 100;
const MAX_EXPLORATION_ROWS = 50;

type ClawContext = { userId: string; workspaceId: string };
type EmitTool = Exclude<DashboardToolCall['tool'], 'suggest_components'>;

/** A refusal of the dashboard tools: `{ error }`, whose message the model reads. */
export function dashboardClawRefusal(status: number, message: string): ContractError {
  return new ContractError(status, { error: message });
}

/** The first three issues, as the model reads them. */
export function formatIssues(issues: readonly z.core.$ZodIssue[]): string {
  return issues
    .map((i) => `${i.path.join('.')}: ${i.message}`)
    .slice(0, 3)
    .join('; ');
}

/** The answer to a body that breaks the contract. */
const invalidRequest = (issues: z.core.$ZodIssue[]) => dashboardClawRefusal(400, `Invalid request: ${formatIssues(issues)}`);

export function clawContext(user: AuthenticatedUser | undefined): ClawContext {
  if (!user?.id || !user.workspaceId) throw dashboardClawRefusal(401, 'Authentication required.');
  return { userId: user.id, workspaceId: user.workspaceId };
}

/**
 * Data sources are looked up by the id the model supplies: always pin them to the caller's
 * workspace before reading schema or values.
 */
export async function requireDataSource(ctx: ClawContext, dataSourceId: string): Promise<void> {
  const ds = await repositories.dataSources.findById(dataSourceId);
  if (!ds || ds.workspaceId !== ctx.workspaceId) throw dashboardClawRefusal(404, 'Data source not found.');
}

/** POST /dashboard/claw/list-schema */
export const listSchema = controller(api.dashboard.claw.listSchema, { invalidRequest }, async ({ body, user }) => {
  const ctx = clawContext(user);
  const { dataSourceId, offset = 0 } = body;
  await requireDataSource(ctx, dataSourceId);

  const all = await db.dataSourceTable.findMany({
    where: { dataSourceId },
    select: {
      schemaName: true,
      tableName: true,
      rowCountEstimate: true,
      _count: { select: { columns: true } },
    },
    orderBy: [{ schemaName: 'asc' }, { tableName: 'asc' }],
  });
  if (all.length === 0) {
    return { text: 'No introspected tables — ingestion may not have completed yet.' };
  }
  const page = all.slice(offset, offset + LIST_SCHEMA_PAGE_SIZE);
  const lines = page.map((t) =>
    renderTableIndexLine({
      schemaName: t.schemaName,
      tableName: t.tableName,
      rowCountEstimate: t.rowCountEstimate,
      columnCount: t._count.columns,
    }),
  );
  const more =
    offset + page.length < all.length
      ? `\n\n(${all.length - offset - page.length} more — call list_schema with offset=${offset + page.length}.)`
      : '';
  return {
    text: `${all.length} tables total, showing ${offset + 1}–${offset + page.length}:\n${lines.join('\n')}${more}`,
  };
});

/** POST /dashboard/claw/get-table-schema */
export const getTableSchema = controller(api.dashboard.claw.getTableSchema, { invalidRequest }, async ({ body, user }) => {
  const ctx = clawContext(user);
  const { dataSourceId, tables: requested } = body;
  await requireDataSource(ctx, dataSourceId);

  // Resolve names against a light listing first; only the matched tables
  // get their (heavy, summary-carrying) columns fetched.
  const names = await db.dataSourceTable.findMany({
    where: { dataSourceId },
    select: { id: true, schemaName: true, tableName: true },
    orderBy: [{ schemaName: 'asc' }, { tableName: 'asc' }],
  });
  type TableName = (typeof names)[number];
  const byKey = new Map<string, TableName>(
    names.map((t) => [tableKey(t.schemaName, t.tableName).toLowerCase(), t]),
  );
  const byBare = new Map<string, TableName[]>();
  for (const t of names) {
    const k = t.tableName.toLowerCase();
    const list = byBare.get(k);
    if (list) list.push(t);
    else byBare.set(k, [t]);
  }

  const out: string[] = [];
  const resolvedIds: string[] = [];
  for (const name of requested) {
    const norm = name.trim().toLowerCase();
    const exact = byKey.get(norm);
    const bare = byBare.get(norm) ?? [];
    const match = exact ?? (bare.length === 1 ? bare[0] : undefined);
    if (match) {
      if (!resolvedIds.includes(match.id)) resolvedIds.push(match.id);
    } else if (bare.length > 1) {
      out.push(
        `"${name}" is ambiguous — specify one of: ${bare.map((t) => tableKey(t.schemaName, t.tableName)).join(', ')}`,
      );
    } else {
      out.push(`"${name}" not found — use list_schema to locate it.`);
    }
  }

  const fetched =
    resolvedIds.length > 0
      ? await db.dataSourceTable.findMany({
          where: { id: { in: resolvedIds } },
          include: { columns: true },
        })
      : [];
  // Preserve the request order (findMany with `in` does not).
  const byId = new Map(fetched.map((t) => [t.id, t]));
  const resolved = resolvedIds
    .map((id) => byId.get(id))
    .filter((t): t is NonNullable<typeof t> => t !== undefined);

  for (const t of resolved) {
    out.push(
      renderTableLine({
        schemaName: t.schemaName,
        tableName: t.tableName,
        rowCountEstimate: t.rowCountEstimate,
        description: t.description,
        columns: t.columns,
      }),
    );
    const described = t.columns.filter((c) => c.description);
    if (described.length > 0) {
      out.push(
        described
          .map((c) => `    ${c.columnName}: ${sanitizeDescriptionForPrompt(c.description ?? '', 200)}`)
          .join('\n'),
      );
    }
  }

  if (resolved.length > 0) {
    const touching = await db.dataSourceRelationship.findMany({
      where: {
        dataSourceId,
        OR: [
          { fromColumn: { tableId: { in: resolvedIds } } },
          { toColumn: { tableId: { in: resolvedIds } } },
        ],
      },
      include: {
        fromColumn: { include: { table: true } },
        toColumn: { include: { table: true } },
      },
    });
    if (touching.length > 0) {
      out.push('\nRelationships:\n' + touching.map(renderRelationshipLine).join('\n'));
    }
  }
  return { text: out.join('\n') };
});

/**
 * POST /dashboard/claw/run-query: an exploration query, capped at MAX_EXPLORATION_ROWS rows. A
 * query that fails is answered in `text` (the model reads it and retries), not refused.
 */
export const dashboardRunQuery = controller(api.dashboard.claw.runQuery, { invalidRequest }, async ({ body, user }) => {
  const ctx = clawContext(user);
  const { dataSourceId, queryPlan } = body;
  // QueryExecutor.execute repeats this check; pinning here returns a 404 rather than a
  // 200 carrying an error string.
  await requireDataSource(ctx, dataSourceId);

  const plan = { ...queryPlan, dataSourceId, take: MAX_EXPLORATION_ROWS };
  try {
    const result = await executeQueryPlan(plan, {
      workspaceId: ctx.workspaceId,
      bypassCache: true,
    });
    if (result.rowCount === 0) {
      return { text: 'Query returned 0 rows.' };
    }
    return {
      text: `Returned ${result.rowCount} row(s) (capped at ${MAX_EXPLORATION_ROWS}):\n${JSON.stringify(result.rows, null, 2)}`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown query error';
    return {
      text: `Error executing query: ${message}. Re-check table/column names against get_table_schema and try again.`,
    };
  }
});

/**
 * An emit tool: validates the tool call (and any query plan against the live source), then
 * applies it.
 */
export async function runEmitTool(
  tool: EmitTool,
  ctx: ClawContext,
  input: { dataSourceId: string; draftId: string; args: Record<string, unknown> },
): Promise<{ text: string; id?: string }> {
  const { dataSourceId, draftId, args } = input;
  await requireDataSource(ctx, dataSourceId);

  // Pin any query plan to the request's data source BEFORE validation:
  // QueryPlanSchema requires dataSourceId, and the stamp stops the model
  // from targeting a different source than the run's.
  const rawArgs = args as { queryPlan?: unknown };
  if (rawArgs.queryPlan && typeof rawArgs.queryPlan === 'object') {
    (rawArgs.queryPlan as Record<string, unknown>)['dataSourceId'] = dataSourceId;
  }

  const parsed = DashboardToolCallSchema.safeParse({ tool, args });
  if (!parsed.success) {
    return {
      text: `Invalid arguments for ${tool}: ${formatIssues(parsed.error.issues)}. Fix the arguments and call the tool again.`,
    };
  }

  // Server-validate any query plan against the live source before the
  // change is applied — a broken plan must never land on the dashboard.
  const callArgs = parsed.data.args as {
    queryPlan?: Record<string, unknown>;
    visualType?: unknown;
  };
  if (callArgs.queryPlan && typeof callArgs.queryPlan === 'object') {
    try {
      await executeQueryPlan(
        { ...callArgs.queryPlan, take: 1 },
        {
          workspaceId: ctx.workspaceId,
          bypassCache: true,
          ...(callArgs.visualType ? { componentType: callArgs.visualType as never } : {}),
        },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown query error';
      return {
        text: `Query validation failed for ${tool}: ${message}. The component was NOT created. Re-check table/column names against list_schema, test the fix with run_query, then call ${tool} again with a corrected queryPlan.`,
      };
    }
  }

  try {
    // safeParse returns the full union; `tool` is statically excluded from
    // suggest_components, so the narrowing cast is safe.
    const call = parsed.data as Exclude<DashboardToolCall, { tool: 'suggest_components' }>;
    return await applyToolCall(call, { ...ctx, draftId });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    logger.warn(`[DashboardClaw] ${tool} failed: ${message}`);
    throw dashboardClawRefusal(400, `${tool} failed: ${message}. The change was NOT applied.`);
  }
}

async function applyToolCall(
  call: Exclude<DashboardToolCall, { tool: 'suggest_components' }>,
  ctx: ClawContext & { draftId: string },
): Promise<{ text: string; id?: string }> {
  switch (call.tool) {
    case 'set_dashboard_meta': {
      const { title, description } = call.args;
      if (title === undefined && description === undefined) {
        return { text: 'No changes to apply — pass a title and/or description.' };
      }
      await setDashboardMeta(
        ctx.draftId,
        {
          ...(title !== undefined ? { name: title } : {}),
          ...(description !== undefined ? { description } : {}),
        },
        ctx,
      );
      return { text: 'Applied set_dashboard_meta.' };
    }
    case 'add_component': {
      // Position omitted when the model didn't set one — createDashboard-
      // Component auto-places it inside the write transaction (race-safe).
      const { query } = await createDashboardComponent(
        ctx.draftId,
        {
          visualType: call.args.visualType,
          title: call.args.title,
          queryJson: call.args.queryPlan,
          ...(call.args.position ? { position: JSON.stringify(call.args.position) } : {}),
          ...(call.args.componentConfig ? { config: JSON.stringify(call.args.componentConfig) } : {}),
        },
        ctx,
      );
      return {
        id: query.id,
        text: `Applied add_component — created component ${query.id} ("${call.args.title}").`,
      };
    }
    case 'update_component': {
      const componentId = call.args.componentId;
      await updateDashboardComponent(
        componentId,
        {
          ...(call.args.visualType !== undefined ? { visualType: call.args.visualType } : {}),
          ...(call.args.title !== undefined ? { title: call.args.title } : {}),
          ...(call.args.queryPlan !== undefined ? { queryJson: call.args.queryPlan } : {}),
          ...(call.args.position !== undefined ? { position: JSON.stringify(call.args.position) } : {}),
          ...(call.args.componentConfig !== undefined ? { config: JSON.stringify(call.args.componentConfig) } : {}),
        },
        ctx,
      );
      return { text: `Applied update_component to ${componentId}.` };
    }
    case 'remove_component': {
      await deleteDashboardComponent(call.args.componentId, ctx);
      return { text: `Applied remove_component — deleted ${call.args.componentId}.` };
    }
    case 'drill_result': {
      // Not persisted: the client renders the drill bubble from the tool
      // invocation's args. The plan was already validated above.
      return { text: `Drill result "${call.args.title}" validated and shown to the user.` };
    }
  }
}

/** POST /dashboard/claw/add-component */
export const addComponent = controller(api.dashboard.claw.addComponent, { invalidRequest }, async ({ body, user }) =>
  runEmitTool('add_component', clawContext(user), body),
);

/** POST /dashboard/claw/update-component */
export const updateComponent = controller(api.dashboard.claw.updateComponent, { invalidRequest }, async ({ body, user }) =>
  runEmitTool('update_component', clawContext(user), body),
);

/** POST /dashboard/claw/remove-component */
export const removeComponent = controller(api.dashboard.claw.removeComponent, { invalidRequest }, async ({ body, user }) =>
  runEmitTool('remove_component', clawContext(user), body),
);

/** POST /dashboard/claw/drill-result: validated only, not saved (the client renders it from the args). */
export const dashboardDrillResult = controller(api.dashboard.claw.drillResult, { invalidRequest }, async ({ body, user }) =>
  runEmitTool('drill_result', clawContext(user), body),
);

/**
 * The description as it is stored, opened at the write boundary (unwrapForWrite,
 * dashboards.description): workspace-DEK ciphertext when claw's call came through the transit
 * proxy, else plaintext.
 */
function storedDescription(description: UnreadableString): string {
  return (unwrapForWrite('dashboards', { description }) as { description: string }).description;
}

/**
 * POST /dashboard/claw/set-meta: the title in `args`, the description top level and encrypted.
 * A description in `args` is refused, so it never arrives in plaintext past the transit proxy.
 */
export const setMeta = controller(
  api.dashboard.claw.setMeta,
  {
    invalidRequest,
    // The description is stored under the caller's workspace DEK.
    encryption: { resolveWorkspaceId: async (req) => req.user!.workspaceId },
  },
  async ({ body, user }) => {
    const ctx = clawContext(user);
    if ('description' in body.args) {
      throw dashboardClawRefusal(400, 'Invalid request: args.description: send description at the top level, not in args');
    }
    const description = body.description === undefined ? undefined : storedDescription(body.description);
    return runEmitTool('set_dashboard_meta', ctx, {
      dataSourceId: body.dataSourceId,
      draftId: body.draftId,
      args: { ...body.args, ...(description !== undefined ? { description } : {}) },
    });
  },
);
