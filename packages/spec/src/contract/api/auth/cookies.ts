/**
 * The cookies a login or a logout sets and clears (the backend's accessTokenService,
 * authSessionService and onboardingCookie), for the contracts' `cookies`:
 * - `xs`: the auth session (refresh token), path-scoped to the refresh route;
 * - `xyne_ws_<workspaceId>_token`: each workspace's JWT;
 * - `xyne_claw_<workspaceId>_token`: that session's Claw session token, sent to claw-auth's path only;
 * - `xyne_last_workspace`: the workspace the client last used;
 * - `is_new_user`: the onboarding flag.
 */
export const LOGIN_COOKIES = ['xs', 'xyne_ws_*', 'xyne_claw_*', 'xyne_last_workspace', 'is_new_user'] as const;

/**
 * The login cookies, plus the ones the login flows keep between their steps:
 * - `xyne_pending_auth`: a login that has not picked its workspace yet;
 * - `oauth_state`: the OAuth state of a browser login, checked on the provider's callback;
 * - `pending_invitation_id`: the invitation a login started from.
 */
export const AUTH_FLOW_COOKIES = [...LOGIN_COOKIES, 'xyne_pending_auth', 'oauth_state', 'pending_invitation_id'] as const;
