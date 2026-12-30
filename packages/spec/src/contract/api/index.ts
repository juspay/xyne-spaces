// Entry point of the public API's route contracts (mounted under /api). One folder per URL segment;
// each folder's index.ts holds its routes. Internal service routes are in ../internal-api.
import { defineAuth, defineRouteNames, route } from '../../core/api-route.js';
import { apps } from './apps/index.js';
import { appManagement } from './app-management/index.js';
import { clawAgents } from './claw-agents/index.js';
import { workflowsV2 } from './workflows-v2/index.js';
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
import { conversations } from './conversations/index.js';
import { dailyBrief } from './daily-brief/index.js';
import { health } from './health/index.js';
import { connectApprovals } from './connect-approvals/index.js';
import { lotusConfig } from './lotus-config/index.js';
import { activity } from './activity/index.js';
import { bots } from './bots/index.js';
import { zero } from './zero/index.js';
import { boards } from './boards/index.js';
import { projects } from './projects/index.js';
import { userActivation } from './user-activation/index.js';
import { userActivity } from './user-activity/index.js';
import { userAssignmentState } from './user-assignment-state/index.js';
import { userGroups } from './user-groups/index.js';
import { forms } from './forms/index.js';
import { deskMetrics } from './desk-metrics/index.js';
import { deskReport } from './desk-report/index.js';
import { ai } from './ai/index.js';
import { summarize } from './summarize/index.js';
import { users } from './users/index.js';
import { userManagement } from './user-management/index.js';
import { calendar } from './calendar/index.js';
import { invitations } from './invitations/index.js';
import { userSkills } from './user-skills/index.js';
import { scheduledMessages } from './scheduled-messages/index.js';
import { searchFeedback } from './search-feedback/index.js';
import { email } from './email/index.js';
import { tags } from './tags/index.js';
import { automations } from './automations/index.js';
import { csat } from './csat/index.js';
import { drive } from './drive/index.js';
import { integrations } from './integrations/index.js';
import { test } from './test/index.js';
import { sdk } from './sdk/index.js';
import { sdkRetired } from './sdk/retired/index.js';
import { auth as authArea } from './auth/index.js';
import { authV2 } from './auth-v2/index.js';
import { channelsDesks } from './channels-desks/index.js';
import { proactivity } from './proactivity/index.js';
import { knowledge } from './knowledge/index.js';
import { commitsAnalyze } from './commits-analyze/index.js';
import { customInstruction } from './custom-instruction/index.js';
import { analyticsQuery } from './analytics-query/index.js';
import { xyneAi } from './xyne-ai/index.js';
import { collections } from './collections/index.js';
import { calls } from './calls/index.js';
import { meet } from './meet/index.js';
import { attachments } from './attachments/index.js';
import { voiceInput } from './voice-input/index.js';
import { tts } from './tts/index.js';
import { ticketReports } from './ticket-reports/index.js';
import { notionMigration } from './notion-migration/index.js';
import { callLobby } from './call-lobby/index.js';
import { queues } from './queues/index.js';
import { admin } from './admin/index.js';
import { auditLogs } from './audit-logs/index.js';
import { transit } from './transit/index.js';
import { encryption } from './encryption/index.js';
import { encryptionManifest } from './encryption-manifest/index.js';
import { drafts } from './drafts/index.js';
import { linkPreview } from './link-preview/index.js';
import { searchMetrics } from './search-metrics/index.js';
import { merchants } from './merchants/index.js';
import { tickets } from './tickets/index.js';
import { vespaSearch } from './vespa-search/index.js';
import { memory } from './memory/index.js';
import { canvas } from './canvas/index.js';
import { externalSourceSync } from './external-source-sync/index.js';
import { sdlc } from './sdlc/index.js';
import { internal } from './internal/index.js';
import { webhooks } from './webhooks/index.js';
import { livekit } from './livekit/index.js';
import { automationWebhooks } from './automation-webhooks/index.js';
// import { joinRequests } from './join-requests/index.js';
// import { community } from './community/index.js';
import { ysweet } from './ysweet/index.js';
import { formFieldValues } from './form-field-values/index.js';
import { officeConversion } from './office-conversion/index.js';
import { flow } from './flow/index.js';

/**
 * The API: every typed REST route, as a tree that mirrors the URL and the folders of this
 * directory (one folder per hop). Mounted under `/api`: `api.apps.channel.info` is
 * `GET /api/apps/channel/info`. Each folder's index.ts holds its contracts, written in front of
 * their names, and its nested routes.
 */
