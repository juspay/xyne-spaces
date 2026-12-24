/**
 * Worker job bodies that run inside an ACL scope (service actor, per-workspace sweep or workspace scope).
 * Relocated from apps/backend/src/workers/* so the workers themselves call no scope helper; each exported
 * function owns the helper call and the DB / service work that ran inside it.
 */
import Bull from 'bull';
import {
  ActivityClassification,
  AuthProvider,
  BoardType,
  CallOrigin,
  CallStatus,
  CallType,
  DelayedMessageStatus,
  IngestionStatus,
  InvitationResponse,
  MessageType,
  NotificationType,
  OrgRole,
  UserStatus,
  UserType,
  parseTicketEtaManagement,
} from '@xyne/shared';
import { joinTextTemplate, type UnreadableString } from '@xyne/spec';
import { asService, asSystem, inWorkspace } from '@/bypassAcl/base';
import { catchUpEmailSource, refetchEmailSource, syncSocialMediaSources } from '@/bypassAcl/emailFetchServices';
import { skipIndexDelete } from '@/bypassAcl/indexDeleteServices';
import { forEachWorkspace, resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { processJobTx } from '@/bypassAcl/transactions/delayedMessageWorker';
import { createEtaBreachSystemMessage, commitStageEtaDecision, dispatchStageEtaNotifications } from '@/bypassAcl/ticketEtaServices';
import { markTicketsStageOverdue } from '@/bypassAcl/ticketServices';
import { config, config as appConfig } from '@/config/env';
import { DatabaseClient, db, readReplicaDb } from '@/database/client';
import type { DbCall } from '@/database/db';
import { repositories } from '@/database/repositories';
import { PENDING_CALL_TTL_MS } from '@/database/repositories/callRepository';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { adapterRegistry } from '@/integrations/core/adapterRegistry';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { isPollableSource, POLL_CATCH_UP_OPTIONS, type CatchUpOptions } from '@/integrations/adapters/google/mailboxPoll';
import { toGooglePlayErrorResponse } from '@/integrations/adapters/social-media/google-play/client';
import { reconcilePendingResponses } from '@/integrations/adapters/social-media/app-store';
import { socialMediaService } from '@/integrations/social-media/socialMediaService';
import { notificationService as callNotificationService } from '@/services/notificationService';
import { notificationService } from '@/notification-service';
import { nudgeEvaluationEngine } from '@/nudges/engine';
import type { ActivityEventNudgePayload } from '@/nudges/types';
import type { CursorCatchupJobData, EmailFetchJobData, EmailFetchQueueJobData, SocialMediaFetchJobData } from '@/queues/emailFetchQueue';
import type { DelayedMessageJobData } from '@/queues/delayedMessageQueue';
import type { ProactiveEpisodeJob } from '@/queues/proactiveEpisodeQueue';
import type { ScheduledMessageJobData } from '@/queues/scheduledMessageQueue';
import { activityService } from '@/services/activity/activityService';
import { brainFileForJob, handleBrainFile } from '@/services/brain/brainIndexer';
import { callActivationService } from '@/services/callActivationService';
import { callSideEffectService } from '@/services/callSideEffectService';
import { conversationService } from '@/services/conversationService';
import { logDetailedSummaryFailed } from '@/services/detailedSummaryFailureLog';
import { isPlainAddress } from '@/services/dlResolver';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { sealForVespaGateway } from '@/services/encryption/transformForRecipient';
import { handledByOrchestrator, handOffToOrchestrator } from '@/services/indexing/orchestratorHost';
import { updateCollectionItemStatus } from '@/services/indexing/collectionItemStatus';
import { orchestratorWrites } from '@/services/indexing/orchestratorClient';
import { evaluatePlanningRisk } from '@/services/etaManagement';
import { getHttpStatus, GoogleService, type GmailSourceRow } from '@/services/googleService';
import { runExclusiveMailboxSync } from '@/services/gmailMailboxLock';
import { isHumanParticipant, livekitService } from '@/services/liveKitService';
import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import { onDeadline, onDraft, onDraftTimeout, onMessage, onRecheck } from '@/services/proactivity/pipeline';
import { recurringCallService } from '@/services/recurringCallService';
import { redisService } from '@/services/redisService';
import { seedSyncCursor } from '@/services/syncCursorRecovery';
import { isCallProviderSourceType } from '@/services/telephony/callProviderIds';
import { userActivityStatusService } from '@/services/userActivityStatusService';
import { pickSamTranscriptFields } from '@/services/vespaSamTranscriptTransformer';
import { getTicketBotActorId, getUsersToNotifyForTicket, calculateDaysOverdueMidnight, OPEN_STATUSES, type TicketWithStageInfo } from '@/utils/etaNotificationUtils';
import { logger } from '@/utils/logger';
import { fileSchema, samTranscriptSchema, SubApp, type InsertDocument, type VespaSchema } from '@/vespa/src/types';
import { TicketsSideEffectHandler } from '@/zero/side-effects/tables/tickets-handler';
import { MessagesSideEffectHandler } from '@/zero/side-effects/tables/messages-handler';
import { cleanupDelayedMessageAttachmentsPrisma } from '@/zero/utils/attachmentEntityCleanup';
import { deliverDelayedMessage } from '@/zero/utils/delayedMessageDelivery';
import { validateVespaJob } from '@/zero/vespa-injection/core/jobValidation';
import { computeCanvasPermissions, fetchAndMapBySchema, fetchDataBySchema, mapBySchema } from '@/zero/vespa-injection/core/mapper';
import type { VespaJob, VespaJobType } from '@/zero/vespa-injection/core/types';
import { vespaPostIngestHooks } from '@/workers/vespaPostIngestHooks';

const prisma = DatabaseClient.getInstance();

// AI provisioning (LiteLLM teams, users and keys for Claw) is removed: its LiteLLM admin calls
// would answer a new API key the backend would have to read, and nothing outside goes direct any
// more. The AiProvisioningStatus and OrgLLMServiceAccountCredential tables stay. Kept commented
// out for reference.
//
// // ========== aiProvisioningWorker ==========
//
// interface OrgLiteLLMServiceAccountCredentials {
//   source: 'xyne-spaces';
//   litellmTeamId: string;
//   litellmUserId?: string;
//   key?: string;
//   tokenId?: string;
//   keyName?: string;
//   keyAlias?: string;
//   providerUrl: string;
//   defaultModel?: string | null;
//   defaultModels?: string[];
//   serviceAccountName?: string;
//   serviceAccountAlias?: string;
//   expires?: string;
//   teamAlias?: string;
//   purpose?: OrgLLMServiceAccountPurpose;
//   provisionedAt: string;
// }
//
// const ORG_SERVICE_ACCOUNT_PURPOSES = [
//   OrgLLMServiceAccountPurpose.DEFAULT,
//   OrgLLMServiceAccountPurpose.ASK_AI,
//   OrgLLMServiceAccountPurpose.CALL_TRANSCRIPT,
//   OrgLLMServiceAccountPurpose.ACTIVITY_CLASSIFICATION,
//   OrgLLMServiceAccountPurpose.CLAW_ORG_KEY,
// ] as const;
//
// async function provisionAiOrg(orgId: string): Promise<void> {
//   const orgPayload = await buildOrgPayload(orgId);
//   await clawSpacesSyncClient.syncOrg(orgPayload);
//   const teamId = await ensureLiteLLMTeamForOrg(orgPayload);
//   await ensureOrgLiteLLMServiceAccountCredentials(orgPayload, teamId);
// }
//
// async function provisionAiWorkspace(workspaceId: string): Promise<void> {
//   const workspacePayload = await buildWorkspacePayload(workspaceId);
//   const orgPayload = await buildOrgPayload(workspacePayload.spacesOrgId);
//
//   await clawSpacesSyncClient.syncOrg(orgPayload);
//   await clawSpacesSyncClient.syncWorkspace(workspacePayload);
//   const teamId = await ensureLiteLLMTeamForOrg(orgPayload);
//   await ensureOrgLiteLLMServiceAccountCredentials(orgPayload, teamId);
// }
//
// async function provisionAiUser(orgMemberId: string): Promise<void> {
//   const sourceUser = await prisma.user.findFirst({
//     where: { orgMemberId, leftAt: null },
//     orderBy: { createdAt: 'asc' },
//     select: { id: true },
//   });
//   if (!sourceUser) {
//     throw new ClawSpacesSyncError(
//       `No active workspace user found for AI provisioning org member: ${orgMemberId}`,
//       { retryable: false },
//     );
//   }
//
//   const userPayload = await buildUserPayload(sourceUser.id);
//   const clawUserPayload: ClawSyncUserPayload = { ...userPayload };
//   const orgPayload = await buildOrgPayload(userPayload.spacesOrgId);
//   const workspacePayload = await buildWorkspacePayload(userPayload.spacesWorkspaceId);
//   const userBudget = config.aiProvisioning.enterpriseWorkspaceUserBudget ?? undefined;
//
//   const firstOrgMember = await isFirstOrgMember(
//     userPayload.spacesOrgId,
//     userPayload.spacesOrgMemberId,
//   );
//   if (firstOrgMember) {
//     clawUserPayload.grantClawAdmin = true;
//   }
//
//   await clawSpacesSyncClient.syncOrg(orgPayload);
//   await clawSpacesSyncClient.syncWorkspace(workspacePayload);
//   await clawSpacesSyncClient.syncUser(clawUserPayload);
//
//   // LiteLLM KEY creation stays behind the env flag: orgs without managed
//   if (!config.aiProvisioning.enableUserProvisioning) {
//     logger.info('[AI-PROVISIONING-WORKER] User key provisioning disabled — skipping LiteLLM key creation', {
//       subjectId: orgMemberId,
//     });
//     return;
//   }
//
//   const teamId = await ensureLiteLLMTeamForOrg(orgPayload);
//   await ensureOrgLiteLLMServiceAccountCredentials(orgPayload, teamId);
//   // A Spaces user row is a workspace membership. LiteLLM keys must instead
//   // belong to the person within the organization, so all key provisioning
//   // uses the stable org-member ID.
//   const canonicalProvisioningUserId = userPayload.spacesOrgMemberId;
//   const { litellmUserId } = await litellmProvisioningClient.createUser({
//     orgId: userPayload.spacesOrgId,
//     userId: canonicalProvisioningUserId,
//     email: userPayload.email,
//     name: userPayload.name,
//     teamId,
//     budget: userBudget,
//     metadata: {
//       spaces_org_member_id: userPayload.spacesOrgMemberId,
//       spaces_workspace_id: userPayload.spacesWorkspaceId,
//       spaces_user_id: userPayload.spacesUserId,
//     },
//   });
//   const key = await litellmProvisioningClient.generateKey({
//     orgId: userPayload.spacesOrgId,
//     userId: canonicalProvisioningUserId,
//     email: userPayload.email,
//     litellmUserId,
//     teamId,
//     budget: userBudget,
//     metadata: {
//       spaces_org_member_id: userPayload.spacesOrgMemberId,
//       spaces_workspace_id: userPayload.spacesWorkspaceId,
//       spaces_user_id: userPayload.spacesUserId,
//     },
//   });
//
//   await litellmProvisioningClient.storeUserKey({
//     userId: canonicalProvisioningUserId,
//     orgId: userPayload.spacesOrgId,
//     spacesOrgId: userPayload.spacesOrgId,
//     spacesWorkspaceId: userPayload.spacesWorkspaceId,
//     spacesOrgMemberId: userPayload.spacesOrgMemberId,
//     litellmUserId,
//     teamId,
//     key: key.key,
//     tokenId: key.tokenId,
//     keyName: key.keyName,
//     keyAlias: key.keyAlias,
//     expires: key.expires,
//   });
// }
//
// async function ensureLiteLLMTeamForOrg(orgPayload: ClawSyncOrgPayload): Promise<string> {
//   const existing = await getOrgLiteLLMTeamId(orgPayload.spacesOrgId);
//
//   if (existing) {
//     await litellmProvisioningClient.storeTeam({
//       orgId: orgPayload.spacesOrgId,
//       teamId: existing,
//       teamAlias: orgPayload.name,
//       status: orgPayload.status,
//     });
//     return existing;
//   }
//
//   const team = await litellmProvisioningClient.createTeam({
//     orgId: orgPayload.spacesOrgId,
//     teamAlias: orgPayload.name,
//   });
//
//   await litellmProvisioningClient.storeTeam({
//     orgId: orgPayload.spacesOrgId,
//     teamId: team.teamId,
//     teamAlias: team.teamAlias ?? orgPayload.name,
//     status: orgPayload.status,
//   });
//   return team.teamId;
// }
//
// async function getOrgLiteLLMTeamId(orgId: string): Promise<string | null> {
//   const credential = await prisma.orgLLMServiceAccountCredential.findUnique({
//     where: {
//       orgId_provider_purpose: {
//         orgId,
//         provider: OrgLLMServiceAccountProvider.LITELLM,
//         purpose: OrgLLMServiceAccountPurpose.DEFAULT,
//       },
//     },
//     select: {
//       credentials: true,
//       status: true,
//     },
//   });
//
//   if (!credential || credential.status === OrgLLMServiceAccountCredentialStatus.REVOKED) {
//     return null;
//   }
//
//   try {
//     const parsed = JSON.parse(decrypt(credential.credentials)) as Partial<OrgLiteLLMServiceAccountCredentials>;
//     return typeof parsed.litellmTeamId === 'string' && parsed.litellmTeamId.trim()
//       ? parsed.litellmTeamId
//       : null;
//   } catch (error) {
//     const message = error instanceof Error ? error.message : String(error);
//     throw new LiteLLMProvisioningError(
//       `Failed to read org LiteLLM service account credentials for org ${orgId}: ${message}`,
//       { retryable: false },
//     );
//   }
// }
//
// async function ensureOrgLiteLLMServiceAccountCredentials(
//   orgPayload: ClawSyncOrgPayload,
//   litellmTeamId: string,
// ): Promise<void> {
//   for (const purpose of ORG_SERVICE_ACCOUNT_PURPOSES) {
//     await ensureOrgLiteLLMServiceAccountCredential(orgPayload, litellmTeamId, purpose);
//   }
// }
//
// async function ensureOrgLiteLLMServiceAccountCredential(
//   orgPayload: ClawSyncOrgPayload,
//   litellmTeamId: string,
//   purpose: OrgLLMServiceAccountPurpose,
// ): Promise<void> {
//   const existing = await prisma.orgLLMServiceAccountCredential.findUnique({
//     where: {
//       orgId_provider_purpose: {
//         orgId: orgPayload.spacesOrgId,
//         provider: OrgLLMServiceAccountProvider.LITELLM,
//         purpose,
//       },
//     },
//     select: {
//       status: true,
//     },
//   });
//
//   if (existing?.status === OrgLLMServiceAccountCredentialStatus.ACTIVE) {
//     return;
//   }
//
//   const serviceAccount = buildOrgServiceAccountIdentity(orgPayload, purpose);
//   await storeOrgLiteLLMServiceAccountCredential({
//     orgPayload,
//     litellmTeamId,
//     purpose,
//     status: OrgLLMServiceAccountCredentialStatus.PENDING,
//     litellmUserId: serviceAccount.litellmUserId,
//     keyAlias: serviceAccount.keyAlias,
//     serviceAccountName: serviceAccount.name,
//     serviceAccountAlias: serviceAccount.alias,
//   });
//
//   const { litellmUserId } = await litellmProvisioningClient.createUser({
//     orgId: orgPayload.spacesOrgId,
//     userId: serviceAccount.externalUserId,
//     email: serviceAccount.email,
//     name: serviceAccount.name,
//     teamId: litellmTeamId,
//     litellmUserId: serviceAccount.litellmUserId,
//     metadata: {
//       purpose,
//       source: 'xyne-spaces',
//       service_account: true,
//     },
//   });
//   const key = await litellmProvisioningClient.generateKey({
//     orgId: orgPayload.spacesOrgId,
//     userId: serviceAccount.externalUserId,
//     email: serviceAccount.email,
//     litellmUserId,
//     teamId: litellmTeamId,
//     keyAlias: serviceAccount.keyAlias,
//     metadata: {
//       purpose,
//       source: 'xyne-spaces',
//       service_account: true,
//     },
//   });
//
//   await storeOrgLiteLLMServiceAccountCredential({
//     orgPayload,
//     litellmTeamId,
//     purpose,
//     status: OrgLLMServiceAccountCredentialStatus.ACTIVE,
//     litellmUserId,
//     key: key.key,
//     tokenId: key.tokenId,
//     keyName: key.keyName,
//     keyAlias: key.keyAlias,
//     serviceAccountName: serviceAccount.name,
//     serviceAccountAlias: serviceAccount.alias,
//     expires: key.expires,
//   });
//
//   if (purpose === OrgLLMServiceAccountPurpose.CLAW_ORG_KEY) {
//     await litellmProvisioningClient.storeOrgKey({
//       orgId: orgPayload.spacesOrgId,
//       key: key.key,
//       teamId: litellmTeamId,
//       tokenId: key.tokenId,
//       keyName: key.keyName,
//       keyAlias: key.keyAlias,
//       expires: key.expires,
//     });
//   }
// }
//
// function buildOrgServiceAccountIdentity(
//   orgPayload: ClawSyncOrgPayload,
//   purpose: OrgLLMServiceAccountPurpose,
// ): {
//   externalUserId: string;
//   litellmUserId: string;
//   email: string;
//   name: string;
//   alias: string;
//   keyAlias: string;
// } {
//   const orgName = orgPayload.name || orgPayload.spacesOrgId;
//   const serviceAccountName = `${purpose}-${orgName}-service-account`;
//   const orgSlug = slugify(orgName);
//   const purposeSlug = purpose.toLowerCase().replace(/_/g, '-');
//   const externalUserId = `${orgPayload.spacesOrgId}-${purpose}`;
//
//   return {
//     externalUserId,
//     litellmUserId: `claw-service-account-${orgPayload.spacesOrgId}-${purpose}`,
//     email: `${purposeSlug}@${orgSlug}-service-account`,
//     name: serviceAccountName,
//     alias: serviceAccountName,
//     keyAlias: serviceAccountName,
//   };
// }
//
// async function storeOrgLiteLLMServiceAccountCredential(params: {
//   orgPayload: ClawSyncOrgPayload;
//   litellmTeamId: string;
//   purpose: OrgLLMServiceAccountPurpose;
//   status: OrgLLMServiceAccountCredentialStatus;
//   litellmUserId?: string;
//   key?: string;
//   tokenId?: string;
//   keyName?: string;
//   keyAlias?: string;
//   serviceAccountName?: string;
//   serviceAccountAlias?: string;
//   expires?: string;
// }): Promise<void> {
//   const {
//     orgPayload,
//     litellmTeamId,
//     purpose,
//     status,
//     litellmUserId,
//     key,
//     tokenId,
//     keyName,
//     keyAlias,
//     serviceAccountName,
//     serviceAccountAlias,
//     expires,
//   } = params;
//   const now = new Date();
//   const credentials: OrgLiteLLMServiceAccountCredentials = {
//     source: 'xyne-spaces',
//     litellmTeamId,
//     litellmUserId,
//     key,
//     tokenId,
//     keyName,
//     keyAlias,
//     providerUrl: config.litellm.baseUrl,
//     defaultModel: config.aiProvisioning.orgDefaultModels[0] ?? null,
//     defaultModels: config.aiProvisioning.orgDefaultModels,
//     serviceAccountName,
//     serviceAccountAlias,
//     expires,
//     teamAlias: orgPayload.name,
//     purpose,
//     provisionedAt: now.toISOString(),
//   };
//
//   await storeOrgLiteLLMEncryptedCredentials({
//     orgPayload,
//     purpose,
//     status,
//     credentials,
//   });
// }
//
// async function storeOrgLiteLLMEncryptedCredentials(params: {
//   orgPayload: ClawSyncOrgPayload;
//   purpose: OrgLLMServiceAccountPurpose;
//   status: OrgLLMServiceAccountCredentialStatus;
//   credentials: OrgLiteLLMServiceAccountCredentials;
// }): Promise<void> {
//   const { orgPayload, purpose, status, credentials } = params;
//   const now = new Date();
//   let encryptedCredentials: string;
//   try {
//     encryptedCredentials = encrypt(JSON.stringify(credentials));
//   } catch (error) {
//     const message = error instanceof Error ? error.message : String(error);
//     throw new LiteLLMProvisioningError(
//       `Failed to encrypt org LiteLLM service account credentials for org ${orgPayload.spacesOrgId}: ${message}`,
//       { retryable: false },
//     );
//   }
//
//   await prisma.orgLLMServiceAccountCredential.upsert({
//     where: {
//       orgId_provider_purpose: {
//         orgId: orgPayload.spacesOrgId,
//         provider: OrgLLMServiceAccountProvider.LITELLM,
//         purpose,
//       },
//     },
//     create: {
//       orgId: orgPayload.spacesOrgId,
//       provider: OrgLLMServiceAccountProvider.LITELLM,
//       purpose,
//       credentials: encryptedCredentials,
//       status,
//       lastProvisionedAt:
//         status === OrgLLMServiceAccountCredentialStatus.ACTIVE ? now : null,
//       createdAt: now,
//       updatedAt: now,
//     },
//     update: {
//       credentials: encryptedCredentials,
//       status,
//       lastProvisionedAt:
//         status === OrgLLMServiceAccountCredentialStatus.ACTIVE ? now : null,
//       updatedAt: now,
//     },
//   });
// }
//
// async function buildOrgPayload(orgId: string): Promise<ClawSyncOrgPayload> {
//   const org = await prisma.organization.findUnique({
//     where: { orgId },
//     select: {
//       orgId: true,
//       name: true,
//       description: true,
//       createdBy: true,
//       status: true,
//     },
//   });
//
//   if (!org) {
//     throw new ClawSpacesSyncError(`Organization not found for AI provisioning: ${orgId}`, {
//       retryable: false,
//     });
//   }
//
//   return {
//     spacesOrgId: org.orgId,
//     name: org.name,
//     description: org.description,
//     createdBySpacesUserId: org.createdBy,
//     status: org.status,
//   };
// }
//
// async function buildWorkspacePayload(workspaceId: string): Promise<ClawSyncWorkspacePayload> {
//   const workspace = await prisma.workspace.findUnique({
//     where: { id: workspaceId },
//     select: {
//       id: true,
//       orgId: true,
//       name: true,
//       description: true,
//       createdBy: true,
//       status: true,
//       organization: {
//         select: {
//           name: true,
//         },
//       },
//     },
//   });
//
//   if (!workspace) {
//     throw new ClawSpacesSyncError(`Workspace not found for AI provisioning: ${workspaceId}`, {
//       retryable: false,
//     });
//   }
//
//   return {
//     spacesWorkspaceId: workspace.id,
//     spacesOrgId: workspace.orgId,
//     name: workspace.name,
//     orgName: workspace.organization.name,
//     description: workspace.description,
//     createdBySpacesUserId: workspace.createdBy,
//     status: workspace.status,
//   };
// }
//
// async function buildUserPayload(userId: string): Promise<ClawSyncUserPayload> {
//   const user = await prisma.user.findUnique({
//     where: { id: userId },
//     select: {
//       id: true,
//       email: true,
//       name: true,
//       role: true,
//       orgMemberId: true,
//       status: true,
//       workspace: {
//         select: {
//           id: true,
//           orgId: true,
//           name: true,
//           createdBy: true,
//           organization: {
//             select: {
//               name: true,
//             },
//           },
//         },
//       },
//     },
//   });
//
//   if (!user) {
//     throw new ClawSpacesSyncError(`User not found for AI provisioning: ${userId}`, {
//       retryable: false,
//     });
//   }
//   if (!user.orgMemberId.trim()) {
//     throw new ClawSpacesSyncError(
//       `Cannot provision AI credentials without an org member id for Spaces user ${user.id}`,
//       { retryable: false },
//     );
//   }
//
//   return {
//     spacesUserId: user.id,
//     spacesWorkspaceId: user.workspace.id,
//     spacesOrgId: user.workspace.orgId,
//     spacesOrgMemberId: user.orgMemberId,
//     email: user.email,
//     name: user.name,
//     role: user.role,
//     workspaceName: user.workspace.name,
//     orgName: user.workspace.organization.name,
//     createdBySpacesUserId: user.workspace.createdBy,
//     status: user.status,
//   };
// }
//
// async function isFirstOrgMember(orgId: string, orgMemberId: string): Promise<boolean> {
//   const firstMember = await prisma.orgMember.findFirst({
//     where: { orgId, leftAt: null },
//     orderBy: { joinedAt: 'asc' },
//     select: { memberId: true },
//   });
//   return firstMember?.memberId === orgMemberId;
// }
// function slugify(value: string): string {
//   const slug = value
//     .trim()
//     .toLowerCase()
//     .replace(/[^a-z0-9]+/g, '-')
//     .replace(/^-+|-+$/g, '');
//
//   return slug || 'org';
// }
//
// /** Moved from workers/aiProvisioningWorker.ts. Provisions an org (claw sync, LiteLLM team and service-account keys) as the service actor inside one of its workspaces. */
// export function provisionAiOrgInWorkspace(orgWorkspaceId: string, orgId: string): Promise<void> {
//   return asService(
//     ['Organization', 'OrgLLMServiceAccountCredential'],
//     'ai provisioning (org): provision the org, in one of its workspaces',
//     'ai-provisioning',
//     orgWorkspaceId,
//     async () => await provisionAiOrg(orgId),
//   );
// }
//
// /** Moved from workers/aiProvisioningWorker.ts. The subject is the workspace itself: sync it (and its org) to claw and LiteLLM inside it. */
// export function provisionAiWorkspaceById(workspaceId: string): Promise<void> {
//   return asService(
//     ['Workspace', 'Organization', 'OrgLLMServiceAccountCredential'],
//     'AI provisioning: sync one workspace (and its org) to claw and LiteLLM',
//     'ai-provisioning-worker',
//     workspaceId,
//     async () => await provisionAiWorkspace(workspaceId),
//   );
// }
//
// /** Moved from workers/aiProvisioningWorker.ts. The org member's oldest active user in one workspace, to pick the workspace holding their oldest user. */
// export function getOldestActiveAiUserInWorkspace(workspaceId: string, orgMemberId: string): Promise<{ createdAt: Date } | null> {
//   return asService(
//     ['User'],
//     "ai provisioning (user): the member's oldest active user in this workspace",
//     'ai-provisioning',
//     workspaceId,
//     async () =>
//       await prisma.user.findFirst({
//         where: { orgMemberId, leftAt: null },
//         orderBy: { createdAt: 'asc' },
//         select: { createdAt: true },
//       }),
//   );
// }
//
// /** Moved from workers/aiProvisioningWorker.ts. Provisions an org member (claw sync, LiteLLM user and key) inside the workspace of their oldest active user. */
// export function provisionAiUserInWorkspace(workspaceId: string, orgMemberId: string): Promise<void> {
//   return asService(
//     ['User', 'Organization', 'Workspace', 'OrgMember', 'OrgLLMServiceAccountCredential'],
//     "ai provisioning (user): provision the member, in the workspace of their oldest active user",
//     'ai-provisioning',
//     workspaceId,
//     async () => await provisionAiUser(orgMemberId),
//   );
// }
//
//
// ========== callTimeoutWorker ==========

const callTimeoutLog = logger.child({ module: 'CallTimeoutWorker' });
const MAX_TIMEOUT_JOB_AGE_MS = 10 * 60 * 1000;

async function processCallTimeoutJob(data: { callId: string; participantId: string }, jobTimestamp: number | undefined, jobId: Bull.JobId) {
  const { callId, participantId } = data;
  callTimeoutLog.info(`Processing timeout for participant ${participantId} in call ${callId}`);

  if (typeof jobTimestamp !== 'number' || Date.now() - jobTimestamp > MAX_TIMEOUT_JOB_AGE_MS) {
      callTimeoutLog.warn(`Call timeout job for participant ${participantId} is stale or malformed, skipping`);
      return;
  }

  try {
      // 1. Fetch Participant
      const participant = await db.callParticipant.findFirst({
          where: { id: participantId, callId },
      });

      if (!participant) {
          callTimeoutLog.warn(`Participant ${participantId} not found in call ${callId}, skipping timeout processing`);
          return;
      }
      const invitedByUserId = participant.invitedBy;

      if (participant.isExternal) {
          callTimeoutLog.info(`Participant ${participantId} is external, skipping timeout notification`);
          return;
      }

      // 2. Check status - only timeout if still INVITED
      if (participant.response === InvitationResponse.INVITED) {
          callTimeoutLog.info(`Participant ${participantId} timed out (still INVITED). Updating to MISSED.`);
          
          // 3. Update to MISSED
          await db.callParticipant.update({
              where: { id: participantId },
              data: {
                  response: InvitationResponse.MISSED,
                  respondedAt: new Date(),
              }
          });

          // Fetch Call and User for notifications
          const call = await db.call.findUnique({ where: { id: participant.callId } });
          const user = await db.user.findUnique({ where: { id: participant.userId } });
          
          if (!call) return; // Should not happen

          // 4. Send "User Unavailable" to Caller
          const recipientName = user?.name || 'User';
          await callNotificationService.createNotification(invitedByUserId, {
              title: 'Call Missed',
              message: `${recipientName} is unavailable.`,
              type: NotificationType.MISSED_CALL,
              relatedEntityType: 'call',
              relatedEntityId: call.externalId,
              metadata: {
                  callId: call.externalId,
                  channelId: call.channelId,
                  callerId: invitedByUserId,
                  callerName: recipientName,
                  callType: call.callType,
                  reason: 'unavailable'
              }
          });

          // 5. Send "Missed Call" to Recipient
          const caller = await db.user.findUnique({ where: { id: invitedByUserId } });
          const callerName = caller?.name || 'Someone';
          
          await callNotificationService.createNotification(participant.userId, {
              title: 'Missed Call',
              message: `You missed a call from ${callerName}`,
              type: NotificationType.MISSED_CALL,
              relatedEntityType: 'call',
              relatedEntityId: call.externalId,
              metadata: {
                 callId: call.externalId,
                 channelId: call.channelId,
                 callerId: invitedByUserId,
                 callerName: callerName,
                 callType: call.callType,
                 reason: 'timeout'
              }
          });


          
          callTimeoutLog.info(`Timeout processed for ${participantId}: Updated to MISSED, notified caller.`);
      } else {
          callTimeoutLog.info(`Participant ${participantId} status is ${participant.response}, skipping timeout.`);
      }

  } catch (error) {
      callTimeoutLog.error(`Error processing call timeout job ${jobId}:`, error);
      throw error;
  }
}

/** Moved from workers/callTimeoutWorker.ts. Marks one unanswered call invite missed and notifies, as the service actor in the call's workspace. */
export function processCallTimeoutJobInWorkspace(
  workspaceId: string,
  data: { callId: string; participantId: string },
  jobTimestamp: number | undefined,
  jobId: Bull.JobId,
): Promise<void> {
  return asService(
    ['CallParticipant', 'Call', 'User', 'Notification'],
    'call timeout worker: mark one unanswered invite missed and notify, in the call\'s workspace',
    'call-timeout-worker',
    workspaceId,
    async () => await processCallTimeoutJob(data, jobTimestamp, jobId),
  );
}


// ========== callValidationWorker ==========

// A recording whose detailed summary has been 'pending' this long with no row
// activity is treated as stranded (the API process that owned the in-flight
// generation is gone). Must stay above the worst-case honest run — roughly
// 55 min with callLlmRetry's 5 attempts × 5 min timeout plus 2/4/8/16 min
// backoff — so a slow-but-alive run is not swept prematurely. If one is, it
// simply overwrites 'failed' with 'ready' when it finishes.
const SUMMARY_PENDING_STALE_MS = 60 * 60 * 1000; // 1 hour
const SUMMARY_SWEEP_BATCH_SIZE = 50;

const ACTIVE_CALL_BATCH_SIZE = 100;
const STALE_SCHEDULED_BATCH_SIZE = 100;
/** Grace for participant_joined to arrive before an occupied PENDING room is activated from here. */
const PENDING_ACTIVATION_RETRY_AGE_MS = 60 * 1000;
const STRANDED_PARTICIPANT_BATCH_SIZE = 100;
const IN_CALL_SWEEP_BATCH_SIZE = 500;

async function validateLiveActiveCalls(): Promise<void> {
  try {
    const activeCalls = await repositories.calls.findAllActiveCalls(ACTIVE_CALL_BATCH_SIZE);

    if (activeCalls.length === 0) {
      logger.debug('[CallValidationWorker] No active calls to validate');
      return;
    }

    logger.info(`[CallValidationWorker] Validating ${activeCalls.length} active calls`);

    // Fetch all room info in a single API call (much more efficient than one call per room)
    const roomNames = activeCalls.map(call => call.externalId);
    const roomInfos = await livekitService.listRooms(roomNames);
    
    // Create a map for quick lookup: roomName -> roomInfo
    const roomInfoMap = new Map(roomInfos.map(room => [room.name, room]));

    logger.debug(`[CallValidationWorker] Fetched info for ${roomInfos.length}/${roomNames.length} rooms from LiveKit`);

    // Validate each call sequentially using the fetched room data
    for (const call of activeCalls) {
      await validateCall(call, roomInfoMap);
    }
  } catch (error) {
    logger.error('[CallValidationWorker] Error validating live active calls:', error);
  }
}

/**
 * Defense mechanism: find SCHEDULED calls whose endsAt has passed and
 * verify there is no active LiveKit room for them. If there is no room,
 * mark the call as ENDED. This catches cases where the Bull auto-end job
 * was lost (e.g. Redis restart, cancelled instance chain broken, etc.).
 */
async function cleanupStaleScheduledCalls(): Promise<void> {
  try {
    const staleCalls = await repositories.calls.findStaleScheduledCalls(STALE_SCHEDULED_BATCH_SIZE, [
      CallOrigin.GOOGLE_CALENDAR,
      CallOrigin.MICROSOFT_CALENDAR,
    ]);

    if (staleCalls.length === 0) {
      logger.debug('[CallValidationWorker] No stale scheduled calls found');
      return;
    }

    logger.info(`[CallValidationWorker] Found ${staleCalls.length} stale scheduled call(s) to inspect`);

    // Batch-fetch room info for all stale calls
    const roomNames = staleCalls.map(call => call.externalId);
    const roomInfos = await livekitService.listRooms(roomNames);
    const roomInfoMap = new Map(roomInfos.map(room => [room.name, room]));

    for (const call of staleCalls) {
      await endStaleScheduledCall(call, roomInfoMap);
    }
  } catch (error) {
    logger.error('[CallValidationWorker] Error cleaning up stale scheduled calls:', error);
  }
}

/**
 * A PENDING row is normally activated by the first participant_joined or cancelled
 * by room_finished. Two things can leave it behind: the activation failed (or the
 * webhook never arrived) while people are in the room, or nobody ever joined and
 * room_finished was lost. The first is retried from the stored intent once the row
 * is a minute old; the second is cancelled after PENDING_CALL_TTL_MS. A room with a
 * person in it is never cancelled: a real call must not end up CANCELLED with its
 * participants, conversation and history missing.
 *
 * Only people count. numParticipants includes agents and egress, and an agent
 * dispatched at room creation sits in the room before anyone joins; activating on
 * that would ring the invitees for a call nobody is in.
 */
async function cleanupStalePendingCalls(): Promise<void> {
  try {
    const now = Date.now();
    const retryBefore = new Date(now - PENDING_ACTIVATION_RETRY_AGE_MS);
    const cancelBefore = new Date(now - PENDING_CALL_TTL_MS);
    const staleCalls = await repositories.calls.findStalePendingCalls(STALE_SCHEDULED_BATCH_SIZE, retryBefore);
    if (staleCalls.length === 0) return;

    const roomInfos = await livekitService.listRooms(staleCalls.map(call => call.externalId));
    const nonEmptyRooms = new Set(
      roomInfos.filter(room => room.numParticipants > 0).map(room => room.name as string),
    );

    for (const call of staleCalls) {
      if (nonEmptyRooms.has(call.externalId)) {
        let joinerId: string | undefined;
        try {
          const participants = await livekitService.listParticipantsOrThrow(call.externalId);
          joinerId = participants.find(isHumanParticipant)?.identity;
        } catch (error) {
          // Unknown occupancy: neither activate nor cancel; the next sweep looks again.
          logger.error(`[CallValidationWorker] Failed to list participants for pending call ${call.externalId}:`, error);
          continue;
        }
        if (joinerId) {
          // Note-taker recordings activate through noteTakerCallRepository, not the
          // channel-call path; leave an occupied one for its own webhook.
          if (call.callType !== CallType.HEADLESS) {
            await retryPendingActivation(call, joinerId);
          }
          continue;
        }
        // Only agents or egress: nobody has joined, so treat it like an empty room.
      }
      if (call.createdAt >= cancelBefore) continue;
      const cancelled = await repositories.calls.cancelPendingCall(call.id, new Date());
      if (cancelled) {
        logger.info(`[CallValidationWorker] Cancelled stale pending call ${call.externalId}`);
      }
    }
  } catch (error) {
    logger.error('[CallValidationWorker] Error cleaning up stale pending calls:', error);
  }
}

/** A person is in the room but its participant_joined never activated the row: do it now. */
async function retryPendingActivation(call: DbCall, joiningUserId: string): Promise<void> {
  try {
    logger.warn(`[CallValidationWorker] pending_call_activation_retry | room=${call.externalId}, joiner=${joiningUserId}`);
    const activated = await callActivationService.activatePendingCall(call, joiningUserId);
    if (activated) {
      logger.info(`[CallValidationWorker] Activated pending call ${call.externalId} from its stored intent`);
    }
  } catch (error) {
    logger.error(`[CallValidationWorker] Failed to retry activation for pending call ${call.externalId}:`, error);
  }
}

async function endStaleScheduledCall(call: DbCall, roomInfoMap: Map<string, any>): Promise<void> {
  const { id: callId, externalId, recurringSeriesId } = call;

  try {
    const roomInfo = roomInfoMap.get(externalId);

    if (roomInfo && roomInfo.numParticipants > 0) {
      // A live room exists with active participants — the call is actually ongoing.
      // The webhook will handle transitioning it to ENDED when the room finishes.
      logger.info(
        `[CallValidationWorker] Stale scheduled call ${externalId} has an active LiveKit room (${roomInfo.numParticipants} participant(s)) — skipping`,
      );
      return;
    }

    // No room or empty room — safe to end
    await repositories.calls.update(callId, { status: CallStatus.ENDED });
    logger.info(
      `[CallValidationWorker] Ended stale scheduled call ${externalId} — endsAt passed with no active LiveKit room`,
    );

    // Trigger recurring series chain so the next instance gets its Bull jobs
    if (recurringSeriesId) {
      try {
        await Promise.all([
          recurringCallService.replenishInstanceBuffer(recurringSeriesId),
          recurringCallService.scheduleJobsForNextInstance(recurringSeriesId, call.endsAt ?? new Date()),
        ]);
        logger.info(
          `[CallValidationWorker] Replenished buffer and scheduled next Bull jobs for series ${recurringSeriesId}`,
        );
      } catch (err) {
        logger.error(
          `[CallValidationWorker] Failed to replenish/schedule next jobs for series ${recurringSeriesId}:`,
          err,
        );
      }
    }
  } catch (error) {
    logger.error(`[CallValidationWorker] Failed to clean up stale scheduled call ${externalId}:`, error);
  }
}

/**
 * Defense mechanism for stranded summary generation: summary work runs
 * in-process in the API (awaited in the transcript-ready webhook, or
 * fire-and-forget from the regenerate endpoint), so a backend restart
 * mid-run leaves Call.metadata.detailedSummaryStatus at 'pending' with
 * nothing to ever flip it. Marking such rows 'failed' lets the recording
 * screen (which trusts the backend status) surface "Try again" — the
 * status change reaches open screens through Zero sync.
 */
async function failStalePendingSummaries(): Promise<void> {
  try {
    const staleBefore = new Date(Date.now() - SUMMARY_PENDING_STALE_MS);
    const staleCalls = await repositories.calls.findStalePendingSummaryCalls(
      SUMMARY_SWEEP_BATCH_SIZE,
      staleBefore,
    );

    if (staleCalls.length === 0) {
      logger.debug('[CallValidationWorker] No stale pending summaries found');
      return;
    }

    logger.info(
      `[CallValidationWorker] Found ${staleCalls.length} recording(s) with a summary stuck in 'pending'`,
    );

    for (const call of staleCalls) {
      await failStalePendingSummary(call);
    }
  } catch (error) {
    logger.error('[CallValidationWorker] Error sweeping stale pending summaries:', error);
  }
}

async function failStalePendingSummary(call: DbCall): Promise<void> {
  const { externalId, endedAt, updatedAt } = call;

  try {
    await noteTakerTranscriptService.markDetailedSummaryStatus(call, 'failed');
    logDetailedSummaryFailed(externalId, 'stale_pending_swept');
    logger.info(
      `[CallValidationWorker] [${externalId}] detailed_summary_status_updated | from=pending, to=failed, reason=stale_pending_swept`,
      { endedAt, updatedAt },
    );
  } catch (error) {
    logger.error(`[CallValidationWorker] Failed to sweep stale pending summary ${externalId}:`, error);
  }
}

/**
 * Clear activityStatus = IN_CALL for users who are no longer in any active call.
 */
async function clearStaleInCallUsers(): Promise<void> {
  try {
    const cleared = await userActivityStatusService.reconcileInCallUsers(IN_CALL_SWEEP_BATCH_SIZE);

    if (cleared > 0) {
      logger.info(`[CallValidationWorker] Cleared stale IN_CALL activity status for ${cleared} user(s)`);
    } else {
      logger.debug('[CallValidationWorker] No stale IN_CALL users found');
    }
  } catch (error) {
    logger.error('[CallValidationWorker] Error clearing stale IN_CALL users:', error);
  }
}

/**
 * Mark ACCEPTED participants of calls that are no longer live as LEFT.
 */
async function markStrandedParticipantsAsLeft(): Promise<void> {
  try {
    const calls = await repositories.calls.findCallsWithStrandedParticipants(
      STRANDED_PARTICIPANT_BATCH_SIZE,
    );

    if (calls.length === 0) {
      logger.debug('[CallValidationWorker] No stranded ACCEPTED participants found');
      return;
    }

    let repaired = 0;

    for (const call of calls) {
      try {
        repaired += await repositories.calls.markStrandedParticipantsAsLeft(
          call.id,
          call.endedAt ?? new Date(),
        );
      } catch (error) {
        logger.error(
          `[CallValidationWorker] Failed to repair stranded participants for call ${call.externalId}:`,
          error,
        );
      }
    }

    logger.info(
      `[CallValidationWorker] Marked ${repaired} stranded participant(s) as LEFT across ${calls.length} non-live call(s)`,
    );
  } catch (error) {
    logger.error('[CallValidationWorker] Error repairing stranded participants:', error);
  }
}

async function validateCall(call: DbCall, roomInfoMap: Map<string, any>): Promise<void> {
  const { externalId } = call;
  
  try {
    // Get room info from the pre-fetched map (no API call needed)
    const roomInfo = roomInfoMap.get(externalId);

    let shouldEndCall = false;
    let reason = '';

    // Check if room doesn't exist
    if (!roomInfo) {
      shouldEndCall = true;
      reason = 'room not found';
    } else {
      // Use numParticipants from room info (no need for separate listParticipants call)
      logger.debug(
        `[CallValidationWorker] Room ${externalId} - numParticipants: ${roomInfo.numParticipants}`,
      );

      // Check if room has no active participants
      if (roomInfo.numParticipants === 0) {
        shouldEndCall = true;
        reason = 'no active participants';
      }
    }

    // Mark call as ended if either condition is true
    if (shouldEndCall) {
      await callSideEffectService.endOrphanedCall(call, reason);

      logger.info('[CallValidationWorker] Transcript will be processed when user views the ended call message');
    }
  } catch (error) {
    logger.error(`[CallValidationWorker] Failed to validate call ${externalId}:`, error);
    // Continue with other calls even if one fails
  }
}

/**
 * Moved from workers/callValidationWorker.ts. One validation cycle (stale calls, participants and summaries), run
 * once per workspace inside that workspace's scope; the checks run in parallel.
 */
export async function runCallValidationCycleInEachWorkspace(): Promise<void> {
  await forEachWorkspace(
    ['Call', 'CallParticipant', 'User', 'Message'],
    'call validation: settle stale calls, participants and summaries, one workspace at a time',
    'call-validation-worker',
    async () =>
      await Promise.all([
        validateLiveActiveCalls(),
        cleanupStaleScheduledCalls(),
        cleanupStalePendingCalls(),
        failStalePendingSummaries(),
        clearStaleInCallUsers(),
        markStrandedParticipantsAsLeft(),
      ]),
  );
}


// ========== delayedMessageWorker ==========

const DELAYED_MESSAGE_QUEUE_NAME = 'delayed-messages';

/** Prisma update payload for DelayedMessage – typed loosely until `prisma generate` runs. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DelayedMessageUpdate = Record<string, any>;

let delayedMessageQueue: Bull.Queue<DelayedMessageJobData> | null = null;
let delayedMessageQueuePromise: Promise<Bull.Queue<DelayedMessageJobData>> | null = null;

/** Moved from workers/delayedMessageWorker.ts (its getQueue). The worker's Bull queue, created on first use; the startup re-enqueue sweep needs it inside the per-workspace scope. */
export async function getDelayedMessageQueue(): Promise<Bull.Queue<DelayedMessageJobData>> {
  if (delayedMessageQueue) return delayedMessageQueue;
  if (delayedMessageQueuePromise) return delayedMessageQueuePromise;

  delayedMessageQueuePromise = (async () => {
    const redisConfig = { ...redisService.getRedisConfig(), lazyConnect: false };

    const queue = new Bull<DelayedMessageJobData>(DELAYED_MESSAGE_QUEUE_NAME, {
      redis: redisConfig,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
      },
      settings: {
        lockDuration: 120 * 1000,
        stalledInterval: 30 * 1000,
        maxStalledCount: 1,
      },
    });

    delayedMessageQueue = queue;
    return queue;
  })();

  try {
    return await delayedMessageQueuePromise;
  } finally {
    delayedMessageQueuePromise = null;
  }
}

