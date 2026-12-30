import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { SlackDeskTriggerMode } from '../../../enums.js';

const dateish = z.union([z.date(), z.string()]);

// `/slack-desk` (integrationsSlackDeskRouter), moved out of integrations/: its contracts and its own copies of the schemas.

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
const deskReplyBody = z.object({ body: unreadableString().optional(), attachmentIds: z.array(z.string()).optional() });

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

/** `/integrations/slack-desk`: a desk fed by Slack channels. Key order is the mount order. */
export const integrationsSlackDesk = route('/slack-desk', {
  channels: { method: 'GET', path: '/channels', response: z.object({
      channels: z.array(z.object({ alreadyConnected: z.boolean(), id: z.string(), name: z.string(), is_private: z.boolean(), num_members: z.number() })),
    }) },
  users: { method: 'GET', path: '/users', response: z.object({ users: z.array(z.object({ id: z.string(), name: z.string(), displayName: z.string(), avatar: z.string() })) }) },
  channelSlack: { method: 'GET', path: '/channels/:channelId/slack', params: channelId, response: z.object({
      slackChannels: z.array(z.object({ sourceId: z.string(), slackChannelId: z.string().nullable() })),
      triggerMode: z.nativeEnum(SlackDeskTriggerMode),
    }) },
  triggerMode: {
    method: 'POST',
    path: '/channels/:channelId/slack/trigger-mode',
    params: channelId,
    body: z.object({ triggerMode: z.nativeEnum(SlackDeskTriggerMode) }),
    response: z.object({ triggerMode: z.nativeEnum(SlackDeskTriggerMode) }),
  },
  connectChannel: {
    method: 'POST',
    path: '/channels/:channelId/slack',
    params: channelId,
    body: z.object({ slackChannelId: z.string().trim().min(1) }),
    response: z.object({ slackChannel: z.object({ sourceId: z.string(), slackChannelId: z.string() }) }),
  },
  reply: { method: 'POST', path: '/:conversationId/reply', params: conversationId, body: deskReplyBody, sourceToDerived: { body: {} }, response: z.object({ ...deskReplyResult, slackTs: z.string() }) },
  disconnect: {
    method: 'POST',
    path: '/:channelId/disconnect',
    params: channelId,
    body: z.object({ slackChannelId: z.string().trim().min(1).optional() }),
    response: messageAnswer,
  },
});
