import { TestFixturesController } from '@/controllers/testFixturesController';
import { TestAuthController } from '@/controllers/testAuthController';
import { EmailController } from '@/controllers/emailController';
import { DeskTagsConfigController } from '@/controllers/deskTagsConfigController';
import { DashboardController } from '@/controllers/dashboardController';
/**
 * Every controller, in one place, so the routes file (and anything else) imports them from here.
 */
export { createAlias, deleteAlias, listAliases, updateAlias } from '@/api/activity-aliases/activity-aliases.controller';
export { logActivity, workspaceActivityCounts } from '@/api/activity/activity.controller';
export { activeChannels, activeUsers, currentActiveUsers, filesShared, messagesExchanged, messagesToday, numberOfCalls, numberOfCanvases, numberOfTickets, topUsersByMessages, totalCallsDuration, usersOnboarded } from '@/api/analytics/analytics.controller';
export { appSigningSecret, botChannels, configureAppWebhook, createApp, installAppHandler, orgNames, projectBoards, promoteApp, regenerateAppJwt } from '@/api/apps/apps.controller';
export { getCall, getSummaryTemplate, listSummaryTemplates } from '@/api/apps/calls/calls.controller';
export { channelInfo, deskChannelConfig, listChannels, openDm, updateChannel } from '@/api/apps/channel/channel.controller';
export { listChannelCommands } from '@/api/apps/channel/commands.controller';
export { agentProgress, deleteMessage, postEphemeral, postMessage, updateMessage } from '@/api/apps/chat/chat.controller';
export { createAppCommand, deleteAppCommand, listAppCommands, updateAppCommand } from '@/api/apps/commands.controller';
export { fileInfo } from '@/api/apps/files/files.controller';
export { appGuestToken, createAppGuest, listAppGuests, updateAppGuest } from '@/api/apps/guests/guests.controller';
export { createIncomingWebhook, listIncomingWebhooks, revokeIncomingWebhook, updateIncomingWebhook } from '@/api/apps/incoming-webhooks/incoming-webhooks.controller';
export { activateInstalledPermissions, deleteFetchConfig, getFetchConfig, getInstalledPermissions, listAttachedResources, listInstalledCommands, setAttachedResources, setInstalledPermissions, updateInstalledApp } from '@/api/apps/installed/installed.controller';
export { getAppPermissions, listAvailablePermissions, setAppPermissions } from '@/api/apps/permissions/permissions.controller';
export { slackAuthTestGet, slackAuthTestPost, slackChatDelete, slackChatPostEphemeral, slackChatPostMessage, slackChatUpdate, slackConversationsInfoGet, slackConversationsInfoPost, slackConversationsListGet, slackConversationsListPost, slackConversationsOpen, slackUsergroupsListGet, slackUsergroupsListPost, slackUsersConversationsGet, slackUsersConversationsPost, slackUsersInfoGet, slackUsersInfoPost, slackUsersLookupByEmailGet, slackUsersLookupByEmailPost } from '@/api/apps/slack/slack.controller';
export { listBoards, listBoardStages, listBySender } from '@/api/apps/ticket/ticket.controller';
export { userInfo } from '@/api/apps/user/user.controller';
export { listUserGroups } from '@/api/apps/usergroups/usergroups.controller';
export { authV2Controller, emailAuthController, me, meV2, microsoftAuthController, providers, validate, validateV2 } from '@/api/auth/auth.controller';
export { automationRun, automationRuns, automationVersions, clawAgents, createAutomation, createDeskLabelRules, deleteAutomation, deskLabelRuleBackfill, getAutomation, issueWebhook, listAutomations, listDeskLabelRules, releaseAttachment, schemaOperators, schemaStep, schemaSteps, schemaTrigger, schemaTriggers, setDeskLabelRuleStatus, startDeskLabelRuleBackfill, submitAutomation, updateAutomation, validateAutomation, webhook } from '@/api/automations/automations.controller';
export { createBoard } from '@/api/boards/boards.controller';
export { getBot, listBots } from '@/api/bots/bots.controller';
export { cacConfig } from '@/api/cac-config/cac-config.controller';
export { googleCallback, init, microsoftCallback } from '@/api/calendar/oauth/oauth.controller';
export { calendarProvider, meetTranscripts, setMeetTranscripts, syncGoogle, syncMicrosoft } from '@/api/calendar/sync/sync.controller';
export { disconnect, watchGoogle, watchMicrosoft, watchStatus } from '@/api/calendar/watch/watch.controller';