/** Moved from workers/delayedMessageWorker.ts (its shutdown). Closes the worker's Bull queue, if one was created. */
export async function closeDelayedMessageQueue(): Promise<void> {
  if (delayedMessageQueue) {
    await delayedMessageQueue.close();
    delayedMessageQueue = null;
  }
  delayedMessageQueuePromise = null;
}

async function reenqueuePendingMessagesInScope(): Promise<void> {
  const queue = await getDelayedMessageQueue();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma = DatabaseClient.getInstance() as any;
  const pending = await prisma.delayedMessage.findMany({
    where: { status: DelayedMessageStatus.PENDING },
  });

  const GRACE_PERIOD_MS = 5 * 60 * 1000; // 5 minutes

  let reenqueued = 0;
  let sentImmediately = 0;
  let cancelled = 0;

  for (const record of pending) {
    const scheduledFor = record.scheduledFor;
    const delayMs = scheduledFor - Date.now();

    if (delayMs >= 0) {
      // Still in the future → enqueue with calculated delay
      await queue.add(
        {
          delayedMessageId: record.id,
          channelId: record.channelId,
          conversationId: record.conversationId,
          senderId: record.senderId,
          hasAttachment: record.hasAttachment,
          scheduledFor,
        },
        { jobId: record.id, delay: delayMs }
      );
      reenqueued++;
    } else if (delayMs > -GRACE_PERIOD_MS) {
      // Between 0 and 5 minutes past → send immediately
      await queue.add(
        {
          delayedMessageId: record.id,
          channelId: record.channelId,
          conversationId: record.conversationId,
          senderId: record.senderId,
          hasAttachment: record.hasAttachment,
          scheduledFor,
        },
        { jobId: record.id, delay: 0 }
      );
      sentImmediately++;
    } else {
      // More than 5 minutes past → cancel with notification
      await cleanupDelayedMessageAttachmentsPrisma(record.id);

      const cancelUpdate: DelayedMessageUpdate = {
        status: 'CANCELLED',
        failureReason: 'Scheduled time too far in the past (server restart)',
      };
      await prisma.delayedMessage.update({
        where: { id: record.id },
        data: cancelUpdate,
      });

      try {
        await activityService.createActivity({
          userId: record.senderId,
          actorAction: 'delayed_message_cancelled',
          actionSource: 'delayed_message',
          actionSourceId: record.id,
          channelId: record.channelId,
          actorId: 'system',
          classification: ActivityClassification.FYI,
        });
      } catch (activityError) {
        logger.error(
          `[DelayedMessageWorker] Could not create cancellation activity for ${record.id}:`,
          activityError
        );
      }

      cancelled++;
    }
  }

  logger.info(
    `[DelayedMessageWorker] Re-enqueue complete: ${reenqueued} scheduled, ${sentImmediately} sent immediately, ${cancelled} cancelled`
  );
}
async function processDelayedMessageJob(
  data: DelayedMessageJobData,
  jobId: Bull.JobId,
  attemptsMade: number,
  attempts: number | undefined,
): Promise<void> {
  const { delayedMessageId } = data;

  logger.info(
    `[DelayedMessageWorker] Processing job ${jobId} delayedMessageId=${delayedMessageId}`
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma = DatabaseClient.getInstance() as any;

  type Preflight =
    | { kind: 'missing' }
    | { kind: 'terminal'; status: string }
    | { kind: 'delivery_blocked'; failureReason: string; log: string; channelId: string; senderId: string }
    | {
        kind: 'ready';
        row: {
          channelId: string;
          conversationId: string | null;
          senderId: string;
          content: string | UnreadableString;
          hasAttachment: boolean;
        };
      };

  const preflight: Preflight = await processJobTx(prisma, delayedMessageId);

  if (preflight.kind === 'missing') {
    logger.warn(
      `[DelayedMessageWorker] delayedMessageId=${delayedMessageId} not found, skipping`
    );
    return;
  }

  if (preflight.kind === 'terminal') {
    logger.info(
      `[DelayedMessageWorker] delayedMessageId=${delayedMessageId} already ${preflight.status}, skipping`
    );
    return;
  }

  if (preflight.kind === 'delivery_blocked') {
    logger.warn(preflight.log);
    await cleanupDelayedMessageAttachmentsPrisma(delayedMessageId);
    try {
      await activityService.createActivity({
        userId: preflight.senderId,
        actorAction: 'delayed_message_failed',
        actionSource: 'delayed_message',
        actionSourceId: delayedMessageId,
        channelId: preflight.channelId,
        actorId: 'system',
        classification: ActivityClassification.FYI,
      });
    } catch (activityError) {
      logger.error(
        `[DelayedMessageWorker] Could not create failure activity for ${delayedMessageId}:`,
        activityError
      );
    }
    return;
  }

  try {
    // Deliver the message via Zero mutators (same code path as normal message sending)
    // This ensures all side effects fire: notifications, unread counts, mentions,
    // DM reopen, bot execution, search indexing, metadata sync, etc.
    const result = await deliverDelayedMessage({
      delayedMessageId,
      ...preflight.row,
    });

    if (!result.success) {
      throw new Error(result.error || 'Failed to deliver delayed message');
    }

    logger.info(`[DelayedMessageWorker] Delivered delayedMessageId=${delayedMessageId}`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    logger.error(
      `[DelayedMessageWorker] Failed to deliver delayedMessageId=${delayedMessageId}:`,
      error
    );

    // On final failure (all retries exhausted) mark as FAILED
    if (attemptsMade >= (attempts ?? 1) - 1) {
      try {
        const failedUpdate: DelayedMessageUpdate = { status: 'FAILED', failureReason: reason };
        await prisma.delayedMessage.update({
          where: { id: delayedMessageId },
          data: failedUpdate,
        });
      } catch (updateError) {
        logger.error(
          `[DelayedMessageWorker] Could not update failure status for ${delayedMessageId}:`,
          updateError
        );
      }
      try {
        await cleanupDelayedMessageAttachmentsPrisma(delayedMessageId);
      } catch (cleanupError) {
        logger.error(
          `[DelayedMessageWorker] Could not clean up attachments for ${delayedMessageId}:`,
          cleanupError
        );
      }
    }

    throw error; // Re-throw so Bull retries the job
  }
}

/** Moved from workers/delayedMessageWorker.ts. Startup sweep: re-enqueue pending delayed messages, one workspace at a time, each inside that workspace's scope. */
export async function reenqueuePendingDelayedMessagesInEachWorkspace(): Promise<void> {
  await forEachWorkspace(
    ['DelayedMessage', 'Message'],
    'delayed messages: re-enqueue pending ones after a restart, one workspace at a time',
    'delayed-message-worker',
    async () => await reenqueuePendingMessagesInScope(),
  );
}

/** Moved from workers/delayedMessageWorker.ts. Sends one delayed message as the service actor in its own workspace. */
export function processDelayedMessageJobInWorkspace(
  workspaceId: string,
  data: DelayedMessageJobData,
  jobId: Bull.JobId,
  attemptsMade: number,
  attempts: number | undefined,
): Promise<void> {
  return asService(
    ['DelayedMessage', 'Message', 'Activity'],
    'delayed message: send one delayed message, in its workspace',
    'delayed-message-worker',
    workspaceId,
    async () => await processDelayedMessageJob(data, jobId, attemptsMade, attempts),
  );
}


// ========== emailFetchWorker ==========

const externalSourceRepo = new ExternalSourceRepository();

// How long a reconnect catch-up waits for a poll of the same mailbox to finish.
const MAILBOX_LOCK_WAIT_MS = 60_000;
// A manual fetch must run, so it waits longer.
const FETCH_LOCK_WAIT_MS = 5 * 60_000;

const DL_MEMBER_SYNC_SOURCE = /^(google|microsoft)-dl-sync--/;

function isDlMemberSyncSource(sourceName: string): boolean {
  return DL_MEMBER_SYNC_SOURCE.test(sourceName);
}

async function processCursorCatchup(
  job: Bull.Job<CursorCatchupJobData>,
): Promise<void> {
  if (config.google.pubsubDeliveryMode !== 'poll') {
    await runCursorCatchup(job);
    return;
  }
  // In poll mode the poller syncs the same mailbox, so take its lock.
  const run = await runExclusiveMailboxSync(
    job.data.sourceId,
    shouldContinue => runCursorCatchup(job, { ...POLL_CATCH_UP_OPTIONS, shouldContinue }),
    { waitMs: MAILBOX_LOCK_WAIT_MS },
  );
  if (!run.acquired) {
    logger.info('[EMAIL-FETCH-WORKER] Catchup: the poller is syncing this mailbox — skipping', {
      sourceId: job.data.sourceId,
    });
  }
}

/** The mailbox's history id as Gmail reports it now. */
function currentMailboxHistoryId(source: GmailSourceRow): Promise<string> {
  return GoogleService.forSource(source).fetchCurrentHistoryId();
}

/**
 * The id a mailbox with no cursor starts from: the job's own, so mail that arrived since the job was queued is still
 * picked up, but never one ahead of where the mailbox is now.
 */
async function initialMailboxHistoryId(source: GmailSourceRow, jobHistoryId: string): Promise<string> {
  const current = await currentMailboxHistoryId(source);
  if (!/^\d+$/.test(jobHistoryId) || !/^\d+$/.test(current)) {
    return current;
  }
  return BigInt(jobHistoryId) <= BigInt(current) ? jobHistoryId : current;
}

async function runCursorCatchup(
  job: Bull.Job<CursorCatchupJobData>,
  options?: CatchUpOptions,
): Promise<void> {
  const { sourceId, watchHistoryId, requesterUserId } = job.data;
  if (!/^\d+$/.test(watchHistoryId)) {
    logger.warn(`[EMAIL-FETCH-WORKER] Catchup: invalid watchHistoryId on job ${job.id} — skipping`);
    return;
  }
  const source = await externalSourceRepo.findById(sourceId);
  if (!source || !source.isActive) {
    logger.warn(`[EMAIL-FETCH-WORKER] Catchup: source ${sourceId} missing or inactive — skipping`);
    return;
  }

  const { workspaceId, channelId } = source;
  if (!workspaceId) {
    logger.error(`[EMAIL-FETCH-WORKER] Catchup: source has no workspace — skipping`, {
      sourceId,
      sourceName: source.name,
    });
    return;
  }

  const cursor = source.lastSyncCursor;
  if (!cursor) {
    await seedSyncCursor({
      source,
      seedHistoryId: await initialMailboxHistoryId(source, watchHistoryId),
      reason: 'no-cursor',
      requesterUserId,
    });
    return;
  }

  const adapter = adapterRegistry.getAdapter(source.sourceType);
  try {
    const result = await catchUpEmailSource(workspaceId, source, adapter, cursor, options);

    logger.info(
      `[EMAIL-FETCH-WORKER] Catchup done — source ${source.name}: processed=${result.processed} new=${result.newTickets} skipped=${result.skipped} errors=${result.errors?.length ?? 0}`,
    );

    if (result.newTickets > 0 && requesterUserId && channelId) {
      await notifySuccess(
        { sourceId, workspaceId, channelId, requesterUserId },
        result,
      );
    }
  } catch (error) {
    if (getHttpStatus(error) !== 404) {
      logger.warn(`[EMAIL-FETCH-WORKER] Catchup failed transiently — retrying`, {
        sourceId,
        sourceName: source.name,
        status: getHttpStatus(error),
      });
      throw error;
    }
    await seedSyncCursor({
      source,
      seedHistoryId: await currentMailboxHistoryId(source),
      reason: 'cursor-expired',
      requesterUserId,
    });
  }
}

async function processEmailFetchJob(job: Bull.Job<EmailFetchJobData>): Promise<void> {
  const { sourceId, channelId, startDate, endDate, targetChannelId, dlEmail } = job.data;
  logger.info(
    `[EMAIL-FETCH-WORKER] Processing job ${job.id} — source ${sourceId} (channel ${channelId})`,
  );

  const sourceRepo = new ExternalSourceRepository();
  const source = await sourceRepo.findById(sourceId);
  if (!source || !source.isActive) {
    logger.warn(
      `[EMAIL-FETCH-WORKER] Source ${sourceId} missing or inactive — skipping`,
    );
    return;
  }
  if (source.workspaceId !== job.data.workspaceId) {
    logger.warn(
      `[EMAIL-FETCH-WORKER] Source ${sourceId} is not in workspace ${job.data.workspaceId} — skipping`,
    );
    return;
  }
  if (targetChannelId) {
    const target = await db.channel.findUnique({
      where: { id: targetChannelId },
      select: { workspaceId: true },
    });
    if (!target || target.workspaceId !== source.workspaceId) {
      logger.warn(
        `[EMAIL-FETCH-WORKER] Target channel ${targetChannelId} is not in the source workspace — skipping`,
      );
      return;
    }
  }
  if (dlEmail && !isPlainAddress(dlEmail)) {
    logger.warn(`[EMAIL-FETCH-WORKER] Invalid DL address on job ${job.id} — skipping`);
    return;
  }
  const isDlMemberSync = isDlMemberSyncSource(source.name);

  const adapter = adapterRegistry.getAdapter(source.sourceType);
  if (!adapter.refetch) {
    logger.warn(
      `[EMAIL-FETCH-WORKER] Adapter ${source.name} does not support fetch — skipping`,
    );
    return;
  }

  const options =
    startDate && endDate
      ? {
          startDate,
          endDate,
          ...(targetChannelId && { targetChannelId }),
          ...(dlEmail && { dlEmail }),
        }
      : undefined;
  let result: Awaited<ReturnType<NonNullable<typeof adapter.refetch>>>;
  try {
    // Background job → open a tenant scope from the source's workspaceId so ingested
    // emails/drafts/assignments get workspaceId stamped instead of leaking NULL.
    const fetch = () => refetchEmailSource(source.workspaceId, adapter, source, options);
    if (config.google.pubsubDeliveryMode === 'poll' && isPollableSource(source)) {
      // A poll in the middle could open a second ticket for a thread this is importing.
      const run = await runExclusiveMailboxSync(source.id, fetch, { waitMs: FETCH_LOCK_WAIT_MS });
      if (!run.acquired) throw new Error('This mailbox is still syncing. Try the fetch again in a few minutes.');
      result = run.value;
    } else {
      result = await fetch();
    }
  } catch (error) {
    if (isDlMemberSync && isFinalAttempt(job)) {
      await cleanupDlMemberSyncSource(source.id, source.workspaceId);
    }
    throw error;
  }

  logger.info(
    `[EMAIL-FETCH-WORKER] Job ${job.id} done — processed=${result.processed} new=${result.newTickets} skipped=${result.skipped} errors=${result.errors?.length ?? 0}`,
  );

  await notifySuccess(job.data, result, isCallProviderSourceType(source.sourceType) ? 'call' : 'email');

  if (isDlMemberSync) {
    await cleanupDlMemberSyncSource(source.id, source.workspaceId);
  }
}

async function processSocialMediaJob(
  job: Bull.Job<SocialMediaFetchJobData>,
): Promise<void> {
  const { sourceIds, channelId, workspaceId, startDate, endDate } = job.data;
  const backfill =
    startDate && endDate
      ? { startDate: new Date(startDate), endDate: new Date(endDate) }
      : undefined;
  logger.info(
    `[EMAIL-FETCH-WORKER] Processing review sync job ${job.id} — channel ${channelId}`,
  );

  const { synced, busy } = await syncSocialMediaSources(workspaceId, sourceIds, backfill);

  logger.info(
    `[EMAIL-FETCH-WORKER] Review sync job ${job.id} done — new=${synced} busy=${busy.length}`,
  );
  await notifySocialMediaSuccess(job.data, synced, busy);
}
async function inJobWorkspace<T>(data: EmailFetchQueueJobData, fn: () => Promise<T>): Promise<T> {
  const named = 'workspaceId' in data && typeof data.workspaceId === 'string' ? data.workspaceId : null;
  const workspaceId =
    named ??
    ('sourceId' in data
      ? await resolveWorkspaceIdFromModel(db, 'externalSource', { id: data.sourceId }).catch(() => null)
      : null);
  if (!workspaceId) return fn();
  return asService(
    ['ExternalSource', 'Channel', 'User', 'Ticket', 'Message'],
    'email fetch worker: refetch or catch up one source, in its workspace',
    'email-fetch-worker',
    workspaceId,
    fn,
  );
}

function isFinalAttempt(job: Bull.Job<EmailFetchJobData>): boolean {
  const maxAttempts = job.opts.attempts ?? 1;
  return job.attemptsMade + 1 >= maxAttempts;
}

async function requesterInWorkspace(data: { requesterUserId: string; workspaceId: string }): Promise<boolean> {
  const user = await db.user.findFirst({
    where: { id: data.requesterUserId, workspaceId: data.workspaceId },
    select: { id: true },
  });
  if (!user) {
    logger.warn('[EMAIL-FETCH-WORKER] Requester is not in the job workspace — skipping notification', {
      requesterUserId: data.requesterUserId,
      workspaceId: data.workspaceId,
    });
  }
  return Boolean(user);
}

async function cleanupDlMemberSyncSource(sourceId: string, workspaceId: string): Promise<void> {
  try {
    await db.externalSource.updateMany({
      where: { id: sourceId, workspaceId },
      data: { isActive: false, credentials: '' },
    });
    logger.info('[EMAIL-FETCH-WORKER] Deactivated temporary DL member sync source', { sourceId });
  } catch (cleanupErr) {
    logger.warn('[EMAIL-FETCH-WORKER] Failed to deactivate DL sync source', {
      sourceId,
      error: cleanupErr,
    });
  }
}

async function notifySuccess(
  data: EmailFetchJobData,
  result: { processed: number; newTickets: number; skipped: number; errors?: string[]; partial?: boolean },
  noun: 'email' | 'call' = 'email',
): Promise<void> {
  if (!(await requesterInWorkspace(data))) return;
  try {
    const newCount = result.newTickets;
    const skipped = result.skipped;
    const isMemberSync = data.isDlMemberSync;
    const errors = result.errors ?? [];
    const nothingLanded = newCount === 0 && skipped === 0 && errors.length > 0;
    // A failed Ozonetel request drops a whole day of calls, so the user must not read "up to date".
    const failedCount = noun === 'call' ? errors.length : 0;
    const failedNote = failedCount > 0
      ? ` ${failedCount} failed, so some calls may be missing. First error: ${errors[0]}`
      : '';
    const title = isMemberSync
      ? (newCount > 0
        ? `Synced ${newCount} older ${newCount === 1 ? 'email' : 'emails'} from DL member`
        : 'No older emails found to sync')
      : failedCount > 0 && newCount === 0
        ? 'Call fetch finished with errors'
      : nothingLanded
        ? 'Fetch completed but imported nothing — check the source configuration'
        : result.partial
          ? (newCount > 0
            ? `Partially fetched ${newCount} new ${newCount === 1 ? noun : `${noun}s`} — rerun Fetch to continue`
            : 'Partially fetched — rerun Fetch to continue')
          : (newCount > 0
            ? `Fetched ${newCount} new ${newCount === 1 ? noun : `${noun}s`}`
            : noun === 'call' ? 'Calls are up to date' : 'Inbox is up to date');
    const message = isMemberSync
      ? (newCount > 0
        ? `${newCount} new, ${skipped} already existed.`
        : `All ${skipped} emails were already in the desk.`)
      : failedCount > 0
        ? `${newCount} new, ${skipped} already imported.${failedNote}`
      : nothingLanded
        // The first error carries the offending field path, which is what an
        // operator needs — a count alone sends them to the logs.
        ? `${errors.length} ${errors.length === 1 ? 'problem' : 'problems'}: ${errors[0]}`
        : (newCount > 0
          ? `${newCount} new, ${skipped} already imported.${errors.length > 0 ? ` ${errors.length} skipped with errors.` : ''}`
          : `${skipped} ${noun}s were already imported.${errors.length > 0 ? ` ${errors.length} skipped with errors.` : ''}`);

    await notificationService.sendNotification(
      data.requesterUserId,
      NotificationType.EMAIL_FETCH_COMPLETED,
      title,
      message,
      {
        channelId: data.channelId,
        sourceId: data.sourceId,
        processed: result.processed,
        newTickets: newCount,
        skipped,
        errorCount: result.errors?.length ?? 0,
      },
      `/${data.workspaceId}/support/${data.channelId}`,
    );
  } catch (err) {
    logger.error('[EMAIL-FETCH-WORKER] Failed to publish completion notification:', err);
  }

  try {
    await activityService.createActivity({
      userId: data.requesterUserId,
      actorAction: 'email_fetch_completed',
      actionSource: 'channel',
      actionSourceId: data.channelId,
      channelId: data.channelId,
      actorId: data.requesterUserId,
      classification: ActivityClassification.FYI,
    });
  } catch (err) {
    logger.error('[EMAIL-FETCH-WORKER] Failed to write completion activity:', err);
  }
}

export async function notifyEmailFetchFailure(data: EmailFetchJobData, err: Error): Promise<void> {
  if (!(await requesterInWorkspace(data))) return;
  try {
    const raw = err?.message ?? String(err);
    const needsReauth = /invalid_grant|unauthorized_client|invalid_token/i.test(raw);
    await notificationService.sendNotification(
      data.requesterUserId,
      NotificationType.EMAIL_FETCH_FAILED,
      'Email fetch failed',
      needsReauth
        ? 'The connected account requires re-authorization. Please reconnect.'
        : raw.substring(0, 200),
      {
        channelId: data.channelId,
        sourceId: data.sourceId,
        needsReauth,
      },
      `/${data.workspaceId}/support/${data.channelId}`,
    );
  } catch (notifyErr) {
    logger.error('[EMAIL-FETCH-WORKER] Failed to publish failure notification:', notifyErr);
  }

  try {
    await activityService.createActivity({
      userId: data.requesterUserId,
      actorAction: 'email_fetch_failed',
      actionSource: 'channel',
      actionSourceId: data.channelId,
      channelId: data.channelId,
      actorId: data.requesterUserId,
      classification: ActivityClassification.ACTIONABLE,
    });
  } catch (activityErr) {
    logger.error('[EMAIL-FETCH-WORKER] Failed to write failure activity:', activityErr);
  }
}

async function isFacebookFetch(data: SocialMediaFetchJobData): Promise<boolean> {
  const facebookSources = await db.externalSource.count({
    where: { id: { in: data.sourceIds }, sourceType: ExternalSourcePlatform.FACEBOOK },
  });
  return facebookSources > 0;
}

/**
 * Who a review fetch job reports to and where the report links: the requester when they are a member of the job's
 * workspace, and the channel the job's sources belong to. Null (logged) when either is missing.
 */
async function socialMediaFetchReport(data: SocialMediaFetchJobData): Promise<{ channelId: string } | null> {
  if (!(await requesterInWorkspace(data))) return null;
  const source = await db.externalSource.findFirst({
    where: { id: { in: data.sourceIds }, workspaceId: data.workspaceId, channelId: { not: null } },
    select: { channelId: true },
  });
  if (!source?.channelId) {
    logger.warn('[EMAIL-FETCH-WORKER] Review fetch sources have no channel in the job workspace — skipping notification', {
      sourceIds: data.sourceIds,
      workspaceId: data.workspaceId,
    });
    return null;
  }
  return { channelId: source.channelId };
}

async function notifySocialMediaSuccess(
  data: SocialMediaFetchJobData,
  synced: number,
  busy: string[],
): Promise<void> {
  try {
    const report = await socialMediaFetchReport(data);
    if (!report) return;
    // This job also serves Facebook desks, which hold messages, comments and mentions.
    const isFacebook = await isFacebookFetch(data);
    const item = isFacebook ? 'Facebook item' : 'review interaction';
    const skipped = busy.length
      ? ` ${busy.length} account${busy.length === 1 ? ' was' : 's were'} skipped: ${busy[0]}`
      : '';
    await notificationService.sendNotification(
      data.requesterUserId,
      NotificationType.EMAIL_FETCH_COMPLETED,
      synced > 0
        ? `Fetched ${synced} new ${item}${synced === 1 ? '' : 's'}`
        : busy.length
          ? 'Some accounts were not fetched'
          : isFacebook
            ? 'Facebook desk is up to date'
            : 'Reviews are up to date',
      synced > 0
        ? `${synced} new ${item}${synced === 1 ? '' : 's'} added to the desk.${skipped}`
        : `No new ${item}s were found.${skipped}`,
      {
        channelId: report.channelId,
        sourceCount: data.sourceIds.length,
        synced,
      },
      `/${data.workspaceId}/support/${report.channelId}`,
    );
  } catch (error) {
    logger.error('[EMAIL-FETCH-WORKER] Failed to publish review sync completion notification', {
      error,
    });
  }
}

/** A failed review fetch, reported to its requester. Runs in the job's workspace: the queue's failed event has no scope of its own. */
export function notifySocialMediaFetchFailure(data: SocialMediaFetchJobData, error: Error): Promise<void> {
  return inJobWorkspace(data, async () => await sendSocialMediaFetchFailure(data, error));
}

async function sendSocialMediaFetchFailure(
  data: SocialMediaFetchJobData,
  error: Error,
): Promise<void> {
  try {
    const report = await socialMediaFetchReport(data);
    if (!report) return;
    await notificationService.sendNotification(
      data.requesterUserId,
      NotificationType.EMAIL_FETCH_FAILED,
      (await isFacebookFetch(data)) ? 'Facebook fetch failed' : 'Review fetch failed',
      (toGooglePlayErrorResponse(error)?.error ?? error.message).substring(0, 400),
      {
        channelId: report.channelId,
        sourceCount: data.sourceIds.length,
      },
      `/${data.workspaceId}/support/${report.channelId}`,
    );
  } catch (notificationError) {
    logger.error('[EMAIL-FETCH-WORKER] Failed to publish review sync failure notification', {
      error: notificationError,
    });
  }
}

/** Moved from workers/emailFetchWorker.ts. Runs a mailbox or call-source refetch job in its workspace (the one it names, else its source's). */
export function runEmailFetchJob(job: Bull.Job<EmailFetchJobData>): Promise<void> {
  return inJobWorkspace(job.data, async () => await processEmailFetchJob(job));
}

/** Moved from workers/emailFetchWorker.ts. Runs a review/social-media refetch job in its workspace. */
export function runSocialMediaFetchJob(job: Bull.Job<SocialMediaFetchJobData>): Promise<void> {
  return inJobWorkspace(job.data, async () => await processSocialMediaJob(job));
}

/** Moved from workers/emailFetchWorker.ts. Runs a cursor catch-up job in its workspace. */
export function runCursorCatchupJob(job: Bull.Job<CursorCatchupJobData>): Promise<void> {
  return inJobWorkspace(job.data, async () => await processCursorCatchup(job));
}


// ========== etaDeadlineWorker ==========

const BREACH_REMIND_DAYS = [1, 3, 7, 15, 31, 63, 127, 255];
const ETA_REMINDER_BATCH_SIZE = 50;
const ETA_REMINDER_BATCH_DELAY_MS = 1000;

const chunkArray = <T>(items: T[], chunkSize: number): T[][] => {
  if (chunkSize <= 0) return [items];
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += chunkSize) {
    chunks.push(items.slice(index, index + chunkSize));
  }
  return chunks;
};

const etaSleep = async (ms: number): Promise<void> => {
  if (ms <= 0) return;
  await new Promise(resolve => setTimeout(resolve, ms));
};

async function checkAndNotifyEtaDeadlines(): Promise<void> {
  const now = new Date();

  // Calculate date boundaries in UTC
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);

  try {
    // Get all non-terminal tickets with eta
    const tickets = await getOpenTickets(today);

    logger.info(`[ETA-DEADLINE-WORKER] Found ${tickets.length} open tickets with ETA`);

    const ticketBatches = chunkArray(tickets, ETA_REMINDER_BATCH_SIZE);

    for (let batchIndex = 0; batchIndex < ticketBatches.length; batchIndex += 1) {
      const ticketBatch = ticketBatches[batchIndex]!;

      logger.info(
        `[ETA-DEADLINE-WORKER] Processing ETA batch ${batchIndex + 1}/${ticketBatches.length} (${ticketBatch.length} tickets)`
      );

      for (const ticket of ticketBatch) {
        if (!ticket.eta) continue;

        const actorId = await getTicketBotActorId(ticket.workspaceId);
        const daysOverdue = calculateDaysOverdueMidnight(new Date(ticket.eta), today);

        if (daysOverdue <= 0 || !BREACH_REMIND_DAYS.includes(daysOverdue)) {
          continue;
        }

        const usersToNotify = await getUsersToNotifyForTicket(
          ticket.id,
          ticket.assignedTo,
          ticket.createdBy
        );

        await TicketsSideEffectHandler.createEtaBreachActivities({
          ticketId: ticket.id,
          xyneId: ticket.xyneId,
          channelId: ticket.channelId,
          userIds: usersToNotify,
          actorAction: 'eta_breach',
          actorId,
          daysOverdue,
        });

        if (ticket.conversationId) {
          // Multi-workspace cron → open a per-ticket tenant context so the system message's
          // workspaceId gets stamped from this ticket's workspace.
          await createEtaBreachSystemMessage({
            workspaceId: ticket.workspaceId,
            conversationId: ticket.conversationId,
            content: `Ticket ${ticket.xyneId} is overdue (${daysOverdue} days)`,
            createdAt: now,
          });
        }

        logger.info(
          `[ETA-DEADLINE-WORKER] Sending breach reminder for ticket ${ticket.xyneId} (${daysOverdue} days overdue)`
        );
      }

      if (batchIndex < ticketBatches.length - 1) {
        await etaSleep(ETA_REMINDER_BATCH_DELAY_MS);
      }
    }

    logger.info('[ETA-DEADLINE-WORKER] ETA deadline check completed');
  } catch (error) {
    logger.error('[ETA-DEADLINE-WORKER] Error checking ETA deadlines:', error);
    throw error;
  }
}

