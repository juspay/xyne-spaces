import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// `/query` (dashboardQueryRouter), moved out of dashboards/: its contracts and its own copies of the schemas.

// Dynamic dashboards (dashboard login): data sources and query execution (/dashboard), and the
// dashboards themselves with their participants and tiles (/dashboards). The AI chat
// (POST /dashboard/ai/create) streams and stays untyped.

/**
 * A preview: the query plan (any JSON; the query engine checks it, with its own 400) and how to
 * show it. The controller checks `visualType` against the visualization types itself (its 400).
 */
const previewBody = z.object({
  plan: z.unknown().optional(),
  visualType: z.string().optional(),
  bypassCache: z.boolean().optional(),
});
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

/** `/dashboard/query`. */
export const dashboardQuery = route('/query', {
  preview: { method: 'POST', path: '/preview', body: previewBody, response: z.object({
      visualType: z.string().optional(),
      data: z.unknown(),
      rows: z.array(z.record(z.string(), z.unknown())),
      rowCount: z.number(),
      /** The SQL the plan compiled to (the editor shows it). */
      debug: z.object({ sql: z.string(), params: z.array(z.unknown()).readonly() }),
      executedAt: z.string(),
    }) },
  componentData: { method: 'GET', path: '/component/:id', params: z.object({ id: z.string().min(1) }), query: z.object({ bypassCache: z.string().optional() }), response: z.object({
      componentId: z.string(),
      visualType: z.string().nullable(),
      data: z.unknown(),
      rows: z.array(z.record(z.string(), z.unknown())),
      rowCount: z.number(),
      executedAt: z.string(),
    }) },
});
