import type Bull from 'bull';
import type { WebhookEvent } from 'livekit-server-sdk';
import { AuthProvider, UserStatus } from '@xyne/shared';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { db, DatabaseClient } from '@/database/client';
import { authSessionService } from '@/services/authSessionService';
import { completeLogin } from '@/services/loginCompletionService';
import { UserService } from '@/services/userService';
import { setOnboardingCookie } from '@/utils/onboardingCookie';
import { recordCsatRating, getExistingCsatRating } from '@/services/csatFields';
import { unifiedBotUserService } from '@/bots/unified/index.js';
import { pubSubWatchService } from '@/pubsub/index';
import { WORKFLOWS_SCOPE } from '@/workflowsV2/constants';
import { restoreWorkspaceCronSchedules } from '@/workflowsV2/cronRecovery';
import { toWorkflowRecord, WITH_LIVE_VERSION } from '@/workflowsV2/utils';
import { automationWorker } from '@/automations/queue/automation.worker';
import type { AutomationJobData } from '@/automations/queue/automation.queue';
import { tagGenerationPipeline } from '@/tags/pipeline';
import type { TagGenerationJobData } from '@/tags/types';
import { livekitWebhookController } from '@/controllers/livekitWebhookController';
import { notificationWorker } from '@/notification-service/consumers/notificationWorker';
import type { NotificationJobData, MobilePushJobData } from '@/notification-service/types';
import { asSystem, asService, inWorkspace, type TableName } from './base';
import { forEachWorkspace, resolveWorkspaceIdFromModel } from './tenantUtils';
import { ensureSelfDmForUserData, getWorkspaceLandingChannelData } from './authServices';

const prisma = DatabaseClient.getInstance();
// Built on first use: services/userService().ts imports bypassAcl modules that import this one, so a
// module-level instance would run before the UserService class is defined.
let userServiceInstance: UserService | undefined;
const userService = (): UserService => (userServiceInstance ??= new UserService());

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
 * Relocated from controllers/authV2Controller.ts loginWorkspace. The workspace is known (picked
 * through login-workspace, or the member's only one in the OAuth exchange's auto-login): create or
 * load the member's user in it and issue the session, all inside that workspace's scope.
 * `cookieOptions` overrides the access and onboarding cookies (native mobile needs sameSite none).
 */
export function loginToWorkspaceData(args: {
  req: Parameters<typeof completeLogin>[0];
  res: Parameters<typeof completeLogin>[1];
  workspaceId: string;
  platform: string;
  provider: string;
  isAutoLogin: boolean;
  oauthUserData: { email: string; name: string; googleId?: string; providerUserId?: string; picture?: string };
  cookieOptions?: Parameters<typeof completeLogin>[2]['cookieOptions'];
}): Promise<LoginToWorkspaceResult> {
  const { req, res, workspaceId, platform, provider, isAutoLogin, oauthUserData, cookieOptions } = args;
  return asService(
    ['User', 'Workspace', 'Invitation', 'UserPresence', 'Channel', 'AuthSession', 'OrgMember'],
    'login-workspace: create or load the member\'s user in the chosen workspace and issue the session',
    'login-workspace',
    workspaceId,
    async (): Promise<LoginToWorkspaceResult> => {
      // Create workspace-scoped user (or get existing)
      const { user: workspaceUser, isNewUser } = await userService().createOrGetWorkspaceUser({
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
      await userService().ensureUserPresence(workspaceUser.id, workspaceId);
      const selfDmChannelId = await ensureSelfDmForUserData(workspaceUser.id, workspaceId);

      const workspace = await getWorkspaceLandingChannelData(workspaceId);

      // Auth session (xs) + JWT cookies; supersedes any session the callback auto-login issued.
      const login = await completeLogin(req, res, {
        user: { ...workspaceUser, workspaceId },
        loginMethod: isAutoLogin ? 'AUTO_LOGIN' : (provider as AuthProvider),
        cookieOptions,
      });

      const isProduction = config.env === 'production';
      setOnboardingCookie(res, isNewUser, {
        secure: cookieOptions?.secure ?? isProduction,
        sameSite: cookieOptions?.sameSite ?? ('strict' as const),
      });
      if (isNewUser) {
        logger.info(`[LOGIN-WORKSPACE] Set is_new_user cookie for new user: ${workspaceUser.email}`);
      }

      const orgRole = workspaceUser.orgMemberId
        ? (await userService().getOrgRole(workspaceUser.orgMemberId)) ?? ''
        : '';
      return { kind: 'ok', workspaceUser, isNewUser, login, orgRole, selfDmChannelId, workspace };
    },
  );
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
 * One workspace's watch renewal for `providerType`, queued per workspace by the provider's sweep: finds its
 * expiring watches, renews them and deactivates failures, all in that workspace's scope.
 */
export function renewExpiringWatchesInWorkspace(
  providerType: string,
  withinMs: number,
  workspaceId: string,
): Promise<{ renewed: number; failed: number; deactivated: number }> {
  return asService(
    ['ExternalSource'],
    `watch renewal (${providerType}): renew this workspace's expiring watches`,
    'watch-renewal',
    workspaceId,
    async () => await pubSubWatchService.renewAllExpiring(providerType, withinMs),
  );
}

// ─── tags/pipeline.ts ──────────────────────────────────────────────────────────

/** Relocated from tags/pipeline.ts. Generates tags for one item, in the tagged item's own workspace. */
export async function generateTagsJobInWorkspaceData(job: Bull.Job<TagGenerationJobData>) {
  // The workspace is the one of the email row the job points at.
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'email', { id: job.data.sourceId });
  return asService(
    ['Tag', 'Message', 'Conversation', 'Ticket'],
    'tag pipeline: generate tags for one item in its workspace',
    'tag-pipeline',
    workspaceId,
    async () => await tagGenerationPipeline.processGenerateTagsJob(job),
  );
}

// ─── workflowsV2/adapters/persistence.ts ───────────────────────────────────────

/**
 * Relocated from workers/workflowsWorker.ts recoverCronSchedules (its read was persistence.ts
 * listAllActiveWorkflows). Cold-start cron recovery, run by the worker on boot: each workspace's ACTIVE SDK
 * workflows are read, and their cron schedules re-registered, inside that workspace's scope. Queuing a tick
 * needs a scope token the worker cannot sign outside a job (queues/jobScopeHooks.ts), so those are refused.
 * A workspace that fails is logged and skipped; this never throws.
 */
export async function restoreCronSchedulesInEveryWorkspaceData(): Promise<void> {
  try {
    const perWorkspace = await forEachWorkspace(
      ['Workflow', 'WorkflowVersion'],
      'cold-start cron recovery: ACTIVE workflows and their schedules, one workspace at a time',
      'workflows-cron-recovery',
      async (workspaceId) => {
        const rows = await db.workflow.findMany({ where: { ...WORKFLOWS_SCOPE, status: 'ACTIVE' }, include: WITH_LIVE_VERSION });
        return await restoreWorkspaceCronSchedules(rows.map(toWorkflowRecord), workspaceId);
      },
    );
    const restored = perWorkspace.reduce((sum, n) => sum + n, 0);
    if (restored > 0) {
      logger.info(`[WORKFLOWS-CRON] Cold-start: restored ${String(restored)} cron schedule(s)`);
    }
  } catch (err) {
    logger.error(
      '[WORKFLOWS-CRON] Cold-start cron recovery failed — cron workflows may not fire until the next restart',
      err,
    );
  }
}