async function getOpenTickets(today: Date): Promise<Array<{
  id: string;
  xyneId: string;
  eta: Date | null;
  assignedTo: string | null;
  createdBy: string | null;
  channelId: string;
  conversationId: string | null;
  workspaceId: string;
}>> {
  return await db.ticket.findMany({
    where: {
      eta: {
        not: null,
        lt: today,
      },
      statusV2: { in: OPEN_STATUSES },
    },
    select: {
      id: true,
      xyneId: true,
      eta: true,
      assignedTo: true,
      createdBy: true,
      channelId: true,
      workspaceId: true,
      conversationId: true,
    },
  });
}

/** Moved from workers/etaDeadlineWorker.ts. Notifies on overdue ticket ETAs, once per workspace inside that workspace's scope. */
export async function checkEtaDeadlinesInEachWorkspace(): Promise<void> {
  await forEachWorkspace(
    ['Ticket', 'Message'],
    'eta deadline check: notify on overdue ticket ETAs, one workspace at a time',
    'eta-deadline-worker',
    async () => await checkAndNotifyEtaDeadlines(),
  );
}


// ========== proactiveEpisodeWorker ==========

/** Moved from workers/proactiveEpisodeWorker.ts. Runs one proactivity episode step as the service actor in its workspace. */
export function runProactiveEpisodeJobInWorkspace(workspaceId: string, job: ProactiveEpisodeJob, lastTry: boolean): Promise<void> {
  return asService(
    ['Message', 'Channel', 'AgentProactivityDecision'],
    'proactive episode worker: run one episode step, in its workspace',
    'proactive-episode-worker',
    workspaceId,
    async () => await processProactiveEpisodeInScope(job, lastTry),
  );
}


