import { logoutBody } from '../auth/index.js';
import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { AUTH_FLOW_COOKIES } from '../auth/cookies.js';

// `/v2/auth`: its own copies of the contracts it shares with `/auth` (authV2…), and of the schemas.

// Login and session (`/auth`, and the same flows under `/v2/auth`). Google, Microsoft and email
// login, the desktop and mobile code exchanges, the session refresh, logout, and the workspace a
// login lands in. The fields are typed here (strings, as every client sends them); whether one is
// present, and its value, the handlers still check themselves, with the answers they have always
// given. Every route may set or clear any of the login cookies (AUTH_FLOW_COOKIES).

/** A workspace the user may log in to. */
const workspaceSummary = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string(),
  orgId: z.string(),
  orgName: z.string(),
  workspaceType: z.string().nullable(),
  memberCount: z.number(),
});
/**
 * A provider login's answer (the desktop and mobile code exchanges). One object for all of its
 * outcomes: logged in (`userId`, `sessionId`; the desktop exchange answers `user` and the
 * workspace it landed in), a workspace to pick (`workspaces`), or a pending invitation
 * (`hasInvitation`, `invitationId`, `loggedInEmail`).
 */
const providerLoginAnswer = z.object({
  success: z.boolean(),
  email: z.string(),
  name: z.string(),
  picture: z.string().optional(),
  userId: z.string().optional(),
  sessionId: z.string().optional(),
  isNewUser: z.boolean().optional(),
  user: z
    .object({
      id: z.string(),
      googleId: z.string(),
      email: z.string(),
      name: z.string(),
      picture: z.string().nullable(),
      workspaceId: z.string(),
      role: z.string(),
      orgRole: z.string(),
      memberId: z.string(),
    })
    .optional(),
  selfDmChannelId: z.string().nullable().optional(),
  landingChannelId: z.string().nullable().optional(),
  accessTokenExpiresAt: z.number().optional(),
  workspaces: z.array(workspaceSummary).optional(),
  userExistsButRemoved: z.boolean().optional(),
  hasInvitation: z.boolean().optional(),
  invitationId: z.string().optional(),
  loggedInEmail: z.string().optional(),
  enterpriseJoinWorkspaces: z.string().optional(),
  enterpriseJoinOrgName: z.string().optional(),
});
/** A plain outcome with its message (password reset, change, logout). */
const messageAnswer = z.object({ success: z.boolean(), message: z.string() });
/** The workspace a login landed in, with its self-DM and landing channel. */
const landedIn = {
  selfDmChannelId: z.string().nullable(),
  landingChannelId: z.string().nullable(),
};
const createdOrgAndWorkspace = {
  organization: z.object({ id: z.string(), name: z.string() }),
  workspace: z.object({ id: z.string(), name: z.string() }),
};

const loginQuery = z.object({
  platform: z.string().optional(),
  enterpriseLogin: z.string().optional(),
  code_challenge: z.string().optional(),
  redirect_to: z.string().optional(),
  invitationId: z.string().optional(),
});
const callbackQuery = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() });
// The desktop app sends `null` for a value it does not have (`invitationId` when the login has no
// invitation, `codeVerifier` after a restart), so each field may be null as well as missing.
const exchangeElectronBody = z.object({
  code: z.string().nullish(),
  state: z.string().nullish(),
  codeVerifier: z.string().nullish(),
  invitationId: z.string().nullish(),
});
const cookies = AUTH_FLOW_COOKIES;

/** The logged-in user, as `/me` and `/validate` answer it. */
const authUser = z.object({
  id: z.string(),
  googleId: z.string(),
  email: z.string(),
  name: z.string(),
  workspaceId: z.string(),
  role: z.string(),
  orgRole: z.string(),
  memberId: z.string(),
  authProvider: z.string().optional(),
});

// ─── Google login ──────────────────────────────────────────────────────────────

// ─── Microsoft login ───────────────────────────────────────────────────────────

// ─── Email login ───────────────────────────────────────────────────────────────

