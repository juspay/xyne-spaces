import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// `/datasource` (dashboardDataSourceRouter), moved out of dashboards/: its contracts and its own copies of the schemas.

// Dynamic dashboards (dashboard login): data sources and query execution (/dashboard), and the
// dashboards themselves with their participants and tiles (/dashboards). The controller checks each
// body again with its own schemas (its 400 is `ValidationError` with the field errors: lengths, the
// source type enum, the port range, the CA certificate), so the bodies here list the controller's
// fields with plain types only. The AI chat (POST /dashboard/ai/create) streams and stays untyped.

/** How to reach the database. Holds the database credentials (`password`) and the CA certificate. */
const connectionConfig = z.object({
  host: z.string(),
  port: z.number(),
  user: z.string(),
  password: z.string(),
  database: z.string(),
  ssl: z.boolean().optional(),
  ca: z.string().optional(),
});
/** `/test` and `/discover-tables`: just the connection. */
const connectionBody = z.object({ sourceType: z.string(), connectionConfig });
const createBody = connectionBody.extend({
  name: z.string(),
  description: z.string().optional(),
  includedTables: z.array(z.object({ schemaName: z.string(), tableName: z.string() })).optional(),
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

/** `/dashboard/datasource`: `/list`, `/config` and the POSTs before `/:id`. */
export const dashboardDataSource = route('/datasource', {
  list: { method: 'GET', path: '/list', response: z.object({ dataSources: z.array(dataSourceRow) }) },
  config: { method: 'GET', path: '/config', response: z.object({ ingestTableLimit: z.number() }) },
  create: { method: 'POST', path: '/create', body: createBody, response: z.object({ id: z.string(), status: z.string(), name: z.string(), sourceType: z.string(), createdAt: dateish }) },
  test: { method: 'POST', path: '/test', body: connectionBody, response: z.object({ ok: z.boolean(), version: z.string().optional() }) },
  discoverTables: { method: 'POST', path: '/discover-tables', body: connectionBody, response: z.object({ tables: z.array(z.object({ schemaName: z.string(), tableName: z.string(), rowCountEstimate: z.string().nullable() })) }) },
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