function processProactiveEpisodeInScope(job: ProactiveEpisodeJob, lastTry: boolean): Promise<void> {
  switch (job.type) {
    case 'message':
      return onMessage(job.messageId);
    case 'draft':
      return onDraft(job.episodeId, job.agentSlug, job.result, job.context);
    case 'deadline':
      return onDeadline(job, lastTry);
    case 'recheck':
      return onRecheck(job.episodeId, job.agentSlug, job.content, job.context);
    case 'draftTimeout':
      return onDraftTimeout(job.episodeId, job.agentSlug, job.attempt);
  }
}


// ========== proactiveNudgeWorker ==========

/** Moved from workers/proactiveNudgeWorker.ts. Evaluates one activity event for a user, inside the user's workspace (workspace scope only, not the per-user ACL). */
export function evaluateActivityEventNudgeInWorkspace(userId: string, workspaceId: string, payload: ActivityEventNudgePayload): Promise<void> {
  return inWorkspace(
    ['User', 'UserActivityEvent'],
    'proactive nudge: evaluate one activity event, in the user\'s workspace',
    { userId, workspaceId },
    async () => await nudgeEvaluationEngine.evaluateActivityEvent(payload),
  );
}


// ========== radarExecutionWorker ==========

const RUN_LOG_SWEEP_BATCH_SIZE = 5_000;
const RUN_LOG_SWEEP_BATCH_PAUSE_MS = 250;
/** Bounds one workspace's work per sweep; the remainder is picked up by the next tick. */
const RUN_LOG_SWEEP_MAX_BATCHES = 40;

