import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

/** One entity's provisioning result, as the encryption service answers it. */
const result = z
  .object({
    entityId: z.string(),
    entityType: z.string(),
    ok: z.boolean(),
    keyId: z.string().optional(),
    message: z.string().optional(),
  })
  .loose();

/** `/encryption/workspaces`: workspace key provisioning. */
export const workspaces = route('/workspaces', {
  /** Org owner/admin: provisions the keys of every workspace of the caller's org. */
  backfillProvision: {
    method: 'POST',
    path: '/backfill-provision',
    response: z.object({ ok: z.boolean(), results: z.array(result) }),
  },
});
