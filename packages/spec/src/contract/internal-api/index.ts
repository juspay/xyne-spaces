import { defineAuth, defineRouteNames, route } from '../../core/api-route.js';
import { auth } from './auth/index.js';
import { claw } from './claw/index.js';
import { meetBot } from './meet-bot/index.js';
import { orgMembers } from './org-members/index.js';
import { transcriptionAgent } from './transcription-agent/index.js';
import { xyneColleague } from './xyne-colleague/index.js';
import { ysweet } from './ysweet/index.js';

/**
 * The internal API: typed routes at the services' cluster-only addresses (`/internal/...`), which
 * are not under `/api`. Mounted at the app's root, so each contract carries its whole path. One
 * folder per hop under `src/internal-api`, as `src/api` does for the API.
 */
export const internalApi = route('/internal', {
  transcriptionAgent,
  xyneColleague,
  orgMembers,
  auth,
  ysweet,
  meetBot,
  claw,
});

/** The login every internal route needs (no session logins here: these are services). */
export const internalAuth = defineAuth(internalApi, {
  transcriptionAgent: 'transcription-agent',
  xyneColleague: 'transcription-agent',
  orgMembers: 'internal-service',
  auth: 'internal-service',
  ysweet: 'ysweet-token',
  // The bot's key and the session's callback token: the controllers' access check (meetBotSession).
  meetBot: { status: 'public', livekit: 'public', relay: 'public' },
  // Checks the Claw key header itself; the answer is encrypted to that key.
  claw: { clientManifest: 'public' },
});

/**
 * Every internal route's name, `internalApi.` + its path in `internalApi`
 * (`internalApi.ysweet.validate`): what its manifest rule names it by. The prefix keeps these apart
 * from the API's own `internal.*` routes.
 */
export const internalRouteNames = defineRouteNames(internalApi, 'internalApi.');