/**
 * Moved from workers/radarExecutionWorker.ts. Deletes execution run logs older than `cutoff`, one workspace at a
 * time inside that workspace's scope. Returns the number deleted per workspace.
 */
export function sweepRunLogsInEachWorkspace(cutoff: Date): Promise<number[]> {
  return forEachWorkspace(
    ['ExecutionRunLog'],
    'radar run-log retention: delete logs past retention, one workspace at a time',
    'radar-execution-worker',
    async () => {
      let deleted = 0;
      for (let batch = 0; batch < RUN_LOG_SWEEP_MAX_BATCHES; batch++) {
        const stale = await prisma.executionRunLog.findMany({
          where: { createdAt: { lt: cutoff } },
          select: { id: true },
          take: RUN_LOG_SWEEP_BATCH_SIZE,
        });
        if (stale.length === 0) break;
        const { count } = await prisma.executionRunLog.deleteMany({
          where: { id: { in: stale.map((r) => r.id) } },
        });
        deleted += count;
        // Breathe so a large backlog doesn't monopolise the pool.
        await new Promise((resolve) => setTimeout(resolve, RUN_LOG_SWEEP_BATCH_PAUSE_MS));
      }
      return deleted;
    },
  );
}


// ========== scheduledMessageWorker ==========

async function processScheduledMessageJob(data: ScheduledMessageJobData, jobId: Bull.JobId): Promise<void> {
  const { messageId } = data;
  logger.info(`[SCHEDULED-MESSAGE-WORKER] Processing job ${jobId} — message ${messageId}`);

  // Guard: re-read isActive in case the message was deactivated/deleted
  // after the job was scheduled (handles soft-disable race condition)
  const scheduledMessage = await db.scheduledMessage.findUnique({
    where: { id: messageId },
  });
  if (!scheduledMessage || !scheduledMessage.isActive) {
    logger.info(
      `[SCHEDULED-MESSAGE-WORKER] Message ${messageId} inactive or not found — skipping`,
    );
    return;
  }

  logger.info(`[SCHEDULED-MESSAGE-WORKER] Message found: ${scheduledMessage.id}`);

  const channelId = scheduledMessage.channelId;
  const channelWorkspaceId = scheduledMessage.workspaceId;
  if (data.channelId !== channelId) {
    logger.warn(
      `[SCHEDULED-MESSAGE-WORKER] Job channel ${data.channelId} differs from row channel ${channelId} — using the row`,
    );
  }

  // Get or create the scheduler bot user

  const botEmail = 'scheduler-bot@bot.xyne.ai';
  let botUser = await db.user.findFirst({ where: { email: botEmail, workspaceId: channelWorkspaceId } });

  if (!botUser) {
    logger.info(`[SCHEDULED-MESSAGE-WORKER] Creating scheduler bot user: ${botEmail}`);

    // Get workspace to find orgId
    const workspace = await db.workspace.findUnique({
      where: { id: channelWorkspaceId },
      select: { orgId: true },
    });

    // Ensure bot has an orgMember
    let orgMember = await db.orgMember.findUnique({
      where: { email: botEmail },
      select: { memberId: true },
    });

    if (!orgMember && workspace?.orgId) {
      orgMember = await db.orgMember.create({
        data: {
          email: botEmail,
          orgId: workspace.orgId,
          role: OrgRole.MEMBER,
        },
        select: { memberId: true },
      });
      logger.info(`[SCHEDULED-MESSAGE-WORKER] Created orgMember for bot: ${botEmail}`);
    }

    botUser = await db.user.create({
      data: {
        name: 'Scheduler Bot',
        email: botEmail,
        authProvider: AuthProvider.API_KEY,
        providerUserId: 'bot_scheduler-bot',
        status: UserStatus.ACTIVE,
        userType: UserType.BOT,
        workspace: { connect: { id: channelWorkspaceId } },
        ...(orgMember && { orgMember: { connect: { memberId: orgMember.memberId } } }),
        metadata: {
          botId: 'scheduler-bot',
          description: 'Posts scheduled messages to channels',
        },
      },
    });
  }

  // Format the message with HTML (title + content)
  // messageContent already contains rich text HTML from InputBox. Both are sealed, so the
  // message is composed.
  const composed = await composeSafe(
    {
      template: joinTextTemplate,
      inputs: {
        parts: [
          '<p><strong>📅 ',
          { sealed: scheduledMessage.title, steps: ['escapeHtml'] },
          '</strong></p>',
          { sealed: scheduledMessage.messageContent },
        ],
      },
    },
    { workspaceId: channelWorkspaceId },
  );
  if (composed.unchanged) throw new Error('scheduled message: compose returned unchanged without a current value');
  const formattedMessage = composed.value;

  // Create a new conversation with the scheduled message
  const result = await conversationService.createConversationWithMessage({
    channelId,
    userId: botUser.id,
    content: formattedMessage,
    msgType: MessageType.BOT,
    isBot: true,
    emitsMessageReceivedViaSideEffects: true,
  });

  try {
    const handler = new MessagesSideEffectHandler({ userID: botUser.id, workspaceId: channelWorkspaceId, role: '', orgRole: '', memberId: '' });
    await handler.onInsert({
      entityId: result.message.messageId,
      entityType: 'messages',
      operation: 'insert',
    });
  } catch (err) {
    logger.error('[SCHEDULED-MESSAGE-WORKER] Side-effect handler error (non-fatal):', err);
  }

  logger.info(
    `[SCHEDULED-MESSAGE-WORKER] Successfully posted message ${messageId} to channel ${channelId}, conversationId: ${result.conversation.conversationId}`,
  );
}