// ─── Session ───────────────────────────────────────────────────────────────────

// ─── Workspaces a login lands in ───────────────────────────────────────────────

/** `/v2/auth`: the v2 login routes (Google, Microsoft, email). */
export const authV2 = route('/v2/auth', {
  /** Which login providers this deployment offers. */
  providers: {
    method: 'GET',
    path: '/providers',
    response: z.object({
      google: z.boolean(),
      microsoft: z.boolean(),
      email: z.literal(true),
      orgCreationEnabled: z.boolean(),
    }),
  },
  /** Sends the browser to Google's login (or answers 400 for a desktop login without a code challenge). */
  login: { method: 'GET', path: '/login', query: loginQuery, redirect: true, cookies, response: z.never() },
  callback: { method: 'GET', path: '/callback', query: callbackQuery, redirect: true, cookies, response: z.never() },
  /** Sends the browser to Microsoft's login. */
  microsoftLogin: { method: 'GET', path: '/microsoft/login', query: loginQuery, redirect: true, cookies, response: z.never() },
  /** Microsoft's redirect back: logs in, then back to the app. */
  microsoftCallback: { method: 'GET', path: '/microsoft/callback', query: callbackQuery, redirect: true, cookies, response: z.never() },
  /** The mobile app's Microsoft code exchange. */
  microsoftExchangeMobile: {
    method: 'POST',
    path: '/microsoft/exchange-mobile',
    body: z.object({ code: z.string().optional(), code_verifier: z.string().optional(), redirect_uri: z.string().optional() }),
    cookies,
    response: providerLoginAnswer,
  },
  /** The desktop app's code exchange (Google or Microsoft, by the OAuth state). */
  exchangeElectron: { method: 'POST', path: '/exchange-electron', body: exchangeElectronBody, cookies, response: providerLoginAnswer },
  /** The mobile app's code exchange (Google). */
  exchangeMobile: {
    method: 'POST',
    path: '/exchange-mobile',
    query: z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional(), platform: z.string().optional() }),
    body: z.object({ code: z.string().optional(), state: z.string().optional() }),
    redirect: true,
    cookies,
    response: providerLoginAnswer,
  },
  emailLogin: {
    method: 'POST',
    path: '/email/login',
    body: z.object({ email: z.string().optional(), password: z.string().optional(), invitationId: z.string().optional() }),
    cookies,
    /** The workspaces to pick from (or the one to log in to automatically), or a pending invitation. */
    response: z.object({
      success: z.boolean(),
      workspaces: z.array(z.object({ id: z.string(), name: z.string(), role: z.string() })),
      pendingUserData: z.object({ email: z.string(), name: z.string() }),
      userExistsButRemoved: z.boolean(),
      autoLoginWorkspace: z.string().optional(),
      invitationPending: z.boolean().optional(),
      invitationId: z.string().nullable().optional(),
    }),
  },
  emailForgotPassword: { method: 'POST', path: '/email/forgot-password', body: z.object({ email: z.string().optional() }), response: messageAnswer },
  emailResetPassword: {
    method: 'POST',
    path: '/email/reset-password',
    body: z.object({ email: z.string().optional(), code: z.string().optional(), newPassword: z.string().optional() }),
    response: messageAnswer,
  },
  /** Changes the caller's password (login). */
  emailChangePassword: {
    method: 'POST',
    path: '/email/change-password',
    body: z.object({ currentPassword: z.string().optional(), newPassword: z.string().optional() }),
    response: messageAnswer,
  },
  /** Ends the session; a browser (Accept: text/html) is sent to the login page. */
  logout: { method: 'POST', path: '/logout', body: logoutBody, redirect: true, cookies, response: messageAnswer },
  me: { method: 'GET', path: '/me', response: z.object({ success: z.literal(true), user: authUser }) },
  /** The caller's session (`/v2/auth/validate`). */
  validate: {
    method: 'GET',
    path: '/validate',
    response: z.object({ success: z.literal(true), user: authUser, accessTokenExpiresAt: z.number().nullable() }),
  },
});
