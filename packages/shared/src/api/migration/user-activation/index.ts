import { route } from '../../../enc-contracts/api-route.js';
import { userActivation as userActivationApi } from '../../user-activation/index.js';

// ── User activation (/migration/user-activation). USERS admins. ──
// The same bulk activate / deactivate as /user-activation, also served where migration routes are on.

/** `/migration/user-activation`. */
export const userActivation = route('/user-activation', {
  update: {
    method: 'POST',
    path: '',
    body: userActivationApi.update.body,
    response: userActivationApi.update.response,
  },
});
