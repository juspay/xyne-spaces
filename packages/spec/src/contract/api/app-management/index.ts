import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { CommandAccessibility, CommandType } from '../../enums.js';
import { channel } from './channel/index.js';
import { installed } from './installed/index.js';
import { incomingWebhooks } from './incoming-webhooks/index.js';
import { permissions } from './permissions/index.js';

const dateish = z.union([z.date(), z.string()]);
const appId = z.object({ appId: z.string().min(1, 'App ID is required').trim() });
const commandTypeQuery = z.object({ commandType: z.nativeEnum(CommandType) });
/** An app's slash command. Also answered by /app-management/channel/:channelId/commands: keep the copies alike. */
const appCommand = z.object({
  id: z.string(),
  appId: z.string(),
  /** The tenant the command belongs to: the stored row has it, and main has always answered it. */
  workspaceId: z.string().optional(),
  commandName: z.string(),
  description: z.string(),
  commandType: z.nativeEnum(CommandType),
  commandAccessibility: z.nativeEnum(CommandAccessibility),
  isForThread: z.boolean().nullable().optional(),
  isForChat: z.boolean().nullable().optional(),
  createdAt: dateish,
  updatedAt: dateish,
});

/** An app, as stored (its signing secret is returned to its creator on create; see `signing-secret`). */
const appRow = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  createdAt: dateish,
  updatedAt: dateish,
  createdBy: z.string(),
  workspaceId: z.string(),
  webhookUrl: z.string().nullable(),
  signingSecret: z.string(),
  version: z.number(),
  orgId: z.string(),
  scope: z.string(),
});

/** An app as the listings show it: the stored row without its signing secret (that is only returned on create). Times are epoch ms. */
const appListItem = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  createdBy: z.string(),
  workspaceId: z.string(),
  orgId: z.string(),
  scope: z.string(),
  version: z.number(),
  webhookUrl: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
/** One of the caller's workspace installs, with its app. The install's own signing secret is never returned. */
const installedAppListItem = z.object({
  id: z.string(),
  workspaceId: z.string(),
  appId: z.string(),
  userId: z.string(),
  webhookUrl: z.string().nullable(),
  version: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  app: appListItem.nullable(),
});
/** Newest first; a page starts after the (createdAt, id) of the last row of the previous one. */
const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(50),
  cursorCreatedAt: z.coerce.number().int().optional(),
  cursorId: z.string().optional(),
});

// ── App setup ───────────────────────────────────────────────────────────────

// ── Lookups ─────────────────────────────────────────────────────────────────
const commandAppId = z.object({ appId: z.string().min(1).trim() });
const upsertCommandBody = z.object({
  commandName: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9_-]+$/, 'Command name must be lowercase letters, numbers, underscores, or hyphens only')
    .trim(),
  description: z.string().min(1).max(200).trim(),
  commandType: z.nativeEnum(CommandType),
  commandAccessibility: z.nativeEnum(CommandAccessibility),
});

/**
 * `/app-management`: the dashboard side of Xyne Apps (app setup, installs, permissions, commands, incoming
 * webhooks), with a user's login. Kept out of `/apps`, which is the bot API: every `/api/apps` request goes
 * through the ingress transit proxy, which only handles bot traffic. `/:appId/commands` last: it must not
 * capture a literal path above. Key order is the mount order.
 */
