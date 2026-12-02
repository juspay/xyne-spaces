import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { SlackDeskTriggerMode } from '../../../zero/types.js';

const dateish = z.union([z.date(), z.string()]);
/** The new email channel's settings (`name` and `projectId` are required, checked by the controller). */
const emailChannelConnectFields = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  visibility: z.string().optional(),
  projectId: z.string().optional(),
  assigneeUserGroupId: z.string().optional(),
  boardId: z.string().optional(),
  /** `'electron'` or web. */
  platform: z.string().optional(),
});
/** A `.../init` answer: the provider's consent URL. */
const oauthAuthUrl = z.object({ authUrl: z.string() });
/** The provider's redirect back (Google and Microsoft send these). */
const oauthCallbackQuery = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() });
/** Just the platform (`'electron'` or web). */
const oauthPlatformFields = z.object({ platform: z.string().optional() });
/** The platform and where in the app to come back to (kept only when it is a safe app path). */
const oauthReturnFields = z.object({ platform: z.string().optional(), returnPath: z.string().optional() });

// `/google` (integrationsGoogleRouter), moved out of integrations/: its contracts and its own copies of the schemas.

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
// The other social media routes are untyped.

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
  subject: z.string(),
  body: z.string(),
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
/** App Store / Google Play bodies, checked by the handlers' own schemas (with their own 400 answers). */
const storeBody = z.record(z.string(), z.unknown());

// ─── Meta's data deletion (public: Meta calls them; the signed_request signature is checked by the handler) ──

/** `/integrations/google`: Gmail / Docs OAuth. The admin routes are untyped. */
// Gmail admin maintenance: `dryRun` / `overwrite` are `true` in the query string (`?dryRun=true`)
// or the body (`{ "dryRun": true }`); anything else is false. A failure answers 500 `{ success: false, error }`.
const adminFlags = z.object({ dryRun: z.unknown().optional(), overwrite: z.unknown().optional() });
const adminSkipped = z.array(z.object({ name: z.string(), reason: z.string() }));

export const integrationsGoogle = route('/google', {
  /** Gives every active Gmail source a starting sync cursor (backfill admins only). */
  seedSyncCursors: {
    method: 'POST',
    path: '/admin/seed-sync-cursors',
    query: adminFlags,
    body: adminFlags,
    response: z.object({
      success: z.literal(true),
      dryRun: z.boolean(),
      overwrite: z.boolean(),
      seeded: z.array(z.object({ name: z.string(), from: z.string().nullable(), to: z.string() })),
      skipped: adminSkipped,
    }),
  },
  /** Creates the shared Pub/Sub subscription if missing and deletes the per-source ones. Idempotent. */
  migrateToSharedSub: {
    method: 'POST',
    path: '/admin/migrate-to-shared-sub',
    query: z.object({ dryRun: z.unknown().optional() }),
    body: z.object({ dryRun: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      dryRun: z.boolean(),
      sharedSubscriptionName: z.string(),
      sharedSubscriptionCreated: z.boolean(),
      oldSubscriptionsDeleted: z.array(z.string()),
      oldSubscriptionsSkipped: adminSkipped,
    }),
  },
  /** The consent URL for a new Gmail email channel. */
  connectInit: {
    method: 'POST',
    path: '/connect/init',
    body: emailChannelConnectFields,
    response: oauthAuthUrl,
  },
  /** Sends the browser to Google's consent for a new Gmail email channel. */
  connect: {
    method: 'GET',
    path: '/connect',
    query: emailChannelConnectFields,
    redirect: true,
    response: z.never(),
  },
  /** The consent URL for the workspace's shared mailbox (xyne.desk@<domain>). */
  connectWorkspaceInit: {
    method: 'POST',
    path: '/connect/workspace/init',
    body: oauthPlatformFields,
    response: oauthAuthUrl,
  },
  /** Sends the browser to Google's consent for the workspace's shared mailbox. */
  connectWorkspace: {
    method: 'GET',
    path: '/connect/workspace',
    query: oauthPlatformFields,
    redirect: true,
    response: z.never(),
  },
  /** The consent URL for the channel-email workspace mailbox. */
  connectChannelEmailWorkspaceInit: {
    method: 'POST',
    path: '/connect/channel-email-workspace/init',
    body: oauthReturnFields,
    response: oauthAuthUrl,
  },
  /** Sends the browser to Google's consent for the channel-email workspace mailbox. */
  connectChannelEmailWorkspace: {
    method: 'GET',
    path: '/connect/channel-email-workspace',
    query: oauthReturnFields,
    redirect: true,
    response: z.never(),
  },
  /** The consent URL for the caller's recording email (needs a safe `returnPath`). */
  connectRecordingEmailInit: {
    method: 'POST',
    path: '/connect/recording-email/init',
    body: oauthReturnFields,
    response: oauthAuthUrl,
  },
  /** The consent URL for the caller's recording Google Docs (needs a safe `returnPath`). */
  connectRecordingDocInit: {
    method: 'POST',
    path: '/connect/recording-doc/init',
    body: oauthReturnFields,
    response: oauthAuthUrl,
  },
  /** Google's redirect back for every flow above: stores the grant, then back to the app. */
  authCallback: {
    method: 'GET',
    path: '/auth/callback',
    query: oauthCallbackQuery,
    redirect: true,
    response: z.never(),
  },
});
