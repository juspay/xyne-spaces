import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { AUTH_FLOW_COOKIES } from './cookies.js';

/** The signed-in user's permissions (the same answer as /user-management/permissions: keep the copies alike). */
const accessLevel = z.enum(['ADMIN', 'READ', 'WRITE']);
const permissionsAnswer = z.object({ success: z.literal(true), permissions: z.array(z.object({ resourceName: z.string(), accessType: accessLevel })) });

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
/** `signOut`: the app's own sign-out, which also ends what the person approved for Claw. */
export const logoutBody = z.object({ signOut: z.literal(true).optional() }).optional();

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
export const authUser = z.object({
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

/** `/auth`: login, session and the workspace a login lands in. */
export const auth = route('/auth', {
  /** Sends the browser to Google's login (or answers 400 for a desktop login without a code challenge). */
  login: { method: 'GET', path: '/login', query: loginQuery, redirect: true, cookies, response: z.never() },
  /** Google's redirect back (`/auth/exchange`, `/v2/auth/callback`): logs in, then back to the app. */
  exchange: { method: 'GET', path: '/exchange', query: callbackQuery, redirect: true, cookies, response: z.never() },
  /** The desktop app's code exchange (Google or Microsoft, by the OAuth state). */
  exchangeElectron: { method: 'POST', path: '/exchange-electron', body: exchangeElectronBody, cookies, response: providerLoginAnswer },
  /** Trades the `xs` cookie for a fresh workspace JWT (and clears the login cookies when it is no longer valid). */
  refreshSession: {
    method: 'GET',
    path: '/refresh-session',
    cookies,
    response: z.object({ success: z.boolean(), workspaceId: z.string(), accessTokenExpiresAt: z.number(), message: z.string() }),
  },
  /** Ends the session; a browser (Accept: text/html) is sent to the login page. */
  logout: { method: 'POST', path: '/logout', body: logoutBody, redirect: true, cookies, response: messageAnswer },
  logoutGet: { method: 'GET', path: '/logout', redirect: true, cookies, response: messageAnswer },
  me: { method: 'GET', path: '/me', response: z.object({ success: z.literal(true), user: authUser }) },
  /** The caller's session, with their self-DM and the workspace's landing channel (`/auth/validate`). */
  validate: {
    method: 'GET',
    path: '/validate',
    response: z.object({
      success: z.literal(true),
      user: authUser,
      selfDmChannelId: z.string().nullable(),
      landingChannelId: z.string().nullable(),
      accessTokenExpiresAt: z.number().nullable(),
    }),
  },
  /** The caller's permissions (the `/user-management/permissions` answer). */
  permissions: { method: 'GET', path: '/permissions', response: permissionsAnswer },
  /** The caller's role ids. */
  roles: { method: 'GET', path: '/roles', response: z.object({ success: z.boolean(), roleIds: z.array(z.string()) }) },
  /** Finishes a pending login (the `xyne_pending_auth` cookie) in the chosen workspace. */
  loginWorkspace: {
    method: 'POST',
    path: '/login-workspace',
    body: z.object({ workspaceId: z.string().optional() }),
    cookies,
    response: z.object({
      success: z.boolean(),
      workspaceId: z.string(),
      user: z.object({
        id: z.string(),
        googleId: z.string(),
        email: z.string(),
        name: z.string(),
        picture: z.string().nullable(),
        workspaceId: z.string(),
        role: z.string(),
        orgRole: z.string(),
        memberId: z.string(),
      }),
      isNewUser: z.boolean(),
      ...landedIn,
      accessTokenExpiresAt: z.number(),
    }),
  },
  // Disabled: invitation is the only way to join an organisation and a workspace.
  // /** Creates the caller's organization and first workspace from a pending login (when org creation is on). */
  // createOrg: {
    // method: 'POST',
    // path: '/create-org',
    // body: z.object({ orgName: z.string().optional(), workspaceName: z.string().optional() }),
    // cookies,
    // response: z.object({
      // ...createdOrgAndWorkspace,
      // user: z.object({
        // id: z.string(),
        // email: z.string(),
        // name: z.string(),
        // picture: z.string().nullable(),
        // role: z.string(),
        // workspaceId: z.string(),
      // }),
      // isNewUser: z.boolean(),
      // ...landedIn,
    // }),
  // },
  /** The workspaces the caller may switch to. */
  workspaces: { method: 'GET', path: '/workspaces', response: z.object({ workspaces: z.array(workspaceSummary) }) },
  switchWorkspace: {
    method: 'POST',
    path: '/switch-workspace',
    body: z.object({ workspaceId: z.string().optional() }),
    cookies,
    response: z.object({
      user: z.object({
        id: z.string(),
        email: z.string(),
        name: z.string(),
        picture: z.string().nullable(),
        workspaceId: z.string(),
        role: z.string(),
        memberId: z.string(),
      }),
      ...landedIn,
      accessTokenExpiresAt: z.number(),
    }),
  },
  createWorkspace: {
    method: 'POST',
    path: '/create-workspace',
    body: z.object({ workspaceName: z.string().optional(), workspaceType: z.string().optional() }),
    cookies,
    response: z.object({
      ...createdOrgAndWorkspace,
      user: z.object({ id: z.string(), email: z.string(), name: z.string(), picture: z.string().nullable(), workspaceId: z.string() }),
      isNewUser: z.boolean(),
      ...landedIn,
    }),
  },
});
