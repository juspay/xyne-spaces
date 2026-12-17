import type Bull from 'bull';
import type { RequestHandler } from 'express';
import type { WebhookEvent } from 'livekit-server-sdk';
import { AuthProvider, UserStatus } from '@xyne/shared';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { db, DatabaseClient } from '@/database/client';
import { repositories } from '@/database/repositories';
import { authSessionService } from '@/services/authSessionService';
import { completeLogin } from '@/services/loginCompletionService';
import { UserService } from '@/services/userService';
import { setOnboardingCookie } from '@/utils/onboardingCookie';
import { recordCsatRating, getExistingCsatRating } from '@/services/csatFields';
import { callEncryptionService } from '@/services/callEncryptionService';
import { callRecordingService } from '@/services/callRecordingService';
import { getEncryptionProvider } from '@/services/encryption';
import { unifiedBotUserService } from '@/bots/unified/index.js';
import { pubSubWatchService } from '@/pubsub/index';
import { WORKFLOWS_SCOPE } from '@/workflowsV2/constants';
import { toWorkflowRecord } from '@/workflowsV2/utils';
import { automationWorker } from '@/automations/queue/automation.worker';
import type { AutomationJobData } from '@/automations/queue/automation.queue';
import { tagGenerationPipeline } from '@/tags/pipeline';
import type { TagGenerationJobData } from '@/tags/types';
import { livekitWebhookController } from '@/controllers/livekitWebhookController';
import { notificationWorker } from '@/notification-service/consumers/notificationWorker';
import type { NotificationJobData, MobilePushJobData } from '@/notification-service/types';
import { asSystem, asService, inWorkspace, inWorkspaceRoute, type TableName } from './base';
import { forEachWorkspace, resolveWorkspaceIdFromModel } from './tenantUtils';
import { ensureSelfDmForUserData, getWorkspaceLandingChannelData } from './authServices';

const prisma = DatabaseClient.getInstance();
const userService = new UserService();

// ─── app.ts ────────────────────────────────────────────────────────────────────

/**
 * Relocated from app.ts startup. Sync the code-defined bot users into each workspace, each inside
 * its own workspace scope (service actor); a workspace that fails is logged and skipped.
 */
export async function syncBotUsersInEveryWorkspaceData(): Promise<void> {
  await forEachWorkspace(
    ['User', 'OrgMember'],
    'startup: sync the code-defined bot users into each workspace',
    'bot-user-sync',
    async (workspaceId) => await unifiedBotUserService.syncAllBotUsers(workspaceId),
  );
}

// ─── apps/middelware/authenticator.ts ──────────────────────────────────────────

type TokenWorkspaceScope = { userId: string; workspaceId: string } | null;
const APP_AUTH_TABLES: TableName[] = ['InstalledApps', 'Apps', 'AppPermission', 'User', 'OrgMember'];
const APP_AUTH_REASON = "app auth: load the token's app, permissions, user and org member, in the token user's workspace";

/** Relocated from apps/middelware/authenticator.ts. The token's installed-app lookup runs in its user's workspace. */
export function findInstalledAppForAppTokenData(scope: TokenWorkspaceScope, appId: string, userId: string) {
  return inWorkspace(APP_AUTH_TABLES, APP_AUTH_REASON, scope, async () => await repositories.installedApps.findFirst({
    where: { appId, userId },
  }));
}

/** Relocated from apps/middelware/authenticator.ts. The token's app lookup (signing secret) runs in its user's workspace. */
export function findAppForAppTokenData(scope: TokenWorkspaceScope, appId: string) {
  return inWorkspace(APP_AUTH_TABLES, APP_AUTH_REASON, scope, async () => await repositories.apps.findById(appId));
}

/** Relocated from apps/middelware/authenticator.ts. The token's granted permissions load in its user's workspace. */
export function getGrantedPermissionsForAppTokenData(scope: TokenWorkspaceScope, installedAppId: string) {
  return inWorkspace(APP_AUTH_TABLES, APP_AUTH_REASON, scope, async () => await repositories.appPermissions.getGrantedPermissionsWithMeta(installedAppId));
}