export { canLinkBoards, channelMembers, checkDuplicate, connectedEmail, emailAlias, memberCounts, publishTargets, searchForMentions, shareAgentStatus, vespaParticipants } from '@/api/channels/channels.controller';
export { autoAssignUnassigned } from '@/api/channels/desk/desk.controller';
export { deskMetrics } from '@/api/channels/metrics/metrics.controller';
export { getChannelTagsConfig, updateChannelTagsConfig } from '@/api/channels/tags-config/tags-config.controller';
export { allHeaderOverrides, myHeaderOverrides, postClientEvent, removeHeaderOverrides } from '@/api/client-events/client-events.controller';
export { latestDeployed, repos, testConnection } from '@/api/commits/commits.controller';
export { labelDelete, labelDeleteImpact, labelUnreadCount, labelUnreadCounts } from '@/api/conversation-labels/conversation-labels.controller';
export { byDate, dates, getConfig, getSettings, history, latest, saveConfig, saveSettings, switched } from '@/api/daily-brief/daily-brief.controller';
export { aggregateMetrics } from '@/api/desk-metrics/desk-metrics.controller';
export { googleCallback as googleCallback_drive, googleInit } from '@/api/drive/drive.controller';
export { deleteEmoji, getEmoji, listEmojis } from '@/api/emojis/emojis.controller';
export { createForm, getForm, globalFields, updateForm } from '@/api/forms/forms.controller';
export { health, healthDetails, liveness, readiness } from '@/api/health/health.controller';
export { connectChannelApp, disconnectAppDesk, disconnectChannelApp, listChannelApps, listDeskApps, reconnectAppDesk, replyFromAppDesk } from '@/api/integrations/app-desk.controller';
export { disconnectDesk, dlMemberSyncInit, dlMemberSyncStatus, reconnectInit } from '@/api/integrations/desk.controller';
export { callback, connect as connect_integrations, connectChannelEmailWorkspace as connectChannelEmailWorkspace_integrations, connectChannelEmailWorkspaceInit as connectChannelEmailWorkspaceInit_integrations, connectInit as connectInit_integrations, connectWorkspace as connectWorkspace_integrations, connectWorkspaceInit as connectWorkspaceInit_integrations } from '@/api/integrations/microsoft.controller';
export { campaigns, getConfig as getConfig_integrations, linkCall, saveConfig as saveConfig_integrations, subscribeLiveEvents, toolbar } from '@/api/integrations/ozonetel.controller';
export { connectChannelSlack, disconnectSlackDesk, getChannelSlack, listSlackChannels, listSlackUsers, replyFromSlackDesk, setSlackTriggerMode } from '@/api/integrations/slack-desk.controller';
export { callback as callback_slackUser, connect as connect_slackUser, disconnect as disconnect_slackUser, status } from '@/api/integrations/slack-user.controller';
export { addAppStoreApps, connectAppStoreDesk, disconnectAppStoreApp, reconnectAppStoreApp, replaceAppStoreCredentials } from '@/api/integrations/social-media/app-store.controller';
export { disconnectSocialMediaDesk, replyFromSocialMedia, syncSocialMediaDesk } from '@/api/integrations/social-media/desk.controller';
export { addFacebookPage, disconnectFacebookPage, handleFacebookDataDeletion, oauthCallback as facebookOAuthCallback, oauthStart as facebookOAuthStart, reconnectFacebookPage } from '@/api/integrations/social-media/facebook.controller';
export { addGooglePlayApps, connectGooglePlayDesk, disconnectGooglePlayApp, reconnectGooglePlayApp, replaceGooglePlayCredentials } from '@/api/integrations/social-media/google-play.controller';
export { addInstagramAccount, customerHistory, dataDeletionStatus, disconnectInstagramAccount, disconnectInstagramDesk, handleInstagramDataDeletion, instagramDataDeletionStatus, oauthCallback as instagramOAuthCallback, oauthStart as instagramOAuthStart, reconnectInstagramAccount, reconnectInstagramDesk } from '@/api/integrations/social-media/instagram.controller';
export { channelEmailStatus, disconnectWorkspaceDesk, getWorkspaceDeskStatus } from '@/api/integrations/workspace-desk.controller';
export { approveInvitation, createInvitation, pendingApprovals, provisionOrg, rejectInvitation, verifyInvitation } from '@/api/invitations/invitations.controller';
export { convertDocument, deleteDocument, getDocument, listDocuments } from '@/api/knowledge/knowledge.controller';
export { lotusConfig, lotusConfigs } from '@/api/lotus-config/lotus-config.controller';
export { addReaction, getMessageReactions, getMessagesReactions, removeReaction, toggleReaction } from '@/api/messages/reactions.controller';
export { dismiss, getPreferences, markAllRead, markRead, queueStats, registerMobilePushToken, sendTest, subscribe, unreadCount, unregisterMobilePushToken, unsubscribe, updatePreferences, workspaceCounts } from '@/api/notifications/notifications.controller';
export { addMember, getOrganization, listOrganizations, removeMember, updateMemberRole } from '@/api/organizations/organizations.controller';
export { decisionDrafts, listWorkspaceDecisions, trace, why, xorTry } from '@/api/proactivity/proactivity.controller';
export { createProject } from '@/api/projects/projects.controller';
export { createScheduledMessage, deleteScheduledMessage, listScheduledMessages, updateScheduledMessage } from '@/api/scheduled-messages/scheduled-messages.controller';
export { linkSubTicket, unlinkSubTicketHandler } from '@/api/sub-tickets/sub-tickets.controller';
export { bulkUpdateUserStatus } from '@/api/user-activation/user-activation.controller';
export { userActivities } from '@/api/user-activity/user-activity.controller';
export { toggleAssignmentAvailability } from '@/api/user-assignment-state/user-assignment-state.controller';
export { currentProvider, list, oauthGoogleCallback, oauthInit, oauthMicrosoftCallback } from '@/api/user-contacts/user-contacts.controller';
export { createUserGroup } from '@/api/user-groups/user-groups.controller';
export { authPermissions, createGroup, currentPermissions, getGroup, groupPermissions, groups, resources, updateGroupPermissions, updateUserAccess, userAccess } from '@/api/user-management/user-management.controller';
export { createSkill, deleteSkill, listSkills, setSkillEnabled, updateSkill } from '@/api/user-skills/user-skills.controller';
export { getUser, guestUsers, myAffinity, revokeGuestAccess, searchUsers, updateCalendarVisibility } from '@/api/users/users.controller';
export { getFallbackConfig, setFallbackConfig } from '@/api/zero/zero.controller';
export { channelsDeskController } from '@/controllers/channelsDeskController';
export { csatController } from '@/controllers/csatController';
export { deleteCustomInstruction, getCustomInstruction, saveCustomInstruction } from '@/controllers/customInstructionController';
export { QueryController } from '@/controllers/queryController';
export { searchFeedbackController } from '@/controllers/searchFeedbackController';
export { userManagementController } from '@/controllers/userManagementController';
export { createConfig, createTag, deleteConfig, deleteTag, getCategoriesCatalog, getConfig as getConfig_tags, getTagsByIds, getUniqueTagValues, listConfigs, listTags, setManualTags, updateConfig, updateTag } from '@/tags/controller';
export { authCallback, connect, connectChannelEmailWorkspace, connectChannelEmailWorkspaceInit, connectInit, connectRecordingDocInit, connectRecordingEmailInit, connectWorkspace, connectWorkspaceInit } from '@/integrations/routes/google-auth';
export { approve, consent, status as status_sdk } from '@/routes/sdk-sso';

export const dashboards = new DashboardController();

export const deskTags = new DeskTagsConfigController();

export const email = new EmailController();

export const testAuthController = new TestAuthController();

export const testFixturesController = new TestFixturesController();
