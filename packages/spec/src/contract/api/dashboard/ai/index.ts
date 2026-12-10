import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// `/ai` (dashboardAiRouter), moved out of dashboards/: its contracts and its own copies of the schemas.

// Dynamic dashboards (dashboard login): data sources and query execution (/dashboard), and the
// dashboards themselves with their participants and tiles (/dashboards). The bodies are checked by
// the controller with its own schemas (its 400 is `ValidationError` with the field errors), so they
// are declared loosely here. The AI chat (POST /dashboard/ai/create) streams its answer (Server-Sent
// Events: the dashboard-ai Claw agent's run, `ping` keep-alives, then `end`).

const body = z.record(z.string(), z.unknown());
const dateish = z.union([z.date(), z.string()]);

// Dashboard rows send epoch-ms timestamps.
const dashboardRow = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  description: z.string().optional(),
  createdBy: z.string(),
  visibility: z.string(),
  config: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
const participantRow = z.object({ id: z.string(), dashboardId: z.string(), userId: z.string(), role: z.string(), joinedAt: z.number(), updatedAt: z.number() });
/** A tile's query. */
const tileQuery = z.object({
  id: z.string(),
  title: z.string().optional(),
  queryType: z.string(),
  queryJson: z.unknown(),
  visualType: z.string().optional(),
  position: z.string(),
  config: z.string(),
  createdBy: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
/** Where a tile's query sits on a dashboard. */
const tileMapping = z.object({ id: z.string(), dashboardId: z.string(), queryId: z.string(), sequence: z.number(), createdAt: z.number(), updatedAt: z.number() });
const dataSourceRow = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  sourceType: z.string(),
  healthStatus: z.string(),
  ingestionStatus: z.string(),
  createdBy: z.string(),
  createdAt: dateish,
  updatedAt: dateish,
});

/** Where a tile sits on the dashboard grid (12 columns). */
const tilePosition = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });

/**
 * The dashboard as the editor holds it, sent with each turn so the AI sees its own work. The
 * handler checks it further with the shared DashboardPlanSchema (the visual types, the query plan).
 */
const currentPlan = z.object({
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  components: z.array(
    z.object({
      /** The persisted tile's id. */
      id: z.string().min(1),
      visualType: z.string(),
      title: z.string(),
      /** The tile's query plan (shared QueryPlanSchema, checked by the handler). */
      queryPlan: z.record(z.string(), z.unknown()),
      position: tilePosition,
      componentConfig: z
        .object({
          timeColumn: z.string().min(1).optional(),
          unit: z.string().min(1).max(12).optional(),
          unitPosition: z.enum(['prefix', 'suffix']).optional(),
        })
        .optional(),
    }),
  ),
});

/** `/dashboard/ai`: the dashboard's AI chat. */
export const dashboardAi = route('/ai', {
  /**
   * One chat turn on dashboard `dashboardId` (required; its 400 otherwise), grounded on data
   * source `dataSourceId`. Answers Server-Sent Events. A body that breaks the contract is a 400
   * `{ error: 'BadRequest', message }` (the issues, `path: message; ...`).
   */
  create: {
    method: 'POST',
    path: '/create',
    body: z.object({
      prompt: z.string().min(1),
      dataSourceId: z.string().min(1),
      currentPlan: currentPlan.optional(),
      /** Continues this session; else the dashboard's own thread. */
      sessionId: z.string().min(1).optional(),
      /** The last failed execution's error, for the AI to correct its plan. */
      lastError: z.string().max(1000).optional(),
      dashboardId: z.string().min(1).optional(),
      /** The tile the editor has focused: the AI scopes its edits to it. */
      focusedComponentId: z.string().min(1).optional(),
      /** Starts a fresh thread instead of continuing the dashboard's. */
      newThread: z.boolean().optional(),
    }),
    response: z.never(),
    stream: true,
  },
  cancel: { method: 'POST', path: '/cancel/:runId', params: z.object({ runId: z.string().min(1) }), response: z.object({ success: z.boolean(), runId: z.string(), status: z.string() }) },
});