/** Relocated from apps/middelware/authenticator.ts. The token's user loads in its user's workspace. */
export function findUserForAppTokenData(scope: TokenWorkspaceScope, userId: string) {
  return inWorkspace(APP_AUTH_TABLES, APP_AUTH_REASON, scope, async () => await repositories.users.findById(userId));
}

/** Relocated from apps/middelware/authenticator.ts. The token user's org member loads in its user's workspace. */
export function findOrgMemberForAppTokenData(scope: TokenWorkspaceScope, orgMemberId: string) {
  return inWorkspace(APP_AUTH_TABLES, APP_AUTH_REASON, scope, async () => await repositories.orgMembers.findById(orgMemberId));
}

// ─── automations/queue/automation.worker.ts ────────────────────────────────────

/** Relocated from automations/queue/automation.worker.ts. Runs one automation execution in its own workspace. */
export function runAutomationJobInWorkspaceData(workspaceId: string, job: Bull.Job<AutomationJobData>): Promise<void> {
  return asService(
    ['WorkflowExecution', 'Workflow'],
    'automation worker: run one automation execution, in its workspace',
    'automation-worker',
    workspaceId,
    async () => await automationWorker.processJobInScope(job),
  );
}

// ─── controllers/authV2Controller.ts ───────────────────────────────────────────

/** Relocated from controllers/authV2Controller.ts refreshSession. Finds the session by its cookie token, before any org or workspace is known. */
export function validateRefreshSessionData(input: Parameters<typeof authSessionService.validateRefresh>[0]) {
  return asSystem(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'refresh-session: find the session by its cookie token, before any org or workspace is known',
    async () => await authSessionService.validateRefresh(input),
  );
}

/** Relocated from controllers/authV2Controller.ts refreshSession. Does this session have access to the cookie's last workspace. */
export function hasWorkspaceAccessForRefreshData(sessionId: string, workspaceId: string) {
  return asService(
    ['AuthSessionWorkspaceAccess'],
    "refresh-session: does this session have access to the cookie's last workspace",
    'refresh-session',
    workspaceId,
    async () => await authSessionService.hasWorkspaceAccess(sessionId, workspaceId),
  );
}

/** Relocated from controllers/authV2Controller.ts refreshSession. The session's most recently used workspace, across its workspaces. */
export function getLastWorkspaceAccessForRefreshData(sessionId: string) {
  return asSystem(
    ['AuthSessionWorkspaceAccess'],
    "refresh-session: the session's most recently used workspace, across its workspaces",
    async () => await authSessionService.lastWorkspaceAccess(sessionId),
  );
}

/** Relocated from controllers/authV2Controller.ts electron exchange. The user's org role, in the workspace being logged into. */
export function getElectronExchangeOrgRoleData(userId: string, workspaceId: string, orgMemberId: string) {
  return inWorkspace(
    ['OrgMember'],
    "electron exchange: the user's org role, in the workspace being logged into",
    { userId, workspaceId },
    async () => await userService.getOrgRole(orgMemberId),
  );
}

/** What loginToWorkspaceData answers with: the member's user is inactive (caller refuses with a 403), or the login's results. */
export type LoginToWorkspaceResult =
  | { kind: 'inactive' }
  | {
      kind: 'ok';
      workspaceUser: Awaited<ReturnType<UserService['createOrGetWorkspaceUser']>>['user'];
      isNewUser: boolean;
      login: Awaited<ReturnType<typeof completeLogin>>;
      orgRole: string;
      selfDmChannelId: string | null;
      workspace: { landingChannelId: string | null } | null;
    };

/**
 * Relocated from controllers/authV2Controller.ts loginWorkspace. The workspace is chosen
 * (workspaceId from the request): create or load the member's user in it and issue the session,
 * all inside that workspace's scope.
 */
