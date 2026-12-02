import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Audit logs (/audit-logs): the keyset-paginated audit feed. ANALYTICS admins (individual grants). ──

const change = z.object({
  id: z.string(),
  action: z.string(),
  tableName: z.string(),
  recordId: z.string(),
  targetName: z.string(),
  field: z.string(),
  oldValue: z.string().nullable(),
  newValue: z.string().nullable(),
  createdAt: z.number(),
});

const entry = z.object({
  id: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  createdAt: z.number(),
  actor: z.object({ id: z.string(), name: z.string(), email: z.string(), picture: z.string().nullable() }).nullable(),
  changes: z.array(change),
});

/** `/audit-logs`: one entity context's audit feed, newest first. Key order is the mount order. */
export const auditLogs = route('/audit-logs', {
  /**
   * `?entityType=&entityId=&limit=&cursor=`: the controller checks the query itself (400
   * `{ success: false, error }`), so the fields are open here.
   */
  list: {
    method: 'GET',
    path: '',
    query: z.object({
      entityType: z.unknown().optional(),
      entityId: z.unknown().optional(),
      limit: z.unknown().optional(),
      cursor: z.unknown().optional(),
    }),
    response: z.object({
      success: z.literal(true),
      timestamp: z.string(),
      data: z.object({ logs: z.array(entry), nextCursor: z.string().nullable(), hasMore: z.boolean() }),
    }),
  },
});
