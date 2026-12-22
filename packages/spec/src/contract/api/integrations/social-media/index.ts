import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { SlackDeskTriggerMode } from '../../../enums.js';

const dateish = z.union([z.date(), z.string()]);
/** The provider's redirect back (Google and Microsoft send these). */
const oauthCallbackQuery = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() });

// `/social-media` (integrationsSocialMediaRouter), moved out of integrations/: its contracts and its own copies of the schemas.

// Desks fed by an integration: Slack, Xyne Apps, the workspace's shared mailbox, email desks
// (Google / Microsoft), and Ozonetel telephony. All need a login; who may manage a desk is checked
// by its handler.

/** A Slack or app desk reply, as posted. */
const deskReplyResult = { emailId: z.string() };
const messageAnswer = z.object({ message: z.string() });
const successAnswer = z.object({ success: z.boolean() });
/** An app connected to a desk. */
const connectedApp = z.object({
  sourceId: z.string(),
  installedAppId: z.string(),
  appName: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: dateish,
});
/** A mailbox's connection state. */
const mailboxStatus = z.object({
  configured: z.boolean(),
  displayName: z.string().nullable(),
  sourceType: z.string().nullable(),
  isActive: z.boolean(),
});
const authUrl = z.object({ authUrl: z.string() });
/** Saving the configuration or subscribing to live events; `subscribeMessage` when telephony was (re)subscribed. */
const ozonetelMutation = z.object({ ok: z.literal(true), subscribeMessage: z.string().optional() });

const channelId = z.object({ channelId: z.string() });
const conversationId = z.object({ conversationId: z.string() });
/** A reply posted from the desk into the source thread. */
const deskReplyBody = z.object({ body: z.string().optional(), attachmentIds: z.array(z.string()).optional() });

// ─── Slack desk (`/integrations/slack-desk`) ───────────────────────────────────

// ─── App desk (`/integrations/app-desk`) ───────────────────────────────────────

// ─── The workspace's shared mailbox (`/integrations/workspace-desk`) ───────────

// ─── Email desks (`/integrations/desk`) ────────────────────────────────────────

// ─── Ozonetel telephony (`/integrations/ozonetel`) ─────────────────────────────
// Support read (toolbar, linking a call) or support admin (configuration). The configuration and
// link bodies are checked by the handlers' own schemas.

const anyBody = z.record(z.string(), z.unknown());

// Google (Gmail / Docs) integration OAuth. The `.../init` routes answer the consent URL as JSON;
// their GET twins send the browser to it. Starting needs a login; the callback is public, bound
// to the server-issued `state` (checked by the controller), and always answers by sending the
// browser back to the app.

// Microsoft (Outlook) email channel OAuth: the same flows as Google's. Starting needs a login;
// the callback is public, bound to the server-issued `state` (checked by the controller), and
// always answers by sending the browser back to the app.

// Slack "send as user": an agent's one-time Slack OAuth for a user token, so Desk replies show
// under their own Slack identity. Everything needs a login except Slack's callback, which is
// public, bound to the server-issued `state`, and always answers by sending the browser back.

// Facebook and Instagram desks: a new desk is connected by the provider's OAuth. Starting needs a
// login and answers the authorization URL; the callbacks are public, bound to the server-issued
// `state` (checked by the controller), and always answer by sending the browser back to the desk.

/**
 * The new desk's settings. Checked by the controller with its own schema (a 400 "Valid channel
 * name and project are required" when wrong), so every field is taken as sent here.
 */
const deskStartBody = z.object({
  name: z.unknown().optional(),
  projectId: z.unknown().optional(),
  boardId: z.unknown().optional(),
  assigneeUserGroupId: z.unknown().optional(),
  visibility: z.unknown().optional(),
  platform: z.unknown().optional(),
});
const authorizationUrl = z.object({ authorizationUrl: z.string() });

// ─── Managing social media desks (login; desk owner or a channel admin, checked by the handlers) ──