export function loginToWorkspaceData(args: {
  req: Parameters<typeof completeLogin>[0];
  res: Parameters<typeof completeLogin>[1];
  workspaceId: string;
  platform: string;
  provider: string;
  isAutoLogin: boolean;
  oauthUserData: { email: string; name: string; googleId?: string; providerUserId?: string; picture?: string };
  pendingRefreshToken: string | undefined;
  pendingAccessToken: string | undefined;
  pendingAccessTokenExpiry: Date | undefined;
}): Promise<LoginToWorkspaceResult> {
  const { req, res, workspaceId, platform, provider, isAutoLogin, oauthUserData, pendingRefreshToken, pendingAccessToken, pendingAccessTokenExpiry } = args;
  return asService(
    ['User', 'UserPresence', 'Channel', 'AuthSession', 'OrgMember'],
    'login-workspace: create or load the member\'s user in the chosen workspace and issue the session',
    'login-workspace',
    workspaceId,
    async (): Promise<LoginToWorkspaceResult> => {
      // Create workspace-scoped user (or get existing)
      const { user: workspaceUser, isNewUser } = await userService.createOrGetWorkspaceUser({
        providerUserId: (oauthUserData.providerUserId || oauthUserData.googleId)!,
        email: oauthUserData.email,
        name: oauthUserData.name,
        picture: oauthUserData.picture,
        workspaceId,
        authProvider: provider,
      });

      // Check if user is inactive or has left the workspace
      if (workspaceUser.status === UserStatus.INACTIVE || workspaceUser.leftAt !== null) {
        logger.warn(`[LOGIN-WORKSPACE] Workspace login rejected (platform=${platform}, provider=${provider}, workspaceId=${workspaceId}, reason=user_inactive)`);
        return { kind: 'inactive' };
      }

      // Ensure user presence for workspace-scoped user
      await userService.ensureUserPresence(workspaceUser.id, workspaceId);
      const selfDmChannelId = await ensureSelfDmForUserData(workspaceUser.id, workspaceId);

      const workspace = await getWorkspaceLandingChannelData(workspaceId);

      // Auth session (xs) + JWT cookies; supersedes any session the callback auto-login issued.
      const login = await completeLogin(req, res, {
        user: { ...workspaceUser, workspaceId },
        loginMethod: isAutoLogin ? 'AUTO_LOGIN' : (provider as AuthProvider),
        providerTokens: {
          refreshToken: pendingRefreshToken,
          accessToken: pendingAccessToken,
          accessTokenExpiry: pendingAccessTokenExpiry,
        },
      });

      const isProduction = config.env === 'production';
      setOnboardingCookie(res, isNewUser, {
        secure: isProduction,
        sameSite: 'strict' as const,
      });
      if (isNewUser) {
        logger.info(`[LOGIN-WORKSPACE] Set is_new_user cookie for new user: ${workspaceUser.email}`);
      }

      const orgRole = workspaceUser.orgMemberId
        ? (await userService.getOrgRole(workspaceUser.orgMemberId)) ?? ''
        : '';
      return { kind: 'ok', workspaceUser, isNewUser, login, orgRole, selfDmChannelId, workspace };
    },
  );
}

// ─── controllers/callAdminController.ts + framework/api.ts ─────────────────────

/**
 * Relocated from framework/api.ts. A typed route declared `workspaceScoped`: the whole handler
 * acts FOR the workspace (admin sweeps, group and call administration), so the route's contract
 * key names the reason. The calls admin panel (callAdminController) is mounted this way.
 */
export function typedRouteWorkspaceScope(contractKey: string): RequestHandler {
  return inWorkspaceRoute(`typed route ${contractKey} declared workspaceScoped`);
}

// ─── controllers/csatController.ts ─────────────────────────────────────────────

const CSAT_REASON = "csat: read or record one ticket's rating, in the ticket's workspace";

/**
 * Relocated from controllers/csatController.ts showForm. Reads whether the ticket already has a
 * rating, in the ticket's own workspace (public link, no ambient tenant). Null when the ticket is gone.
 */
export async function getCsatResponseStateData(ticketId: string): Promise<{ alreadyResponded: string | null } | null> {
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'ticket', { id: ticketId }).catch(() => null);
  if (!workspaceId) return null;
  return asService(['Ticket'], CSAT_REASON, 'csat', workspaceId, async () => {
    const ticket = await db.ticket.findUnique({ where: { id: ticketId }, select: { boardId: true } });
    return ticket ? { alreadyResponded: await getExistingCsatRating(ticketId, ticket.boardId) } : null;
  });
}

