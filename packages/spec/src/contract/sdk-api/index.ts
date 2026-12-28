import { defineAuth, defineRouteNames, route } from '../../core/api-route.js';
import { channelsDesk } from './channels-desk/index.js';
import { me } from './me/index.js';
import { encryptionRules, mutate, query } from './operations/index.js';
import { clawApi } from './claw-api/index.js';
// DISABLED: the typed Claw routes, radar and connectors. Claw is reached through clawApi (the relay)
// from SDK 0.5.0; radar comes later. Re-enable with their entries below and in sdkApiAuth.
// import { claw } from './claw/index.js';
// import { connectors } from './connectors/index.js';
// import { radar } from './radar/index.js';

/**
 * The SDK API's own routes: the operations of `/api/sdk/v3` that have no product route to share
 * (the product's are in api/ and the SDK calls them by their contract). Each contract's path is
 * relative to the SDK API's mount, `/api/sdk/v3`. They are typed routes like any other, but are
 * reached only through the SDK API (its login, its error envelope, its flag): the backend mounts
 * them on the SDK API's router, at /api/sdk/v3. One folder per hop, as `src/api` does for the API.
 */
export const sdkApi = route('', {
  query,
  mutate,
  encryptionRules,
  me,
  channelsDesk,
  // claw,
  // connectors,
  // radar,
  clawApi,
});

/** The login of every SDK API route: the SDK API's own (a session or an app guest token), as a session route. */
export const sdkApiAuth = defineAuth(sdkApi, {
  query: 'session',
  mutate: 'session',
  encryptionRules: 'session',
  me: 'session',
  channelsDesk: 'session',
  // claw: 'session',
  // connectors: 'session',
  // radar: 'session',
  clawApi: 'session',
});

/** Each SDK API route's name (`sdkApi.query`), which its manifest rule is keyed by. */
export const sdkRouteNames = defineRouteNames(sdkApi, 'sdkApi.');