const isActiveAnswer = z.object({ isActive: z.boolean() });
const createdDesk = z.object({ channelId: z.string() });
const updatedCount = z.object({ updated: z.number() });
/** Meta's data-deletion answer: where to see the status, and the confirmation code. */
const dataDeletionAnswer = z.object({ url: z.string(), confirmation_code: z.string() });
/** The reply as stored (an interaction on the conversation). */
const replyInteraction = z.object({
  workspaceId: z.string(),
  id: z.string(),
  type: z.string(),
  /** Sealed (Email.subject / Email.body): converted to the caller's key. */
  subject: unreadableString(),
  body: unreadableString(),
  to: z.array(z.string()),
  from: z.string(),
  cc: z.array(z.string()),
  bcc: z.array(z.string()),
  replyTo: z.array(z.string()),
  conversationId: z.string(),
  channelId: z.string(),
  channelConnectId: z.string().nullable(),
  externalThreadId: z.string(),
  externalMessageId: z.string(),
  sentByUserId: z.string().nullable(),
  rfcMessageId: z.string().nullable(),
  rating: z.number().nullable(),
  clientVersionName: z.string().nullable(),
  clientVersionCode: z.string().nullable(),
  createdAt: dateish,
  updatedAt: dateish,
});

const desk = z.object({ channelId: z.string() });
const deskSource = z.object({ channelId: z.string(), sourceId: z.string() });
/** `platform: 'web' | 'electron'` for a provider re-authorization (checked by the handler, 400 otherwise). */
const platformBody = z.object({ platform: z.unknown().optional() });
/*
 * App Store / Google Play bodies. The handlers re-check them with their own schemas (patterns,
 * lengths, uniqueness, with their own 400 answers); these list the fields and their types only.
 */
const visibility = z.enum(['PUBLIC', 'PRIVATE', 'public', 'private']);
/** An App Store Connect API key: its id and the .p8 private key text. */
const appStoreCredentialsBody = z.object({ keyId: z.string(), privateKey: z.string() });
const appStoreApplications = z.array(z.object({ bundleId: z.string() }));
const appStoreConnectBody = appStoreCredentialsBody.extend({
  channelName: z.string(),
  applications: appStoreApplications,
  projectId: z.string(),
  boardId: z.string(),
  assigneeUserGroupId: z.string().optional(),
  /** PUBLIC when left out. */
  visibility: visibility.optional(),
});
/** A Google Play service account key (the JSON key file's text). */
const googlePlayCredentialsBody = z.object({ serviceAccountKey: z.string() });
const googlePlayApplications = z.array(z.object({ packageName: z.string(), displayName: z.string() }));
const googlePlayConnectBody = googlePlayCredentialsBody.extend({
  channelName: z.string(),
  applications: googlePlayApplications,
  projectId: z.string(),
  boardId: z.string(),
  assigneeUserGroupId: z.string().optional(),
  /** PUBLIC when left out. */
  visibility: visibility.optional(),
});

// ─── Meta's data deletion (public: Meta calls them; the signed_request signature is checked by the handler) ──

// ─── X (Twitter) desks: each tenant brings their own X app (four keys, checked by the handlers) ──

/** The new X desk's settings and app keys, checked by the controller (one 400 when wrong). */
const xDeskStartBody = deskStartBody.extend({ app: z.unknown().optional() });
/** Add-account / reconnect: `platform` (the desk's own app keys are used). */
const xAccountAuthBody = z.object({ platform: z.unknown().optional() });
/** The desk's new X app keys, checked by the controller (one 400 when any of the four is missing). */
const xAppKeysBody = z.object({ app: z.unknown().optional() });
const xCallbackUrl = z.object({ callbackUrl: z.string() });
const xAuthorization = z.object({ authorizationUrl: z.string(), callbackUrl: z.string() });
/** X's redirect back, read as sent (a value that is not a single string counts as missing). */
const xOAuthCallbackQuery = z.object({ code: z.unknown().optional(), state: z.unknown().optional(), error: z.unknown().optional() });
const xAccountsAnswer = z.object({
  callbackUrl: z.string(),
  accounts: z.array(
    z.object({
      id: z.string(),
      isActive: z.boolean(),
      xchatEnabled: z.boolean(),
      lastSyncedAt: z.string().nullable(),
    }),
  ),
});
const xchatAnswer = z.object({ message: z.string(), xchatEnabled: z.boolean() });

