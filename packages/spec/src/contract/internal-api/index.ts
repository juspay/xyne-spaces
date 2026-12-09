import { defineAuth, route } from '../../core/api-route.js';
import { auth } from './auth/index.js';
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
});

/** The login every internal route needs (no session logins here: these are services). */
export const internalAuth = defineAuth(internalApi, {
  transcriptionAgent: 'transcription-agent',
  xyneColleague: 'transcription-agent',
  orgMembers: 'internal-service',
  auth: 'internal-service',
  ysweet: 'ysweet-token',
});