export const api = route('', {
  apps,
  appManagement,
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
  conversations,
  dailyBrief,
  health,
  connectApprovals,
  lotusConfig,
  activity,
  bots,
  zero,
  boards,
  projects,
  userActivation,
  userActivity,
  userAssignmentState,
  userGroups,
  forms,
  deskMetrics,
  deskReport,
  ai,
  summarize,
  users,
  userManagement,
  calendar,
  invitations,
  userSkills,
  scheduledMessages,
  searchFeedback,
  email,
  tags,
  automations,
  csat,
  drive,
  integrations,
  test,
  sdk,
  sdkRetired,
  auth: authArea,
  authV2,
  channelsDesks,
  proactivity,
  knowledge,
  commitsAnalyze,
  customInstruction,
  analyticsQuery,
  xyneAi,
  collections,
  calls,
  attachments,
  voiceInput,
  tts,
  ticketReports,
  notionMigration,
  callLobby,
  queues,
  admin,
  auditLogs,
  transit,
  encryption,
  encryptionManifest,
  drafts,
  linkPreview,
  searchMetrics,
  merchants,
  tickets,
  vespaSearch,
  memory,
  canvas,
  meet,
  externalSourceSync,
  sdlc,
  internal,
  webhooks,
  livekit,
  automationWebhooks,
  // joinRequests,
  // community,
  ysweet,
  formFieldValues,
  officeConversion,
  flow,
  clawAgents,
  workflowsV2,
});

/** Every route's name, its path in `api` (`tickets.bulkTags`): what the manifest rules name it by. */
export const routeNames = defineRouteNames(api);

/**
 * The login every route needs: a session (`session`), a Xyne App's bot token (`app`), a
 * Slack-compatible bot token (`slack-app`), or none (`public`). One login may cover a whole
 * area, but never `public`: a public route says so itself. Every route must be covered (a
 * missing one is a type error); the backend reads each route's login from here.
 */