export const appManagement = route('/app-management', {
  create: {
    method: 'POST',
    path: '/create',
    body: z.object({
      name: z.string().min(1, 'App name cannot be empty').trim(),
      description: z.string().trim().optional(),
    }),
    response: appRow,
  },
  /** Apps of the caller's own org (scope ORG), newest first. */
  listOrg: { method: 'GET', path: '/list/org', query: listQuery, response: z.object({ apps: z.array(appListItem) }) },
  /** GLOBAL (marketplace) apps of every org, newest first. */
  listMarketplace: { method: 'GET', path: '/list/marketplace', query: listQuery, response: z.object({ apps: z.array(appListItem) }) },
  /** The installs in the caller's workspace, newest first, each with its app. */
  listInstalled: { method: 'GET', path: '/list/installed', query: listQuery, response: z.object({ installedApps: z.array(installedAppListItem) }) },
  /** Edit the app template: its creator only. Bumps the version so installs see an Update prompt. */
  update: {
    method: 'POST',
    path: '/update/:appId',
    params: appId,
    body: z.object({
      name: z.string().optional(),
      description: z.string().optional(),
      webhookUrl: z.string().optional(),
    }),
    response: appListItem,
  },
  install: { method: 'POST', path: '/install/:appId', params: appId, response: z.object({ jwtToken: z.string() }) },
  promote: { method: 'POST', path: '/promote/:appId', params: appId, response: appRow },
  configureWebhook: {
    method: 'POST',
    path: '/configureWebhook/:appId',
    params: appId,
    body: z.object({ webhookUrl: z.string().url('Invalid webhook URL format').min(1, 'Webhook URL is required').trim() }),
    response: z.object({ message: z.string(), webhookUrl: z.string().nullable() }),
  },
  regenerateJwt: { method: 'POST', path: '/regenerate-jwt/:appId', params: appId, response: z.object({ jwtToken: z.string() }) },
  signingSecret: { method: 'POST', path: '/signing-secret/:appId', params: appId, response: z.object({ signingSecret: z.string() }) },
  botChannels: {
    method: 'GET',
    path: '/bot-channels/:appId',
    params: appId,
    response: z.object({ channels: z.array(z.object({ id: z.string(), name: z.string(), visibility: z.string(), projectId: z.string() })) }),
  },
  projectBoards: {
    method: 'GET',
    path: '/project-boards/:projectId',
    params: z.object({ projectId: z.string().min(1, 'Project ID is required').trim() }),
    response: z.object({ boards: z.array(z.object({ id: z.string(), name: z.string(), projectId: z.string() })) }),
  },
  /** Org ids → org names, for app attribution (the client only syncs its own org). */
  orgNames: {
    method: 'POST',
    path: '/org-names',
    body: z.object({ orgIds: z.array(z.string()) }),
    response: z.object({ orgNames: z.record(z.string(), z.string()) }),
  },
  /** Multipart, one file `picture` (JPG, PNG or WebP, at most 5MB): the picture of the app's bot in this workspace. */
  uploadPicture: {
    method: 'POST',
    path: '/upload-picture/:appId',
    params: appId,
    /** No text fields: the multipart form carries only the `picture` file. */
    body: z.object({}),
    response: z.object({ picture: z.string() }),
  },
  /**
   * A user's click on an app's message action: answered at once, then forwarded to `actionableUrl`
   * (a PR check runs in-process) and the message's action marked actioned. Fields of the wrong type
   * count as missing (400), as before.
   */
  chatAction: {
    method: 'POST',
    path: '/chat/action',
    body: z.object({
      actionId: z.unknown().optional(),
      actionableUrl: z.unknown().optional(),
      context: z.unknown().optional(),
      messageId: z.unknown().optional(),
      conversationId: z.unknown().optional(),
    }),
    response: z.object({ success: z.literal(true) }),
  },
  installed,
  incomingWebhooks,
  permissions,
  channel,
  commands: {
    method: 'GET',
    path: '/:appId/commands',
    params: commandAppId,
    query: commandTypeQuery,
    response: z.array(appCommand),
  },
  commandsCreate: {
    method: 'POST',
    path: '/:appId/commands',
    params: commandAppId,
    body: upsertCommandBody,
    response: appCommand,
  },
  commandsUpdate: {
    method: 'PUT',
    path: '/:appId/commands',
    params: commandAppId,
    body: upsertCommandBody,
    response: appCommand,
  },
  commandsDelete: {
    method: 'DELETE',
    path: '/:appId/commands/:commandName',
    params: z.object({ appId: z.string().min(1).trim(), commandName: z.string().min(1).trim() }),
    query: commandTypeQuery,
    response: z.object({ message: z.literal('Deleted') }),
  },
});