/**
 * Relocated from controllers/csatController.ts (submit routes). Records one ticket's rating in the
 * ticket's own workspace (public link, no ambient tenant). Null when the ticket is gone.
 */
export async function recordCsatRatingInTicketWorkspaceData(
  ticketId: string,
  rating: 'GOOD' | 'BAD',
  comment: string | undefined,
  score: number | undefined,
  allowOverwrite?: boolean,
): Promise<Awaited<ReturnType<typeof recordCsatRating>> | null> {
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'ticket', { id: ticketId }).catch(() => null);
  if (!workspaceId) return null;
  return asService(
    ['Ticket'],
    CSAT_REASON,
    'csat',
    workspaceId,
    async () => await recordCsatRating(ticketId, rating, comment, score, allowOverwrite),
  );
}

// ─── controllers/emailAuthController.ts ────────────────────────────────────────

/** Relocated from controllers/emailAuthController.ts. The verified member's workspaces, before one is selected. */
export function findLoginMemberWorkspacesData(orgMemberId: string) {
  return asSystem(
    ['User', 'Workspace'],
    'email login: the verified member\'s workspaces, before one is selected',
    async () => await prisma.user.findMany({
      where: { orgMemberId, leftAt: null },
      orderBy: { createdAt: 'desc' },
      include: { workspace: true },
    }),
  );
}

/** Relocated from controllers/emailAuthController.ts. The pending invitation named in the auth URL, for the verified email. */
export function findLoginPendingInvitationData(invitationId: string, email: string) {
  return asSystem(
    ['Invitation'],
    'email login: the pending invitation named in the auth URL, for the verified email',
    async () => await prisma.invitation.findFirst({
      where: {
        invitationId,
        email,
        acceptedAt: null,
        expiredAt: { gt: new Date() },
      },
    }),
  );
}

/** Relocated from controllers/emailAuthController.ts. Issues the session for the one workspace the member belongs to. */
export function completeEmailLoginInWorkspaceData(
  req: Parameters<typeof completeLogin>[0],
  res: Parameters<typeof completeLogin>[1],
  user: Parameters<typeof completeLogin>[2]['user'] & { id: string; workspaceId: string },
  cookieOptions: Parameters<typeof completeLogin>[2]['cookieOptions'],
) {
  return inWorkspace(
    ['AuthSession', 'User'],
    'email login: issue the session for the one workspace the member belongs to',
    { userId: user.id, workspaceId: user.workspaceId },
    async () => await completeLogin(req, res, {
      user,
      loginMethod: AuthProvider.EMAIL,
      cookieOptions,
    }),
  );
}

// ─── controllers/livekitWebhookController.ts ───────────────────────────────────

/** The tables a LiveKit event's handling reads and writes (the call's room, channel and conversation). */
const LIVEKIT_WEBHOOK_TABLES: TableName[] = ['Call', 'Channel', 'ChannelParticipant', 'Conversation', 'Message'];

/** Relocated from controllers/livekitWebhookController.ts. Handles one LiveKit event in the workspace of the call named by the room. */
export function handleLivekitWebhookEventInCallWorkspaceData(workspaceId: string, event: WebhookEvent) {
  return asService(
    LIVEKIT_WEBHOOK_TABLES,
    'livekit webhook: in the workspace of the call named by the room',
    'livekit-webhook',
    workspaceId,
    async () => await livekitWebhookController.handleEventInWorkspace(event),
  );
}

// ─── controllers/recordingTemplateController.ts ────────────────────────────────

type RecordingTemplateAnswerData = { status: number; body: Record<string, unknown> };

/** Runs `fn` in the workspace of the call whose externalId (unique) is the recorder token's room. */
async function inRecordedCallWorkspace<T>(room: string, fn: () => Promise<T>): Promise<T> {
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'call', { externalId: room }).catch(() => null);
  if (!workspaceId) return fn();
  return asService(
    ['Call', 'CallRecording'],
    "recording template: a recorder's request for one call, in the call's workspace",
    'recording-template',
    workspaceId,
    fn,
  );
}

