import { internalApi } from '@xyne/shared';
import { controller } from '@/framework/api';
import { validateYSweetAccess } from '@/api/ysweet/ysweet.controller';

/**
 * The y-sweet server's own calls (routes/ysweet.ts before), `ysweet-token` login
 * (`Authorization: Bearer <Y_SWEET_SERVER_TOKEN>`; 401 `{ error: 'Unauthorized' }` without it).
 * The handlers are api/ysweet's, which also serves the legacy POST /api/ysweet/validate.
 */

/** POST /internal/ysweet/validate: 200 `{ allowed: true }`, 403 `{ allowed: false }`. */
export const ysweetValidate = controller(internalApi.ysweet.validate, async ({ body }) =>
  validateYSweetAccess(body),
);
