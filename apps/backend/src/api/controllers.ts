import { TestFixturesController } from '@/controllers/testFixturesController';
import { TestAuthController } from '@/controllers/testAuthController';
import { EmailController } from '@/controllers/emailController';
import { DeskTagsConfigController } from '@/controllers/deskTagsConfigController';
/**
 * Every controller, in one place, so the routes file (and anything else) imports them from here.
 */
export { createAlias, deleteAlias, listAliases, updateAlias } from '@/api/activity-aliases/activity-aliases.controller';
export { generateTicketTitle, rewriteEmail } from '@/api/ai/ai.controller';
export { logActivity } from '@/api/activity/activity.controller';
export { clawMyActivity } from '@/api/activity/claw/claw.controller';
export { activeChannels, activeUsers, currentActiveUsers, filesShared, messagesExchanged, messagesToday, numberOfCalls, numberOfCanvases, numberOfTickets, totalCallsDuration, usersOnboarded } from '@/api/analytics/analytics.controller';
export { appSigningSecret, botChannels, configureAppWebhook, createApp, dispatchChatAction, installAppHandler, orgNames, projectBoards, promoteApp, regenerateAppJwt, uploadBotPicture } from '@/api/app-management/app-management.controller';
export { cancelAppCall, getCall, getCallSummary, getCallTranscript, getSummaryTemplate, listSummaryTemplates, scheduleAppCall, updateAppCall } from '@/api/apps/calls/calls.controller';
export { channelInfo, createChannel as appsCreateChannel, deskChannelConfig, listChannels, openDm, updateChannel } from '@/api/apps/channel/channel.controller';
export { dispatchChannelCommand, listChannelCommands } from '@/api/app-management/channel/commands.controller';
export { agentProgress, deleteMessage, postEphemeral, postMessage, updateMessage } from '@/api/apps/chat/chat.controller';
export { channelHistory as appsChatChannelHistory, conversationReplies as appsChatConversationReplies, conversationAttachments as appsChatConversationAttachments } from '@/api/apps/chat/chat.controller';
export { createAppCommand, deleteAppCommand, listAppCommands, updateAppCommand } from '@/api/app-management/commands.controller';
export { emailReplies as appsEmailReplies, replyToEmail as appsReplyToEmail } from '@/api/apps/email/email.controller';
export { downloadFile as appsDownloadFile, fileInfo, uploadFiles as appsUploadFiles } from '@/api/apps/files/files.controller';
export { gcpWebhook as appsGcpWebhook, hubspotWebhook as appsHubspotWebhook, incomingWebhook as appsIncomingWebhook, pingdomWebhook as appsPingdomWebhook, sentinelWebhook as appsSentinelWebhook, snsWebhook as appsSnsWebhook } from '@/api/apps/webhooks/webhooks.controller';
export { appGuestToken, listAppGuests } from '@/api/apps/guests/guests.controller';
export { answerWait as appsWorkflowAnswerWait, answerWaitSealed as appsWorkflowAnswerWaitSealed, converse as appsWorkflowConverse, endConversation as appsWorkflowEndConversation, getConversation as appsWorkflowGetConversation, triggerWorkflow as appsWorkflowTrigger, triggerWorkflowSealed as appsWorkflowTriggerSealed } from '@/api/apps/workflows/workflows.controller';
export { createIncomingWebhook, listIncomingWebhooks, revokeIncomingWebhook, updateIncomingWebhook } from '@/api/app-management/incoming-webhooks/incoming-webhooks.controller';
export { activateInstalledPermissions, deleteFetchConfig, getFetchConfig, getInstalledPermissions, listAttachedResources, listInstalledCommands, putFetchConfig, setAttachedResources, setInstalledPermissions, updateInstalledApp } from '@/api/app-management/installed/installed.controller';
export { getAppPermissions, listAvailablePermissions, setAppPermissions } from '@/api/app-management/permissions/permissions.controller';
export { slackAuthTestGet, slackAuthTestPost, slackChatDelete, slackChatPostEphemeral, slackChatPostMessage, slackChatUpdate, slackConversationsHistoryGet, slackConversationsHistoryPost, slackConversationsRepliesGet, slackConversationsRepliesPost, slackConversationsInfoGet, slackConversationsInfoPost, slackConversationsListGet, slackConversationsListPost, slackConversationsOpen, slackUsergroupsListGet, slackUsergroupsListPost, slackUsersConversationsGet, slackUsersConversationsPost, slackUsersInfoGet, slackUsersInfoPost, slackUsersLookupByEmailGet, slackUsersLookupByEmailPost } from '@/api/apps/slack/slack.controller';
export { slackFilesCompleteUploadExternal, slackFilesGetUploadURLExternal, slackFilesUpload, slackFilesUploadBinary } from '@/api/apps/slack/files.controller';
export { listBoards, listBoardStages, listBySender, searchTickets, ticketConversation, ticketInfo } from '@/api/apps/ticket/ticket.controller';
export { createTicket, disableEmailSend, enableEmailSend, updateFormField, updateTicket } from '@/api/apps/ticket/ticket-write.controller';
export { appDeskInbound, createEmailTicket } from '@/api/apps/ticket/ticket-desk.controller';
export { userInfo } from '@/api/apps/user/user.controller';
export { listUserGroups } from '@/api/apps/usergroups/usergroups.controller';
export { authV2Controller, emailAuthController, me, meV2, microsoftAuthController, providers, validate, validateV2 } from '@/api/auth/auth.controller';
export { uploadAttachment, automationRun, automationRuns, automationVersions, clawAgents, createAutomation, createDeskLabelRules, deleteAutomation, deskLabelRuleBackfill, getAutomation, issueWebhook, listAutomations, listDeskLabelRules, releaseAttachment, schemaOperators, schemaStep, schemaSteps, schemaTrigger, schemaTriggers, setDeskLabelRuleStatus, startDeskLabelRuleBackfill, submitAutomation, updateAutomation, validateAutomation, webhook } from '@/api/automations/automations.controller';
export { clawWorkflows, clawWorkflowStats } from '@/api/automations/claw/claw.controller';
export { createBoard } from '@/api/boards/boards.controller';
export { clawListBoards } from '@/api/boards/claw/claw.controller';
export { getBot, listBots } from '@/api/bots/bots.controller';
export { cacConfig } from '@/api/cac-config/cac-config.controller';
export { googleCallback, init, microsoftCallback } from '@/api/calendar/oauth/oauth.controller';
export { calendarProvider, meetTranscripts, setMeetTranscripts, syncGoogle, syncMicrosoft } from '@/api/calendar/sync/sync.controller';
export { disconnect, watchGoogle, watchMicrosoft, watchStatus } from '@/api/calendar/watch/watch.controller';

