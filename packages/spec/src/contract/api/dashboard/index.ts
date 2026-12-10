import { route } from '../../../core/api-route.js';
import { claw } from './claw/index.js';
import { z } from 'zod';
import { dashboardDataSource } from './datasource/index.js';
import { dashboardQuery } from './query/index.js';
import { dashboardAi } from './ai/index.js';

// `/dashboard` (dashboardRouter), moved out of dashboards/: its contracts and its own copies of the schemas.

// Dynamic dashboards (dashboard login): data sources and query execution (/dashboard), and the
// dashboards themselves with their participants and tiles (/dashboards). The bodies are checked by
// the controller with its own schemas (its 400 is `ValidationError` with the field errors), so they
// are declared loosely here. The AI chat (POST /dashboard/ai/create) streams its answer (dashboard/ai).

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

/** `/dashboard`: data sources, queries, the AI chat. */
export const dashboard = route('/dashboard', {
  /** Claw's tools (`/claw/...`), before anything a `:param` path could capture. */
  claw,
  datasource: dashboardDataSource,
  query: dashboardQuery,
  ai: dashboardAi,
});
