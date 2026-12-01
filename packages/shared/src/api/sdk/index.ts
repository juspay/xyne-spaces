import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { sdkAuthSso } from './auth-sso/index.js';

// Xyne SSO device flow for the SDK (mounted only when the SDK is enabled). The consent page's
// three routes; init, poll, refresh and logout are rate limited and untyped. The handlers check
// the query and body themselves, answering `{ error: 'invalid_request', message }`.

/** `/sdk`: the typed part of the SDK's REST surface. */
export const sdk = route('/sdk', {
  authSso: sdkAuthSso,
});
