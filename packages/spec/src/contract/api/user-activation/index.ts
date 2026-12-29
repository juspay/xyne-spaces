import { route } from '../../../core/api-route.js';
import { z } from 'zod';

/** `/user-activation`: bulk user status. Key order is the mount order. */
export const userActivation = route('/user-activation', {
  // Bulk activate / deactivate users of the caller's workspace (USERS admin). 200 all, 207 some, 422 none.
  update: {
    method: 'POST',
    path: '',
    body: z.object({
      userIds: z.array(z.string()).min(1, 'userIds must be a non-empty array'),
      status: z.enum(['ACTIVE', 'INACTIVE'], { message: 'status must be either "ACTIVE" or "INACTIVE"' }),
    }),
    response: z.object({
      success: z.boolean(),
      message: z.string(),
      successful: z.array(z.string()),
      failed: z.array(z.object({ userId: z.string(), error: z.string() })),
      userIdsWithUnrevokedCertificates: z.array(z.string()),
    }),
  },
});