/** Moved from workers/scheduledMessageWorker.ts. Sends one scheduled message as the service actor in its own workspace. */
export function sendScheduledMessageInWorkspace(workspaceId: string, data: ScheduledMessageJobData, jobId: Bull.JobId): Promise<void> {
  return asService(
    ['ScheduledMessage', 'Message', 'User', 'OrgMember', 'Channel'],
    'scheduled message worker: send one scheduled message in its own workspace',
    'scheduled-message-worker',
    workspaceId,
    async () => await processScheduledMessageJob(data, jobId),
  );
}


// Unused: the Slack-migration worker (Google Sheet driven). Not started (app.ts, "Disabled (all workers)").
// Kept commented out, with googleSheetsService.ts.
// // ========== slackMigrationWorker ==========
//
// /** Moved from workers/slackMigrationWorker.ts. Resolves or creates the target Xyne channel for a Slack channel, as the service actor in the project's workspace. */
// export function resolveOrCreateSlackMigrationChannelInWorkspace(
//   workspaceId: string,
//   slackChannelName: string,
//   slackChannelId: string,
//   projectId: string,
//   slackBotToken: string,
// ): Promise<string | null> {
//   return asService(
//     ['Channel', 'Project'],
//     'slack migration snapshot: resolve or create the target channel in the project\'s workspace',
//     'slack-migration-worker',
//     workspaceId,
//     async () => await resolveOrCreateChannel(
//       slackChannelName,
//       slackChannelId,
//       projectId,
//       workspaceId,
//       slackBotToken,
//     ),
//   );
// }
//
// /** Moved from workers/slackMigrationWorker.ts. Imports one Slack channel's messages into its target channel, as the service actor in that channel's workspace. */
// export function runSlackMigrationInWorkspace(
//   workspaceId: string,
//   job: {
//     syncDate: string;
//     syncEndDate: string | undefined;
//     slackChannelId: string;
//     xyneChannelId: string;
//     postNotification: boolean;
//     isDaily: boolean;
//     rowIndex: number;
//   },
// ): ReturnType<typeof runMigration> {
//   const { syncDate, syncEndDate, slackChannelId, xyneChannelId, postNotification, isDaily, rowIndex } = job;
//   return asService(
//     ['Channel', 'Conversation', 'Message', 'User', 'MessageAttachment'],
//     'slack migration: import one Slack channel\'s messages into its target channel\'s workspace',
//     'slack-migration-worker',
//     workspaceId,
//     async () => await runMigration({
//       syncDate,
//       syncEndDate,
//       channelId: slackChannelId,
//       xyneSpaceChannelId: xyneChannelId,
//       userId: 'system-nightly',
//       syncOptions: ['include_threads', 'include_attachments', 'include_deactivated_users', 'include_bot_messages'],
//       postChannelAnnouncement: postNotification,
//       isDaily,
//       onBatchComplete: async (batchEndDate: string) => {
//         await updateSheetLastSyncedDate(rowIndex, batchEndDate).catch((e) =>
//           logger.error(`[SLACK-MIGRATION-WORKER] Per-batch lastSyncedDate writeback failed for row ${rowIndex}:`, e),
//         );
//       },
//     }),
//   );
// }


// ========== socialMediaSyncWorker ==========

/** Moved from workers/socialMediaSyncWorker.ts. Polls every active social-media source, one workspace at a time, each inside that workspace's scope. */
export async function syncSocialMediaSourcesInEachWorkspace(): Promise<void> {
  await forEachWorkspace(
    ['ExternalSource'],
    'social media sync: poll active sources, one workspace at a time',
    'social-media-sync-worker',
    async () => {
      const sources = await db.externalSource.findMany({
        where: {
          sourceType: { in: adapterRegistry.getPollingPlatforms() },
          isActive: true,
        },
        select: { id: true },
      });
      for (const source of sources) {
        try {
          await socialMediaService.syncSource(source.id);
        } catch (error) {
          logger.error('[SocialMediaSyncWorker] Source sync failed', {
            sourceId: source.id,
            error,
          });
        }
      }
    },
  );
}

/** Moved from workers/socialMediaSyncWorker.ts. Reconciles App Store replies awaiting publication, one workspace at a time, each inside that workspace's scope. */
export async function reconcileAppStoreRepliesInEachWorkspace(): Promise<void> {
  await forEachWorkspace(
    ['ExternalSource'],
    'social media sync: reconcile App Store replies awaiting publication, one workspace at a time',
    'social-media-sync-worker',
    async () => {
      const sources = await db.externalSource.findMany({
        where: { sourceType: ExternalSourcePlatform.APP_STORE, isActive: true },
      });
      for (const source of sources) {
        try {
          await reconcilePendingResponses(source);
        } catch (error) {
          logger.error('[SocialMediaSyncWorker] Pending-response reconciliation failed', {
            sourceId: source.id,
            error,
          });
        }
      }
    },
  );
}


// ========== stageEtaDeadlineWorker ==========

interface TicketForReconciliation extends TicketWithStageInfo {
  boardId: string;
  userGroupId: string | null;
  statusV2: string;
  metadata: unknown;
}

// Batching for the bulk `isStageOverdue` flag sync.
const STAGE_OVERDUE_BATCH_SIZE = appConfig.stageEtaDeadline.batchSize;
const STAGE_OVERDUE_BATCH_SLEEP_MS = appConfig.stageEtaDeadline.batchSleepMs;

// Batching for the planning-risk reconciliation pass, which does per-ticket writes
// (metadata + timeline + notifications) rather than a bulk `updateMany`.
const STAGE_ETA_REMINDER_BATCH_SIZE = 15;
const STAGE_ETA_REMINDER_BATCH_DELAY_MS = 1000;
// Page size for both cursor-paginated TicketStageEta scans below - shared so the two
// stay in sync rather than drifting as two separately-tuned magic numbers.
const QUERY_BATCH_SIZE = 10000;
const stageEtaSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function syncStageOverdueFlags(now: Date = new Date()): Promise<void> {
  const overdueTicketIds = await getOverdueTicketIds(now);

  if (overdueTicketIds.length === 0) return;

  for (let i = 0; i < overdueTicketIds.length; i += STAGE_OVERDUE_BATCH_SIZE) {
    const batchIds = overdueTicketIds.slice(i, i + STAGE_OVERDUE_BATCH_SIZE);
    await markTicketsStageOverdue(batchIds);
    if (i + STAGE_OVERDUE_BATCH_SIZE < overdueTicketIds.length) {
      await stageEtaSleep(STAGE_OVERDUE_BATCH_SLEEP_MS);
    }
  }
}

