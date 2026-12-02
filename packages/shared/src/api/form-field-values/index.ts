import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Form field values (/form-field-values): dashboard login. ───────────────────────────────

/** `/form-field-values`: the values already stored for a custom form field. */
export const formFieldValues = route('/form-field-values', {
  /**
   * The values stored for one ticket form field (`fieldId`), most common first, filtered by `q`
   * and capped by `limit` (1-200, default 50). The handler checks the query itself (its own 400
   * with zod's issues).
   */
  list: {
    method: 'GET',
    path: '',
    query: z.object({ fieldId: z.unknown().optional(), q: z.unknown().optional(), limit: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), values: z.array(z.string()), hasMore: z.boolean() }),
  },
});