export { canLinkBoards, channelMembers, checkDuplicate, connectedEmail, emailAlias, memberCounts, publishTargets, searchForMentions, shareAgentStatus, vespaParticipants } from '@/api/channels/channels.controller';
export { autoAssignUnassigned } from '@/api/channels/desk/desk.controller';
export { deskMetrics } from '@/api/channels/metrics/metrics.controller';
export { channelConversationsByTags, channelGeneratedTagCategories, channelGeneratedTags, channelGeneratedTagsByConversation, getChannelTagsConfig, previewChannelTagGeneration, updateChannelTagsConfig } from '@/api/channels/tags-config/tags-config.controller';
export { allHeaderOverrides, myHeaderOverrides, postClientEvent, removeHeaderOverrides } from '@/api/client-events/client-events.controller';
export { latestDeployed, repos } from '@/api/commits/commits.controller';
export { labelDelete, labelDeleteImpact, labelUnreadCount, labelUnreadCounts } from '@/api/conversation-labels/conversation-labels.controller';
export { byDate, dates, getConfig, getSettings, history, latest, regenerate, saveConfig, saveSettings, switched } from '@/api/daily-brief/daily-brief.controller';
export { aiCategories, aiRetrigger, aiRetriggerStatus, overrideClassificationValues, patchClassificationRawField, previewClassification, previewPriorityClassification, updatePriorityClassificationConfig } from '@/api/channels/classification/classification.controller';
export { aggregateMetrics } from '@/api/desk-metrics/desk-metrics.controller';
export { summarizeEmailThread } from '@/api/summarize/summarize.controller';
export { deskReportLatest, deskReportView, generateDeskReport } from '@/api/desk-report/desk-report.controller';
export { googleCallback as googleCallback_drive, googleInit } from '@/api/drive/drive.controller';
export { deleteEmoji, getEmoji, listEmojis } from '@/api/emojis/emojis.controller';
export { createForm, getForm, globalFields, updateForm } from '@/api/forms/forms.controller';
export { health, healthDetails, liveness, readiness } from '@/api/health/health.controller';
export { connectChannelApp, disconnectAppDesk, disconnectChannelApp, listChannelApps, listDeskApps, reconnectAppDesk, replyFromAppDesk } from '@/api/integrations/app-desk.controller';
export { disconnectDesk, dlMemberSyncInit, dlMemberSyncStatus, reconnectInit } from '@/api/integrations/desk.controller';
export { callback, connect as connect_integrations, connectChannelEmailWorkspace as connectChannelEmailWorkspace_integrations, connectChannelEmailWorkspaceInit as connectChannelEmailWorkspaceInit_integrations, connectInit as connectInit_integrations, connectWorkspace as connectWorkspace_integrations, connectWorkspaceInit as connectWorkspaceInit_integrations } from '@/api/integrations/microsoft.controller';
export { connectChannelSlack, disconnectSlackDesk, getChannelSlack, listSlackChannels, listSlackUsers, replyFromSlackDesk, setSlackTriggerMode } from '@/api/integrations/slack-desk.controller';
export { callback as callback_slackUser, connect as connect_slackUser, disconnect as disconnect_slackUser, status } from '@/api/integrations/slack-user.controller';
export { addAppStoreApps, connectAppStoreDesk, disconnectAppStoreApp, reconnectAppStoreApp, replaceAppStoreCredentials } from '@/api/integrations/social-media/app-store.controller';
export { disconnectSocialMediaDesk, replyFromSocialMedia, syncSocialMediaDesk } from '@/api/integrations/social-media/desk.controller';
export { addFacebookPage, disconnectFacebookPage, handleFacebookDataDeletion, oauthCallback as facebookOAuthCallback, oauthStart as facebookOAuthStart, reconnectFacebookPage } from '@/api/integrations/social-media/facebook.controller';
export { addGooglePlayApps, connectGooglePlayDesk, disconnectGooglePlayApp, reconnectGooglePlayApp, replaceGooglePlayCredentials } from '@/api/integrations/social-media/google-play.controller';
export { addInstagramAccount, customerHistory, dataDeletionStatus, disconnectInstagramAccount, disconnectInstagramDesk, handleInstagramDataDeletion, instagramDataDeletionStatus, oauthCallback as instagramOAuthCallback, oauthStart as instagramOAuthStart, reconnectInstagramAccount, reconnectInstagramDesk } from '@/api/integrations/social-media/instagram.controller';
export { xAccountDisconnect, xAccountReconnect, xAccounts, xAddAccount, xAppKeys, xchatDisable, xchatEnable, xOAuthCallback, xOAuthCallbackUrl, xOAuthStart } from '@/api/integrations/social-media/x.controller';
export { channelEmailStatus, disconnectWorkspaceDesk, getWorkspaceDeskStatus } from '@/api/integrations/workspace-desk.controller';
export { approveInvitation, createInvitation, pendingApprovals, rejectInvitation, verifyInvitation } from '@/api/invitations/invitations.controller';
export { convertDocument, deleteDocument, getDocument, listDocuments } from '@/api/knowledge/knowledge.controller';
export { lotusConfig, lotusConfigs } from '@/api/lotus-config/lotus-config.controller';
export { addReaction, getMessageReactions, getMessagesReactions, removeReaction, toggleReaction } from '@/api/messages/reactions.controller';
export { clawMessage, clawMessageCount, clawMessages } from '@/api/messages/claw/claw.controller';
export { dismiss, getPreferences, listNotifications, markAllRead, markRead, queueStats, registerMobilePushToken, sendTest, subscribe, unreadCount, unregisterMobilePushToken, unsubscribe, updatePreferences } from '@/api/notifications/notifications.controller';
export { getOrganization, listOrganizations, removeMember, updateMemberRole } from '@/api/organizations/organizations.controller';
export { decisionDrafts, listWorkspaceDecisions, trace, why, xorTry } from '@/api/proactivity/proactivity.controller';
export { createProject } from '@/api/projects/projects.controller';
export { clawListProjects, clawProjectMembers } from '@/api/projects/claw/claw.controller';
export { createScheduledMessage, deleteScheduledMessage, listScheduledMessages, updateScheduledMessage } from '@/api/scheduled-messages/scheduled-messages.controller';
export { linkSubTicket, unlinkSubTicketHandler } from '@/api/sub-tickets/sub-tickets.controller';
export { notionApproveImport, notionCancelImport, notionChannelFolders, notionChannels, notionImportJob, notionMyImports, notionOAuthCallback, notionCombinedImport } from '@/api/notion-migration/notion-migration.controller';
export { bulkUpdateUserStatus } from '@/api/user-activation/user-activation.controller';
export { userActivities } from '@/api/user-activity/user-activity.controller';
export { toggleAssignmentAvailability } from '@/api/user-assignment-state/user-assignment-state.controller';
export { createUserGroup, userGroupAssignmentQueue } from '@/api/user-groups/user-groups.controller';
export { authPermissions, createGroup, currentPermissions, getGroup, groupPermissions, groups, resources, updateGroupPermissions, updateUserAccess, userAccess } from '@/api/user-management/user-management.controller';
export { createSkill, deleteSkill, listSkills, setSkillEnabled, updateSkill } from '@/api/user-skills/user-skills.controller';
export { getUser, guestUsers, myAffinity, revokeGuestAccess, searchUsers, updateCalendarVisibility } from '@/api/users/users.controller';
export {
  clawListUsers,
  clawMyBookmarks,
  clawMyDrafts,
  clawMyEmailDrafts,
  clawMySavedViews,
  clawMyScheduledMessages,
} from '@/api/users/claw/claw.controller';
export { ttsSynthesize, ttsVoices } from '@/api/tts/tts.controller';
export { listChannelAgents } from '@/api/xyne-ai/xyne-ai.controller';
export { getFallbackConfig, setFallbackConfig, zeroPush, zeroPushFallback, zeroQuery, zeroQueryFallback } from '@/api/zero/zero.controller';
export { attachmentController } from '@/controllers/attachmentController';
export { clawAttachment, clawAttachments, clawDownloadAttachment } from '@/api/attachments/claw/claw.controller';
export { callAdminController } from '@/controllers/callAdminController';
export { callBackgroundImage, uploadCallBackground } from '@/controllers/callBackgroundController';
export { callController } from '@/controllers/callController';
export { channelController } from '@/controllers/channelController';
export { channelsDeskController } from '@/controllers/channelsDeskController';
export { collectionController } from '@/controllers/collectionController';
export { csatController } from '@/controllers/csatController';
export { customEmojiController } from '@/controllers/customEmojiController';
export { deleteCustomInstruction, getCustomInstruction, saveCustomInstruction } from '@/controllers/customInstructionController';
export { QueryController } from '@/controllers/queryController';
export { searchFeedbackController } from '@/controllers/searchFeedbackController';
export { shareAgentConversationController } from '@/controllers/shareAgentConversationController';
export { ticketReportController } from '@/controllers/ticketReportController';
export { chatWithBot } from '@/controllers/unifiedBotController';
export { userManagementController } from '@/controllers/userManagementController';
export { xyneAIControllerV2 } from '@/controllers/xyneAIControllerV2';
export { zohoUploadController } from '@/controllers/zohoUploadController';
export { backfillProvisionWorkspaces, encryptionManifest } from '@/api/sealing/sealing.controller';
export { listMerchants } from '@/api/merchants/merchants.controller';
export { transitConfig, transitRegister, transitRegisterResend, transitRegisterVerify, transitServerKeys } from '@/api/transit/transit.controller';
export { draftAttachmentController } from '@/controllers/draftAttachmentController';
export { AuditLogController } from '@/controllers/auditLogController';
export {
  dlpApproveAccessRequest,
  dlpCancelAccessRequest,
  dlpCreateGrant,
  dlpDenyAccessRequest,
  dlpListAccessRequests,
  dlpListAudit,
  dlpListConversationShare,
  dlpListGrants,
  dlpRequestAccess,
  dlpRevealTokens,
  dlpRevokeGrant,
  dlpShareConversation,
  dlpGetSettings,
  dlpStatus,
  dlpUpdateSettings,
  dlpUnshareConversation,
} from '@/api/dlp/dlp.controller';
export { BoardConfigCopyController } from '@/controllers/boardConfigCopyController';
export { callLobbyController } from '@/controllers/callLobbyController';
export { ClearqueueManagementController } from '@/controllers/clearqueueManagementController';
export { emailDemergeController } from '@/controllers/emailDemergeController';
export { GmailWatchRenewalController } from '@/controllers/gmailWatchRenewalController';
export { invitationController } from '@/controllers/invitationController';
export { linkPreviewController } from '@/controllers/linkPreviewController';
export {
  canvasMigrationM1Run, canvasMigrationStatus, canvasMigrationStop, canvasMigrationResume,
  canvasMigrationM2Backfill, canvasMigrationM2Verify, canvasMigrationM2Status, canvasMigrationSweep, canvasMigrationDocKeyRepair,
} from '@/api/admin/canvas-migration.controller';
export { searchMetricsController } from '@/controllers/searchMetricsController';
export { TicketMigrationController } from '@/controllers/ticketMigrationController';
export { ingestWebhook, ingestWebhookCheck, listChannelSources, refetchChannelSources } from '@/api/external-source-sync/external-source-sync.controller';
export { authCallback, connect, connectChannelEmailWorkspace, connectChannelEmailWorkspaceInit, connectInit, connectRecordingDocInit, connectRecordingEmailInit, connectWorkspace, connectWorkspaceInit } from '@/integrations/routes/google-auth';
export { approve, consent, sdkSsoInit, sdkSsoLogout, sdkSsoPoll, sdkSsoRefresh, status as status_sdk } from '@/api/sdk/auth-sso/auth-sso.controller';
export { sdkHealth, sdkRetiredV1Mutate, sdkRetiredV1Query, sdkRetiredV2Mutate, sdkRetiredV2Query, sdkVersion } from '@/api/sdk/sdk.controller';
export { confirmTag, createConfig, createTag, deleteConfig, deleteTag, getCategoriesCatalog, getConfig as getConfig_tags, getTagsByIds, getUniqueTagValues, listConfigs, listTags, setManualTags, updateConfig, updateTag } from '@/tags/controller';

