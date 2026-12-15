import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../core/unreadable-string.js';

// ─── Form field values (/form-field-values): dashboard login. ───────────────────────────────

/** `/form-field-values`: the values already stored for a custom form field. */
export const formFieldValues = route('/form-field-values', {
  /**
   * The values stored for one ticket form field (`fieldId`), most common first, capped by `limit`
   * (1-200, default 50). Each is `value` (plain) or `text` (a STRING field's text, sealed; one
   * spelling per case-insensitive group). `q` filters the plain values only: the client filters
   * the texts once it can read them. The handler checks the query itself (its own 400 with zod's
   * issues).
   */
  list: {
    method: 'GET',
    path: '',
    query: z.object({ fieldId: z.unknown().optional(), q: z.unknown().optional(), limit: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      values: z.array(z.object({ value: z.string().optional(), text: unreadableString().optional() })),
      hasMore: z.boolean(),
    }),
  },
});
