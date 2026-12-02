import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// `/datasource` (dashboardDataSourceRouter), moved out of dashboards/: its contracts and its own copies of the schemas.

// Dynamic dashboards (dashboard login): data sources and query execution (/dashboard), and the
// dashboards themselves with their participants and tiles (/dashboards). The bodies are checked by
// the controller with its own schemas (its 400 is `ValidationError` with the field errors), so they
// are declared loosely here. The AI chat (POST /dashboard/ai/create) streams and stays untyped.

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

/** `/dashboard/datasource`: `/list`, `/config` and the POSTs before `/:id`. */
export const dashboardDataSource = route('/datasource', {
  list: { method: 'GET', path: '/list', response: z.object({ dataSources: z.array(dataSourceRow) }) },
  config: { method: 'GET', path: '/config', response: z.object({ ingestTableLimit: z.number() }) },
  create: { method: 'POST', path: '/create', body, response: z.object({ id: z.string(), status: z.string(), name: z.string(), sourceType: z.string(), createdAt: dateish }) },
  test: { method: 'POST', path: '/test', body, response: z.object({ ok: z.boolean(), version: z.string().optional() }) },
  discoverTables: { method: 'POST', path: '/discover-tables', body, response: z.object({ tables: z.array(z.object({ schemaName: z.string(), tableName: z.string(), rowCountEstimate: z.string().nullable() })) }) },
  get: { method: 'GET', path: '/:id', params: z.object({ id: z.string().min(1) }), response: dataSourceRow.extend({ tableCount: z.number(), columnCount: z.number() }) },
  schema: { method: 'GET', path: '/:id/schema', params: z.object({ id: z.string().min(1) }), response: z.object({
      dataSourceId: z.string(),
      name: z.string(),
      sourceType: z.string(),
      tables: z.array(
        z.object({
          id: z.string(),
          schemaName: z.string(),
          tableName: z.string(),
          columns: z.array(
            z.object({
              id: z.string(),
              columnName: z.string(),
              dataTypeNative: z.string(),
              dataTypeCanonical: z.string(),
              isNullable: z.boolean(),
              isPrimaryKey: z.boolean(),
              cardinality: z.string().nullable(),
            }),
          ),
        }),
      ),
      relationships: z.array(
        z.object({
          id: z.string(),
          cardinality: z.string(),
          fromSchema: z.string(),
          fromTable: z.string(),
          fromColumn: z.string(),
          toSchema: z.string(),
          toTable: z.string(),
          toColumn: z.string(),
        }),
      ),
    }) },
  refresh: { method: 'POST', path: '/:id/refresh', params: z.object({ id: z.string().min(1) }), response: z.object({ id: z.string(), status: z.string() }) },
  remove: { method: 'DELETE', path: '/:id', params: z.object({ id: z.string().min(1) }), response: z.null() },
});
