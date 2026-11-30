import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Dashboard-ai Claw tools (/dashboard/claw): schema reads and dashboard writes ──
// Called by the xyne-dashboard MCP server; `text` is what the model reads. run-query and
// drill-result are not moved.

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
  addComponent: { method: 'POST', path: '/add-component', body: emitBody, response: emitAnswer },
  updateComponent: { method: 'POST', path: '/update-component', body: emitBody, response: emitAnswer },
  removeComponent: { method: 'POST', path: '/remove-component', body: emitBody, response: emitAnswer },
  setMeta: { method: 'POST', path: '/set-meta', body: emitBody, response: emitAnswer },
});