async function getOverdueTicketIds(now: Date): Promise<string[]> {
  const readerDb = readReplicaDb ?? db;
  const allOverdueTicketIds: string[] = [];
  const QUERY_BATCH_SIZE = 10000;
  let cursor: string | undefined;

  while (true) {
    const overdueEntries = await readerDb.ticketStageEta.findMany({
      where: {
        stageLeftAt: null,
        stageEta: { lte: now },
        // Ensure stage exists (filters out orphaned records with deleted stages)
        // ticket is implicitly checked via the statusV2 filter (JOIN filters out missing tickets)
        stage: { id: { not: '' } },
        ticket: {
          statusV2: { in: OPEN_STATUSES },
          // Only fetch tickets not already marked as overdue
          OR: [
            { isStageOverdue: false },
            { isStageOverdue: null },
          ],
        } as any,
      },
      select: {
        id: true,
        ticketId: true,
        stage: { select: { name: true } },
        ticket: { select: { stageName: true } },
      },
      take: QUERY_BATCH_SIZE,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      orderBy: { id: 'asc' },
    });

    if (overdueEntries.length === 0) break;

    // Filter to only tickets still in the overdue stage (stage name matches current stage)
    // Also skip entries with missing relations (orphaned records)
    const filteredIds = (overdueEntries as any[])
      .filter(entry => entry.stage?.name && entry.ticket?.stageName && entry.stage.name === entry.ticket.stageName)
      .map(entry => entry.ticketId);

    allOverdueTicketIds.push(...filteredIds);

    if (overdueEntries.length < QUERY_BATCH_SIZE) break;

    cursor = overdueEntries[overdueEntries.length - 1].id;
  }

  return allOverdueTicketIds;
}

/**
 * Loads the not-yet-breached active visits (`stageEta > now`) that planning-risk
 * reconciliation operates on. Deliberately the complement of `getOverdueTicketIds`:
 * once a stage deadline is breached it stops being a *planning* risk and becomes a
 * stage-overdue condition, which the flag sync above owns.
 */
async function reconcileOpenTicketPlanningRisk(now: Date): Promise<void> {
  // Tickets whose overall ETA is already breached are excluded - the daily
  // ticket-overdue worker owns those, and ticket-overdue outranks planning risk.
  const todayMidnight = new Date(now);
  todayMidnight.setHours(0, 0, 0, 0);

  // Cursor-paginated and read-replica, like getOverdueTicketIds - and processed one page
  // at a time (fetch, evaluate/write, discard, repeat) rather than accumulated into one
  // array first, since each row here carries a full nested ticket including its metadata
  // JSON blob. Unlike the ID-only overdue scan, an unbounded version of this query holds
  // that full payload for every matching visit in a large workspace at once.
  const readerDb = readReplicaDb ?? db;
  let cursor: string | undefined;
  let hasMore = true;

  while (hasMore) {
    const entries = await readerDb.ticketStageEta.findMany({
      where: {
        stageLeftAt: null,
        stageEta: { gt: now },
        ticket: {
          statusV2: { in: OPEN_STATUSES },
          OR: [
            { eta: null },
            { eta: { gte: todayMidnight } },
          ],
        },
      },
      select: {
        id: true,
        ticketId: true,
        stageId: true,
        stageEta: true,
        stageEnteredAt: true,
        ticket: {
          select: {
            id: true,
            xyneId: true,
            assignedTo: true,
            createdBy: true,
            channelId: true,
            conversationId: true,
            stageName: true,
            eta: true,
            workspaceId: true,
            boardId: true,
            userGroupId: true,
            statusV2: true,
            metadata: true,
          },
        },
      },
      take: QUERY_BATCH_SIZE,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      orderBy: { id: 'asc' },
    });

    if (entries.length > 0) {
      const ticketMap = new Map<string, TicketForReconciliation>(
        entries.map(e => [e.ticketId, e.ticket as TicketForReconciliation]),
      );

      const stageIds = [...new Set(entries.map(e => e.stageId))];
      const stages = await readerDb.stage.findMany({
        where: { id: { in: stageIds } },
        select: { id: true, name: true, eta: true },
      });
      const stageMap = new Map(stages.map(s => [s.id, s]));

      await reconcilePlanningRisk(entries, ticketMap, stageMap, now);
    }

    hasMore = entries.length === QUERY_BATCH_SIZE;
    if (hasMore) {
      cursor = entries[entries.length - 1].id;
    }
  }
}

/**
 * Scheduled counterpart to the immediate planning-risk evaluation wired into every ticket
 * mutation path (services/etaManagement).
 *
 * Note it is NOT the clock that creates work here: the risk condition includes
 * `now <= stageDeadline`, so as time passes the condition can only go true -> false. Time
 * ends a planning risk (it becomes stage-overdue); it can never start one. What this pass
 * catches is tickets never evaluated at all - written before this feature existed, or by a
 * path that doesn't run the immediate evaluation (imports, flow cascades). Their metadata
 * parses to state NONE even though the condition is already true.
 *
 * A board ETA-config change does NOT reopen an acknowledged/active risk on its own - the
 * fingerprint depends only on the ticket's own stageEta/ticketEta/status/visit, all of
 * which this pass reads fresh from current settings on every run, but none of which a
 * config change alone can move. It only reopens if that fresh read produces a genuinely
 * different value (e.g. auto-recompute pushing the due date out).
 *
 * Scope is deliberately the pre-breach window only - the loader filters `stageEta > now`,
 * so a visit whose deadline has already passed is not seen here at all; that is
 * stage-overdue, owned by syncStageOverdueFlags. One consequence: a risk that was ACTIVE
 * when its deadline passed keeps that state until the ticket's next mutation. It is
 * masked in the UI (stage-overdue outranks planning risk), but the stored state is stale.
 *
 * Read-only with respect to `Ticket.eta`/forecasts: it only ever updates the persisted
 * planning-risk state, never extends a due date.
 */