/** Relocated from controllers/recordingTemplateController.ts egressCallKeyAnswer. A recorder's call-key request, in the recorded call's workspace. */
export function egressCallKeyInRecordedCallWorkspaceData(room: string, keyVersion: number): Promise<RecordingTemplateAnswerData> {
  return inRecordedCallWorkspace(room, async () => {
    try {
      const call = await repositories.calls.findByExternalId(room);
      if (!call || !callEncryptionService.isServiceKeyed(call)) {
        return { status: 200, body: { encrypted: false } };
      }
      const recording = await repositories.callRecordings.findActiveByCallId(call.id);
      if (!recording) {
        logger.warn(`[RecordingTemplate] egress_call_key_refused | room=${room}, reason=not_recording`);
        return { status: 404, body: { success: false, error: 'No encrypted recording in progress for this call' } };
      }
      const encryptedKey = await callEncryptionService.recordingClientCallKey(call, keyVersion);
      logger.info(
        `[RecordingTemplate] call_key_released | room=${room}, recording=${recording.id}, source=service`
      );
      return { status: 200, body: { encrypted: true, encryptedKey } };
    } catch (error) {
      logger.error(`[RecordingTemplate] egress_call_key_failed | room=${room}`, error);
      return { status: 500, body: { success: false, error: 'Failed to load the call key' } };
    }
  });
}

/** Relocated from controllers/recordingTemplateController.ts egressStorageKeyAnswer. A recorder's storage-key request, in the recorded call's workspace. */
export function egressStorageKeyInRecordedCallWorkspaceData(room: string, egressId: string, keyVersion: number): Promise<RecordingTemplateAnswerData> {
  return inRecordedCallWorkspace(room, async () => {
    try {
      // The egress id is stored right after egress starts; egress retries until it is.
      const recording = await repositories.callRecordings.findByEgressId(egressId);
      if (!recording) {
        return { status: 404, body: { success: false, error: 'No recording for this egress yet' } };
      }
      const call = await repositories.calls.findById(recording.callId);
      if (!call || call.externalId !== room) {
        logger.warn(
          `[RecordingTemplate] egress_key_refused | egress=${egressId}, reason=room_mismatch`
        );
        return { status: 403, body: { success: false, error: 'Not this egress' } };
      }
      if (!config.callRecording.segmentEncryption || !callEncryptionService.isCallEncrypted(call)) {
        return { status: 200, body: { encrypt: false } };
      }
      const key = await getEncryptionProvider().sealRecordingStorageKey({
        workspaceId: call.workspaceId,
        recordingId: recording.id,
        proxyClient: { role: 'recording', version: keyVersion },
      });
      logger.info(
        `[RecordingTemplate] egress_key_released | egress=${egressId}, recording=${recording.id}`
      );
      return { status: 200, body: {
        encrypt: true,
        recordingId: recording.id,
        grant: key.grant,
        keyVersion: key.keyVersion,
      } };
    } catch (error) {
      logger.error(`[RecordingTemplate] egress_key_failed | egress=${egressId}`, error);
      return { status: 500, body: { success: false, error: 'Failed to load the recording key' } };
    }
  });
}

/** Relocated from controllers/recordingTemplateController.ts recorderEndedAnswer. A recorder's ended report, in the recorded call's workspace. */
export function recorderEndedInRecordedCallWorkspaceData(room: string, egressId: string, completedSuccessfully: boolean): Promise<RecordingTemplateAnswerData> {
  return inRecordedCallWorkspace(room, async () => {
    try {
      const recording = await repositories.callRecordings.findByEgressId(egressId);
      if (!recording) {
        logger.warn(`[RecordingTemplate] recorder_ended_ignored | recorder=${egressId}, reason=no_recording`);
        return { status: 200, body: { success: true } };
      }
      const call = await repositories.calls.findById(recording.callId);
      if (!call || call.externalId !== room) {
        logger.warn(`[RecordingTemplate] recorder_ended_refused | recorder=${egressId}, reason=room_mismatch`);
        return { status: 403, body: { success: false, error: 'Not this recorder' } };
      }
      await callRecordingService.handleEgressEnded(egressId, completedSuccessfully);
      return { status: 200, body: { success: true } };
    } catch (error) {
      logger.error(`[RecordingTemplate] recorder_ended_failed | recorder=${egressId}`, error);
      return { status: 500, body: { success: false, error: 'Failed to finish the recording' } };
    }
  });
}