export const auth = defineAuth(api, {
  // The bot API: a bot token, through the ingress transit proxy (every /api/apps request goes through it).
  apps: {
    calls: 'app',
    channel: 'app',
    chat: 'app',
    email: 'app',
    files: 'app',
    guests: 'app',
    slack: 'slack-app',
    ticket: 'app',
    user: 'app',
    usergroups: 'app',
    // Incoming webhooks: no login, the URL's secret is checked against the app's stored webhooks.
    webhooks: {
      sentinel: 'public',
      sns: 'public',
      pingdom: 'public',
      gcp: 'public',
      hubspot: 'public',
      incoming: 'public',
    },
    workflows: 'app',
  },
  // The dashboard side of Xyne Apps: a user's login, never through the transit proxy.
  appManagement: 'session',
  activityAliases: 'session',
  clientEvents: 'session',
  emojis: 'session',
  analytics: 'session',
  notifications: 'session',
  messages: { claw: 'app', reactions: 'session' },
  organizations: 'session',
  cacConfig: 'session',
  subTickets: 'session',
  conversationLabels: 'session',
  channels: {
    claw: 'app',
    create: 'session',
    checkDuplicate: 'session',
    search: 'session',
    memberCounts: 'session',
    publishTargets: 'session',
    connectedEmail: 'session',
    emailAlias: 'session',
    vespaParticipants: 'session',
    members: 'session',
    canLinkBoards: 'session',
    shareAgentStatus: 'session',
    shareAgentConversation: 'session',
    createConversation: 'session',
    tagsConfig: 'session',
    desk: 'session',
    metrics: 'session',
    classification: 'session',
    priorityClassification: 'session',
    aiRetrigger: 'session',
  },
  conversations: {
    claw: 'app',
    threads: 'session',
    approveReplyDraft: 'session',
    declineReplyDraft: 'session',
    recentVisited: 'session',
    message: 'session',
    byMessage: 'session',
    agentProgress: 'session',
    agentCancel: 'session',
  },
  dailyBrief: 'session',
  connectApprovals: 'session',
  health: {
    details: 'session',
    health: 'public',
    liveness: 'public',
    readiness: 'public',
  },
  lotusConfig: 'session',
  activity: { claw: 'app', log: 'session' },
  bots: 'session',
  zero: 'session',
  boards: { claw: 'app', create: 'session' },
  projects: { claw: 'app', create: 'session' },
  userActivation: 'session',
  userActivity: 'session',
  userAssignmentState: 'session',
  userGroups: 'session',
  forms: 'session',
  deskMetrics: { claw: 'app', aggregate: 'session', desks: 'session' },
  deskReport: 'session',
  ai: 'session',
  summarize: 'session',
  users: {
    claw: 'app',
    list: 'session',
    dms: 'session',
    createDm: 'session',
    search: 'session',
    guests: 'session',
    revokeGuestAccess: 'session',
    myAffinity: 'session',
    calendarVisibility: 'session',
    get: 'session',
    saveQuestionnaire: 'session',
    uploadPicture: 'session',
    removePicture: 'session',
    uploadVoiceSignature: 'session',
    deleteVoiceSignature: 'session',
    dmHistoryPreview: 'session',
    addDmParticipants: 'session',
    picture: 'session',
  },
  userManagement: 'session',
  calendar: {
    oauth: {
      googleCallback: 'public',
      init: 'session',
      microsoftCallback: 'public',
    },
    sync: 'session',
    watch: 'session',
    // The provider's notification is checked against the stored subscription.
    webhooks: {
      googleCalendar: 'public',
      microsoftCalendar: 'public',
    },
  },
  invitations: {
    approve: 'session',
    create: 'session',
    pendingApprovals: 'session',
    reject: 'session',
    verify: 'public',
    accept: 'public',
  },
  userSkills: 'session',
  scheduledMessages: 'session',
  searchFeedback: 'session',
  email: {
    claw: 'app',
    composeEmail: 'session',
    contacts: 'session',
    people: 'session',
    channelPeople: 'session',
    clawAgents: 'session',
    autoDraftTranscript: 'session',
    autoDraftContinue: 'session',
    uploadAttachments: 'session',
    uploadComposeAttachments: 'session',
    demerge: 'session',
    reply: 'session',
  },
  tags: 'session',
  automations: {
    claw: 'app',
    schemaOperators: 'session',
    uploadAttachment: 'session',
    releaseAttachment: 'session',
    schemaTriggers: 'session',
    schemaTrigger: 'session',
    schemaSteps: 'session',
    schemaStep: 'session',
    validate: 'session',
    createDeskLabelRules: 'session',
    listDeskLabelRules: 'session',
    startDeskLabelRuleBackfill: 'session',
    deskLabelRuleBackfill: 'session',
    setDeskLabelRuleStatus: 'session',
    create: 'session',
    list: 'session',
    get: 'session',
    versions: 'session',
    update: 'session',
    submit: 'session',
    delete: 'session',
    clawAgents: 'session',
    runs: 'session',
    run: 'session',
    webhook: 'session',
    issueWebhook: 'session',
  },
  csat: {
    form: 'public',
    record: 'public',
    recordExternal: 'public',
  },
  drive: {
    googleCallback: 'public',
    googleInit: 'session',
  },
  integrations: {
    appDesk: 'session',
    desk: 'session',
    google: {
      authCallback: 'public',
      connect: 'session',
      connectChannelEmailWorkspace: 'session',
      connectChannelEmailWorkspaceInit: 'session',
      connectInit: 'session',
      connectRecordingDocInit: 'session',
      connectRecordingEmailInit: 'session',
      connectWorkspace: 'session',
      connectWorkspaceInit: 'session',
      seedSyncCursors: 'session',
    },
    microsoft: {
      callback: 'public',
      connect: 'session',
      connectChannelEmailWorkspace: 'session',
      connectChannelEmailWorkspaceInit: 'session',
      connectInit: 'session',
      connectWorkspace: 'session',
      connectWorkspaceInit: 'session',
    },
    slackDesk: 'session',
    slackUser: {
      callback: 'public',
      connect: 'session',
      disconnect: 'session',
      status: 'session',
    },
    socialMedia: {
      appStoreAddApps: 'session',
      appStoreAppDisconnect: 'session',
      appStoreAppReconnect: 'session',
      appStoreConnect: 'session',
      appStoreCredentials: 'session',
      facebookAddPage: 'session',
      facebookDataDeletion: 'public',
      facebookDataDeletionStatus: 'public',
      facebookOAuthCallback: 'public',
      facebookOAuthStart: 'session',
      facebookPageDisconnect: 'session',
      facebookPageReconnect: 'session',
      googlePlayAddApps: 'session',
      googlePlayAppDisconnect: 'session',
      googlePlayAppReconnect: 'session',
      googlePlayConnect: 'session',
      googlePlayCredentials: 'session',
      instagramAccountDisconnect: 'session',
      instagramAccountReconnect: 'session',
      instagramAddAccount: 'session',
      instagramDataDeletion: 'public',
      instagramDataDeletionStatus: 'public',
      instagramDeskDisconnect: 'session',
      instagramDeskReconnect: 'session',
      instagramOAuthCallback: 'public',
      instagramOAuthStart: 'session',
      socialMediaCustomerHistory: 'session',
      socialMediaDisconnect: 'session',
      socialMediaReply: 'session',
      socialMediaSync: 'session',
      xAccountDisconnect: 'session',
      xAccountReconnect: 'session',
      xAccounts: 'session',
      xAddAccount: 'session',
      xAppKeys: 'session',
      xchatDisable: 'session',
      xchatEnable: 'session',
      xOAuthCallback: 'public',
      xOAuthCallbackUrl: 'session',
      xOAuthStart: 'session',
    },
    workspaceDesk: 'session',
    telephony: 'session',
  },
  test: {
    channelParticipants: 'public',
    login: 'public',
    logout: 'public',
  },
  sdk: {
    authSso: {
      approve: 'session',
      consent: 'public',
      status: 'session',
      init: 'public',
      poll: 'public',
      refresh: 'public',
      logout: 'public',
    },
    health: 'public',
    version: 'public',
  },
  sdkRetired: {
    v1Query: 'public',
    v1Mutate: 'public',
    v2Query: 'public',
    v2Mutate: 'public',
  },
  auth: {
    // createOrg: 'public',
    createWorkspace: 'session',
    exchange: 'public',
    exchangeElectron: 'public',
    login: 'public',
    loginWorkspace: 'public',
    logout: 'session',
    logoutGet: 'session',
    me: 'session',
    permissions: 'session',
    refreshSession: 'public',
    roles: 'session',
    switchWorkspace: 'session',
    validate: 'session',
    workspaces: 'session',
  },
  authV2: {
    callback: 'public',
    emailChangePassword: 'session',
    emailForgotPassword: 'public',
    emailLogin: 'public',
    emailResetPassword: 'public',
    exchangeElectron: 'public',
    exchangeMobile: 'public',
    login: 'public',
    logout: 'session',
    me: 'session',
    microsoftCallback: 'public',
    microsoftExchangeMobile: 'public',
    microsoftLogin: 'public',
    providers: 'public',
    validate: 'session',
  },
  channelsDesks: 'session',
  proactivity: 'session',
  knowledge: 'session',
  commitsAnalyze: 'session',
  customInstruction: 'session',
  analyticsQuery: 'session',
  xyneAi: 'session',
  collections: {
    claw: 'app',
    accessible: 'session',
    items: 'session',
    search: 'session',
    upload: 'session',
    uploadToBrain: 'session',
    uploadDriveLink: 'session',
    driveImportStatus: 'session',
  },
  calls: {
    claw: 'app',
    admin: 'session',
    series: 'session',
    schedule: 'session',
    recordings: 'session',
    backgrounds: 'session',
    chat: 'session',
    user: 'session',
    initiate: 'session',
    join: 'session',
    call: 'session',
    backgroundImage: 'session',
    downloadTranscript: 'session',
    downloadRecording: 'session',
    downloadCallRecording: 'session',
    saveWhiteboard: 'session',
  },
  attachments: { claw: 'app', upload: 'session', stream: 'session', download: 'session', thumbnail: 'session' },
  voiceInput: 'session',
  tts: 'session',
  ticketReports: 'session',
  notionMigration: {
    oauthCallback: 'public',
    combinedImport: 'session',
    mine: 'session',
    job: 'session',
    channels: 'session',
    channelFolders: 'session',
    approve: 'session',
    cancel: 'session',
  },
  // The call lobby's guests: no account, through the ingress transit proxy, which encrypts for them.
  callLobby: 'guest',
  queues: 'session',
  admin: 'session',
  auditLogs: 'session',
  transit: 'session',
  encryption: 'session',
  encryptionManifest: 'session',
  drafts: 'session',
  linkPreview: 'session',
  searchMetrics: 'session',
  merchants: 'session',
  tickets: { claw: 'app', kanban: 'session', flowRunExport: 'session', workflowMetrics: 'session', actions: 'session', create: 'session', update: 'session', emails: 'session', releaseReport: 'session', canvas: 'session' },
  meet: 'sam-service',
  // The ingest webhook is called by the providers: no login; the source's own check (ingestSourceAuth) runs instead.
  externalSourceSync: { sources: 'session', refetch: 'session', ingestCheck: 'public', ingest: 'public' },
  memory: {
    claw: 'app',
    search: 'session',
    index: 'session',
    replaceSession: 'session',
    sessionHistory: 'session',
    deleteSessions: 'session',
    vespaMemory: 'session',
    update: 'session',
    delete: 'session',
  },
  vespaSearch: { claw: 'app', brainLink: 'session', search: 'session', intent: 'session', schema: 'session' },
  sdlc: 'session',
  canvas: {
    claw: 'app',
    open: 'session',
    key: 'session',
    labelSuggestions: 'session',
    labels: 'session',
    addLabels: 'session',
    removeLabels: 'session',
    mentions: 'session',
    saveVersion: 'session',
    versionContent: 'session',
    markdown: 'session',
    updateMarkdown: 'session',
    upload: 'session',
    create: 'session',
  },
  // Each webhook checks its sender itself (HMAC signature, LiveKit token, URL secret).
  webhooks: {
    githubWorkspace: 'public',
    bitbucket: 'public',
    qaAlerts: 'public',
  },
  livekit: {
    webhook: 'public',
  },
  automationWebhooks: {
    trigger: 'public',
  },
  // Disabled: invitation is the only way to join an organisation and a workspace.
  // // Joining: the requester is found by the handler (pending-login or workspace JWT cookie), 401 without one.
  // joinRequests: {
    // list: 'session',
    // request: 'public',
    // review: 'session',
  // },
  // community: {
    // joinRequests: 'session',
    // join: 'public',
    // review: 'session',
  // },
  ysweet: {
    validate: 'ysweet-token',
  },
  formFieldValues: 'session',
  officeConversion: 'session',
  flow: 'session',
  // claw-auth's signed service assertion (claw/serviceAuth.ts); the user routes take the session.
  // The Claw user binding is claw-auth calling on the user's own session: a session login, and the
  // controller's access check is claw-auth's assertion (clawService).
  // @xyne/workflow-sdk's routes: the dashboard's session, except the providers' webhooks (no login;
  // the package checks each webhook's own signature over the raw body).
  workflowsV2: {
    // Claw's tools: its user door, or a Claw agent's own token (the controllers' access check refuses any other app).
    claw: 'app',
    workflows: 'session',
    executions: 'session',
    analytics: 'session',
    schema: 'session',
    credentials: 'session',
    maintenance: 'session',
    webhooks: { handshake: 'public', receive: 'public' },
    sharing: 'session',
  },
  clawAgents: {
    appToken: 'claw-service',
    users: 'claw-service',
    user: 'claw-service',
    groups: 'claw-service',
    passkeyVouch: 'session',
    webOrigin: 'session',
    clawUserBinding: 'claw-session',
    botNote: 'claw-session',
    shareCollections: 'claw-session',
  },
  internal: {
    // Each controller's access check is the login: claw-auth's service assertion (clawService).
    sdlc: {
      agent: {
        // repositoryContext: 'public', DISABLED: re-enable with its contract.
        hubKnowledge: 'public',
        hubSkill: 'public',
        // registered: 'public', DISABLED: re-enable with its contract.
      },
    },
    transitProxy: {
      verifyToken: 'app',
      // Checks the proxy header itself; infra lets only the proxies reach it.
      clientManifest: 'public',
    },
    // The controllers' access checks: claw-auth's service assertion (clawService), or the encryption
    // service's (encryptionService) for the transit key routes.
    // twinReplyDraft: 'public', DISABLED (go-live fa30d7-10): re-enable with its contract.
    clawCanvasKey: 'public',
    conversationAccess: 'public',
    // autodraftCallback: 'public', DISABLED (go-live fa30d7-10): re-enable with its contract.
    // deskReportCallback: 'public', DISABLED (go-live fa30d7-10): re-enable with its contract.
    // deskCanvasCallback: 'public', DISABLED (go-live fa30d7-10): re-enable with its contract.
    // automationClawCallback: 'public', DISABLED (go-live fa30d7-10): re-enable with its contract.
    // workflowClawCallback: 'public', DISABLED (go-live fa30d7-10): re-enable with its contract.
    // callAiClawCallback: 'public', DISABLED (go-live fa30d7-10): re-enable with its contract.
    brainBuildEnded: 'public',
    brainRetryGivenUp: 'public',
    clawUserProfile: 'public',
    deadTransitKeyOwners: 'public',
    transitKeyOwnerInWorkspace: 'public',
  },
});

/**
 * The `session` routes claw-auth may also call for a signed-in user, with its service assertion
 * and that user's Claw session token (the backend's claw/sessionToken.ts). A route not here
 * refuses the token.
 */
export const clawSessionRoutes = [
  api.auth.me,
  api.collections.accessible,
  api.sdlc.listRepositoryContexts,
  api.sdlc.channelContext,
  api.sdlc.repositoryContext,
  api.appManagement.create,
  api.appManagement.permissions.list,
  api.appManagement.permissions.set,
  api.appManagement.install,
  api.appManagement.uploadPicture,
] as const;
