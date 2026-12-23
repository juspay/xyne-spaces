import { route } from '../../../core/api-route.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

// ─── Form field values (/form-field-values): dashboard login. ───────────────────────────────

/** `/form-field-values`: the values already stored for a custom form field. */
export const formFieldValues = route('/form-field-values', {
  /**
   * The values stored for one ticket form field (`fieldId`), most common first, filtered by `q`
   * and capped by `limit` (1-1000, default 50). The handler checks the query itself (its own 400
   * with zod's issues). Sealed text ignores `q`: the client searches it.
   */
  list: {
    method: 'GET',
    path: '',
    query: z.object({ fieldId: z.unknown().optional(), q: z.unknown().optional(), limit: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      values: z.array(unreadableString()),
      /**
       * One entry per value, in the same order. `textHash` is set for text values: a filter on
       * that option sends `fp` + textHash. `tokenized` is true when the stored text holds a DLP
       * token; in an encrypted workspace the backend cannot see that and the client checks.
       */
      options: z.array(z.object({ textHash: z.string().nullable(), tokenized: z.boolean() })),
      hasMore: z.boolean(),
    }),
  },
  /**
   * The filter form of typed text values for one text field. `fingerprint` is `fp` + the
   * value's textHash; `pii` says the value would be hidden by DLP, so the client filters by the
   * fingerprint and shows a chip instead of the text. Nothing is stored.
   */
  fingerprints: {
    method: 'POST',
    path: '/fingerprints',
    body: z.object({
      fieldId: z.string().trim().min(1).max(200),
      values: z.array(z.string().min(1).max(2000)).min(1).max(50),
    }),
    response: z.object({ results: z.array(z.object({ fingerprint: z.string(), pii: z.boolean() })) }),
  },
});
