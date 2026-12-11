import { defineAuth, route } from '../../core/api-route.js';
import { channelsDesk } from './channels-desk/index.js';
import { claw } from './claw/index.js';
import { connectors } from './connectors/index.js';
import { me } from './me/index.js';
import { radar } from './radar/index.js';

/**
 * The SDK API's own routes: the operations of `/api/sdk/v3` that have no product route to share
 * (the product's are in api/ and the SDK calls them by their contract). Each contract's path is
 * relative to the SDK API's mount, `/api/sdk/v3`. They are typed routes like any other, but are
 * reached only through the SDK API (its login, its error envelope, its flag): the backend registers
 * them for the SDK dispatcher and mounts them on no router of the app. One folder per hop, as
 * `src/api` does for the API.
 */
export const sdkApi = route('', {
  me,
  channelsDesk,
  claw,
  connectors,
  radar,
});

/** The login of every SDK API route: the SDK API's own (a session or an app guest token), as a session route. */
export const sdkApiAuth = defineAuth(sdkApi, {
  me: 'session',
  channelsDesk: 'session',
  claw: 'session',
  connectors: 'session',
  radar: 'session',
});