/** `/integrations/social-media`: social media desks (Facebook, Instagram, X, App Store, Google Play). Key order is the mount order. */
export const integrationsSocialMedia = route('/social-media', {
  /** Starts the Facebook authorization for a new Facebook desk. */
  facebookOAuthStart: {
    method: 'POST',
    path: '/facebook/oauth/start',
    body: deskStartBody,
    response: authorizationUrl,
  },
  /** Facebook's redirect back: connects the Pages, then back to the desk. */
  facebookOAuthCallback: {
    method: 'GET',
    path: '/facebook/oauth/callback',
    query: oauthCallbackQuery,
    redirect: true,
    response: z.never(),
  },
  /** Starts the Instagram Business Login for a new Instagram desk. */
  instagramOAuthStart: {
    method: 'POST',
    path: '/instagram/oauth/start',
    body: deskStartBody,
    response: authorizationUrl,
  },
  /** Instagram's redirect back: connects the account, then back to the desk. */
  instagramOAuthCallback: {
    method: 'GET',
    path: '/instagram/oauth/callback',
    query: oauthCallbackQuery,
    redirect: true,
    response: z.never(),
  },
  /** The callback URL the tenant adds to their own X app before connecting. */
  xOAuthCallbackUrl: { method: 'GET', path: '/x/oauth/callback-url', response: xCallbackUrl },
  /** Validates the tenant's X app keys and starts the authorization for a new X desk. */
  xOAuthStart: {
    method: 'POST',
    path: '/x/oauth/start',
    body: xDeskStartBody,
    response: xAuthorization,
  },
  /** X's redirect back: connects (or reconnects) the account, then back to the desk. */
  xOAuthCallback: {
    method: 'GET',
    path: '/x/oauth/callback',
    query: xOAuthCallbackQuery,
    redirect: true,
    response: z.never(),
  },
  appStoreConnect: { method: 'POST', path: '/app-store/connect', body: appStoreConnectBody, response: createdDesk },
  googlePlayConnect: { method: 'POST', path: '/google-play/connect', body: googlePlayConnectBody, response: createdDesk },
  /** Meta asks to delete a user's data (a form post with `signed_request`). */
  facebookDataDeletion: { method: 'POST', path: '/facebook/data-deletion', body: z.object({ signed_request: z.unknown().optional() }), response: dataDeletionAnswer },
  instagramDataDeletion: { method: 'POST', path: '/instagram/data-deletion', body: z.object({ signed_request: z.unknown().optional() }), response: dataDeletionAnswer },
  /** The status page the deletion answer links to (an HTML page, for Meta's reviewers). */
  facebookDataDeletionStatus: { method: 'GET', path: '/facebook/data-deletion-status', query: z.object({ code: z.string().optional() }), html: true, response: z.never() },
  instagramDataDeletionStatus: { method: 'GET', path: '/instagram/data-deletion-status', query: z.object({ code: z.string().optional() }), html: true, response: z.never() },
  socialMediaReply: {
    method: 'POST',
    path: '/:conversationId/reply',
    params: z.object({ conversationId: z.string() }),
    body: z.object({ body: z.unknown().optional() }),
    response: z.object({ interaction: replyInteraction }),
  },
  socialMediaSync: { method: 'POST', path: '/:channelId/sync', params: desk, response: z.object({ success: z.boolean(), queued: z.boolean(), jobId: z.string() }) },
  socialMediaDisconnect: { method: 'POST', path: '/:channelId/disconnect', params: desk, response: z.object({ message: z.string(), sourceCount: z.number() }) },
  /** The customer's earlier conversations with this desk. */
  socialMediaCustomerHistory: {
    method: 'GET',
    path: '/:channelId/customer-history',
    params: desk,
    query: z.object({ conversationId: z.string().optional() }),
    response: z.object({
      /** The customer's Instagram id (null when the conversation has none). */
      igsid: z.string().nullable(),
      tickets: z.array(
        // The title is sealed (Ticket.title).
        z.object({ id: z.string(), conversationId: z.string(), title: unreadableString(), xyneId: z.string(), stageName: z.string(), createdAt: dateish }),
      ),
    }),
  },
  instagramDeskReconnect: { method: 'POST', path: '/:channelId/instagram/reconnect', params: desk, body: platformBody, response: authorizationUrl },
  instagramAddAccount: { method: 'POST', path: '/:channelId/instagram/add-account', params: desk, body: platformBody, response: authorizationUrl },
  instagramAccountDisconnect: { method: 'POST', path: '/:channelId/instagram/:sourceId/disconnect', params: deskSource, response: messageAnswer },
  instagramAccountReconnect: {
    method: 'POST',
    path: '/:channelId/instagram/:sourceId/reconnect',
    params: deskSource,
    body: platformBody,
    response: authorizationUrl,
  },
  instagramDeskDisconnect: { method: 'POST', path: '/:channelId/instagram/disconnect', params: desk, response: messageAnswer },
  facebookAddPage: { method: 'POST', path: '/:channelId/facebook/add-page', params: desk, body: platformBody, response: authorizationUrl },
  facebookPageReconnect: {
    method: 'POST',
    path: '/:channelId/facebook/:sourceId/reconnect',
    params: deskSource,
    body: platformBody,
    response: authorizationUrl,
  },
  facebookPageDisconnect: { method: 'POST', path: '/:channelId/facebook/:sourceId/disconnect', params: deskSource, response: messageAnswer },
  appStoreAddApps: { method: 'POST', path: '/:channelId/app-store/apps', params: desk, body: z.object({ applications: appStoreApplications }), response: z.object({ created: z.number(), reactivated: z.number(), added: z.number() }) },
  appStoreAppDisconnect: { method: 'POST', path: '/:channelId/app-store/apps/:sourceId/disconnect', params: deskSource, response: isActiveAnswer },
  appStoreAppReconnect: { method: 'POST', path: '/:channelId/app-store/apps/:sourceId/reconnect', params: deskSource, response: isActiveAnswer },
  appStoreCredentials: { method: 'POST', path: '/:channelId/app-store/credentials', params: desk, body: appStoreCredentialsBody, response: updatedCount },
  googlePlayAddApps: { method: 'POST', path: '/:channelId/google-play/apps', params: desk, body: z.object({ applications: googlePlayApplications }), response: z.object({ added: z.number() }) },
  googlePlayCredentials: { method: 'POST', path: '/:channelId/google-play/credentials', params: desk, body: googlePlayCredentialsBody, response: updatedCount },
  googlePlayAppDisconnect: { method: 'POST', path: '/:channelId/google-play/apps/:sourceId/disconnect', params: deskSource, response: messageAnswer },
  googlePlayAppReconnect: { method: 'POST', path: '/:channelId/google-play/apps/:sourceId/reconnect', params: deskSource, response: messageAnswer },
  /** Another brand account on an X desk, with the desk's app keys. */
  xAddAccount: { method: 'POST', path: '/:channelId/x/add-account', params: desk, body: xAccountAuthBody, response: xAuthorization },
  /** Replaces the desk's X app keys on every account that uses the app (POST: the load balancer rejects PUT). */
  xAppKeys: { method: 'POST', path: '/:channelId/x/app-keys', params: desk, body: xAppKeysBody, response: messageAnswer },
  /** Per-account status for desk settings: flags only, never key material. */
  xAccounts: { method: 'GET', path: '/:channelId/x/accounts', params: desk, response: xAccountsAnswer },
  /** Unlocks the account's XChat keys with its passcode (used once, never stored). */
  xchatEnable: {
    method: 'POST',
    path: '/:channelId/x/:sourceId/xchat',
    params: deskSource,
    body: z.object({ passcode: z.string().min(1).max(128) }),
    response: xchatAnswer,
  },
  /** Forgets the stored XChat keys (POST: the load balancer rejects DELETE). */
  xchatDisable: { method: 'POST', path: '/:channelId/x/:sourceId/xchat/disable', params: deskSource, response: xchatAnswer },
  /** Re-authorizes one account, with the desk's app keys. */
  xAccountReconnect: { method: 'POST', path: '/:channelId/x/:sourceId/reconnect', params: deskSource, body: xAccountAuthBody, response: xAuthorization },
  xAccountDisconnect: { method: 'POST', path: '/:channelId/x/:sourceId/disconnect', params: deskSource, response: messageAnswer },
});