export const deskTags = new DeskTagsConfigController();

export const email = new EmailController();

export const testAuthController = new TestAuthController();

export const testFixturesController = new TestFixturesController();
export { listClawDesks, queryDeskMetrics } from '@/api/desk-metrics/claw/claw.controller';
export { clawChannelInfo, clawListChannels } from '@/api/channels/claw/claw.controller';
export { clawAttachmentsFromConversation, clawBoardFields, clawBulkTags, clawCanvasFromThread, clawFlowGroupBacklog, clawFlowGroupSkip, clawFlowRunExportPdf, clawKanbanCounts, clawKanbanTrackCounts, clawLatestEmailTags, clawMerge, clawMyBoardIds, clawReleaseReportPublish, clawUnmerge, clawUpdateTicket, clawWorkflowMetrics, clawCreateTicket, clawListTickets, clawTicketRefs, clawGetTicket } from '@/api/tickets/claw/claw.controller';
export { ticketCreate, ticketUpdate } from '@/api/tickets/tickets.controller';
export { clawActivityProfile, clawAreaSearch, clawBrainBuildClaim, clawBrainBuildFinish, clawBrainBuildItem, clawBrainCallSource, clawBrainChatSource, clawBrainFileRead, clawBrainFolders, clawBrainPage, clawBrainPagesCheck, clawBrainPageVersions, clawBrainPageWrite, clawBrainSearch, clawBrainSource, clawBrainTaskId, clawBrainTaskSearch, clawBrainTaskVersions, clawBrainTaskWrite, clawBrainTitles, clawCorpusScan, clawEvidencePack, clawKbChunks, clawKbDocSearch, clawKbSearch, clawQueryIntent, clawSearch, clawVespaSchema, vespaBrainLink } from '@/api/vespa-search/claw/claw.controller';
export { clawAccessibleCollections, clawCollectionItems, clawDownloadCollectionItem } from '@/api/collections/claw/claw.controller';
export {
  clawAgentCancel,
  clawAgentProgress,
  clawConversationByMessage,
  clawConversationMessage,
  clawConversationMeta,
  clawDeclineReplyDraft,
  clawListConversations,
  clawRecentVisited,
  clawReply,
  clawUserThreads,
} from '@/api/conversations/claw/claw.controller';
export { clawConversationEmails, clawEmailMeta } from '@/api/email/claw/claw.controller';
export { clawMemoryIndex, clawMemorySearch } from '@/api/memory/claw/claw.controller';
export {
  clawAddCanvasLabels,
  clawCanvasCount,
  clawCanvases,
  clawCanvasLabels,
  clawCanvasLabelSuggestions,
  clawCanvasContent,
  clawCanvasMentions,
  clawCanvasWrite,
  clawCanvasUpload,
  clawCreateCanvas,
  clawRemoveCanvasLabels,
} from '@/api/canvas/claw/claw.controller';
export {
  sdlcClawArchiveArtifact,
  sdlcClawCreateArtifact,
  sdlcClawCreateArtifactType,
  sdlcClawCreateLink,
  sdlcClawCreatePullRequest,
  sdlcClawCreateTrack,
  sdlcClawCreateTrackFolder,
  sdlcClawEditArtifactSection,
  sdlcClawListArtifacts,
  sdlcClawListArtifactTypes,
  sdlcClawListArtifactVersions,
  sdlcClawListEntityLinks,
  sdlcClawListRepositories,
  sdlcClawListTracks,
  sdlcClawListWikiPages,
  sdlcClawMoveArtifact,
  sdlcClawReadArtifact,
  sdlcClawRenameArtifactType,
  sdlcClawUpdateArtifact,
  sdlcClawWriteWikiPage,
} from '@/api/sdlc/claw/claw.controller';
export {
  clawBackgroundImage,
  clawCall,
  clawCalls,
  clawCallTranscript,
  clawDownloadCallRecording,
  clawDownloadRecording,
  clawInitiateCall,
  clawJoinCall,
  clawLeaveCall,
  clawSaveWhiteboard,
} from '@/api/calls/claw/claw.controller';
export { summarizeCallTranscript, transcribeCallRecording } from '@/api/tickets/emails/emails.controller';
export { ticketAttachmentsFromConversation, ticketBoardFields, ticketBulkTags, ticketDuplicates, ticketFlowGroupBacklog, ticketFlowGroupSkip, ticketLatestEmailTags, ticketMerge, ticketMyBoardIds, ticketRecheckDuplicates, ticketSuggestBoard, ticketSuggestFields, ticketUnmerge } from '@/api/tickets/actions/actions.controller';
export { kanbanCounts, kanbanTrackCounts } from '@/api/tickets/kanban/kanban.controller';
export { flowRunExportPdf } from '@/api/tickets/flow-run-export/flow-run-export.controller';
export { workflowMetrics as ticketWorkflowMetrics } from '@/api/tickets/workflow-metrics/workflow-metrics.controller';
export { releaseReportPublish } from '@/api/tickets/release-report/release-report.controller';
export { canvasFromThread } from '@/api/tickets/canvas/canvas.controller';
export { cancelRecurringSeries, createRecurringSeries, updateRecurringSeries } from '@/api/calls/series/series.controller';
export { scheduleCall } from '@/api/calls/schedule/schedule.controller';
export { bulkDeleteRecordings, deleteRecording, getRecordingDetail, listRecordings, manageRecordingParticipants, updateRecording } from '@/api/calls/recordings/recordings.controller';
export { callEmailContext, recordingEmailContext, sendCallEmail, sendRecordingEmail } from '@/api/calls/recordings/email.controller';
export { manageCallSharing, manageRecordingSharing } from '@/api/calls/recordings/sharing.controller';
export { listCallBackgrounds } from '@/api/calls/backgrounds/backgrounds.controller';
export { callChatMessages, callChatParticipants, sendCallChatMessage } from '@/api/calls/chat/chat.controller';
export { otherUserCallParticipants, otherUserScheduledCalls } from '@/api/calls/user/user.controller';
export { declineCall, deleteCallRecording, endCallForAll, getCallChatHistory, getCallParticipants, getOrCreateNotesCanvas, hideCall, inviteUsers, listCallRecordings, muteAllParticipants, muteParticipant, processTranscript, renameCallRecording, sealedTranscript, startCallRecording, stopCallRecording, translateTranscript, updateCallLabels, updateMeetingStatus, updateRingStatus } from '@/api/calls/call/call.controller';
export { cancelScheduledCall, updateScheduledCall } from '@/api/calls/call/scheduled.controller';
export { removeCallParticipant, setGuestKeyBox, setHostControls, setTranscriptDisposition, setTranscriptionState } from '@/api/calls/call/host-controls.controller';
// export { meetCallback } from '@/api/meet/meet.controller'; DISABLED (go-live fa30d7-10): re-enable with its contract.
export { addCanvasLabels, canvasLabels, canvasLabelSuggestions, canvasMentions, createCanvas, removeCanvasLabels, uploadCanvasAttachment, saveCanvasVersionRoute, canvasVersionContent } from '@/api/canvas/canvas.controller';
export { canvasMarkdownRead, canvasMarkdownUpdate } from '@/controllers/canvasController';
export { listDeskMetricsDesks } from '@/api/desk-metrics/desk-metrics.controller';
export { sendEmailReply } from '@/api/email/email.controller';
export { sdlcAddChannelRepositories, sdlcChannelContext, sdlcChannelNavTarget, sdlcCheckRepositoryAccess, sdlcCleanupLegacy, sdlcCreateChannel, sdlcCreateLink, sdlcCreateRepository, sdlcCreateSandboxProfile, sdlcCreateVcsCredential, sdlcDeleteLink, sdlcDeleteVcsCredential, sdlcGetChannel, sdlcLinkKnowledgeSkill, sdlcListAgents, sdlcListEnvironments, sdlcListKnowledge, sdlcListProjectRepositories, sdlcListRepositoryContexts, sdlcListSandboxProfiles, sdlcListSandboxTemplates, sdlcListVcsCredentials, sdlcListVcsProviders, sdlcMarkAgentPending, sdlcRemoveChannelRepository, sdlcRepositoryContext, sdlcResetSandboxProfile, sdlcResolveRepositoryLink, sdlcSearchProjectRepositories, sdlcSetArtifactArchived, sdlcSetKnowledgePin, sdlcSetSandboxProfileEnabled, sdlcUnlinkKnowledgeSkill, sdlcUpdateSandboxProfile, sdlcUpdateVcsCredential, sdlcValidateVcsCredential } from '@/api/sdlc/sdlc.controller';
export { seedSyncCursors } from '@/api/integrations/google/google.controller';
export { deskCallSettings, deskCallSettingsDelete, deskCallSettingsSet, telephonyConnection, telephonyConnectionCreate, telephonyConnectionDelete, telephonyConnections, telephonyConnectionUpdate, telephonyLinkCall, telephonyProviders, telephonyRoutingKeys, telephonySoftphone, telephonySubscribe } from '@/api/integrations/telephony/telephony.controller';
export { memoryCleanupAll, memoryDelete, memoryDeleteSessions, memoryIndex, memoryReplaceSession, memorySearch, memorySessionHistory, memoryUpdate } from '@/api/memory/memory.controller';
export { vespaSchema, vespaSearch, vespaSearchIntent } from '@/api/vespa-search/vespa-search.controller';
export { internalSdlcAgentRegistered, internalSdlcHubKnowledge, internalSdlcHubSkill, internalSdlcRepositoryContext } from '@/api/internal/sdlc.controller';
export { internalDeadTransitKeyOwners, internalTransitKeyOwnerInWorkspace } from '@/api/internal/transitKeyOwners.controller';
export { internalBrainBuildEnded, internalBrainRetryGivenUp, internalClawCanvasKey, internalClawUserProfile, internalConversationAccess } from '@/api/internal/s2s.controller';
export { internalTransitProxyClientManifest, internalTransitProxyVerifyToken } from '@/api/internal/transitProxy.controller';
export { bitbucketWebhook, githubWorkspaceWebhook, qaAlertsWebhook } from '@/api/webhooks/webhooks.controller';
export { livekitWebhook } from '@/api/livekit/livekit.controller';
export { googleCalendarWebhook, microsoftCalendarWebhook } from '@/api/calendar/webhooks/webhooks.controller';
export { automationWebhookTrigger } from '@/api/automation-webhooks/automation-webhooks.controller';
// Disabled: join requests.
// export { communityJoin, communityJoinRequests, communityReviewJoinRequest, listJoinRequests, requestJoinWorkspace, reviewJoinRequestRoute } from '@/api/join-requests/join-requests.controller';
export { canvasContentKey, canvasOpen, ysweetValidateLegacy } from '@/api/ysweet/ysweet.controller';
export { fingerprintFormFieldValues, listFormFieldValues } from '@/api/form-field-values/form-field-values.controller';
export { convertOfficeToPdf } from '@/api/office-conversion/office-conversion.controller';
export { executeFlowAction } from '@/apps/controllers/flowController';
export { conversationController } from '@/controllers/conversationController';
export { clawAgentAppToken, clawAgentDirectoryGroups, clawAgentDirectoryUser, clawAgentDirectoryUsers, clawAgentPasskeyVouch, clawAgentWebOrigin, clawAgentPersonBotNote, clawAgentShareCollections, clawAgentUserBinding } from '@/api/claw-agents/claw-agents.controller';
export { initiateCall, joinCall, leaveCall } from '@/api/calls/calls.controller';
export { callRoutingBackfillRun, callRoutingBackfillStatus } from '@/api/admin/call-routing-backfill.controller';
export { dlpBackfillRun, dlpBackfillStatus } from '@/api/admin/dlp-backfill.controller';
export { activateWorkflow, approveWorkflow, createTriggerDraft, createWorkflow, createWorkflowFolder, deactivateWorkflow, deleteTriggerDraft, deleteWorkflow, deleteWorkflowFolder, deleteWorkflowTemplate, getWorkflow, getWorkflowFolder, listMyTriggerDrafts, listPendingWorkflows, listTriggerDrafts, listWorkflowFolders, listWorkflowTemplates, listWorkflows, moveWorkflowsBatch, rejectWorkflow, runTriggerDraft, saveWorkflowTemplate, triggerWorkflowManually, updateTriggerDraft, updateWorkflow, updateWorkflowFolder, useWorkflowTemplate, validateWorkflow, workflowCapabilities, workflowCounts, workflowLastRuns } from '@/api/workflows-v2/workflows.controller';
export { auditTrail as workflowsV2AuditTrail, cancelExecution as workflowsV2CancelExecution, converse as workflowsV2Converse, downloadAttachment as workflowsV2DownloadAttachment, endConversation as workflowsV2EndConversation, executionStepEvents as workflowsV2ExecutionStepEvents, executionStream as workflowsV2ExecutionStream, getConversation as workflowsV2GetConversation, getExecution as workflowsV2GetExecution, listExecutions as workflowsV2ListExecutions, pendingApprovals as workflowsV2PendingApprovals, pendingApprovalsCount as workflowsV2PendingApprovalsCount, pendingApprovalsFacets as workflowsV2PendingApprovalsFacets, rerunExecution as workflowsV2RerunExecution, resumeExecution as workflowsV2ResumeExecution, uploadFiles as workflowsV2UploadFiles, workflowEvents as workflowsV2WorkflowEvents } from '@/api/workflows-v2/executions.controller';
export { workflowsAnalyticsSummary, workflowsAnalyticsApprovals, workflowsAnalyticsTopErrors, workflowsAnalyticsConversations, workflowsSchemaCredentials, workflowsSchemaTriggers, workflowsSchemaSteps, workflowsSchemaTrigger, workflowsSchemaStep, workflowsSchemaFieldOptions, workflowsSchemaOperators, workflowsSchemaAvailableContext, workflowsCredentialsList, workflowsCredentialsCreate, workflowsCredentialsReplace, workflowsCredentialsRevoke, workflowsCredentialsUpdateAccess, workflowsBackfillCredentials, workflowsBackfillRuns, workflowsBackfillOwners } from '@/api/workflows-v2/settings.controller';
export { workflowsWebhookHandshake, workflowsWebhookReceive } from '@/api/workflows-v2/webhooks.controller';
export {
  workflowsSharingGet,
  workflowsSharingGetCredentialHosts,
  workflowsSharingGrant,
  workflowsSharingRevoke,
  workflowsSharingSetCredentialHosts,
  workflowsSharingSetPublic,
} from '@/api/workflows-v2/sharing.controller';
