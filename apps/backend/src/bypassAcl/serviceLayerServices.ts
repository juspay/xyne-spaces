import type { DbExternalSource } from '@/database/db';
import { Status, UserStatus, WorkspaceType, OrganizationDomainVerificationStatus } from '@xyne/shared';
import type { AuthProvider } from '@xyne/shared';
import { asSystem, asService, inWorkspace, type TableName } from '@/bypassAcl/base';
import { forEachWorkspace, findWorkspacesWhere, resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { DatabaseClient, db } from '@/database/client';
import { logger } from '@/utils/logger';
import { sameEmail } from '@/utils/sameEmail';
import { repositories } from '@/database/repositories';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { externalSourceCore } from '@/integrations/core/core';
import { adapterRegistry } from '@/integrations/core/adapterRegistry';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import type { ExternalSourceAdapter, IngestionOptions } from '@/integrations/core/types';
import { facebookPageIdsInPayload } from '@/integrations/adapters/social-media/facebook/flow';
import { AuthSessionStatus } from '@/services/authSessionService';
import { bookmarkReminderService, type BookmarkReminderJobData } from '@/services/bookmarkReminderService';
import { botProcessor } from '@/services/bots/botProcessor';
import { configSyncService } from '@/services/configSyncService';
import {
  findCalendarMeetCallsEnded,
  findCalendarMeetCallsLive,
  findCalendarMeetCallsStarting,
  findMeetTranscriptUserIds,
} from '@/services/meetTranscriptQueries';
import {
  scheduledCallNotificationService,
  type ScheduledCallReminderData,
  type ScheduledCallAutoEndData,
} from '@/services/scheduledCallNotificationService';
import { UserService } from '@/services/userService';

const prisma = DatabaseClient.getInstance();

const MATCHABLE_DOMAIN_STATUSES = [
  OrganizationDomainVerificationStatus.PENDING,
  OrganizationDomainVerificationStatus.VERIFIED,
  OrganizationDomainVerificationStatus.UNVERIFIED,
];

/**
 * Relocated from integrations/core/core.ts's ExternalSourceCore.ingest. Everything an ingest
 * writes (and every postprocessor after it) belongs to the source's workspace.
 */
export function ingestExternalSourceInSourceWorkspace(
  adapter: ExternalSourceAdapter,
  sourceName: string,
  rawPayload: any,
  source: DbExternalSource,
  options?: IngestionOptions,
): ReturnType<typeof externalSourceCore.ingestInScope> {
  return asService(
    ['Conversation', 'Message', 'Ticket', 'ExternalMessage', 'ExternalSource', 'User', 'Channel'],
    'integration ingest: preprocess, transform and sync one payload into its source\'s workspace',
    'integration-ingest',
    source.workspaceId,
    async () => await externalSourceCore.ingestInScope(adapter, sourceName, rawPayload, source, options),
  );
}

/**
 * Relocated from integrations/core/externalSourceRegistry.ts's registerAllExternalSources. Read
 * each workspace's active sources in its own scope; the bot registry itself is global.
 */
export function listActiveExternalSourcesPerWorkspace(): Promise<DbExternalSource[][]> {
  const repo = new ExternalSourceRepository();
  return forEachWorkspace(
    ['ExternalSource'],
    'startup: register active external sources as bots, one workspace at a time',
    'external-source-registry',
    async () => await repo.findAll({ isActive: true }),
  );
}

/**
 * Relocated from integrations/core/ingestAccess.ts's ingestSourceAuth. A provider webhook has no
 * login: the source the payload names is found one workspace at a time, then read in the first
 * workspace that has it. Returns the source (null when none) and the source name it resolved to.
 */
export async function resolveIngestSourceForPayload(
  sourceName: string,
  payload: any,
): Promise<{ source: DbExternalSource | null; resolvedSourceName: string }> {
  const adapter = adapterRegistry.getAdapter(sourceName);
  const externalSourceRepository = new ExternalSourceRepository();
  let resolvedSourceName = sourceName;
  // The chain of lookups, run once per workspace to find the one that has the source, then once
  // in that workspace for the source itself.
  const resolve = async (): Promise<DbExternalSource | null> => {
    resolvedSourceName = adapter.getSourceNameFromDB?.(payload) || sourceName;
    logger.info('[authenticate] Resolving source', { resolvedSourceName, routeSourceName: sourceName });

    let source: DbExternalSource | null = await externalSourceRepository.findByName(resolvedSourceName);

    // Instagram fallback: if name lookup failed, try matching by externalIdentifier.
    if (!source && resolvedSourceName.startsWith('instagram-')) {
      const webhookEntryId = resolvedSourceName.replace('instagram-', '');
      source = await externalSourceRepository.findInstagramByExternalIdentifier(webhookEntryId);
      if (source) {
        logger.info('[authenticate] Found Instagram source via externalIdentifier fallback', {
          webhookEntryId,
          foundSourceName: source.name,
        });
      } else {
        logger.warn('[authenticate] Instagram source not found by externalIdentifier', {
          incomingEntryId: webhookEntryId,
        });
      }
    }

    // Meta batches several Pages into one POST. If the first Page is unknown or disconnected,
    // authenticate against any connected Page in the batch so the route can still ingest the rest.
    if (!source?.isActive && adapter.name === ExternalSourcePlatform.FACEBOOK) {
      for (const pageId of facebookPageIdsInPayload(payload)) {
        const candidate = await externalSourceRepository.findByName(`facebook-${pageId}`);
        if (candidate?.isActive) {
          source = candidate;
          resolvedSourceName = candidate.name;
          break;
        }
      }
    }

    if (!source && sourceName === 'google') {
      let emailAddress: string | undefined;
      try {
        const message = payload?.message;
        const encodedData = typeof message?.data === 'string' ? message.data : '';
        if (encodedData) {
          const decoded = Buffer.from(encodedData, 'base64').toString('utf-8');
          emailAddress = (JSON.parse(decoded) as { emailAddress?: string }).emailAddress;
        }
      } catch (error) {
        logger.warn('Failed Google source fallback by display email', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      // Outside the try above: a genuine lookup failure must propagate to the outer catch (500, so Pub/Sub retries) instead of being swallowed here.
      if (emailAddress) {
        source = await externalSourceRepository.findGoogleSourceByDisplayEmail(emailAddress);
      }
    }
    return source;
  };

  const sourceTables: TableName[] = ['ExternalSource'];
  const [workspaceId] = await findWorkspacesWhere(
    sourceTables,
    'external source ingest: find the source the payload names, one workspace at a time',
    'external-source-ingest',
    async () => await resolve(),
  );
  const source = workspaceId
    ? await asService(
        sourceTables,
        'external source ingest: the source the payload names, in its workspace',
        'external-source-ingest',
        workspaceId,
        async () => await resolve(),
      )
    : null;
  return { source, resolvedSourceName };
}

/**
 * Relocated from integrations/core/ingestAccess.ts's ingestSourceAuth. Backfills the clientState
 * on the source it found, in the source's own workspace.
 */
export function backfillExternalSourceCredentials(
  sourceId: string,
  workspaceId: string,
  encryptedCredentials: string,
): Promise<unknown> {
  const externalSourceRepository = new ExternalSourceRepository();
  return asService(
    ['ExternalSource'],
    'external source ingest: backfill the clientState on the source it found, in its workspace',
    'external-source-ingest',
    workspaceId,
    async () =>
      await externalSourceRepository.update(sourceId, {
        credentials: encryptedCredentials,
      }),
  );
}

/**
 * Relocated from services/authSessionService.ts's deadTransitKeyOwners. Of these workspace logins, the live ones:
 * the row and its session active and unexpired, and the person too (the user of that workspace active with no
 * `leftAt`, the member not left). The ids carry no tenant: one query for the rows and one for their users, across
 * workspaces. The encryption service asks on every key-owner cache miss, so it must not cost a query per workspace.
 */
export async function findLiveWorkspaceAccessRowsAcrossWorkspaces(
  workspaceAccessIds: string[],
  liveSession: { status: AuthSessionStatus; refreshTokenExpiry: { gt: Date } },
): Promise<Array<{ id: string }>> {
  if (workspaceAccessIds.length === 0) return [];
  return asSystem(['AuthSessionWorkspaceAccess', 'User', 'OrgMember'], 'dead transit key owners: which of these workspace logins are still live', async () => {
    const rows = await db.authSessionWorkspaceAccess.findMany({
      where: { id: { in: workspaceAccessIds }, status: AuthSessionStatus.ACTIVE, authSession: liveSession },
      select: { id: true, workspaceId: true, authSession: { select: { orgMemberId: true } } },
    });
    if (rows.length === 0) return [];
    const active = await db.user.findMany({
      where: {
        orgMemberId: { in: [...new Set(rows.map(row => row.authSession.orgMemberId))] },
        workspaceId: { in: [...new Set(rows.map(row => row.workspaceId))] },
        status: UserStatus.ACTIVE,
        leftAt: null,
        orgMember: { leftAt: null },
      },
      select: { orgMemberId: true, workspaceId: true },
    });
    const activeIn = new Set(active.map(user => `${user.workspaceId}:${user.orgMemberId}`));
    return rows.filter(row => activeIn.has(`${row.workspaceId}:${row.authSession.orgMemberId}`)).map(row => ({ id: row.id }));
  });
}

/**
 * Of these auth sessions, the active workspace logins in `workspaceId`, by auth session id. Socket
 * and push delivery run from Redis subscribers and workers with no request context: the read is
 * scoped to the workspace the notification is for.
 */
export async function findWorkspaceLoginsOfSessions(
  authSessionIds: string[],
  workspaceId: string,
): Promise<Array<{ id: string; authSessionId: string }>> {
  // The recipient can be in another workspace than the job sending the notification: crossing is deliberate.
  return asSystem(['AuthSessionWorkspaceAccess'], "notification delivery: crosses workspaces on purpose, to the recipient's workspace", () =>
    asService(
      ['AuthSessionWorkspaceAccess'],
      'notification delivery: which of these auth sessions have entered the workspace',
      'notification-delivery',
      workspaceId,
      async () =>
        await db.authSessionWorkspaceAccess.findMany({
          where: { authSessionId: { in: authSessionIds }, workspaceId, status: AuthSessionStatus.ACTIVE },
          select: { id: true, authSessionId: true },
        }),
    ),
  );
}

/**
 * Of these workspace logins, the ones whose row exists (in any state) and is of a workspace other than
 * `workspaceId`. Rows deleted on revoke are not returned. Asked without a tenant context.
 */
export async function findWorkspaceAccessRowsOutsideWorkspace(
  workspaceAccessIds: string[],
  workspaceId: string,
): Promise<Array<{ id: string }>> {
  if (workspaceAccessIds.length === 0) return [];
  return asSystem(['AuthSessionWorkspaceAccess'], 'dead transit key owners: which of these workspace logins are of another workspace', async () =>
    await db.authSessionWorkspaceAccess.findMany({
      where: { id: { in: workspaceAccessIds }, workspaceId: { not: workspaceId } },
      select: { id: true },
    }),
  );
}

/**
 * Relocated from services/authSessionService.ts's isLiveWorkspaceLogin. The workspace login's row, when it is
 * active, of `workspaceId`, and on a live session. Asked by the encryption service, so no tenant context is open.
 */
export async function findLiveWorkspaceLogin(
  workspaceAccessId: string,
  workspaceId: string,
  liveSession: { status: AuthSessionStatus; refreshTokenExpiry: { gt: Date } },
): Promise<{ id: string } | null> {
  return asService(
    ['AuthSessionWorkspaceAccess', 'AuthSession'],
    'transit key owner in workspace: whether this workspace login is live',
    'encryption-service',
    workspaceId,
    async () =>
      await db.authSessionWorkspaceAccess.findFirst({
        where: { id: workspaceAccessId, workspaceId, status: AuthSessionStatus.ACTIVE, authSession: liveSession },
        select: { id: true },
      }),
  );
}

/**
 * Relocated from services/bookmarkReminderService.ts's queue worker. The reminder's own
 * workspace, as the user who set it: deliver one user's reminder.
 */
export async function processBookmarkReminderInWorkspace(data: BookmarkReminderJobData): Promise<void> {
  await inWorkspace(
    ['Bookmark', 'Notification', 'Message', 'Ticket', 'User', 'ChannelParticipant', 'GuestAccess'],
    'bookmark reminder: deliver one user\'s reminder in its workspace',
    { userId: data.userId, workspaceId: data.workspaceId },
    async () => await bookmarkReminderService.processReminderJob(data),
  );
}

/**
 * Relocated from services/bots/botProcessor.ts's execute-bot worker. Runs one bot execution in
 * the conversation's own workspace, as the user who triggered the bot.
 */
export function runBotExecutionInWorkspace(
  userId: string,
  workspaceId: string,
  executionId: string,
  conversationId: string,
  botName: string,
  input: any,
): Promise<void> {
  return inWorkspace(
    ['Message', 'Conversation', 'Channel', 'User'],
    'bot processor: run one bot execution in the conversation\'s workspace',
    { userId, workspaceId },
    async () => await botProcessor.processBotExecution(executionId, conversationId, botName, input, userId),
  );
}

/**
 * Relocated from services/bots/botProcessor.ts's execute-bot worker. Posts the bot's error
 * message in the conversation's own workspace, as the user who triggered the bot.
 */
export function sendBotErrorMessageInWorkspace(
  userId: string,
  workspaceId: string,
  executionId: string,
  conversationId: string,
  botName: string,
  error: any,
): Promise<void> {
  return inWorkspace(
    ['Message', 'Conversation'],
    'bot processor: post the bot\'s error message in the conversation\'s workspace',
    { userId, workspaceId },
    async () => await botProcessor.sendErrorMessage(executionId, conversationId, botName, error),
  );
}

/**
 * Relocated from services/configSyncService.ts's ensureDefaults. One workspace at a
 * time, each inside its own workspace scope (service actor). A workspace that fails is logged and
 * skipped, so one bad tenant does not stop startup.
 */
export function ensureDefaultsInEachWorkspace(): Promise<string[]> {
  return forEachWorkspace(
    ['Tool', 'UserGroup', 'UserGroupMapping', 'Resource'],
    'startup: ensure each workspace has the default tools, groups and resources',
    'config-sync',
    async (workspaceId) => {
      logger.info(`Processing workspace: ${workspaceId}`);
      await configSyncService.ensureDefaultTools(workspaceId);
      await configSyncService.ensureDefaultGroupsAndResources(workspaceId);
      return workspaceId;
    },
  );
}

/**
 * Relocated from services/googleCalendarWatchService.ts's findSubscriptionByChannel. A channel id
 * is not tied to a tenant, so the owner is found one workspace at a time and read as the service
 * in the first workspace that has it.
 */
export async function findGoogleCalendarSubscriptionByChannel(channelId: string) {
  const lookup = async () =>
    await repositories.externalSources.findCalendarSourceByExternalIdentifier(channelId);
  const [workspaceId] = await findWorkspacesWhere(
    ['ExternalSource'],
    'google calendar push: find the workspace owning the channel',
    'google-calendar-webhook',
    lookup,
  );
  if (!workspaceId) return null;
  return await asService(
    ['ExternalSource'],
    'google calendar push: read the channel subscription in its workspace',
    'google-calendar-webhook',
    workspaceId,
    lookup,
  );
}

/**
 * Relocated from services/meetTranscriptService.ts's runOnce. Synced Google Meet events and
 * opted-in organisers, read one workspace at a time (as the service).
 */
export function findMeetTranscriptCandidatesPerWorkspace(
  startingFrom: Date,
  startingTo: Date,
  liveFrom: Date,
  liveTo: Date,
  endedFrom: Date,
  endedTo: Date,
) {
  return forEachWorkspace(
    ['Call', 'UserPreference'],
    'meet transcript worker: synced Google Meet events and opted-in organisers, one workspace at a time',
    'meet-transcript-worker',
    async () => {
      const [starting, live, ended] = await Promise.all([
        findCalendarMeetCallsStarting(startingFrom, startingTo),
        // From a sitting's earliest start before the event to its latest overrun after it.
        findCalendarMeetCallsLive(liveFrom, liveTo),
        findCalendarMeetCallsEnded(endedFrom, endedTo),
      ]);
      const optedIn = await findMeetTranscriptUserIds([
        ...new Set([...starting, ...live, ...ended].map((call) => call.createdByUserId)),
      ]);
      return { starting, live, ended, optedIn };
    },
  );
}

/**
 * Relocated from services/microsoftCalendarSubscriptionService.ts's
 * findSubscriptionByMsSubscriptionId. The subscription row, read as the service in the workspace
 * that owns it.
 */
export function findMicrosoftCalendarSubscriptionInWorkspace(msSubscriptionId: string, workspaceId: string) {
  return asService(
    ['ExternalSource'],
    'microsoft calendar push: read the subscription in its workspace',
    'microsoft-calendar-webhook',
    workspaceId,
    async () =>
      await repositories.externalSources.findCalendarSourceByExternalIdentifier(msSubscriptionId),
  );
}

/**
 * Relocated from services/organizationDomainService.ts's findExistingOrgByEmailDomain. Runs before
 * login and before an org exists: "which org claims this domain" is cross-tenant by nature.
 */
export function findOrgDomainMappingsForDomain(domain: string) {
  return asSystem(
    ['OrganizationDomain', 'Organization'],
    'email-domain lookup before login or org creation: which org (if any) claims this email domain',
    async () => {
      const found = await prisma.organizationDomain.findMany({
        where: {
          domain,
          verificationStatus: { in: MATCHABLE_DOMAIN_STATUSES },
        },
        orderBy: { createdAt: 'asc' },
      });
      if (found.length === 0) return { mappings: found, activeOrgs: [] };
      const orgs = await prisma.organization.findMany({
        where: {
          orgId: { in: found.map(mapping => mapping.orgId) },
          status: Status.ACTIVE,
        },
        select: {
          orgId: true,
          name: true,
          description: true,
        },
      });
      return { mappings: found, activeOrgs: orgs };
    },
  );
}

/**
 * Relocated from services/organizationDomainService.ts's findEnterpriseWorkspaceByEmailDomain.
 * Email-domain lookup before login: the enterprise workspaces of the org that claims the user's domain.
 */
export function findEnterpriseWorkspacesOfOrg(orgId: string) {
  return asSystem(
    ['Workspace'],
    "email-domain lookup before login: the enterprise workspaces of the org that claims the user's domain",
    async () =>
      await prisma.workspace.findMany({
        where: {
          orgId,
          status: Status.ACTIVE,
          OR: [{ workspaceType: WorkspaceType.ENTERPRISE }, { workspaceType: null }],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          name: true,
        },
      }),
  );
}

/**
 * Relocated from services/scheduledCallNotificationService.ts's call-reminder worker. Runs the
 * reminder in its call's own workspace (externalId is unique); a call that is gone is skipped.
 */
export async function runScheduledCallReminderInCallWorkspace(data: ScheduledCallReminderData): Promise<void> {
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'call', { externalId: data.callExternalId }).catch(() => null);
  if (!workspaceId) {
    logger.warn(`Call ${data.callExternalId} not found, skipping`);
    return;
  }
  await asService(
    ['Call', 'CallParticipant', 'User', 'Notification'],
    'scheduled call jobs: remind or auto-end one call, in its workspace',
    'scheduled-call-notification',
    workspaceId,
    async () => await scheduledCallNotificationService.processReminderJob(data),
  );
}

/**
 * Relocated from services/scheduledCallNotificationService.ts's call-auto-end worker. Runs the
 * auto-end in its call's own workspace (externalId is unique); a call that is gone is skipped.
 */
export async function runScheduledCallAutoEndInCallWorkspace(data: ScheduledCallAutoEndData): Promise<void> {
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'call', { externalId: data.callExternalId }).catch(() => null);
  if (!workspaceId) {
    logger.warn(`Call ${data.callExternalId} not found, skipping`);
    return;
  }
  await asService(
    ['Call', 'CallParticipant', 'User', 'Notification'],
    'scheduled call jobs: remind or auto-end one call, in its workspace',
    'scheduled-call-notification',
    workspaceId,
    async () => await scheduledCallNotificationService.processAutoEndJob(data),
  );
}

/**
 * Relocated from services/userService.ts's migrateProviderUserId. Microsoft login: move the
 * email's user rows to the verified provider id, across the email's workspaces.
 */
export function migrateUserProviderIdAcrossWorkspaces(
  email: string,
  authProvider: AuthProvider,
  oldProviderUserId: string,
  newProviderUserId: string,
): Promise<number> {
  return asSystem(
    ['User'],
    "microsoft login: move the email's user rows to the verified provider id, across the email's workspaces",
    async () => {
      const result = await prisma.user.updateMany({
        where: {
          email: sameEmail(email),
          authProvider,
          providerUserId: oldProviderUserId,
        },
        data: { providerUserId: newProviderUserId },
      });
      if (result.count > 0) {
        logger.info(
          `[migrateProviderUserId] Migrated ${result.count} ${authProvider} row(s) for ${email} to new providerUserId`,
        );
      }
      return result.count;
    },
  );
}

/**
 * Relocated from services/userService.ts's userExistsButNoActiveWorkspaces. Runs before login,
 * when the email has no active workspace: the check is across every workspace.
 */
export function emailHasOnlyRemovedUserRows(email: string): Promise<boolean> {
  return asSystem(
    ['User'],
    'login with no active workspace: does this email have user rows that were all removed',
    async () => {
      const userCount = await prisma.user.count({
        where: {
          email: sameEmail(email),
        },
      });

      const activeCount = await prisma.user.count({
        where: {
          email: sameEmail(email),
          status: UserStatus.ACTIVE,
          leftAt: null,
        },
      });

      return userCount > 0 && activeCount === 0;
    },
  );
}

/**
 * Relocated from services/userService.ts's createOrganizationWithUser. Signup: creates a new org,
 * its first workspace and the owner. Runs before login, with no workspace or org yet, and checks
 * org name, email domain and org membership across all orgs.
 */
export function createOrganizationWithUserAsSystem(
  userData: {
    providerUserId: string;
    email: string;
    name: string;
    picture?: string | null;
  },
  orgName: string,
  workspaceName: string,
  authProvider: string = 'GOOGLE',
) {
  // Built per call: services/userService.ts imports this module, so a module-level instance would
  // run before that class is defined.
  const userService = new UserService();
  return asSystem(
    ['Organization', 'OrganizationDomain', 'Workspace', 'WorkspaceOrganization', 'OrgMember', 'OrgMemberCredential', 'User', 'Project', 'Channel', 'ChannelParticipant'],
    'signup create-org: new org, workspace and owner before login; name, domain and membership checks are cross-org',
    async () => await userService.createOrganizationWithUserInScope(userData, orgName, workspaceName, authProvider),
  );
}

/** microsoft calendar push: the workspace owning the subscription (the push carries no workspace). */
export async function findWorkspaceByMsSubscriptionIdData(msSubscriptionId: string): Promise<string | null> {
  const [workspaceId] = await findWorkspacesWhere(
    ['ExternalSource'],
    'microsoft calendar push: find the workspace owning the subscription',
    'microsoft-calendar-webhook',
    async () => await repositories.externalSources.findCalendarSourceByExternalIdentifier(msSubscriptionId),
  );
  return workspaceId ?? null;
}
