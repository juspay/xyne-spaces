import { defineAuth, route } from '../enc-contracts/api-route.js';
import { apps } from './apps/index.js';
import { activityAliases } from './activity-aliases/index.js';
import { clientEvents } from './client-events/index.js';
import { emojis } from './emojis/index.js';
import { analytics } from './analytics/index.js';
import { notifications } from './notifications/index.js';
import { messages } from './messages/index.js';
import { organizations } from './organizations/index.js';
import { cacConfig } from './cac-config/index.js';
import { subTickets } from './sub-tickets/index.js';
import { conversationLabels } from './conversation-labels/index.js';
import { channels } from './channels/index.js';
import { dailyBrief } from './daily-brief/index.js';
import { xyneAi } from './xyne-ai/index.js';
import { users } from './users/index.js';
import { userManagement } from './user-management/index.js';
import { collections } from './collections/index.js';
import { calls } from './calls/index.js';
import { attachments } from './attachments/index.js';
import { email } from './email/index.js';
import { voiceInput } from './voice-input/index.js';
import { ticketReports } from './ticket-reports/index.js';
import { bots } from './bots/index.js';
import { notionMigration } from './notion-migration/index.js';
import { callLobby } from './call-lobby/index.js';
import { queues } from './queues/index.js';
import { admin } from './admin/index.js';
import { auditLogs } from './audit-logs/index.js';
import { transit } from './transit/index.js';
import { encryption } from './encryption/index.js';
import { mettle } from './mettle/index.js';
import { invitations } from './invitations/index.js';
import { linkPreview } from './link-preview/index.js';
import { searchMetrics } from './search-metrics/index.js';
import { merchants } from './merchants/index.js';

/**
 * The API: every typed REST route, as a tree that mirrors the URL and the folders of this
 * directory (one folder per hop). Mounted under `/api`: `api.apps.channel.info` is
 * `GET /api/apps/channel/info`. Each folder's index.ts holds its contracts, written in front of
 * their names, and its nested routes.
 */
export const api = route('', {
  apps,
  activityAliases,
  clientEvents,
  emojis,
  analytics,
  notifications,
  messages,
  organizations,
  cacConfig,
  subTickets,
  conversationLabels,
  channels,
  dailyBrief,
  xyneAi,
  users,
  userManagement,
  collections,
  calls,
  attachments,
  email,
  voiceInput,
  ticketReports,
  bots,
  notionMigration,
  callLobby,
  queues,
  admin,
  auditLogs,
  transit,
  encryption,
  mettle,
  invitations,
  linkPreview,
  searchMetrics,
  merchants,
});

/**
 * The login every route needs: a session (`session`), a Xyne App's bot token (`app`), a
 * Slack-compatible bot token (`slack-app`), or none (`public`). One login may cover a whole
 * area, but never `public`: a public route says so itself. Every route must be covered (a
 * missing one is a type error); the backend reads each route's login from here.
 */
export const auth = defineAuth(api, {
  apps: {
    botChannels: 'session',
    calls: 'app',
    channel: {
      commands: 'session',
      deskChannelConfig: 'app',
      info: 'app',
      list: 'app',
      openDm: 'app',
      update: 'app',
    },
    chat: 'app',
    commands: 'session',
    commandsCreate: 'session',
    commandsDelete: 'session',
    commandsUpdate: 'session',
    configureWebhook: 'session',
    create: 'session',
    files: 'app',
    guests: 'app',
    incomingWebhooks: 'session',
    install: 'session',
    installed: 'session',
    orgNames: 'session',
    permissions: 'session',
    projectBoards: 'session',
    promote: 'session',
    regenerateJwt: 'session',
    signingSecret: 'session',
    slack: 'slack-app',
    ticket: 'app',
    user: 'app',
    usergroups: 'app',
  },
  activityAliases: 'session',
  clientEvents: 'session',
  emojis: 'session',
  analytics: 'session',
  notifications: 'session',
  messages: 'session',
  organizations: 'session',
  cacConfig: 'session',
  subTickets: 'session',
  conversationLabels: 'session',
  channels: 'session',
  dailyBrief: 'session',
  xyneAi: 'session',
  users: 'session',
  userManagement: 'session',
  collections: 'session',
  calls: 'session',
  attachments: 'session',
  email: 'session',
  voiceInput: 'session',
  ticketReports: 'session',
  bots: 'session',
  notionMigration: {
    oauthCallback: 'public',
    tokenImport: 'session',
    mine: 'session',
    job: 'session',
    approve: 'session',
  },
  callLobby: {
    resolveInternal: 'public',
    info: 'public',
    request: 'public',
    status: 'public',
    join: 'public',
    rejoin: 'public',
    sendMessage: 'public',
    messages: 'public',
    participants: 'public',
    recordingState: 'public',
  },
  queues: 'session',
  admin: 'session',
  auditLogs: 'session',
  transit: 'session',
  encryption: 'session',
  mettle: 'session',
  invitations: {
    accept: 'public',
  },
  linkPreview: 'session',
  searchMetrics: 'session',
  merchants: 'session',
});