// ─── middleware/auth.ts ────────────────────────────────────────────────────────

/** Relocated from middleware/auth.ts. The verified token's user and org member, scoped to the token's workspace. */
export function loadTokenUserAndOrgMemberData(userId: string, workspaceId: string, memberId: string) {
  return inWorkspace(
    ['User', 'OrgMember'],
    'auth: load the token\'s user and org member, scoped to the token\'s workspace',
    { userId, workspaceId },
    async () => await Promise.all([
      db.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          role: true,
          email: true,
          name: true,
          displayName: true,
          status: true,
          leftAt: true,
          workspaceId: true,
          orgMemberId: true,
          providerUserId: true,
          authProvider: true,
        },
      }),
      db.orgMember.findUnique({
        where: { memberId },
        select: { role: true, leftAt: true },
      }),
    ]),
  );
}

// ─── notification-service/consumers/notificationWorker.ts ──────────────────────

/**
 * Relocated from notification-service/consumers/notificationWorker.ts inJobWorkspace. Delivers one
 * push and records its status in the recipient's workspace (from the job, else the recipient's user row).
 */
export async function processMobilePushJobInRecipientWorkspaceData(job: Bull.Job<NotificationJobData>) {
  const data = job.data as MobilePushJobData;
  const workspaceId = data.workspaceId
    ?? (await resolveWorkspaceIdFromModel(db, 'user', { id: data.userId }).catch(() => null));
  if (!workspaceId) return notificationWorker.processMobilePushJob(job);
  return inWorkspace(
    ['Notification', 'User'],
    'notification worker: deliver one push and record its status, in the recipient\'s workspace',
    { userId: data.userId, workspaceId },
    async () => await notificationWorker.processMobilePushJob(job),
  );
}

// ─── pubsub/queues/WatchRenewalQueue.ts ────────────────────────────────────────

/**
 * Relocated from pubsub/queues/WatchRenewalQueue.ts. Renews expiring watches one workspace at a
 * time, each in its own scope (finding them, renewing them and deactivating failures all stay
 * inside that workspace), and sums the results.
 */
export async function renewExpiringWatchesInEveryWorkspaceData(
  providerType: string,
  withinMs: number,
): Promise<{ renewed: number; failed: number; deactivated: number }> {
  const perWorkspace = await forEachWorkspace(
    ['ExternalSource'],
    `calendar watch renewal (${providerType}): renew expiring watches, one workspace at a time`,
    'watch-renewal',
    async () => await pubSubWatchService.renewAllExpiring(providerType, withinMs),
  );
  return perWorkspace.reduce(
    (total, r) => ({
      renewed: total.renewed + r.renewed,
      failed: total.failed + r.failed,
      deactivated: total.deactivated + r.deactivated,
    }),
    { renewed: 0, failed: 0, deactivated: 0 },
  );
}

// ─── tags/pipeline.ts ──────────────────────────────────────────────────────────

/** Relocated from tags/pipeline.ts. Generates tags for one item, in the tagged item's own workspace. */
export function generateTagsJobInWorkspaceData(job: Bull.Job<TagGenerationJobData>) {
  return asService(
    ['Tag', 'Message', 'Conversation', 'Ticket'],
    'tag pipeline: generate tags for one item in its workspace',
    'tag-pipeline',
    job.data.workspaceId,
    async () => await tagGenerationPipeline.processGenerateTagsJob(job),
  );
}

// ─── workflowsV2/adapters/persistence.ts ───────────────────────────────────────

/**
 * Relocated from workflowsV2/adapters/persistence.ts listAllActiveWorkflows. Cold-start cron
 * recovery: every ACTIVE SDK workflow, one workspace at a time, each read inside that workspace's scope.
 */
export async function listAllActiveWorkflowsData() {
  const perWorkspace = await forEachWorkspace(
    ['Workflow'],
    'cold-start cron recovery: ACTIVE workflows, one workspace at a time',
    'workflows-worker',
    async () => await db.workflow.findMany({ where: { ...WORKFLOWS_SCOPE, status: 'ACTIVE' } }),
  );
  return perWorkspace.flat().map(toWorkflowRecord);
}
