import { route } from '../../../enc-contracts/api-route.js';
import { unreadableString } from '../../../enc-contracts/unreadable-string.js';
import { z } from 'zod';

// ── Dashboard-ai Claw tools (/dashboard/claw): schema reads, exploration queries and dashboard writes ──
// Called by the xyne-dashboard MCP server; `text` is what the model reads.

const dataSourceId = z.string().min(1);

/** The emit tools' body: the run's data source and draft, and the tool's own arguments. */
const emitBody = z.object({
  dataSourceId,
  draftId: z.string().min(1),
  args: z.record(z.string(), z.unknown()),
});

const text = z.object({ text: z.string() });
const emitAnswer = z.object({ text: z.string(), id: z.string().optional() });

/** `/dashboard/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  listSchema: {
    method: 'POST',
    path: '/list-schema',
    body: z.object({ dataSourceId, offset: z.number().int().min(0).optional() }),
    response: text,
  },
  getTableSchema: {
    method: 'POST',
    path: '/get-table-schema',
    body: z.object({ dataSourceId, tables: z.array(z.string().min(1)).min(1).max(10) }),
    response: text,
  },
  /**
   * An exploration query (a query plan, capped at 50 rows) on the run's data source; the rows are
   * in `text`. They come from the workspace's own external database (Postgres, ClickHouse), not
   * from content Xyne stores encrypted, so the answer is not encrypted for the transit proxy.
   */
  runQuery: {
    method: 'POST',
    path: '/run-query',
    body: z.object({ dataSourceId, queryPlan: z.record(z.string(), z.unknown()) }),
    response: text,
  },
  addComponent: { method: 'POST', path: '/add-component', body: emitBody, response: emitAnswer },
  updateComponent: { method: 'POST', path: '/update-component', body: emitBody, response: emitAnswer },
  removeComponent: { method: 'POST', path: '/remove-component', body: emitBody, response: emitAnswer },
  /** Validated only, never saved: the client renders the drill result from the tool call's args. */
  drillResult: { method: 'POST', path: '/drill-result', body: emitBody, response: emitAnswer },
  /**
   * The dashboard's title (in `args`) and description. `description` is top level and encrypted
   * (stored in dashboards.description, encrypted at rest; the dashboard UI's dashboard.upsert
   * sends it encrypted too): the transit proxy encrypts top-level strings only, so it cannot
   * stay in `args`. `focusedComponentId` is listed so the proxy leaves it plain.
   */
  setMeta: {
    method: 'POST',
    path: '/set-meta',
    body: z.object({
      dataSourceId,
      draftId: z.string().min(1),
      focusedComponentId: z.string().nullable().optional(),
      args: z.record(z.string(), z.unknown()),
      description: unreadableString().optional(),
    }),
    sourceToDerived: { description: {} },
    response: emitAnswer,
  },
});
