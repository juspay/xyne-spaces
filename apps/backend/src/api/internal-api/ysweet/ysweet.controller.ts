import { internalApi } from '@xyne/shared';
import { controller } from '@/framework/api';
import { getYSweetStorageKey, validateYSweetAccess } from '@/api/ysweet/ysweet.controller';

/**
 * The y-sweet server's own calls (routes/ysweet.ts before), `ysweet-token` login
 * (`Authorization: Bearer <Y_SWEET_SERVER_TOKEN>`; 401 `{ error: 'Unauthorized' }` without it).
 * The handlers are api/ysweet's, which also serves the legacy POST /api/ysweet/validate.
 */

/** POST /internal/ysweet/validate: 200 `{ allowed: true }`, 403 `{ allowed: false }`. */
export const ysweetValidate = controller(internalApi.ysweet.validate, async ({ body }) =>
  validateYSweetAccess(body),
);

/** POST /internal/ysweet/storage-key: the doc's key, sealed to y-sweet (403 for a doc nobody opened). */
export const ysweetStorageKey = controller(internalApi.ysweet.storageKey, async ({ body }) =>
  getYSweetStorageKey(body),
);