async function reconcilePlanningRisk(
  entries: Array<{
    id: string;
    ticketId: string;
    stageId: string;
    stageEta: Date;
    stageEnteredAt: Date;
  }>,
  ticketMap: Map<string, TicketForReconciliation>,
  stageMap: Map<string, { id: string; name: string; eta: number | null }>,
  now: Date,
): Promise<void> {
  if (entries.length === 0) return;

  const boardIds = [
    ...new Set(
      entries
        .map(e => ticketMap.get(e.ticketId)?.boardId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const boards = await db.board.findMany({
    where: { id: { in: boardIds } },
    select: { id: true, boardType: true },
  });
  const boardMap = new Map(boards.map(b => [b.id, b]));

  const metrics = { detected: 0, reopened: 0, resolved: 0, skippedStale: 0, evaluated: 0 };
  const startedAt = Date.now();

  const batches = chunkArray(entries, STAGE_ETA_REMINDER_BATCH_SIZE);

  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batch = batches[batchIndex]!;

    for (const entry of batch) {
      const ticket = ticketMap.get(entry.ticketId);
      if (!ticket) continue;

      const board = boardMap.get(ticket.boardId);
      // Flow boards are deferred this release; detection must not synthesize forecasts/
      // visits there. Non-linear/Release boards are fine here since we only ever compare
      // the ticket's OWN active visit deadline against its due date - no route needed.
      if (!board || board.boardType === BoardType.FLOW) continue;

      // Guard against a stale/orphaned open entry left over from a stage transition that
      // didn't close it (same check the overdue branch above applies) - only evaluate risk
      // against the entry that matches the ticket's actual current stage.
      const stage = stageMap.get(entry.stageId);
      if (!stage || stage.name !== ticket.stageName) continue;

      const currentTicketEtaManagement = parseTicketEtaManagement(ticket.metadata);
      const deadlineTracked = entry.stageEta.getTime() !== entry.stageEnteredAt.getTime();

      metrics.evaluated += 1;
      const decision = evaluatePlanningRisk({
        ticketId: ticket.id,
        activeStageVisitId: entry.id,
        stageDeadline: entry.stageEta,
        deadlineTracked,
        ticketDue: ticket.eta,
        ticketStatus: ticket.statusV2,
        now,
        currentRisk: currentTicketEtaManagement.planningRisk,
        isTerminal: false, // OPEN_STATUSES excludes COMPLETED/CANCELLED already
      });

      if (decision.transitionKind === 'UNCHANGED') continue;

      // Re-check the persisted fingerprint under a row lock and write in the same
      // transaction, so an overlapping run or a retry can't pass the check and then
      // both write. Without the lock this is check-then-write: two workers could
      // duplicate the risk activities and notify twice for one fingerprint.
      const systemActorId = await getTicketBotActorId(ticket.workspaceId);
      const committed = await commitStageEtaDecision({
        ticket,
        stageId: entry.stageId,
        decision,
        previousFingerprint: currentTicketEtaManagement.planningRisk.fingerprint,
        systemActorId,
      });

      if (!committed) {
        metrics.skippedStale += 1;
        continue;
      }

      // Post-commit, and never while paused. Only the run that actually won the lock
      // reaches here, so one fingerprint notifies once.
      if (ticket.statusV2 !== 'PAUSED') {
        await dispatchStageEtaNotifications(ticket, decision, systemActorId);
      }

      if (decision.transitionKind === 'DETECTED') metrics.detected += 1;
      else if (decision.transitionKind === 'REOPENED') metrics.reopened += 1;
      else if (decision.transitionKind === 'RESOLVED') metrics.resolved += 1;
    }

    if (batchIndex < batches.length - 1) {
      await stageEtaSleep(STAGE_ETA_REMINDER_BATCH_DELAY_MS);
    }
  }

  logger.info('[STAGE-ETA-DEADLINE-WORKER] Planning-risk reconciliation complete', {
    ...metrics,
    durationMs: Date.now() - startedAt,
  });
}

/** Moved from workers/stageEtaDeadlineWorker.ts. Syncs stage-overdue flags and planning risk, once per workspace inside that workspace's scope. */
export async function syncStageEtaDeadlinesInEachWorkspace(now: Date): Promise<void> {
  await forEachWorkspace(
    ['Ticket', 'Board', 'TicketStageEta'],
    'stage eta deadline check: sync overdue flags and planning risk, one workspace at a time',
    'stage-eta-deadline-worker',
    async () => {
      await syncStageOverdueFlags(now);
      await reconcileOpenTicketPlanningRisk(now);
    },
  );
}


// ========== vespaFileWorker ==========

/** Update ingestionStatus for a collection item identified by fileId. No-op for non-collection file jobs. */
export async function updateVespaFileCollectionItemStatus(fileId: string, app: SubApp | undefined, status: IngestionStatus): Promise<void> {
	await updateCollectionItemStatus(fileId, app, status);
}

/**
 * Process a single job from the queue
 */
export function invalidVespaFileJobReason(data: unknown): string | null {
	const reason = validateVespaJob(data, { allowFileSchema: true });
	if (reason) return reason;
	const job = data as VespaJob;
	if (job.schema !== fileSchema) return 'only file schema accepted here';
	if (job.data != null) return 'pre-built data not accepted for file jobs';
	return null;
}

export async function processVespaFileJob(job: Bull.Job<VespaJob>): Promise<any> {
	const invalidReason = invalidVespaFileJobReason(job.data);
	if (invalidReason) {
		logger.warn(`[VESPA_FILE_WORKER] Rejected job ${job.id} (${job.name}): ${invalidReason}`);
		await job.discard();
		throw new Error(`Rejected invalid Vespa file job: ${invalidReason}`);
	}

	const { schema, docId, jobType, app } = job.data;

	logger.info(
		`[VESPA_FILE_WORKER] Processing ${jobType} job for ${schema}/${docId} (Job ID: ${job.id})`
	);

	if (job.data.nameOnly) {
		logger.info(
			`[VESPA_FILE_WORKER] NAME-ONLY feed for ${schema}/${docId} (Job ID: ${job.id}, priority: ${job.opts?.priority}) — inserting file name/metadata only, skipping content parse`
		);
	}

	try {
		// Route PDFs (collections + chat/ticket attachments) into the async OCR
		// scheduler (if enabled). When routed, the scheduler owns processing —
		// skip synchronous parsing. The name-only feed never parses content, so
		// it must not be routed to the scheduler.
		// Disabled (LLM)
		// if (
		// 	jobType === 'feed' &&
		// 	schema === fileSchema &&
		// 	!job.data.nameOnly &&
		// 	(app === SubApp.COLLECTIONS ||
		// 		app === SubApp.CHAT_ATTACHMENT ||
		// 		app === SubApp.TICKET_ATTACHMENT)
		// ) {
		// 	const routed = await routePdfToScheduler(docId, app);
		// 	if (routed) {
		// 		logger.info(
		// 			`[VESPA_FILE_WORKER] Routed ${docId} (${app}) to async OCR scheduler; skipping sync processing`,
		// 		);
		// 		return;
		// 	}
		// }

		// A file in a person's Brain goes to the brain's schemas, never to `file` (brain-ingest-flow.md):
		// brain files stay out of KB search, and out of the indexing orchestrator's file path.
		if (schema === fileSchema && app === SubApp.COLLECTIONS) {
			// A job that names no workspace (the KB upload routes queue them so) runs unscoped, and the ACL layer refuses its
			// reads: find the file system-wide, then handle a Brain file in its own workspace.
			const brainFile = job.data.workspaceId
				? await brainFileForJob(docId)
				: await asSystem(['CollectionItem', 'Collection'], 'vespa file worker: whether a job that names no workspace is for a Brain file', () => brainFileForJob(docId));
			if (brainFile && !job.data.workspaceId) {
				job.data.workspaceId = brainFile.loc.root.workspaceId;
				return processVespaFileJobInWorkspace(brainFile.loc.root.workspaceId, job);
			}
			if (brainFile) {
				if (!config.vespa.brainIngestEnabled) {
					// Brain ingest is off: the file stays stored, unindexed, and must not show as pending forever.
					if (jobType !== 'delete') {
						await updateVespaFileCollectionItemStatus(docId, app, IngestionStatus.COMPLETED);
					}
					return;
				}
				// As for every other file: a delete job counts only once the file's row is deleted.
				if (jobType === 'delete' && (await skipIndexDelete(job, (message) => logger.warn(`[VESPA_FILE_WORKER] ${message}`)))) {
					return;
				}
				const indexing = jobType !== 'delete';
				if (indexing) await updateVespaFileCollectionItemStatus(docId, app, IngestionStatus.PROCESSING);
				await handleBrainFile(brainFile, jobType);
				if (indexing) await updateVespaFileCollectionItemStatus(docId, app, IngestionStatus.COMPLETED);
				return;
			}
		}

		// Check if file indexing is enabled
		if (jobType === 'feed' && schema === fileSchema && !config.enableFileIndexing) {
			await job.discard();
			throw new Error(`File indexing is disabled. Skipping feed for ${schema}/${docId}`);
		}

		// With ORCHESTRATOR_ENABLED the orchestrator indexes the file, statuses included.
		if (handledByOrchestrator(job.data)) {
			logger.info(`[VESPA_FILE_WORKER] Handing ${jobType} ${schema}/${docId} to the indexing orchestrator (Job ID: ${job.id})`);
			return handOffToOrchestrator(job);
		}

		// Mark as processing
		if (jobType === 'feed' && schema === fileSchema) {
			await updateVespaFileCollectionItemStatus(docId, app, IngestionStatus.PROCESSING);
		}

		let mappedData: InsertDocument | Partial<InsertDocument>;
		// sent with a field-scoped update, so the encryption gateway need not read Vespa for the file's workspace
		let updateWorkspaceId: string | undefined;

		if (jobType === 'delete') {
			if (await skipIndexDelete(job, (message) => logger.warn(`[VESPA_FILE_WORKER] ${message}`))) {
				return;
			}
			mappedData = {};
		} else if (jobType === 'update' && job.data.fields?.length) {
			// Field-scoped partial update: send only the requested fields. Because
			// `chunks` isn't sent, Vespa does not re-embed — this is what keeps the
			// membership fan-out (re-computing canvas ACLs) cheap.
			const fields = job.data.fields;
			if (app === SubApp.CANVAS && fields.length === 1 && fields[0] === 'permissions') {
				// Fast path: canvas ACL refresh — recompute just permissions, skip the
				// content extraction/embedding a full mapCanvas would do.
				// The canvas row is read first: the access list is that of a canvas of this workspace.
				const canvas = await fetchDataBySchema(schema, docId, app);
				if (!canvas) {
					throw new Error(`Data not found for ${schema}/${docId}`);
				}
				updateWorkspaceId = vespaWorkspaceOf(canvas);
				mappedData = { permissions: await computeCanvasPermissions(docId) } as Partial<InsertDocument>;
			} else {
				const rawData = await fetchDataBySchema(schema, docId, app);
				if (!rawData) {
					throw new Error(`Data not found for ${schema}/${docId}`);
				}
				// nameOnly: map metadata only (no content download/parse) — the requested
				// fields don't need it, e.g. a transcript's title/ACL/labels refresh.
				const fullDoc = await mapBySchema(schema, rawData, 'feed', app, job.data.workspaceId, job.data.orgId, job.data.nameOnly);
				updateWorkspaceId = (fullDoc as { workspaceId?: string }).workspaceId || undefined;
				mappedData = Object.fromEntries(
					fields
						.filter((field) => field in fullDoc)
						.map((field) => [field, (fullDoc as Record<string, unknown>)[field]])
				) as Partial<InsertDocument>;
			}
		} else {
			logger.info(
				`[VESPA_FILE_WORKER] Fetching data from database for ${schema}/${docId}${job.data.nameOnly ? ' (name-only)' : ''}`
			);
			mappedData = await fetchAndMapBySchema(
				schema,
				docId,
				jobType,
				app,
				job.data.workspaceId,
				job.data.orgId,
				job.data.nameOnly,
			);
		}

		// With client encryption on, extracted file chunks are the encryption service's ciphertext:
		// re-encrypted to the Vespa gateway, which opens them before hashing (no call without any).
		if (jobType !== 'delete') {
			const workspaceId = updateWorkspaceId ?? vespaWorkspaceOf(mappedData, job.data);
			mappedData = await sealForVespaGateway(mappedData, { workspaceId, required: false });
		}

		const handlers: Record<VespaJobType, () => Promise<void>> = {
			feed: () => handleVespaFileFeed(schema, mappedData as InsertDocument),
			update: () => handleVespaFileUpdate(docId, schema, mappedData as InsertDocument, updateWorkspaceId),
			delete: () => handleVespaFileDelete(schema, docId),
		};

		const handler = handlers[jobType];
		if (!handler) {
			throw new Error(`Unknown job type: ${jobType}`);
		}

		await handler();

		// Mark as completed after successful feed. The name-only feed indexes just
		// the file name (content not yet parsed), so it must not flip the status
		// to COMPLETED — the later full feed does that.
		if (jobType === 'feed' && schema === fileSchema && !job.data.nameOnly) {
			await updateVespaFileCollectionItemStatus(docId, app, IngestionStatus.COMPLETED);
		}

		// Run post-ingest hooks (non-blocking)
		void vespaPostIngestHooks
			.run({ schema, docId, jobType, mappedData, userId: job.data.userId })
			.catch((error) => {
				logger.error('[VESPA_FILE_WORKER] Post-ingest hook failed', {
					schema,
					docId,
					jobType,
					error: error,
				});
			});
	} catch (error) {
		logger.error(`[VESPA_FILE_WORKER] Failed to process ${jobType} for ${schema}/${docId}:`, error);
		throw error;
	}
}

/**
 * Handle feed operation
 */
async function handleVespaFileFeed(schema: VespaSchema, data: InsertDocument): Promise<void> {
	logger.info(`[VESPA_FILE_WORKER]: feed ${schema}/${data.docId}`);
	// the gateway needs the workspace to open a keyed canvas; not every gateway feed plan names it for files.
	const workspaceId = (data as { workspaceId?: string }).workspaceId || undefined;
	const [result] = await orchestratorWrites.insert([data], schema, { workspaceId });
	if (!result.success) {
		throw new Error(`Failed to insert ${data.docId}: ${result.error}`);
	}
}

/**
 * Handle update operation
 */
async function handleVespaFileUpdate(docId: string, schema: VespaSchema, data: Partial<InsertDocument>, workspaceId?: string): Promise<void> {
	logger.info(`[VESPA_FILE_WORKER]: update ${schema}/${docId}`);
	const [result] = await orchestratorWrites.update([{ docId, fields: data, workspaceId }], schema);
	if (!result.success) {
		throw new Error(`Failed to update ${docId}: ${result.error}`);
	}
}

/**
 * Handle delete operation
 */
async function handleVespaFileDelete(schema: VespaSchema, docId: string): Promise<void> {
	logger.info(`[VESPA_FILE_WORKER]: delete ${schema}/${docId}`);
	await orchestratorWrites.delete(docId, schema);
}

/** Moved from workers/vespaFileWorker.ts. Indexes one file and updates its ingestion status, as the service actor in the file's workspace. */
export function processVespaFileJobInWorkspace(workspaceId: string, job: Bull.Job<VespaJob>): Promise<any> {
  return asService(
    ['CollectionItem'],
    'vespa file worker: index one file and update its ingestion status in its workspace',
    'vespa-file-worker',
    workspaceId,
    async () => await processVespaFileJob(job),
  );
}


// ========== vespaWorker ==========

/**
 * The workspace a document's encrypted twins go under: the mapped document's own workspaceId, else its source row's
 * (tickets and messages have no workspaceId field in Vespa, only channelRef). Sent to the encryption gateway so it
 * need not read Vespa to find it; undefined leaves the gateway to find it.
 */
const vespaWorkspaceOf = (...sources: unknown[]): string | undefined => {
	for (const source of sources) {
		const workspaceId = (source as { workspaceId?: unknown } | null | undefined)?.workspaceId;
		if (typeof workspaceId === 'string' && workspaceId) return workspaceId;
	}
	return undefined;
};

/**
 * Summarize a mapped document for logging purposes
 */
function summarizeMappedDoc(data: Record<string, unknown>): Record<string, unknown> {
	const summary: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(data ?? {})) {
		if (value === null || value === undefined) {
			summary[key] = null;
		} else if (Array.isArray(value)) {
			summary[key] = `[${value.length} items]`;
		} else if (typeof value === 'string') {
			summary[key] = value.length > 120 ? `<${value.length} chars>` : value;
		} else if (typeof value === 'object') {
			summary[key] = `{${Object.keys(value).length} keys}`;
		} else {
			summary[key] = value;
		}
	}
	return summary;
}

/**
 * The SAM transcript document a job carries, reduced to the transformer's fields. It gets no workspace or org: the
 * transcript callback does not say which workspace it is for, and the job's own is not taken for it.
 */
function samTranscriptDocument(docId: string, data: Record<string, unknown>): InsertDocument {
	return { ...pickSamTranscriptFields(docId, data) } as unknown as InsertDocument;
}

/**
 * Process a single job from the queue
 */
export async function processVespaJob(job: Bull.Job<VespaJob>): Promise<any> {
	const invalidReason = validateVespaJob(job.data, { allowFileSchema: false });
	if (invalidReason) {
		logger.warn(`[VESPA_WORKER] Rejected job ${job.id} (${job.name}): ${invalidReason}`);
		await job.discard();
		throw new Error(`Rejected invalid Vespa job: ${invalidReason}`);
	}

	const { schema, docId, jobType, app } = job.data;

	if (handledByOrchestrator(job.data)) {
		logger.info(`[VESPA_WORKER] Handing ${jobType} ${schema}/${docId} to the indexing orchestrator (Job ID: ${job.id})`);
		return handOffToOrchestrator(job);
	}

	logger.info(
		`[VESPA_WORKER] Processing ${jobType} job for ${schema}/${docId} (Job ID: ${job.id}, Job Name: ${job.name})`
	);

	try {
		let mappedData: InsertDocument | Partial<InsertDocument>;
		let writeWorkspaceId: string | undefined;

		const isSamTranscript = schema === samTranscriptSchema;
		const preTransformedData = job.data.data;

		if (jobType === 'delete') {
			if (await skipIndexDelete(job, (message) => logger.warn(`[VESPA_WORKER] ${message}`))) {
				return;
			}
			mappedData = {};
		} else if (isSamTranscript) {
			if (!preTransformedData) {
				throw new Error(`SAM transcript job ${job.id} is missing pre-transformed data. Expected job.data.data to be populated.`);
			}
			logger.info(`[VESPA_WORKER] Using pre-transformed data for SAM transcript ${docId}`);
			mappedData = samTranscriptDocument(docId, preTransformedData as Record<string, unknown>);
			writeWorkspaceId = vespaWorkspaceOf(mappedData);
		} else if (jobType === 'update' && job.data.fields?.length) {
			// Field-scoped update: build the full document the same way a 'feed' would,
			// then only keep the requested fields for the partial Vespa update.
			logger.info(`[VESPA_WORKER] Fetching data from database for field-scoped update ${schema}/${docId}: [${job.data.fields.join(', ')}]`);
			const rawData = await fetchDataBySchema(schema, docId, app);
			if (!rawData) {
				throw new Error(`Data not found for ${schema}/${docId}`);
			}
			const fullDoc = await mapBySchema(schema, rawData, 'feed', app, job.data.workspaceId, job.data.orgId);
			writeWorkspaceId = vespaWorkspaceOf(fullDoc, rawData);
			mappedData = Object.fromEntries(
				job.data.fields
					.filter((field) => field in fullDoc)
					.map((field) => [field, (fullDoc as Record<string, unknown>)[field]])
			) as Partial<InsertDocument>;
		} else {
			// feed or update: fetchAndMapBySchema's two steps, keeping the row, whose workspaceId goes with the write
			logger.info(`[VESPA_WORKER] Fetching data from database for ${schema}/${docId}`);
			const rawData = await fetchDataBySchema(schema, docId, app);
			if (!rawData) {
				throw new Error(`Data not found for ${schema}/${docId}`);
			}
			mappedData = await mapBySchema(schema, rawData, jobType, app, job.data.workspaceId, job.data.orgId);
			writeWorkspaceId = vespaWorkspaceOf(mappedData, rawData);
		}

		// What we are about to send to Vespa, so an indexed document can be compared
		// against what the mapper actually produced.
		if (config.deskTicketDebug && jobType !== 'delete') {
			logger.info('[VESPA_WORKER] mapped document', {
				jobId: job.id,
				schema,
				docId,
				workspaceId: job.data.workspaceId ?? null,
				mapped: summarizeMappedDoc(mappedData as Record<string, unknown>),
			});
		}

		// With client encryption on, extracted file chunks are the encryption service's ciphertext:
		// re-encrypted to the Vespa gateway, which opens them before hashing (no call without any).
		if (jobType !== 'delete') mappedData = await sealForVespaGateway(mappedData, { workspaceId: writeWorkspaceId ?? job.data.workspaceId, required: false });

		const handlers: Record<VespaJobType, () => Promise<void>> = {
			feed: () => handleVespaFeed(schema, mappedData as InsertDocument, writeWorkspaceId),
			update: () => handleVespaUpdate(docId, schema, mappedData as InsertDocument, job.data.create, writeWorkspaceId),
			delete: () => handleVespaDelete(schema, docId),
		}
		const handler = handlers[jobType];
		if (!handler) {
			throw new Error(`Unknown job type: ${jobType}`);
		}

		await handler();

		void vespaPostIngestHooks
			.run({ schema, docId, jobType, mappedData, userId: job.data.userId })
			.catch((error) => {
				logger.error('[VESPA_WORKER] Post-ingest hook failed', {
					schema,
					docId,
					jobType,
					error: error,
				});
			});
	} catch (error) {
		logger.error(`[VESPA_WORKER] Failed to process ${jobType} for ${schema}/${docId}:`, error);
		throw error;
	}
}

async function handleVespaFeed(
	schema: VespaSchema,
	data: InsertDocument,
	workspaceId?: string,
): Promise<void> {
	logger.info(`[Vespa-Worker]: queue ${schema} insert ${schema}/${data.docId}`);
	const [result] = await orchestratorWrites.insert([data], schema, { workspaceId });
	if (!result.success) {
		throw new Error(`Failed to insert ${data.docId}: ${result.error}`);
	}
}

async function handleVespaUpdate(
	docId: string,
	schema: VespaSchema,
	data: Partial<InsertDocument>,
	create?: boolean,
	workspaceId?: string,
): Promise<void> {
	logger.info(`[Vespa-Worker]: queue ${schema} update ${schema}/${docId}`);
	// create=true upserts a missing doc (used for user docs); undefined keeps the
	// default partial-update behaviour for every other schema.
	const [result] = await orchestratorWrites.update(
		[{ docId, fields: data, workspaceId }],
		schema,
		create ? { create: true } : undefined,
	);
	if (!result.success) {
		throw new Error(`Failed to update ${docId}: ${result.error}`);
	}
}

async function handleVespaDelete(schema: VespaSchema, docId: string): Promise<void> {
	logger.info(`[Vespa-Worker]: queue ${schema} delete ${schema}/${docId}`);
	await orchestratorWrites.delete(docId, schema);
}

/** Moved from workers/vespaWorker.ts. Maps and feeds one document to Vespa, as the service actor in the job's workspace. */
export function processVespaJobInWorkspace(workspaceId: string, job: Bull.Job<VespaJob>): Promise<any> {
  return asService(
    ['Message', 'Conversation', 'Channel'],
    'vespa worker: map and feed one document, in its workspace',
    'vespa-worker',
    workspaceId,
    async () => await processVespaJob(job),
  );
}

// AI provisioning is removed (see the aiProvisioningWorker section above): its workspace lookups.
// // ─── workers/aiProvisioningWorker.ts: find the workspace to provision in ───
//
// /** ai provisioning (org): the workspaces of the org, checked one workspace at a time. */
// export function findWorkspacesOfOrgForProvisioningData(orgId: string): Promise<string[]> {
//   return findWorkspacesWhere(
//     ['Organization'],
//     'ai provisioning (org): find a workspace of the org, one workspace at a time',
//     'ai-provisioning',
//     async () => await db.organization.findUnique({ where: { orgId }, select: { orgId: true } }),
//   );
// }
//
// /** ai provisioning (user): the workspaces where the org member has an active user. */
// export function findWorkspacesWithActiveMemberUserData(orgMemberId: string): Promise<string[]> {
//   return findWorkspacesWhere(
//     ['User'],
//     'ai provisioning (user): find the workspaces where the org member has an active user',
//     'ai-provisioning',
//     async () => await db.user.findFirst({ where: { orgMemberId, leftAt: null }, select: { id: true } }),
//   );
// }
