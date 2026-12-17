/**
 * Scope-opening (asSystem / asService / inWorkspace) work moved out of the api/ controllers, so that
 * `scripts/validate-no-acl-bypass.sh` can keep those helpers inside bypassAcl/. Each function owns the
 * scope call and the database / service work that ran inside its closure; callers pass plain data.
 */
import type { Response } from 'express';
import type { IncomingHttpHeaders } from 'node:http';
import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { OAuth2Client } from 'google-auth-library';
import type { z } from 'zod';
import { AppIncomingWebhookType, AuthProvider, DocType, UserStatus, WorkflowEventType } from '@xyne/shared';
import { api, UnreadableString } from '@xyne/spec';
import { isEncryptedBlob, type CanvasBlob, type CanvasStoredContent } from '@xyne/shared/crypto/canvasBlob';
import { canvasContentRev, checkCanvasContentWrite, isCanvasMigrating } from '@xyne/shared/zero/mutators';
import type { resolveSdlcAgentRepositorySchema } from '@xyne/shared';
import type { RouteDefinition, RouteRequest, RouteResponse } from '@xyne/workflow-sdk';
import { asService, inWorkspace, type TableName } from '@/bypassAcl/base';
import { findWorkspacesWhere, resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { createAutomationExecutionForWebhook } from '@/bypassAcl/automationServices';
import {
  processAmazonSnsIncoming,
  processGcpIncoming,
  processHubspotIncoming,
  processPingdomIncoming,
  processSentinelIncoming,
  processSlackIncoming,
} from '@/bypassAcl/appServices';
import { createMetaDeskTx, addMetaSourcesToChannelTx } from '@/bypassAcl/transactions/metaDesk';
import { writeArtifactContentTx } from '@/bypassAcl/transactions/SdlcHubService';
import { editTx } from '@/bypassAcl/transactions/SdlcWikiPageStore';
import { isCanvasRevConflict, writeCanvasEdit } from '@/bypassAcl/ysweetServices';
import { incomingWebhookSecret, type IncomingWebhookAccess } from '@/apps/access';
import { parseSnsEnvelope } from '@/apps/controllers/amazonSnsWebhookParser';
import { parseGcpPayload } from '@/apps/controllers/gcpWebhookParser';
import { parseHubspotPayload } from '@/apps/controllers/hubspotWebhookParser';
import type { WebhookContext } from '@/apps/controllers/incomingWebhookController';
import { parsePingdomPayload } from '@/apps/controllers/pingdomWebhookParser';
import { ChatController } from '@/apps/controllers/chatController';
import { ContractError, redirect, stream, type AccessCheck, type StreamAnswer } from '@/framework/api';
import { config } from '@/config/env';
import { DatabaseClient, db, readReplicaDb } from '@/database/client';
import { repositories } from '@/database/repositories';
import { automationQueue } from '@/automations/queue/automation.queue';
import { storedSecretMatches } from '@/automations/services/webhook-secret.service';
import { assertMatchesSchema } from '@/automations/engine/declared-schema';
import { isSensitiveHeader } from '@/automations/engine/webhook-step-encryption';
import { AutomationStatus } from '@/automations/types/status';
import {
  AUTOMATION_WORKFLOW_TYPE,
  parseAutomationConfig,
  parseAutomationMetadata,
} from '@/automations/types/workflow-adapter';
import { WEBHOOK_EVENT } from '@/automations/triggers/webhook.trigger';
import { handleClawCallback } from '@/automations/routes/claw-callback.handler';
import { unifiedBotUserService } from '@/bots/unified/services/unified-bot-user-service';
import { unifiedDMService } from '@/bots/unified/services/unified-dm-service';
import { handleJenkinsWebhook } from '@/bots/implementations/qa-alert-bot/qa-alert-bot';
import { handleAutoDraftCallback } from '@/controllers/autodraftCallback.handler';
import { handleDeskReportCallback } from '@/controllers/deskReportCallback.handler';
import { handleDeskThreadCanvasCallback } from '@/controllers/deskThreadCanvasCallback.handler';
import { readCanvasAs, updateCanvasAs } from '@/controllers/canvasController';
import { AppError } from '@/middleware/errorHandler';
import { persistCalendarOAuthCredentials } from '@/services/calendarTokenRefresh';
import { isCalendarOAuthStateBoundToUser } from '@/services/calendarOAuthFlow';
import type { CalendarOAuthState } from '@/services/calendarOAuthStateService';
import { MicrosoftCalendarSubscriptionService } from '@/services/microsoftCalendarSubscriptionService';
import { microsoftCalendarSyncQueue } from '@/queues/microsoftCalendarSyncQueue';
import { driveOAuthStateService, type DriveOAuthState } from '@/services/driveOAuthStateService';
import { persistDriveOAuthCredentials } from '@/services/driveTokenService';
import { redisService } from '@/services/redisService';
import {
  microsoftDeskService,
  isReconnectChannelData,
  isWorkspaceChannelData,
  isDlMemberSyncChannelData,
  isChannelEmailWorkspaceData,
  MICROSOFT_OAUTH_SCOPES,
} from '@/services/microsoftDeskService';
import { decrypt, encrypt } from '@/services/encryptionService';
import { emailFetchQueue } from '@/queues/emailFetchQueue';
import { logger } from '@/utils/logger';
import { getBackendUrl, getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';
import { appendQueryToReturnPath, buildReturnPathOrSupportPath, buildSupportPath, postOAuthRedirect } from '@/integrations/routes/urlHelpers';
import { WORKSPACE_LEVEL } from '@/integrations/core/sourceScope';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { disconnectDeskSourceBySystem } from '@/integrations/core/deskSourceDisconnect';
import { metaGraphClient } from '@/integrations/adapters/social-media/instagram/metaGraphClient';
import { instagramOAuthStateService } from '@/integrations/adapters/social-media/instagram/oauthStateService';
import type { InstagramCredentials } from '@/integrations/adapters/social-media/instagram/types';
import { facebookGraphClient, type FacebookPage } from '@/integrations/adapters/social-media/facebook/facebookGraphClient';
import { facebookOAuthStateService, type FacebookOAuthState } from '@/integrations/adapters/social-media/facebook/oauthStateService';
import type { FacebookCredentials } from '@/integrations/adapters/social-media/facebook/types';
import { isXCreditsDepleted, isXNetworkError, xApiClient } from '@/integrations/adapters/social-media/x/client';
import { XConnectError, xConnectionService } from '@/integrations/adapters/social-media/x/connection';
import { xOAuthStateService } from '@/integrations/adapters/social-media/x/oauthStateService';
import { parseXAppCredentials, replaceXCredentials } from '@/integrations/adapters/social-media/x/tokenService';
import { xchatService } from '@/integrations/adapters/social-media/x/xchat';
import type { XAppCredentials, XCredentials } from '@/integrations/adapters/social-media/x/types';
import { startJob, oauthConfig, oauthTokenSource, type PersonalTokenPass } from '@/api/notion-migration/notion-migration.jobs';
import { superpositionClient } from '@/services/superpositionClient';
import { canvasAuthService } from '@/services/canvasAuthService';
import { getCanvasUrl, convertBlockNoteToMarkdown } from '@/services/canvasService';
import { readCanvasVersionContent } from '@/services/canvasVersions';
import type { clawTransitLane } from '@/claw/agentApps';
import { vespaQueue } from '@/queues/vespaQueue';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { readCanvasContent, withCanvasWriteLock } from '@/utils/canvasContentWriter';
import { ysweetGetAsUpdate, ysweetUpdateDoc } from '@/utils/ysweetUtils';
import { SdlcHubService } from '@/sdlc/SdlcHubService';
import { SdlcArtifactVersionStore } from '@/sdlc/SdlcArtifactVersionStore';
import { linkHubSkill, readHubKnowledge } from '@/sdlc/hubKnowledge';
import { promoteRegisteredAgent } from '@/sdlc/sdlcHubAgents';
import { sdlcVcs } from '@/sdlc/vcs';
import { sdlcWikiPageStore, type PageAction } from '@/sdlc/wiki/SdlcWikiPageStore';
import { addReactionAsUser } from '@/services/reactionService';
import { createTwinReplyDraft, destinationNameLookup } from '@/services/twinReplyDraftService';
import { workspaceJoinRequestService } from '@/services/workspaceJoinRequestService';
import { providerFromAuthProvider, persistUserContactsCredentials } from '@/services/userContactsService';
import type { ContactsOAuthState } from '@/services/contactsOAuthStateService';
import { buildRouteRequest, packageRoute, routeFailure, sendRouteResponse } from '@/workflowsV2/router';
import type { XyneCtx } from '@/workflowsV2/types';

// ---------------------------------------------------------------------------
// apps/webhooks
// ---------------------------------------------------------------------------

/** The tables an app webhook's secret check and processing read and write (the installed app's, its channel's). */
const APP_WEBHOOK_TABLES: TableName[] = ['InstalledApps', 'AppIncomingWebhook', 'User', 'ChannelParticipant', 'Channel', 'Conversation', 'Message'];

/**
 * Relocated from api/apps/webhooks/webhooks.controller.ts (scopedWebhookSecret). The URL's secret
 * check runs in the workspace the URL names: its installed-app and webhook lookups read the database.
 */
export function checkIncomingWebhookSecretInWorkspace(
  expectedType: AppIncomingWebhookType,
  workspaceId: string,
  input: Parameters<AccessCheck<IncomingWebhookAccess>>[0],
): Promise<IncomingWebhookAccess> {
  const check = incomingWebhookSecret(expectedType);
  return asService(APP_WEBHOOK_TABLES, `app webhook (${expectedType}): secret check runs in the workspace named in the webhook URL`, 'app-webhook', workspaceId, async () => await check(input));
}

/** Refuses a body that the provider's parser does not recognise: 400 `invalid_payload`. */
function notRecognised(res: Response, context: WebhookContext, what: string): void {
  logger.warn(`[Incoming-Webhook] Body is not ${what}`, { workspaceId: context.workspaceId, appId: context.appId });
  res.status(400).send('invalid_payload');
}

export type AppIncomingWebhookKind = 'sentinel' | 'sns' | 'pingdom' | 'gcp' | 'hubspot' | 'incoming';

/**
 * Relocated from api/apps/webhooks/webhooks.controller.ts (answerWebhook). An app webhook's answer
 * (parse the provider's body, then process it) runs in the workspace the URL names; the URL's secret
 * is the only credential.
 */
export function answerAppIncomingWebhook(kind: AppIncomingWebhookKind, label: string, res: Response, context: WebhookContext): Promise<void> {
  const { workspaceId } = context;
  return asService(APP_WEBHOOK_TABLES, `app webhook (${label}): runs in the workspace named in the webhook URL`, 'app-webhook', workspaceId, async () => {
    switch (kind) {
      case 'sentinel':
        return await processSentinelIncoming(context, res);
      case 'sns': {
        const envelope = parseSnsEnvelope(context.body);
        if (!envelope) return notRecognised(res, context, 'an Amazon SNS envelope');
        // No signature check: the encrypted secret in the URL is the only credential here.
        await processAmazonSnsIncoming(context, res, envelope);
        return;
      }
      case 'pingdom': {
        const payload = parsePingdomPayload(context.body);
        if (!payload) return notRecognised(res, context, 'a Pingdom check notification');
        await processPingdomIncoming(context, res, payload);
        return;
      }
      case 'gcp': {
        const payload = parseGcpPayload(context.body);
        if (!payload) return notRecognised(res, context, 'a GCP Monitoring incident');
        await processGcpIncoming(context, res, payload);
        return;
      }
      case 'hubspot': {
        // A batch, not a single notification: one request can carry many CRM change events.
        const events = parseHubspotPayload(context.body);
        if (!events) return notRecognised(res, context, 'a HubSpot event batch');

        // No signature check: the encrypted secret in the URL is the only credential here.
        // Verifying X-HubSpot-Signature-v3 would additionally need the HubSpot app's client secret
        // stored per webhook; the raw body it hashes is this route's `rawBody`.

        // Ack before doing any work: HubSpot treats a response slower than five seconds as a failure
        // and redelivers the whole batch, so posting first would turn one slow write into a retry storm.
        res.status(200).send('ok');
        if (events.length === 0) return;
        try {
          await processHubspotIncoming(context, events);
        } catch (error) {
          // The 200 is already on the wire, so this can only be logged.
          logger.error('[Incoming-Webhook] Error processing HubSpot batch after ack', { eventCount: events.length, error });
        }
        return;
      }
      case 'incoming':
        logger.info('[INCOMING-WEBHOOK] BODY', { body: context.body });
        await processSlackIncoming(context, res);
        return;
    }
  });
}

// ---------------------------------------------------------------------------
// automation-webhooks
// ---------------------------------------------------------------------------

const DROPPED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'forwarded',
  'x-real-ip',
  'x-client-ip',
]);
const DROPPED_HEADER_PREFIXES = ['x-forwarded-', 'x-envoy-', 'x-b3-', 'x-cloud-trace', 'x-goog-'];
const SECRET_LIKE_HEADER = /(token|secret|signature|key|auth|session|password|credential)/i;

function collectHeaders(requestHeaders: Readonly<IncomingHttpHeaders>, marked: string[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(requestHeaders)) {
    const lower = k.toLowerCase();
    if (DROPPED_HEADERS.has(lower)) continue;
    if (DROPPED_HEADER_PREFIXES.some((p) => lower.startsWith(p))) continue;
    out[k] = isSensitiveHeader(k, marked) || SECRET_LIKE_HEADER.test(lower) ? '[REDACTED]' : v;
  }
  return out;
}

function lowercaseKeys(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) out[k.toLowerCase()] = v;
  return out;
}

/**
 * Relocated from api/automation-webhooks/automation-webhooks.controller.ts. The active webhook
 * workflow of a series (the URL carries only the series id, which is not tied to a tenant).
 */
export function findActiveWebhookWorkflowBySeries(seriesId: string) {
  return db.workflow.findFirst({
    where: {
      automationSeriesId: seriesId,
      workflowType: AUTOMATION_WORKFLOW_TYPE,
      eventType: WorkflowEventType.WEBHOOK,
      status: AutomationStatus.ACTIVE,
    },
  });
}

/**
 * Relocated from api/automation-webhooks/automation-webhooks.controller.ts. Starts a run of the
 * series' webhook automation as the service in the workspace that owns the series (an unauthenticated
 * webhook has no session to derive the tenant from). Throws ContractError as the route answered.
 */
export function triggerAutomationWebhookInWorkspace(params: {
  workspaceId: string;
  seriesId: string;
  secret: string;
  body: unknown;
  headers: Readonly<IncomingHttpHeaders>;
}): Promise<{ executionId: string }> {
  const { workspaceId, seriesId, secret, headers: inputHeaders } = params;
  return asService(
    ['Workflow', 'WorkflowMapping', 'WorkflowExecution'],
    'automation webhook: trigger the series in its workspace',
    'automation-webhook',
    workspaceId,
    async () => {
      const workflow = await findActiveWebhookWorkflowBySeries(seriesId);
      // Same answer for an unknown series and a wrong secret, so the URL is not an oracle.
      const secretOk = await storedSecretMatches(seriesId, secret);
      if (!workflow || !secretOk) {
        throw new ContractError(401, { success: false, error: 'Invalid webhook URL' });
      }

      const config = parseAutomationConfig(workflow.context);
      const triggerConfig = (config.trigger.config ?? {}) as {
        bodySchema?: Record<string, unknown>;
        headerSchema?: Record<string, unknown>;
      };
      const headerSchema = triggerConfig.headerSchema ?? {};
      const markedSecretHeaders = Object.keys(headerSchema).filter(
        (k) => headerSchema[k] === 'secret'
      );

      const body =
        params.body && typeof params.body === 'object' && !Array.isArray(params.body)
          ? (params.body as Record<string, unknown>)
          : {};
      const headers = collectHeaders(inputHeaders, markedSecretHeaders);

      try {
        assertMatchesSchema(body, triggerConfig.bodySchema ?? {});
        assertMatchesSchema(inputHeaders as Record<string, unknown>, lowercaseKeys(headerSchema));
      } catch (err) {
        throw new ContractError(400, {
          success: false,
          error: `Payload does not match the declared schema: ${err instanceof Error ? err.message : String(err)}`,
        });
      }

      const metadata = parseAutomationMetadata(workflow.metadata);
      const payload = { body, headers, receivedAt: new Date().toISOString() };
      const initialContext = {
        automation: {
          id: workflow.id,
          workspaceId: workflow.workspaceId,
          createdById: metadata.createdById,
        },
        trigger: { type: WEBHOOK_EVENT, ...payload, data: payload },
        steps: {},
        __meta: { error: null, chain: [] },
      };

      // Unauthenticated webhook — no HTTP session to derive the tenant from, so open
      // a tenant scope explicitly off the workflow's workspaceId. This stamps
      // workspaceId onto the execution rows (and the downstream job's step writes).
      const execution = await createAutomationExecutionForWebhook({
        workspaceId: workflow.workspaceId,
        workflowId: workflow.id,
        initialContext,
      });

      await automationQueue.enqueueRun(
        { executionId: execution.id },
        metadata.priority ? { priority: 1 } : {}
      );
      logger.info(`[webhook-trigger] automation=${workflow.id} execution=${execution.id} accepted`);

      return { executionId: execution.id };
    },
  );
}

// ---------------------------------------------------------------------------
// calendar/oauth
// ---------------------------------------------------------------------------

/**
 * Relocated from api/calendar/oauth/oauth.controller.ts (validateBoundUser in inStateWorkspace). Runs
 * in the workspace, and as the user, that started the calendar authorization (both stored in the
 * state), to check the bound user.
 */
export function validateCalendarOAuthBoundUserInStateWorkspace(state: CalendarOAuthState) {
  return inWorkspace(
    ['User', 'ExternalSource'],
    'calendar oauth callback: check the bound user and store the credentials, in the workspace that started it',
    { userId: state.ownerUserId, workspaceId: state.workspaceId },
    async () => {
      const user = (await repositories.users.findById(
        state.ownerUserId,
      )) as Parameters<typeof isCalendarOAuthStateBoundToUser>[1];
      if (!isCalendarOAuthStateBoundToUser(state, user)) {
        throw new Error('The calendar authorization no longer matches the active workspace user');
      }
      return user;
    },
  );
}

/**
 * Relocated from api/calendar/oauth/oauth.controller.ts (persistCalendarOAuthCredentials in
 * inStateWorkspace). Stores the credentials in the workspace, as the user, that started the authorization.
 */
export function persistCalendarOAuthCredentialsInStateWorkspace(
  state: CalendarOAuthState,
  params: Parameters<typeof persistCalendarOAuthCredentials>[0],
): Promise<string | null> {
  return inWorkspace(
    ['User', 'ExternalSource'],
    'calendar oauth callback: check the bound user and store the credentials, in the workspace that started it',
    { userId: state.ownerUserId, workspaceId: state.workspaceId },
    async () => await persistCalendarOAuthCredentials(params),
  );
}

// ---------------------------------------------------------------------------
// calendar/webhooks
// ---------------------------------------------------------------------------

const MICROSOFT_CALENDAR_WEBHOOK_TAG = '[CALENDAR_SYNC][MICROSOFT][WEBHOOK]';

/**
 * Relocated from api/calendar/webhooks/webhooks.controller.ts (processMicrosoftLifecycleNotification).
 * Handles a Microsoft calendar push lifecycle event in the subscription's workspace.
 */
export function handleMicrosoftCalendarLifecycleEvent(
  workspaceId: string,
  subscriptionId: string,
  lifecycleEvent: string | undefined,
  subscription: NonNullable<Awaited<ReturnType<typeof MicrosoftCalendarSubscriptionService.findSubscriptionByMsSubscriptionId>>>,
): Promise<void> {
  const MICROSOFT_TAG = MICROSOFT_CALENDAR_WEBHOOK_TAG;
  return asService(
    ['ExternalSource'],
    'microsoft calendar push: handle a lifecycle event in the subscription workspace',
    'microsoft-calendar-webhook',
    workspaceId,
    async () => {
      logger.info(`${MICROSOFT_TAG} Lifecycle subscription resolved`, {
        subscriptionId,
        sourceId: subscription.id,
        email: subscription.displayName,
        lifecycleEvent,
      });

      switch (lifecycleEvent) {
        case 'reauthorizationRequired':
          try {
            await MicrosoftCalendarSubscriptionService.renewSubscriptionForSource(subscription.id);
            logger.info(`${MICROSOFT_TAG} Subscription reauthorized`, {
              email: subscription.displayName,
            });
          } catch (err) {
            logger.error(`${MICROSOFT_TAG} Failed to reauthorize subscription`, {
              email: subscription.displayName,
              error: err,
            });

            await repositories.externalSources.markCalendarError(subscription.id);
          }
          break;

        case 'subscriptionRemoved':
          logger.warn(`${MICROSOFT_TAG} Subscription removed by system`, {
            email: subscription.displayName,
          });

          await repositories.externalSources.markMicrosoftSubscriptionExpired(subscription.id);

          try {
            await MicrosoftCalendarSubscriptionService.createSubscriptionForSource(subscription.id);
            logger.info(`${MICROSOFT_TAG} Subscription recreated`, { email: subscription.displayName });
          } catch (err) {
            logger.error(`${MICROSOFT_TAG} Failed to recreate subscription`, {
              email: subscription.displayName,
              error: err,
            });
          }
          break;

        case 'missed':
          logger.warn(`${MICROSOFT_TAG} Notifications missed, enqueuing incremental sync`, {
            email: subscription.displayName,
          });
          await microsoftCalendarSyncQueue.enqueueIncrementalSync(subscription.id);
          break;

        default:
          logger.warn(`${MICROSOFT_TAG} Unknown lifecycle event`, { lifecycleEvent });
      }
    },
  );
}

// ---------------------------------------------------------------------------
// drive
// ---------------------------------------------------------------------------

function driveGoogleRedirectUri(req: UrlRequest): string {
  return `${getBackendUrl(req)}/api/drive/oauth/google/callback`;
}

function createDriveGoogleClient(req: UrlRequest): OAuth2Client {
  const clientId = config.email.clientId;
  const clientSecret = config.email.clientSecret;
  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth is not configured');
  }
  return new OAuth2Client(clientId, clientSecret, driveGoogleRedirectUri(req));
}

function driveReturnUrl(frontendUrl: string, returnPath: string, extra: Record<string, string>): string {
  const url = new URL(returnPath || '/', frontendUrl);
  for (const [key, value] of Object.entries(extra)) url.searchParams.set(key, value);
  return url.toString();
}

function redirectToDriveFrontend(req: UrlRequest, params: Record<string, string>, returnPath = '/') {
  return redirect(driveReturnUrl(getFrontendUrl(req), returnPath, params));
}

/**
 * Relocated from api/drive/drive.controller.ts (googleCallback). Runs the Drive OAuth callback in the
 * workspace, and as the user, that started it (both stored in the OAuth state): store the Drive
 * credentials. Public route with no session; stores the Drive credentials, then redirects back to the app.
 */
export async function handleDriveGoogleOAuthCallbackInStateWorkspace(
  input: UrlRequest & { readonly query: { readonly state?: string; readonly code?: string; readonly error?: string } },
) {
  const stateParam = input.query.state ?? '';
  const peeked = stateParam ? await driveOAuthStateService.peek(stateParam) : null;
  return inWorkspace(
    ['ExternalSource', 'User'],
    'drive oauth callback: store the Drive credentials, in the workspace that started it',
    peeked ? { userId: peeked.ownerUserId, workspaceId: peeked.workspaceId } : null,
    async () => {
      // Where to send the user back to in the SPA; filled in once we read the state.
      let returnPath = '/';
      try {
        // Resolve the callback against SERVER-issued, single-use state FIRST, so every
        // subsequent decision keys off this server-controlled result rather than the raw
        // query params. A forged / absent / expired `state` consumes to null and is
        // rejected before anything sensitive runs — the authorization gate cannot be
        // bypassed by user-supplied input (CodeQL js/user-controlled-bypass,
        // CWE-807 / CWE-290). `consume` is atomic (GET+DEL), so it also self-cleans.
        const state: DriveOAuthState | null = stateParam ? await driveOAuthStateService.consume(stateParam) : null;
        if (!state) {
          return redirectToDriveFrontend(input, { driveOAuthError: 'missing_or_expired_state' }, returnPath);
        }
        returnPath = state.returnPath;

        // The request is now bound to valid server state; branch on Google's response.
        if (input.query.error) {
          return redirectToDriveFrontend(input, { driveOAuthError: 'authorization_denied' }, returnPath);
        }
        const code = input.query.code ?? '';
        if (!code) {
          return redirectToDriveFrontend(input, { driveOAuthError: 'missing_or_expired_state' }, returnPath);
        }

        const user = await repositories.users.findById(state.ownerUserId);
        if (!user || user.workspaceId !== state.workspaceId) {
          throw new Error('The Drive authorization no longer matches the active workspace user');
        }
        const client = createDriveGoogleClient(input);
        const { tokens } = await client.getToken({ code, redirect_uri: driveGoogleRedirectUri(input), codeVerifier: state.codeVerifier });
        // We request only drive.readonly (no openid), so there's no id_token to verify.
        // The flow is bound to the signed-in user via single-use, server-issued state,
        // and login_hint pre-selects their account. Whichever Google account the user
        // authorizes is the Drive we read on their behalf — their choice, no identity
        // scope needed. displayName uses the app-side email for reference only.
        if (!tokens.access_token || !tokens.refresh_token) {
          throw new Error('Google did not return the required Drive credentials');
        }
        await persistDriveOAuthCredentials({
          ownerUserId: user.id,
          workspaceId: state.workspaceId,
          email: state.expectedEmail,
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token,
        });
        logger.info('[DRIVE_IMPORT][OAUTH] Authorization completed', { ownerUserId: user.id, workspaceId: state.workspaceId });
        return redirectToDriveFrontend(input, { driveOAuth: 'success' }, returnPath);
      } catch (error) {
        logger.error('[DRIVE_IMPORT][OAUTH] Callback failed', error);
        return redirectToDriveFrontend(input, { driveOAuthError: 'google_drive_oauth_failed' }, returnPath);
      }
    },
  );
}

// ---------------------------------------------------------------------------
// integrations/slack-user
// ---------------------------------------------------------------------------

export const SLACK_USER_OAUTH_STATE_KEY_PREFIX = 'slack_user_oauth_state:';

export type SlackUserOAuthState = {
  userId: string;
  workspaceId: string;
  platform?: 'electron' | 'web';
};

const SLACK_USER_TAG = '[SlackUserAuth]';

/**
 * Relocated from api/integrations/slack-user.controller.ts (callback). Runs the Slack user OAuth
 * callback in the workspace, and as the user, that started it (both stored in the OAuth state):
 * connect the Slack user. Public route with no session, so the state is the only thing that says whose.
 */
export async function handleSlackUserOAuthCallbackInStateWorkspace(
  input: UrlRequest & { readonly query: { readonly code?: unknown; readonly state?: unknown; readonly error?: unknown } },
) {
  const raw = input.query.state ? await redisService.get(`${SLACK_USER_OAUTH_STATE_KEY_PREFIX}${input.query.state}`) : null;
  let state: SlackUserOAuthState | null = null;
  try {
    state = raw ? (JSON.parse(raw) as SlackUserOAuthState) : null;
  } catch {
    state = null;
  }
  return inWorkspace(
    ['ExternalSource', 'UserExternalToken', 'User'],
    'slack user oauth callback: connect the Slack user, in the workspace that started it',
    state?.userId && state.workspaceId ? { userId: state.userId, workspaceId: state.workspaceId } : null,
    async () => {
      let frontendUrl: string;
      try {
        frontendUrl = getFrontendUrl(input);
      } catch {
        frontendUrl = 'http://localhost:5173';
      }

      try {
        const { code, state, error: oauthError } = input.query;

        if (oauthError) {
          logger.warn(`${SLACK_USER_TAG} OAuth error from Slack`, { error: oauthError });
          return redirect(`${frontendUrl}/support?slackUserError=${encodeURIComponent(String(oauthError))}`);
        }

        if (!code || !state) {
          return redirect(`${frontendUrl}/support?slackUserError=missing_code_or_state`);
        }

        // Retrieve and delete state from Redis
        const stateKey = `${SLACK_USER_OAUTH_STATE_KEY_PREFIX}${state}`;
        const raw = await redisService.get(stateKey);
        if (!raw) {
          return redirect(`${frontendUrl}/support?slackUserError=expired_state`);
        }
        await redisService.del(stateKey);

        const stateData = JSON.parse(raw) as SlackUserOAuthState;

        // Look up workspace Slack source for clientId/clientSecret
        const slackSource = await db.externalSource.findFirst({
          where: { workspaceId: stateData.workspaceId, ...WORKSPACE_LEVEL, sourceType: 'slack', isActive: true },
        });
        if (!slackSource) {
          return redirect(`${frontendUrl}/${stateData.workspaceId}/support?slackUserError=slack_not_connected`);
        }

        const creds = JSON.parse(decrypt(slackSource.credentials)) as {
          clientId?: string;
          clientSecret?: string;
        };
        if (!creds.clientId || !creds.clientSecret) {
          return redirect(`${frontendUrl}/${stateData.workspaceId}/support?slackUserError=missing_client_credentials`);
        }

        const redirectUri = `${getBackendUrl(input)}/api/integrations/slack-user/callback`;

        // Exchange code for token
        const tokenResponse = await fetch('https://slack.com/api/oauth.v2.access', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code: String(code),
            client_id: creds.clientId,
            client_secret: creds.clientSecret,
            redirect_uri: redirectUri,
          }),
        });

        const tokenData = (await tokenResponse.json()) as {
          ok: boolean;
          error?: string;
          authed_user?: {
            id: string;
            access_token: string;
          };
        };

        if (!tokenData.ok || !tokenData.authed_user?.access_token) {
          logger.error(`${SLACK_USER_TAG} Slack token exchange failed`, { error: tokenData.error });
          return redirect(`${frontendUrl}/${stateData.workspaceId}/support?slackUserError=${encodeURIComponent(tokenData.error || 'token_exchange_failed')}`);
        }

        const { id: slackUserId, access_token: userToken } = tokenData.authed_user;

        // Upsert UserExternalToken
        const encryptedToken = encrypt(userToken);
        await db.userExternalToken.upsert({
          where: {
            userId_provider: {
              userId: stateData.userId,
              provider: 'slack',
            },
          },
          create: {
            userId: stateData.userId,
            workspaceId: stateData.workspaceId,
            provider: 'slack',
            providerUserId: slackUserId,
            encryptedToken,
            connectedAt: new Date(),
          },
          update: {
            providerUserId: slackUserId,
            encryptedToken,
            connectedAt: new Date(),
          },
        });

        logger.info(`${SLACK_USER_TAG} Slack user token stored`, {
          userId: stateData.userId,
          slackUserId,
        });

        const redirectPath = `/${stateData.workspaceId}/support?slackUserConnected=true`;
        if (stateData.platform === 'electron') {
          return redirect(`${frontendUrl}/launch?path=${encodeURIComponent(redirectPath)}`);
        } else {
          return redirect(`${frontendUrl}${redirectPath}`);
        }
      } catch (error) {
        if (error instanceof ContractError) throw error;
        logger.error(`${SLACK_USER_TAG} Error in Slack user OAuth callback`, { error });
        return redirect(`${frontendUrl}/support?slackUserError=callback_failed`);
      }
    },
  );
}

// ---------------------------------------------------------------------------
// integrations/microsoft
// ---------------------------------------------------------------------------

class MicrosoftDeskRouteError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'MicrosoftDeskRouteError';
  }
}

function buildMicrosoftPostOAuthRedirect(
  frontendUrl: string,
  path: string,
  platform?: 'electron' | 'web',
): string {
  if (platform === 'electron') {
    return `${frontendUrl}/launch?path=${encodeURIComponent(path)}`;
  }
  return `${frontendUrl}${path}`;
}

function redirectMicrosoftDeskError(
  frontendUrl: string,
  error: string,
  platform: 'electron' | 'web' | undefined,
  workspaceId?: string,
  channelId?: string,
) {
  const params = new URLSearchParams({ emailError: error });
  return redirect(
    buildMicrosoftPostOAuthRedirect(frontendUrl, buildSupportPath(workspaceId, channelId, params), platform),
  );
}

/**
 * Relocated from api/integrations/microsoft.controller.ts (callback). Runs the Microsoft desk OAuth
 * callback (creates channel + source + webhook) in the workspace, and as the user, that started it
 * (both stored with the pending channel; a reconnect without a workspace takes its channel's).
 */
export async function handleMicrosoftDeskOAuthCallbackInPendingWorkspace(
  input: UrlRequest & { readonly query: { readonly code?: unknown; readonly state?: unknown; readonly error?: unknown } },
) {
  const pending = input.query.state ? await microsoftDeskService.peekPendingChannel(input.query.state as string) : null;
  const pendingFields = pending as { userId?: string; workspaceId?: string; channelId?: string } | null;
  const workspaceId =
    pendingFields?.workspaceId ??
    (pendingFields?.channelId
      ? await resolveWorkspaceIdFromModel(db, 'channel', { id: pendingFields.channelId }).catch(() => null)
      : null);
  return inWorkspace(
    ['ExternalSource', 'UserExternalToken', 'Channel', 'ChannelParticipant', 'User'],
    'microsoft integration oauth callback: connect the mailbox, in the workspace that started it',
    pendingFields?.userId && workspaceId ? { userId: pendingFields.userId, workspaceId } : null,
    async () => {
      const requestId = `MS_DESK_CALLBACK_${Date.now()}`;
      const frontendUrl = getFrontendUrl(input);
      const { code, state, error } = input.query;
      const channelData = state
        ? await microsoftDeskService.getPendingChannel(state as string)
        : null;
      const platform: 'electron' | 'web' =
        channelData?.platform === 'electron' ? 'electron' : 'web';
      const channelHint = channelData && isReconnectChannelData(channelData)
        ? channelData.channelId
        : undefined;

      const stateWorkspaceId = channelData
        ? isReconnectChannelData(channelData)
          ? channelData.workspaceId
          : channelData.workspaceId
        : undefined;

      try {
        const oauthClient = microsoftDeskService.getOAuthClient();
        if (!oauthClient) {
          return redirectMicrosoftDeskError(frontendUrl, 'microsoft_not_configured', platform, stateWorkspaceId, channelHint);
        }

        if (error) {
          logger.error(`[${requestId}] Microsoft OAuth error: ${error}`);
          return redirectMicrosoftDeskError(frontendUrl, String(error), platform, stateWorkspaceId, channelHint);
        }

        if (!code || !state) {
          return redirectMicrosoftDeskError(frontendUrl, 'missing_params', platform, stateWorkspaceId, channelHint);
        }

        if (!channelData) {
          logger.error(`[${requestId}] Pending channel data not found or expired`);
          return redirectMicrosoftDeskError(frontendUrl, 'expired_state', platform);
        }

        const redirectUri = `${getBackendUrl(input)}/api/integrations/microsoft/callback`;
        let tokenResult;
        try {
          tokenResult = await oauthClient.getToken({
            code: code as string,
            redirect_uri: redirectUri,
            scope: MICROSOFT_OAUTH_SCOPES.join(' '),
          });
        } catch (err) {
          if (err instanceof ContractError) throw err;
          const oauthError = err as {
            message?: string;
            data?: {
              res?: { statusCode?: number };
              payload?: unknown;
            };
          };

          logger.error(`[${requestId}] Microsoft token exchange failed`, {
            errorMessage: oauthError.message ?? 'Unknown token exchange error',
            statusCode: oauthError.data?.res?.statusCode,
            payload: oauthError.data?.payload,
            redirectUri,
          });
          throw err;
        }

        const { token } = tokenResult;
        const accessToken = token.access_token as string;

        if (!accessToken) {
          logger.error(`[${requestId}] No access token received from Microsoft`);
          return redirectMicrosoftDeskError(frontendUrl, 'no_access_token', platform, stateWorkspaceId, channelHint);
        }

        const email = await microsoftDeskService.resolveEmail(accessToken, token.id_token as string | undefined);
        if (!email) {
          logger.error(`[${requestId}] Could not determine email from Microsoft profile`);
          return redirectMicrosoftDeskError(frontendUrl, 'no_email', platform, stateWorkspaceId, channelHint);
        }


        if (isReconnectChannelData(channelData)) {
          const expected = channelData.expectedEmail.toLowerCase();
          if (email.toLowerCase() !== expected) {
            logger.warn(`[${requestId}] Reconnect email mismatch: got ${email}, expected ${expected}`);
            const params = new URLSearchParams({
              emailError: `This desk is bound to ${expected}. Please sign in with that account.`,
            });
            return redirect(buildMicrosoftPostOAuthRedirect(
                frontendUrl,
                buildSupportPath(channelData.workspaceId, channelData.channelId, params),
                platform,
              ));
          }

          // This writes Graph credentials into the row it picks, so it must be a
          // Microsoft row — not an app-desk/slack/google source on the same channel.
          const source = await db.externalSource.findFirst({
            where: { channelId: channelData.channelId, sourceType: 'microsoft' },
            select: { id: true, name: true, credentials: true, isActive: true },
            orderBy: { createdAt: 'desc' },
          });
          if (!source) {
            logger.error(`[${requestId}] No ExternalSource found for reconnect`);
            const params = new URLSearchParams({ emailError: 'no_source' });
            return redirect(buildMicrosoftPostOAuthRedirect(
                frontendUrl,
                buildSupportPath(channelData.workspaceId, channelData.channelId, params),
                platform,
              ));
          }

          const expiresAt = token.expires_at
            ? new Date(token.expires_at as string).toISOString()
            : undefined;
          const existingCredentials = (() => {
            try {
              return source.credentials ? JSON.parse(decrypt(source.credentials)) as { clientState?: string } : {};
            } catch {
              return {};
            }
          })();
          const clientState = existingCredentials.clientState || crypto.randomBytes(16).toString('hex');
          const reconnectCreds = {
            accessToken,
            refreshToken: (token.refresh_token as string) ?? undefined,
            email,
            expiresAt,
            clientState,
          };
          await db.externalSource.update({
            where: { id: source.id },
            data: {
              credentials: encrypt(JSON.stringify(reconnectCreds)),
              isActive: true,
            },
          });

          try {
            const webhookUrl = `${getBackendUrl(input)}/api/external-source-sync/${source.name}/ingest`;
            await microsoftDeskService.registerGraphWebhook(
              accessToken,
              webhookUrl,
              clientState,
            );
          } catch (err) {
            if (err instanceof ContractError) throw err;
            logger.warn(`[${requestId}] Failed to re-register webhook on reconnect`, err);
            try {
              await db.externalSource.update({
                where: { id: source.id },
                data: {
                  credentials: source.credentials,
                  isActive: source.isActive,
                },
              });
            } catch (rollbackErr) {
              if (rollbackErr instanceof ContractError) throw rollbackErr;
              logger.error(`[${requestId}] Failed to roll back reconnect after webhook error`, rollbackErr);
            }
            throw new MicrosoftDeskRouteError('Reconnect failed, try again once', 502);
          }

          logger.info(`[${requestId}] Microsoft integration reconnected: ${channelData.channelId}`);
          const params = new URLSearchParams({
            emailReconnected: 'true',
            provider: 'microsoft',
          });
          return redirect(buildMicrosoftPostOAuthRedirect(
              frontendUrl,
              buildSupportPath(channelData.workspaceId, channelData.channelId, params),
              platform,
            ));
        }

        if (isWorkspaceChannelData(channelData)) {
          try {
            await microsoftDeskService.createWorkspaceSource(
              channelData,
              {
                accessToken,
                refreshToken: (token.refresh_token as string) ?? undefined,
                email,
                expiresAt: token.expires_at ? new Date(token.expires_at as string).toISOString() : undefined,
              },
              getBackendUrl(input),
            );
          } catch (err) {
            if (err instanceof ContractError) throw err;
            const errCode = (err as Error & { code?: string })?.code;
            if (errCode === 'WORKSPACE_MAILBOX_EXISTS') {
              return redirectMicrosoftDeskError(frontendUrl, 'workspace_mailbox_already_exists', platform, channelData.workspaceId);
            }
            if (errCode === 'GMAIL_ALREADY_CONNECTED') {
              return redirectMicrosoftDeskError(frontendUrl, 'microsoft_account_already_connected', platform, channelData.workspaceId);
            }
            throw err;
          }

          logger.info(`[${requestId}] Microsoft workspace shared mailbox connected`, {
            workspaceId: channelData.workspaceId,
            email,
          });

          const workspaceParams = new URLSearchParams({
            workspaceMailboxConnected: 'true',
            deskIntegrations: 'open',
            provider: 'microsoft',
            email,
          });
          return redirect(buildMicrosoftPostOAuthRedirect(
              frontendUrl,
              buildSupportPath(channelData.workspaceId, undefined, workspaceParams),
              platform,
            ));
        }

        if (isDlMemberSyncChannelData(channelData)) {
          const expiresAt = token.expires_at
            ? new Date(token.expires_at as string).toISOString()
            : undefined;

          const sanitizedEmail = email.replace(/[^a-zA-Z0-9._-]/g, '_');
          const sourceName = `microsoft-dl-sync--${sanitizedEmail}--${channelData.channelId.slice(0, 8)}`;
          const encryptedCredentials = encrypt(JSON.stringify({
            accessToken,
            refreshToken: (token.refresh_token as string) ?? undefined,
            email,
            expiresAt,
          }));

          const tempSource = await db.externalSource.upsert({
            where: { name: sourceName },
            update: {
              displayName: email,
              channelId: channelData.channelId,
              credentials: encryptedCredentials,
              isActive: true,
            },
            create: {
              name: sourceName,
              sourceType: 'microsoft',
              displayName: email,
              channelId: channelData.channelId,
              workspaceId: channelData.workspaceId,
              credentials: encryptedCredentials,
              isActive: true,
            },
          });

          if (!emailFetchQueue.isReady) await emailFetchQueue.initialize();
          await emailFetchQueue.getQueue().add('refetch', {
            sourceId: tempSource.id,
            channelId: channelData.channelId,
            requesterUserId: channelData.userId,
            workspaceId: channelData.workspaceId,
            startDate: channelData.startDate,
            endDate: channelData.endDate,
            targetChannelId: channelData.channelId,
            dlEmail: channelData.dlEmail,
            isDlMemberSync: true,
          });

          logger.info(`[${requestId}] DL member sync started`, {
            channelId: channelData.channelId,
            sourceId: tempSource.id,
            email,
          });

          const syncParams = new URLSearchParams({
            dlMemberSyncStarted: 'true',
            provider: 'microsoft',
          });
          return redirect(buildMicrosoftPostOAuthRedirect(
              frontendUrl,
              buildSupportPath(channelData.workspaceId, channelData.channelId, syncParams),
              platform,
            ));
        }

        if (isChannelEmailWorkspaceData(channelData)) {
          try {
            await microsoftDeskService.createChannelEmailWorkspaceSource(
              channelData,
              {
                accessToken,
                refreshToken: (token.refresh_token as string) ?? undefined,
                email,
                expiresAt: token.expires_at ? new Date(token.expires_at as string).toISOString() : undefined,
              },
              getBackendUrl(input),
            );
          } catch (err) {
            if (err instanceof ContractError) throw err;
            const errCode = (err as Error & { code?: string })?.code;
            if (errCode === 'CHANNEL_EMAIL_MAILBOX_EXISTS') {
              const params = new URLSearchParams({
                emailError: 'channel_email_mailbox_already_exists',
              });
              return redirect(buildMicrosoftPostOAuthRedirect(
                  frontendUrl,
                  buildReturnPathOrSupportPath(
                    channelData.returnPath,
                    channelData.workspaceId,
                    undefined,
                    params,
                  ),
                  platform,
                ));
            }
            if (errCode === 'CHANNEL_EMAIL_MAILBOX_CONNECTED_ELSEWHERE') {
              const params = new URLSearchParams({
                emailError: 'channel_email_mailbox_already_connected_elsewhere',
              });
              return redirect(buildMicrosoftPostOAuthRedirect(
                  frontendUrl,
                  buildReturnPathOrSupportPath(
                    channelData.returnPath,
                    channelData.workspaceId,
                    undefined,
                    params,
                  ),
                  platform,
                ));
            }
            throw err;
          }

          const params = new URLSearchParams({
            channelEmailMailboxConnected: 'true',
            provider: 'microsoft',
          });
          if (channelData.returnPath) {
            return redirect(buildMicrosoftPostOAuthRedirect(
                frontendUrl,
                appendQueryToReturnPath(channelData.returnPath, params),
                platform,
              ));
          }

          return redirect(buildMicrosoftPostOAuthRedirect(
              frontendUrl,
              buildSupportPath(channelData.workspaceId, undefined, params),
              platform,
            ));
        }

        const { channelId } = await microsoftDeskService.createChannelAndSource(channelData, {
          accessToken,
          refreshToken: (token.refresh_token as string) ?? undefined,
          email,
          expiresAt: token.expires_at ? new Date(token.expires_at as string).toISOString() : undefined,
        }, getBackendUrl(input));

        logger.info(`[${requestId}] Microsoft email channel created: ${channelId}`);

        const successParams = new URLSearchParams({
          emailConnected: 'true',
          provider: 'microsoft',
        });
        return redirect(buildMicrosoftPostOAuthRedirect(
            frontendUrl,
            buildSupportPath(channelData.workspaceId, channelId, successParams),
            platform,
          ));
      } catch (error) {
        if (error instanceof ContractError) throw error;
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        logger.error(`[${requestId}] Microsoft email callback error: ${errorMessage}`, error);

        const existingChannelId = (error as Error & { existingChannelId?: string })?.existingChannelId;
        return redirectMicrosoftDeskError(frontendUrl, errorMessage, platform, stateWorkspaceId, existingChannelId ?? channelHint);
      }
    },
  );
}

// ---------------------------------------------------------------------------
// integrations/social-media/facebook
// ---------------------------------------------------------------------------

const FACEBOOK_TAG = '[FacebookRoutes]';

function facebookCallbackUri(req: UrlRequest): string {
  return `${getBackendUrl(req)}/api/integrations/social-media/facebook/oauth/callback`;
}

function redirectToFacebookDesk(
  req: UrlRequest,
  state: Pick<FacebookOAuthState, 'workspaceId' | 'channelId' | 'platform'> | undefined,
  outcome: { channelId?: string; error?: string } = {},
) {
  const query = new URLSearchParams(
    outcome.error
      ? { socialMediaError: outcome.error, socialMediaProvider: 'facebook' }
      : { socialMediaOAuth: 'success', socialMediaProvider: 'facebook' },
  );
  const path = buildSupportPath(state?.workspaceId, outcome.channelId ?? state?.channelId, query);
  return redirect(postOAuthRedirect(getFrontendUrl(req), path, state?.platform ?? 'web'));
}

function toFacebookMetaSource(page: FacebookPage, fbUserId: string) {
  const credentials: FacebookCredentials = {
    pageAccessToken: page.access_token,
    pageId: page.id,
    pageName: page.name,
    fbUserId,
  };
  return {
    name: `facebook-${page.id}`,
    displayName: page.name,
    externalIdentifier: page.id,
    encryptedCredentials: encrypt(JSON.stringify(credentials)),
  };
}

// Returns the Pages Meta accepted. A Page that cannot be subscribed would show as connected and
// never create a ticket, so the caller does not connect it.
async function subscribeFacebookPages(pages: FacebookPage[]): Promise<FacebookPage[]> {
  const subscribed: FacebookPage[] = [];
  for (const page of pages) {
    try {
      await facebookGraphClient.subscribePage(page.access_token, page.id);
      subscribed.push(page);
    } catch {
      logger.error(`${FACEBOOK_TAG} Webhook subscription FAILED for page ${page.id} — not connecting it`);
    }
  }
  return subscribed;
}


/**
 * Relocated from api/integrations/social-media/facebook.controller.ts (oauthCallback). Runs the
 * Facebook OAuth callback in the workspace, and as the user, that started it (both stored in the
 * OAuth state): connect the Pages.
 */
export async function handleFacebookOAuthCallbackInStateWorkspace(
  input: UrlRequest & { readonly user?: { readonly id: string } | null; readonly query: { readonly state?: unknown; readonly code?: unknown; readonly error?: unknown } },
) {
  const stateKey = typeof input.query.state === 'string' ? input.query.state : '';
  const state = stateKey ? await facebookOAuthStateService.peek(stateKey) : null;
  return inWorkspace(
    ['ExternalSource', 'Channel', 'ChannelParticipant'],
    'facebook oauth callback: connect the page, in the workspace that started it',
    state ? { userId: state.userId, workspaceId: state.workspaceId } : null,
    async () => {
      const stateKey = typeof input.query.state === 'string' ? input.query.state : '';
      const code = typeof input.query.code === 'string' ? input.query.code : '';
      const errorParam = typeof input.query.error === 'string' ? input.query.error : '';

      const state = await facebookOAuthStateService.consume(stateKey);
      if (!state) {
        return redirectToFacebookDesk(input, undefined, { error: 'facebook_invalid_state' });
      }

      // CSRF guard: a session user completing the flow must be the one who started it.
      if (input.user && input.user.id !== state.userId) {
        logger.warn(`${FACEBOOK_TAG} OAuth callback rejected — session user doesn't match state initiator`);
        return redirectToFacebookDesk(input, state, { error: 'facebook_auth_denied' });
      }

      if (errorParam || !code) {
        if (errorParam) logger.warn(`${FACEBOOK_TAG} User denied Facebook OAuth`, { error: errorParam });
        return redirectToFacebookDesk(input, state, {
          error: errorParam ? 'facebook_auth_denied' : 'facebook_connection_failed',
        });
      }

      try {
        const shortLived = await facebookGraphClient.exchangeCodeForToken(code, facebookCallbackUri(input));
        const userToken = await facebookGraphClient.getLongLivedUserToken(shortLived);
        const [fbUserId, pages] = await Promise.all([
          facebookGraphClient.getUserId(userToken),
          facebookGraphClient.getPages(userToken),
        ]);

        if (pages.length === 0) {
          return redirectToFacebookDesk(input, state, { error: 'facebook_no_pages' });
        }

        // The state lives 10 minutes in Redis; the initiating user may have left the workspace since.
        const initiatingUser = await db.user.findFirst({
          where: { id: state.userId, workspaceId: state.workspaceId, leftAt: null },
          select: { id: true },
        });
        if (!initiatingUser) {
          return redirectToFacebookDesk(input, { ...state, channelId: undefined }, { error: 'facebook_user_removed' });
        }

        if (state.mode === 'reconnect') {
          const page = pages.find(p => p.id === state.expectedPageId);
          if (!page) {
            const stored = await db.externalSource.findFirst({
              where: { id: state.sourceId, workspaceId: state.workspaceId },
              select: { displayName: true },
            });
            return redirectToFacebookDesk(input, state, {
              error: `facebook_page_mismatch:${stored?.displayName ?? 'the original Page'}`,
            });
          }
          if ((await subscribeFacebookPages([page])).length === 0) {
            return redirectToFacebookDesk(input, state, { error: 'facebook_subscription_failed' });
          }
          const metaSource = toFacebookMetaSource(page, fbUserId);
          const updated = await db.externalSource.updateMany({
            where: {
              id: state.sourceId,
              channelId: state.channelId,
              workspaceId: state.workspaceId,
              sourceType: ExternalSourcePlatform.FACEBOOK,
            },
            data: {
              credentials: metaSource.encryptedCredentials,
              displayName: metaSource.displayName,
              isActive: true,
            },
          });
          // The source was deleted or moved to another desk while the user was logging in.
          if (updated.count === 0) {
            return redirectToFacebookDesk(input, state, { error: 'facebook_connection_failed' });
          }
          return redirectToFacebookDesk(input, state);
        }

        // ExternalSource.name (`facebook-{pageId}`) is globally unique, so a Page connected
        // anywhere — this desk, another desk, another workspace — is skipped.
        const alreadyConnected = await db.externalSource.findMany({
          where: {
            sourceType: ExternalSourcePlatform.FACEBOOK,
            externalIdentifier: { in: pages.map(p => p.id) },
          },
          select: {
            externalIdentifier: true,
            displayName: true,
            isActive: true,
            workspaceId: true,
            channelId: true,
          },
        });
        const connectedIds = new Set(alreadyConnected.map(s => s.externalIdentifier));
        const newPages = pages.filter(p => !connectedIds.has(p.id));
        if (newPages.length === 0) {
          // A disconnected Page keeps its row on the desk it was connected to, so it can only be
          // reconnected there. Name that desk — but only within this workspace.
          const disconnected = alreadyConnected.find(
            s => !s.isActive && s.workspaceId === state.workspaceId && s.channelId,
          );
          const desk = disconnected?.channelId
            ? await db.channel.findFirst({
                where: { id: disconnected.channelId, workspaceId: state.workspaceId },
                select: { name: true },
              })
            : null;
          return redirectToFacebookDesk(input, state, {
            error: desk
              ? `facebook_page_disconnected:"${disconnected?.displayName}" is disconnected on the "${desk.name}" desk`
              : 'facebook_page_already_connected',
          });
        }

        const subscribedPages = await subscribeFacebookPages(newPages);
        if (subscribedPages.length === 0) {
          return redirectToFacebookDesk(input, state, { error: 'facebook_subscription_failed' });
        }
        const metaSources = subscribedPages.map(page => toFacebookMetaSource(page, fbUserId));

        if (state.mode === 'add-page' && state.channelId) {
          await addMetaSourcesToChannelTx(
            state.channelId,
            state.workspaceId,
            state.userId,
            state.boardId,
            ExternalSourcePlatform.FACEBOOK,
            metaSources,
          );
          return redirectToFacebookDesk(input, state);
        }

        const result = await createMetaDeskTx(
          state,
          ExternalSourcePlatform.FACEBOOK,
          metaSources,
          new Date(),
        );
        return redirectToFacebookDesk(input, state, { channelId: result.channelId });
      } catch (error) {
        if (error instanceof ContractError) throw error;
        // Lost a race with another connect for the same Page. A P2002 on any other model
        // (e.g. the channel name was taken meanwhile) is a plain failure.
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002' &&
          error.meta?.modelName === 'ExternalSource'
        ) {
          return redirectToFacebookDesk(input, state, { error: 'facebook_page_already_connected' });
        }
        logger.error(`${FACEBOOK_TAG} Facebook OAuth callback failed`, { error });
        return redirectToFacebookDesk(input, state, { error: 'facebook_connection_failed' });
      }
    },
  );
}

/**
 * Fb data-deletion match: every source that still holds a token (including ones already
 * deactivated) whose decrypted credentials name this Facebook user. Relocated from
 * api/integrations/social-media/facebook.controller.ts (handleFacebookDataDeletion).
 */
export async function findFacebookSourcesByFbUser(fbUserId: string) {
  const sources = await db.externalSource.findMany({
    where: { sourceType: ExternalSourcePlatform.FACEBOOK, NOT: { credentials: '' } },
    select: { id: true, credentials: true, isActive: true },
  });
  return sources.flatMap(source => {
    try {
      const creds = JSON.parse(decrypt(source.credentials)) as FacebookCredentials;
      return creds.fbUserId === fbUserId
        ? [{ id: source.id, creds, wasActive: source.isActive }]
        : [];
    } catch {
      return [];
    }
  });
}

/**
 * Relocated from api/integrations/social-media/facebook.controller.ts (handleFacebookDataDeletion).
 * Meta's data-deletion callback names no tenant; as the service in one workspace the match found,
 * deactivate this Facebook user's sources there. Returns how many sources matched.
 */
export function deactivateFacebookUserSourcesInWorkspace(workspaceId: string, fbUserId: string): Promise<number> {
  return asService(
    ['ExternalSource'],
    'facebook data deletion: deactivate this Facebook user\'s sources in the workspace',
    'facebook-data-deletion',
    workspaceId,
    async () => {
      const matching = await findFacebookSourcesByFbUser(fbUserId);
      if (matching.length > 0) {
        // Active ones one at a time, so only a source this request actually flipped is notified
        // about; the update after it wipes tokens on sources that were already inactive.
        for (const source of matching.filter(source => source.wasActive)) {
          await disconnectDeskSourceBySystem(source.id, { clearCredentials: true });
        }
        await db.externalSource.updateMany({
          where: { id: { in: matching.map(source => source.id) } },
          data: { isActive: false, credentials: '' },
        });
        // Best-effort, as on disconnect: stop Meta delivering events for these Pages.
        for (const { creds } of matching) {
          try {
            await facebookGraphClient.unsubscribePage(creds.pageAccessToken, creds.pageId);
          } catch (unsubErr) {
            if (unsubErr instanceof ContractError) throw unsubErr;
            logger.warn(`${FACEBOOK_TAG} Failed to remove Page webhook subscription (non-fatal)`, { error: unsubErr });
          }
        }
      }
      return matching.length;
    },
  );
}

// ---------------------------------------------------------------------------
// integrations/social-media/instagram
// ---------------------------------------------------------------------------

const INSTAGRAM_TAG = '[InstagramRoutes]';

function instagramCallbackUri(req: UrlRequest): string {
  return config.META_IG_REDIRECT_URI || `${getBackendUrl(req)}/api/integrations/social-media/instagram/oauth/callback`;
}

function redirectToInstagramDesk(
  req: UrlRequest,
  params: {
    workspaceId?: string;
    channelId?: string;
    platform?: 'web' | 'electron';
    error?: string;
  },
) {
  const query = new URLSearchParams(
    params.error
      ? { socialMediaError: params.error, socialMediaProvider: 'instagram' }
      : { socialMediaOAuth: 'success', socialMediaProvider: 'instagram' },
  );
  const path = buildSupportPath(params.workspaceId, params.channelId, query);
  return redirect(postOAuthRedirect(getFrontendUrl(req), path, params.platform ?? 'web'));
}


/**
 * Relocated from api/integrations/social-media/instagram.controller.ts (oauthCallback). Runs the
 * Instagram OAuth callback in the workspace, and as the user, that started it (both stored in the
 * OAuth state): connect the account.
 */
export async function handleInstagramOAuthCallbackInStateWorkspace(
  input: UrlRequest & { readonly user?: { readonly id: string } | null; readonly query: { readonly state?: unknown; readonly code?: unknown; readonly error?: unknown } },
) {
  const stateKey = typeof input.query.state === 'string' ? input.query.state : '';
  const state = stateKey ? await instagramOAuthStateService.peek(stateKey) : null;
  return inWorkspace(
    ['ExternalSource', 'Channel', 'ChannelParticipant'],
    'instagram oauth callback: connect the account, in the workspace that started it',
    state ? { userId: state.userId, workspaceId: state.workspaceId } : null,
    async () => {
      const stateKey = typeof input.query.state === 'string' ? input.query.state : '';
      const code = typeof input.query.code === 'string' ? input.query.code : '';
      const errorParam = typeof input.query.error === 'string' ? input.query.error : '';

      const state = await instagramOAuthStateService.consume(stateKey);
      if (!state) {
        // Redirect with error instead of a blank 400 page so the UI can show a proper message.
        return redirectToInstagramDesk(input, { error: 'instagram_invalid_state' });
      }

      // CSRF guard: if this request carries a session user, verify it's the same person who
      // started the OAuth flow. Prevents an attacker from tricking a victim into completing
      // an OAuth flow that attaches their IG account to the attacker's workspace.
      if (input.user && input.user.id !== state.userId) {
        logger.warn(`${INSTAGRAM_TAG} OAuth callback rejected — session user doesn't match state initiator`, {
          sessionUserId: input.user.id,
          stateUserId: state.userId,
        });
        return redirectToInstagramDesk(input, {
          workspaceId: state.workspaceId,
          channelId: state.channelId,
          platform: state.platform,
          error: 'instagram_auth_denied',
        });
      }

      if (!code && !errorParam) {
        return redirectToInstagramDesk(input, {
          workspaceId: state.workspaceId,
          channelId: state.channelId,
          platform: state.platform,
          error: 'instagram_connection_failed',
        });
      }

      if (errorParam) {
        logger.warn(`${INSTAGRAM_TAG} User denied Instagram OAuth`, { error: errorParam });
        return redirectToInstagramDesk(input, {
          workspaceId: state.workspaceId,
          channelId: state.channelId,
          platform: state.platform,
          error: 'instagram_auth_denied',
        });
      }

      try {
        // Exchange code for short-lived IG User token (1 hour)
        const shortLived = await metaGraphClient.exchangeCodeForToken(
          code,
          instagramCallbackUri(input),
          state.codeVerifier,
        );

        // Exchange short-lived for long-lived IG User token (60 days)
        const longLived = await metaGraphClient.getLongLivedToken(shortLived.access_token);
        const expiresAt = Date.now() + longLived.expires_in * 1000;

        // Fetch IGSID + username.
        // igUserId = igsid = `id` from GET /me (app-scoped). This is what we store and what
        // webhook entry.id should match for the subscription created by subscribeToWebhook.
        const { igUserId, igsid, username: igUsername } = await metaGraphClient.getMe(longLived.access_token);
        logger.info(`${INSTAGRAM_TAG} OAuth callback: connected Instagram account @${igUsername}`, { igUserId, igsid });

        const credentials: InstagramCredentials = {
          accessToken: longLived.access_token,
          igUserId,  // IGSID (= igsid) — source name, externalIdentifier, B2 filter, API calls
          igsid,
          username: igUsername,
          expiresAt,
        };
        const encryptedCredentials = encrypt(JSON.stringify(credentials));
        const sourceName = `instagram-${igUserId}`;
        const metaSource = {
          name: sourceName,
          displayName: igUsername,
          externalIdentifier: igUserId,
          encryptedCredentials,
        };

        // Revalidate that the user who initiated OAuth still belongs to the workspace.
        // The state was consumed from Redis (10-min TTL) — in that window the user
        // could have been removed. Without this check, stale state creates DB rows
        // (channel, channelParticipant, emailChannelPreference) owned by a ghost userId.
        const initiatingUser = await db.user.findFirst({
          where: { id: state.userId, workspaceId: state.workspaceId, leftAt: null },
          select: { id: true },
        });
        if (!initiatingUser) {
          logger.warn(`${INSTAGRAM_TAG} OAuth callback rejected — initiating user no longer in workspace`, {
            userId: state.userId,
            workspaceId: state.workspaceId,
          });
          return redirectToInstagramDesk(input, {
            workspaceId: state.workspaceId,
            platform: state.platform,
            error: 'instagram_user_removed',
          });
        }

        // ── Reconnect: validate account match BEFORE any side effects ───────────
        // Check mismatch here so subscribeToWebhook is never called for a wrong account.
        if (state.mode === 'reconnect' && state.channelId) {
          if (state.expectedIgUserId && state.expectedIgUserId !== igUserId) {
            logger.warn(`${INSTAGRAM_TAG} Reconnect rejected: account mismatch. Expected=${state.expectedIgUserId}, got igUserId=${igUserId}`);
            const storedSource = await db.externalSource.findFirst({
              where: { channelId: state.channelId, workspaceId: state.workspaceId, sourceType: ExternalSourcePlatform.INSTAGRAM },
              select: { displayName: true },
            });
            const expectedHandle = storedSource?.displayName ? `@${storedSource.displayName}` : 'the original account';
            return redirectToInstagramDesk(input, {
              workspaceId: state.workspaceId,
              channelId: state.channelId,
              platform: state.platform,
              error: `instagram_account_mismatch:${expectedHandle}`,
            });
          }
        }

        // Subscribe to webhooks so Meta delivers DMs to our endpoint.
        // subscribeToWebhook uses igsid (app-scoped) — the only ID accepted by POST /{id}/subscribed_apps.
        // Non-fatal — we still complete OAuth — but log at error so failures are visible.
        try {
          await metaGraphClient.subscribeToWebhook(longLived.access_token, igsid);
          logger.info(`${INSTAGRAM_TAG} Webhook subscription verified`, { igsid, igUserId });
        } catch (webhookErr) {
          if (webhookErr instanceof ContractError) throw webhookErr;
          logger.error(
            `${INSTAGRAM_TAG} Webhook subscription FAILED for igsid=${igsid} — DMs will not create tickets until re-connected`,
            { error: webhookErr },
          );
        }

        // ── Reconnect: update credentials on the existing source ──────────────
        if (state.mode === 'reconnect' && state.channelId) {
          if (state.sourceId) {
            // Per-source reconnect: update only the specific ExternalSource row.
            // updateMany would affect ALL Instagram sources on the channel and trigger a
            // P2002 unique constraint violation on `name` for multi-account channels.
            await db.externalSource.update({
              where: { id: state.sourceId },
              data: {
                credentials: encryptedCredentials,
                externalIdentifier: igUserId,
                name: sourceName,
                displayName: igUsername || undefined,
                isActive: true,
              },
            });
          } else {
            // Legacy channel-level reconnect (single-account channels only).
            const updated = await db.externalSource.updateMany({
              where: {
                channelId: state.channelId,
                workspaceId: state.workspaceId,
                sourceType: ExternalSourcePlatform.INSTAGRAM,
              },
              data: {
                credentials: encryptedCredentials,
                externalIdentifier: igUserId,
                name: sourceName,
                displayName: igUsername || undefined,
                isActive: true,
              },
            });
            // The source was deleted or moved to another desk while the user was logging in.
            if (updated.count === 0) {
              return redirectToInstagramDesk(input, {
                workspaceId: state.workspaceId,
                channelId: state.channelId,
                platform: state.platform,
                error: 'instagram_connection_failed',
              });
            }
          }
          return redirectToInstagramDesk(input, {
            workspaceId: state.workspaceId,
            channelId: state.channelId,
            platform: state.platform,
          });
        }

        // ── Add-account: connect a second IG account to the existing channel ──
        if (state.mode === 'add-account' && state.channelId) {
          const existingSource = await db.externalSource.findFirst({
            where: {
              workspaceId: state.workspaceId,
              sourceType: ExternalSourcePlatform.INSTAGRAM,
              externalIdentifier: igUserId,
            },
            select: { id: true },
          });
          if (existingSource) {
            return redirectToInstagramDesk(input, {
              workspaceId: state.workspaceId,
              channelId: state.channelId,
              platform: state.platform,
              error: 'instagram_account_already_connected',
            });
          }
          await addMetaSourcesToChannelTx(
            state.channelId,
            state.workspaceId,
            state.userId,
            state.boardId,
            ExternalSourcePlatform.INSTAGRAM,
            [metaSource],
          );
          return redirectToInstagramDesk(input, {
            workspaceId: state.workspaceId,
            channelId: state.channelId,
            platform: state.platform,
          });
        }

        // ── New connection: check for duplicates then create channel + source ──
        const existingSource = await db.externalSource.findFirst({
          where: {
            workspaceId: state.workspaceId,
            sourceType: ExternalSourcePlatform.INSTAGRAM,
            externalIdentifier: igUserId,
          },
          select: { id: true },
        });
        if (existingSource) {
          return redirectToInstagramDesk(input, {
            workspaceId: state.workspaceId,
            channelId: state.channelId,
            platform: state.platform,
            error: 'instagram_account_already_connected',
          });
        }

        const result = await createMetaDeskTx(state, ExternalSourcePlatform.INSTAGRAM, [metaSource], new Date());

        return redirectToInstagramDesk(input, {
          workspaceId: state.workspaceId,
          channelId: result.channelId,
          platform: state.platform,
        });
      } catch (error) {
        if (error instanceof ContractError) throw error;
        // P2002 on externalSource.name means another workspace already connected this IG account.
        // The name column is globally unique (`instagram-{igUserId}`), not workspace-scoped.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          logger.warn(`${INSTAGRAM_TAG} Instagram account already connected in another workspace`, {
            target: error.meta?.target,
          });
          return redirectToInstagramDesk(input, {
            workspaceId: state.workspaceId,
            channelId: state.channelId,
            platform: state.platform,
            error: 'instagram_account_already_connected',
          });
        }
        logger.error(`${INSTAGRAM_TAG} Instagram OAuth callback failed`, { error });
        return redirectToInstagramDesk(input, {
          workspaceId: state.workspaceId,
          channelId: state.channelId,
          platform: state.platform,
          error: 'instagram_connection_failed',
        });
      }
    },
  );
}

/**
 * Relocated from api/integrations/social-media/instagram.controller.ts (handleInstagramDataDeletion).
 * externalIdentifier stores igUserId directly (set at channel creation) — no decryption needed.
 */
export async function findActiveInstagramSourcesByIgUser(igUserId: string) {
  return await db.externalSource.findMany({
    where: {
      sourceType: ExternalSourcePlatform.INSTAGRAM,
      externalIdentifier: igUserId,
      isActive: true,
    },
    select: { id: true },
  });
}

/**
 * Relocated from api/integrations/social-media/instagram.controller.ts (handleInstagramDataDeletion).
 * Meta's data-deletion callback names no tenant; as the service in one workspace the lookup found,
 * deactivate this Instagram user's sources there. Returns how many this request actually flipped.
 */
export function deactivateInstagramUserSourcesInWorkspace(workspaceId: string, igUserId: string): Promise<number> {
  return asService(
    ['ExternalSource'],
    'instagram data deletion: deactivate this Instagram user\'s sources in the workspace',
    'instagram-data-deletion',
    workspaceId,
    async () => {
      let deactivated = 0;
      const active = await findActiveInstagramSourcesByIgUser(igUserId);
      for (const { id } of active) {
        if (await disconnectDeskSourceBySystem(id, { clearCredentials: true })) deactivated++;
      }
      return deactivated;
    },
  );
}

// ---------------------------------------------------------------------------
// integrations/social-media/x
// ---------------------------------------------------------------------------

const X_TAG = '[XRoutes]';

const xSourceName = (xUserId: string) => `x-${xUserId}`;

function redirectToXDesk(
  req: UrlRequest,
  params: { workspaceId?: string; channelId?: string; platform?: 'web' | 'electron'; error?: string },
) {
  const query = new URLSearchParams(
    params.error
      ? { socialMediaError: params.error, socialMediaProvider: 'x' }
      : { socialMediaOAuth: 'success', socialMediaProvider: 'x' },
  );
  const path = buildSupportPath(params.workspaceId, params.channelId, query);
  return redirect(postOAuthRedirect(getFrontendUrl(req), path, params.platform ?? 'web'));
}

/** The desk's X app keys, or null when no account on it has any stored. */
async function loadXDeskApp(channelId: string, workspaceId: string): Promise<XAppCredentials | null> {
  const sources = await db.externalSource.findMany({
    where: { channelId, workspaceId, sourceType: ExternalSourcePlatform.X },
    select: { credentials: true },
    orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
  });
  return sources.map((s) => parseXAppCredentials(s.credentials)?.app).find(Boolean) ?? null;
}

/**
 * Relocated from api/integrations/social-media/x.controller.ts (xOAuthCallback). X redirects here
 * after the brand account authorizes the tenant's app; runs the callback in the workspace, and as
 * the user, that started it (both stored in the OAuth state): connect the account.
 */
export async function handleXOAuthCallbackInStateWorkspace(
  input: UrlRequest & { readonly user?: { readonly id: string } | null; readonly query: { readonly state?: unknown; readonly code?: unknown; readonly error?: unknown } },
) {
  const stateKey = typeof input.query.state === 'string' ? input.query.state : '';
  const state = stateKey ? await xOAuthStateService.peek(stateKey) : null;
  return inWorkspace(
    ['ExternalSource', 'Channel', 'ChannelParticipant', 'User'],
    'x oauth callback: connect the account, in the workspace that started it',
    state ? { userId: state.userId, workspaceId: state.workspaceId } : null,
    async () => {
    const stateKey = typeof input.query.state === 'string' ? input.query.state : '';
    const code = typeof input.query.code === 'string' ? input.query.code : '';
    const errorParam = typeof input.query.error === 'string' ? input.query.error : '';

    const state = await xOAuthStateService.consume(stateKey);
    if (!state) {
      return redirectToXDesk(input, { error: 'x_invalid_state' });
    }
    const back = { workspaceId: state.workspaceId, channelId: state.channelId, platform: state.platform };

    // CSRF guard: a session user, when present, must be the one who started the flow.
    if (input.user && input.user.id !== state.userId) {
      logger.warn(`${X_TAG} Callback rejected — session user does not match state initiator`);
      return redirectToXDesk(input, { ...back, error: 'x_auth_denied' });
    }
    if (errorParam || !code) {
      logger.warn(`${X_TAG} X authorization not completed`, { error: errorParam || 'missing_code' });
      return redirectToXDesk(input, { ...back, error: errorParam === 'access_denied' ? 'x_auth_denied' : 'x_connection_failed' });
    }

    try {
      const initiatingUser = await db.user.findFirst({
        where: { id: state.userId, workspaceId: state.workspaceId, leftAt: null },
        select: { id: true },
      });
      if (!initiatingUser) {
        return redirectToXDesk(input, { ...back, error: 'x_user_removed' });
      }

      const stateApp = JSON.parse(decrypt(state.encryptedApp)) as XAppCredentials;
      // The desk's keys may have been replaced while the user was on X: never bring the old ones back.
      const app = state.channelId ? ((await loadXDeskApp(state.channelId, state.workspaceId)) ?? stateApp) : stateApp;
      if (app.clientId !== stateApp.clientId) {
        return redirectToXDesk(input, { ...back, error: 'x_invalid_state' }); // authorized for another app: start again
      }
      const creds = await xConnectionService.completeAuthorization(app, code, state.redirectUri, state.codeVerifier);

      if (state.mode === 'reconnect' && state.expectedXUserId !== creds.xUserId) {
        logger.warn(`${X_TAG} Reconnect rejected — different X account`, { expected: state.expectedXUserId, got: creds.xUserId });
        return redirectToXDesk(input, { ...back, error: 'x_account_mismatch' });
      }
      if (state.mode !== 'reconnect') {
        // Same workspace, or (the source name is globally unique) another workspace. Checked before
        // subscribing, so an account owned elsewhere never gets subscriptions on this app.
        const existing = await db.externalSource.findFirst({
          where: {
            OR: [
              { workspaceId: state.workspaceId, sourceType: ExternalSourcePlatform.X, externalIdentifier: creds.xUserId },
              { name: xSourceName(creds.xUserId) },
            ],
          },
          select: { id: true },
        });
        if (existing) {
          return redirectToXDesk(input, { ...back, error: 'x_account_already_connected' });
        }
      }

      await xConnectionService.ensureSubscriptions(creds);

      const encryptedCredentials = encrypt(JSON.stringify(creds satisfies XCredentials));
      const xSource = {
        name: xSourceName(creds.xUserId),
        displayName: creds.username,
        externalIdentifier: creds.xUserId,
        encryptedCredentials,
      };

      if (state.mode === 'reconnect' && state.sourceId) {
        const target = await db.externalSource.findFirst({
          where: { id: state.sourceId, workspaceId: state.workspaceId, sourceType: ExternalSourcePlatform.X },
          select: { id: true },
        });
        if (!target) {
          return redirectToXDesk(input, { ...back, error: 'x_connection_failed' });
        }
        let previousApp: XAppCredentials | undefined;
        // Under the credentials lock, on a fresh read: keep the XChat keys (they belong to the account,
        // not the app; a disconnect already deleted them), and never race a token refresh.
        await replaceXCredentials(target.id, (previous) => {
          previousApp = previous?.app;
          return { ...creds, ...(previous?.xchat?.keys && { xchat: previous.xchat }) };
        });
        await db.externalSource.update({
          where: { id: target.id },
          data: { displayName: creds.username, isActive: true },
        });
        xchatService.forget(target.id);
        // Reconnected with a different app: the old app would keep delivering (and billing) events.
        if (previousApp && previousApp.clientId !== creds.app.clientId) {
          await xApiClient
            .removeXyneSubscriptions(previousApp, creds.xUserId)
            .catch((error: unknown) =>
              logger.warn(`${X_TAG} Could not remove old app's subscriptions after reconnect`, { sourceId: target.id, error: String(error) }),
            );
        }
        return redirectToXDesk(input, back);
      }
      if (state.mode === 'add-account' && state.channelId) {
        await addMetaSourcesToChannelTx(
          state.channelId,
          state.workspaceId,
          state.userId,
          state.boardId,
          ExternalSourcePlatform.X,
          [xSource],
        );
        return redirectToXDesk(input, back);
      }

      const result = await createMetaDeskTx(state, ExternalSourcePlatform.X, [xSource], new Date());
      return redirectToXDesk(input, { ...back, channelId: result.channelId });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // ExternalSource.name (`x-<userId>`) is globally unique: connected in another workspace.
        return redirectToXDesk(input, { ...back, error: 'x_account_already_connected' });
      }
      if (error instanceof XConnectError) {
        return redirectToXDesk(input, { ...back, error: error.code });
      }
      if (isXCreditsDepleted(error)) {
        return redirectToXDesk(input, { ...back, error: 'x_no_credits' });
      }
      if (isXNetworkError(error)) {
        logger.error(`${X_TAG} X unreachable during callback`, { host: error.host, reason: error.reason });
        return redirectToXDesk(input, { ...back, error: 'x_unreachable' });
      }
      logger.error(`${X_TAG} X callback failed`, { error: String(error) });
      return redirectToXDesk(input, { ...back, error: 'x_connection_failed' });
    }
    },
  );
}

// ---------------------------------------------------------------------------
// join-requests
// ---------------------------------------------------------------------------

/**
 * Relocated from api/join-requests/join-requests.controller.ts (requestJoin). The requester has no
 * login in the workspace yet; the request is about the workspace it names, so it is recorded as the service there.
 */
export function requestWorkspaceJoinInNamedWorkspace(workspaceId: string, email: string) {
  return asService(
    ['WorkspaceJoinRequest', 'User', 'OrgMember'],
    'join request: record a request to join the workspace it names',
    'join-request',
    workspaceId,
    async () => await workspaceJoinRequestService.requestJoin({ workspaceId, email }),
  );
}

// ---------------------------------------------------------------------------
// webhooks
// ---------------------------------------------------------------------------

/**
 * Relocated from api/webhooks/webhooks.controller.ts (qaAlertsWebhook). The ticket a Jenkins QA alert
 * names lives in the default workspace (qa-alert-bot looks it up there), so it is handled as the service there.
 */
export function handleQaAlertJenkinsWebhookInDefaultWorkspace(payload: Parameters<typeof handleJenkinsWebhook>[0]) {
  return asService(['Ticket', 'Conversation', 'Message', 'User'],'QA alert webhook: tickets live in the default workspace', 'qa-alert-webhook', config.defaultWorkspaceId, async () => await handleJenkinsWebhook(payload));
}

// ---------------------------------------------------------------------------
// meet
// ---------------------------------------------------------------------------

const MEET_CALLBACK_TABLES: TableName[] = ['Conversation', 'Ticket', 'User'];
const MEET_CALLBACK_REASON = 'meet callback: find the ticket or chat and the bot user, in the workspace SAM names';

/**
 * Relocated from api/meet/meet.controller.ts (meetCallback). SAM is verified by its callback
 * signature and names the workspace; the chat conversation lookup is in it.
 */
export function findMeetCallbackChatConversation(workspaceId: string, conversationId: string) {
  return asService(MEET_CALLBACK_TABLES, MEET_CALLBACK_REASON, 'meet-callback', workspaceId, async () => await repositories.conversations.findByIdAndWorkspace(conversationId, workspaceId));
}

/** Relocated from api/meet/meet.controller.ts (meetCallback). The ticket lookup, in the workspace SAM names. */
export function findMeetCallbackTicket(workspaceId: string, xyneTicketId: string) {
  return asService(MEET_CALLBACK_TABLES, MEET_CALLBACK_REASON, 'meet-callback', workspaceId, async () => await repositories.tickets.findByXyneIdForMeet(xyneTicketId, workspaceId));
}

/** Relocated from api/meet/meet.controller.ts (meetCallback). The Xyne Automatic bot lookup, in the workspace SAM names. */
export function findMeetCallbackBotUser(workspaceId: string, targetWorkspaceId: string) {
  return asService(MEET_CALLBACK_TABLES, MEET_CALLBACK_REASON, 'meet-callback', workspaceId, async () => await unifiedBotUserService.getBotByEmail('xyne-automatic@bot.xyne.ai', targetWorkspaceId));
}

// ---------------------------------------------------------------------------
// notion-migration
// ---------------------------------------------------------------------------

/**
 * Relocated from api/notion-migration/notion-migration.controller.ts (notionOAuthCallback). Starts
 * the Notion import in the workspace, and as the user, that started the connection (both in the signed state).
 */
export function startNotionImportInStateWorkspace(
  job: Parameters<typeof startJob>[0],
  oauth: NonNullable<ReturnType<typeof oauthConfig>>,
  token: Parameters<typeof oauthTokenSource>[1],
  personal: PersonalTokenPass,
) {
  return inWorkspace(
    ['User', 'Channel'],
    'notion oauth callback: start the import, in the workspace that started it',
    { userId: job.userId, workspaceId: job.workspaceId },
    async () => await startJob(job, oauthTokenSource(oauth, token), personal),
  );
}

// ---------------------------------------------------------------------------
// ysweet
// ---------------------------------------------------------------------------

/**
 * y-sweet polls this every ~10s per open connection, so it's read-heavy and
 * latency-tolerant (it's a revalidation, not a first-time access decision) —
 * route it to the read replica when available so it can't add load to the
 * primary as connection count scales, same pattern as analyticsRepository.
 */
async function getValidateDbInstance() {
  let useReadReplica = false;
  try {
    useReadReplica = await superpositionClient.getBooleanValue(
      'ysweet_use_read_replica',
      false,
      {}
    );
  } catch (error) {
    logger.error('[YSweet] Failed to read ysweet_use_read_replica flag, defaulting to primary DB:', error);
  }
  if (!useReadReplica) {
    return DatabaseClient.getInstance();
  }
  if (readReplicaDb) {
    return readReplicaDb;
  }
  logger.info('[YSweet] Read replica not available, using main database for validateAccess');
  return DatabaseClient.getInstance();
}

/**
 * Called by the y-sweet server (not the browser) to re-validate that a
 * userId still has access to a docId before serving/mutating content or
 * upgrading a WebSocket connection. No session cookie is available here.
 * 200 `{ allowed: true }`, 403 `{ allowed: false }`.
 */
export async function validateYSweetAccess(body: unknown): Promise<{ allowed: boolean }> {
  try {
    const { docId, userId, authorization } = body as Record<string, unknown>;

    if (
      !docId ||
      typeof docId !== 'string' ||
      !userId ||
      typeof userId !== 'string' ||
      (authorization !== 'full' && authorization !== 'read-only')
    ) {
      throw new ContractError(400, {
        error: 'Invalid request',
        message: "docId, userId are required strings and authorization must be 'full' or 'read-only'",
      });
    }

    const authResult = await canvasAuthService.checkCanvasAccess(docId, userId, await getValidateDbInstance());

    // The connection was issued at `authorization` level (full = edit,
    // read-only = view). If the user's edit access was revoked since, a
    // still-open full-access connection must be denied even though they
    // may still have view access — checking `hasAccess` alone would let
    // an editor downgraded to viewer keep writing.
    const stillAllowed =
      authorization === 'full' ? authResult.canEdit : authResult.hasAccess;

    if (!authResult.canvas || !stillAllowed) {
      logger.warn('[YSweet] validateAccess denied', {
        userId,
        docId,
        authorization,
        canEdit: authResult.canEdit,
        canView: authResult.canView,
        hasAccess: authResult.hasAccess,
      });
      // `{ allowed: false }` has no `error`: the 403 the reply cannot set, so the refusal carries it as it is.
      throw new ContractError(403, { allowed: false } as unknown as ContractError['body']);
    }

    return { allowed: true };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error in validateAccess:', error);
    throw new ContractError(500, { error: 'Failed to validate access' });
  }
}

/**
 * Relocated from api/ysweet/ysweet.controller.ts (ysweetValidateLegacy). Y-Sweet asks for the user it
 * names (its server token is the auth); the check runs in that user's workspace, as that user.
 */
export async function validateYSweetAccessForNamedUser(body: unknown): Promise<{ allowed: boolean }> {
  const userId = (body as { userId?: unknown } | undefined)?.userId;
  const workspaceId = typeof userId === 'string' && userId
    ? await resolveWorkspaceIdFromModel(db, 'user', { id: userId }).catch(() => null)
    : null;
  return inWorkspace(
    ['Canvas', 'User', 'Channel', 'ChannelParticipant'],
    "ysweet validate: check the named user's access to a canvas, in their workspace",
    typeof userId === 'string' && workspaceId ? { userId, workspaceId } : null,
    async () => await validateYSweetAccess(body),
  );
}

// ---------------------------------------------------------------------------
// user-contacts
// ---------------------------------------------------------------------------

async function loadActiveContactsWorkspaceUser(userId: string, workspaceId: string | undefined) {
  const user = await repositories.users.findById(userId);
  if (
    !user ||
    user.status !== UserStatus.ACTIVE ||
    user.leftAt !== null ||
    user.workspaceId !== workspaceId
  ) {
    return null;
  }
  return user;
}

function normalizeContactsEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Relocated from api/user-contacts/user-contacts.controller.ts (validateBoundUser in inStateWorkspace).
 * Runs in the workspace, and as the user, that started the contacts authorization (both stored in the
 * state), to check the bound user.
 */
export function validateContactsOAuthBoundUserInStateWorkspace(state: ContactsOAuthState) {
  return inWorkspace(
    ['User', 'ExternalSource'],
    'contacts oauth callback: check the bound user and store the credentials, in the workspace that started it',
    { userId: state.ownerUserId, workspaceId: state.workspaceId },
    async () => {
      const user = await loadActiveContactsWorkspaceUser(state.ownerUserId, state.workspaceId);
      if (
        !user ||
        normalizeContactsEmail(user.email) !== normalizeContactsEmail(state.expectedEmail) ||
        providerFromAuthProvider(user.authProvider as AuthProvider) !== state.provider
      ) {
        throw new Error('The contacts authorization no longer matches the active workspace user');
      }
      return user;
    },
  );
}

/**
 * Relocated from api/user-contacts/user-contacts.controller.ts (persistUserContactsCredentials in
 * inStateWorkspace). Stores the credentials in the workspace, as the user, that started the authorization.
 */
export function persistUserContactsCredentialsInStateWorkspace(
  state: ContactsOAuthState,
  params: Parameters<typeof persistUserContactsCredentials>[0],
) {
  return inWorkspace(
    ['User', 'ExternalSource'],
    'contacts oauth callback: check the bound user and store the credentials, in the workspace that started it',
    { userId: state.ownerUserId, workspaceId: state.workspaceId },
    async () => await persistUserContactsCredentials(params),
  );
}

// ---------------------------------------------------------------------------
// workflows-v2 webhooks
// ---------------------------------------------------------------------------

/** The tables a workflow webhook's trigger reads and writes (the workflow and its runs). */
const WORKFLOW_WEBHOOK_TABLES: TableName[] = ['Workflow', 'WorkflowExecution', 'WorkflowExecutionState', 'WorkflowMapping'];

export type WorkflowWebhookRouteKey = 'GET /webhooks/:workflowId' | 'POST /webhooks/:workflowId';

/**
 * Relocated from api/workflows-v2/webhooks.controller.ts (inWorkflowWorkspace + answer). Answers a
 * workflow webhook as nobody (no ctx), in the workspace of the workflow the URL names. No such
 * workflow: the SDK's own answer for it (its handleWebhook's 404 `Webhook not found`), so the call
 * never runs unscoped. What the package route throws before the answer is a ContractError.
 */
export async function answerWorkflowWebhookInWorkflowWorkspace(
  workflowId: string,
  key: WorkflowWebhookRouteKey,
  parts: { params: Record<string, string>; query: Record<string, unknown>; body: unknown; headers: Readonly<Record<string, string | string[] | undefined>> },
): Promise<StreamAnswer> {
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'workflow', { id: workflowId }).catch(() => null);
  if (!workspaceId) throw new ContractError(404, { error: 'Webhook not found' });
  return await asService(WORKFLOW_WEBHOOK_TABLES, 'workflow webhook: in the workspace of the workflow named in the URL', 'workflow-webhook', workspaceId, async () => {
    const route: RouteDefinition<XyneCtx> = packageRoute(key);
    let response: RouteResponse;
    try {
      const request = buildRouteRequest(
        { params: parts.params, query: parts.query as RouteRequest['query'], body: parts.body, headers: { ...parts.headers }, files: undefined },
        route.rawBody === true,
      );
      response = await route.handler(request, null);
    } catch (error) {
      const failure = routeFailure(error, key);
      throw new ContractError(failure.status, failure.body);
    }
    return stream((res) => sendRouteResponse(res, response, route.path, 'download'));
  });
}

// ---------------------------------------------------------------------------
// internal/sdlc
// ---------------------------------------------------------------------------

const sdlcPrisma = DatabaseClient.getInstance();
const sdlcHub = new SdlcHubService();
const sdlcArtifactStore = new SdlcArtifactVersionStore();

/**
 * Runs `fn` in the acting user's own workspace, as that user: every SDLC service route acts for the
 * user it names. A user that is gone runs unscoped, so its lookups fail as before.
 */
async function asSdlcActor<T>(userId: string | undefined, fn: () => Promise<T>): Promise<T> {
  const workspaceId = userId
    ? await resolveWorkspaceIdFromModel(sdlcPrisma, 'user', { id: userId }).catch(() => null)
    : null;
  if (!userId || !workspaceId) return fn();
  return inWorkspace(
    ['Repo', 'Channel', 'Canvas', 'User', 'ChannelParticipant'],
    "internal sdlc: claw's request for the acting user, in their workspace",
    { userId, workspaceId },
    fn,
  );
}

/** Relocated from api/internal/sdlc.controller.ts (internalSdlcRepositoryContext). Claw's repository run context, for the actor, in their workspace. */
export function getSdlcRepositoryContextForActor(input: z.infer<typeof resolveSdlcAgentRepositorySchema>) {
  return asSdlcActor(input.actorUserId, async () => {
    const repo = await sdlcPrisma.repo.findUnique({
      where: { id: input.repoId },
      select: { workspaceId: true },
    });
    if (!repo?.workspaceId) throw new AppError('SDLC repository not found', 404);

    const actor = await sdlcPrisma.user.findFirst({
      where: { id: input.actorUserId, workspaceId: repo.workspaceId },
      select: { id: true },
    });
    if (!actor) {
      throw new AppError('Initiating user is unavailable in this workspace', 403);
    }

    const context = await sdlcHub.getRepositoryRunContext(
      { userId: actor.id, workspaceId: repo.workspaceId },
      input.repoId,
      input.conversationId,
      input.channelId
    );
    return { success: true as const, context };
  });
}

/** Relocated from api/internal/sdlc.controller.ts (internalSdlcHubKnowledge). Reads the hub knowledge as the actor, in their workspace. */
export function readSdlcHubKnowledgeForActor(channelId: string, actorUserId: string) {
  return asSdlcActor(actorUserId, async () => await readHubKnowledge(channelId, actorUserId));
}

/** Relocated from api/internal/sdlc.controller.ts (internalSdlcHubSkill). Links a run's skill to its SDLC hub, as the actor, in their workspace. */
export function linkSdlcHubSkillForActor(input: { channelId: string; actorUserId: string; skillId: string }) {
  return asSdlcActor(input.actorUserId, async () => {
    const hub = await sdlcPrisma.channel.findFirst({
      where: { id: input.channelId, type: 'SDLC' },
      select: { workspaceId: true },
    });
    if (hub) {
      await linkHubSkill(
        { userId: input.actorUserId, workspaceId: hub.workspaceId },
        input.channelId,
        input.skillId,
      );
    }
    return { linked: Boolean(hub) };
  });
}

/** Relocated from api/internal/sdlc.controller.ts (internalSdlcAgentRegistered). Hub-created agents join their hub, as the agent's bot user, in its workspace. */
export function promoteRegisteredSdlcAgentForBot(agentId: string, botUserId: string) {
  return asSdlcActor(botUserId, async () => await promoteRegisteredAgent(sdlcPrisma, agentId, botUserId));
}

/** Relocated from api/internal/sdlc.controller.ts (internalSdlcArtifactsCurrentList). Lists current artifacts as the bound user, in their workspace. */
export function listSdlcArtifactsForActor(args: Parameters<SdlcArtifactVersionStore['listArtifacts']>[0]) {
  return asSdlcActor(args.userId, async () => await sdlcArtifactStore.listArtifacts(args));
}

/** Relocated from api/internal/sdlc.controller.ts (internalSdlcArtifactsCurrentRead). Reads one artifact (or one of its versions) as the bound user, in their workspace. */
export function readSdlcArtifactForActor(
  trusted: { workspaceId: string; userId: string },
  canvasId: string,
  versionId: string,
) {
  return asSdlcActor(trusted.userId, async () =>
    versionId
      ? await sdlcArtifactStore.readVersion({ ...trusted, canvasId, versionId })
      : await sdlcArtifactStore.readArtifact({ ...trusted, canvasId }));
}

/** Relocated from api/internal/sdlc.controller.ts (internalSdlcArtifactsList). Lists an artifact's versions as the bound user, in their workspace. */
export function listSdlcArtifactVersionsForActor(args: Parameters<SdlcArtifactVersionStore['listVersions']>[0]) {
  return asSdlcActor(args.userId, async () => await sdlcArtifactStore.listVersions(args));
}

/** Relocated from api/internal/sdlc.controller.ts (internalSdlcPullRequests). Creates a pull request as the acting user, in their workspace. */
export function createSdlcPullRequestForActor(actorUserId: string, input: Parameters<typeof sdlcVcs.createPullRequest>[0]) {
  return asSdlcActor(actorUserId, async () => await sdlcVcs.createPullRequest(input));
}

/** Relocated from api/internal/sdlc.controller.ts (internalSdlcWikiPagesList). Lists wiki pages as the actor, in their workspace. */
export function listSdlcWikiPagesForActor(input: Parameters<typeof sdlcWikiPageStore.listPages>[0]) {
  return asSdlcActor(input.actorUserId, async () => await sdlcWikiPageStore.listPages(input));
}

/** Relocated from api/internal/sdlc.controller.ts (internalSdlcWikiPagesWrite). Writes a wiki page as the actor, in their workspace. */
export function writeSdlcWikiPageForActor(input: Parameters<typeof sdlcWikiPageStore.write>[0]) {
  return asSdlcActor(input.actorUserId, async () => await sdlcWikiPageStore.write(input));
}

// ---------------------------------------------------------------------------
// internal/s2s
// ---------------------------------------------------------------------------

/**
 * Runs `fn` in the user's own workspace, as that user: these service routes act for the user they
 * name. A user that is gone runs unscoped, so its lookups fail and the route answers as before.
 */
async function asNamedUser<T>(userId: string | undefined, reason: string, fn: () => Promise<T>): Promise<T> {
  const workspaceId = userId
    ? await resolveWorkspaceIdFromModel(DatabaseClient.getInstance(), 'user', { id: userId }).catch(() => null)
    : null;
  if (!userId || !workspaceId) return fn();
  return inWorkspace(['User', 'Channel', 'ChannelParticipant', 'Conversation', 'Message'], reason, { userId, workspaceId }, fn);
}

/** Runs `fn` in the workspace of the row a claw callback names; a row that is gone runs unscoped. */
async function inRowWorkspace<T>(model: string, where: Record<string, unknown>, reason: string, fn: () => Promise<T>): Promise<T> {
  const workspaceId = await resolveWorkspaceIdFromModel(DatabaseClient.getInstance(), model, where).catch(() => null);
  if (!workspaceId) return fn();
  return asService(['Channel', 'Conversation', 'Canvas', 'WorkflowExecution', 'Message'], reason, 'claw-callback', workspaceId, fn);
}

/** Relocated from api/internal/s2s.controller.ts (internalPostAsUser). Posts a USER message as the named user, in their workspace. */
export function postAsNamedUser(userId: string | undefined, body: unknown) {
  return asNamedUser(
    userId,
    'internal postAsUser: post as the named user, in their workspace',
    async () => await new ChatController().postAsUser(body),
  );
}

/** Relocated from api/internal/s2s.controller.ts (internalReactAsUser). Adds a reaction as the named user, in their workspace. */
export function reactAsNamedUser(userId: string, messageId: string, emoji: string) {
  return asNamedUser(userId, 'internal reactAsUser: react as the named user, in their workspace', async () =>
    await addReactionAsUser(messageId, userId, emoji));
}

/** Relocated from api/internal/s2s.controller.ts (internalGetOrCreateDm). The DM between two users of the named workspace, as the first. */
export function getOrCreateDmInNamedWorkspace(userId: string, targetUserId: string, workspaceId: string) {
  return inWorkspace(
    ['Channel', 'ChannelParticipant', 'User'],
    'internal getOrCreateDm: the DM between two users of the named workspace, as the first',
    { userId, workspaceId },
    async () => await unifiedDMService.getOrCreateDirectMessage(userId, targetUserId, workspaceId),
  );
}

/**
 * Relocated from api/internal/s2s.controller.ts (internalTwinReplyDraft). Stores a twin reply draft
 * for its owner, in the draft's workspace (both named in it). Fills in the destination's name on `draft`.
 */
export function storeTwinReplyDraftInOwnerWorkspace(draft: Parameters<typeof createTwinReplyDraft>[0]): Promise<void> {
  return inWorkspace(
    ['DraftMessage', 'Channel', 'User'],
    "internal twin reply draft: store a draft for its owner, in the draft's workspace",
    { userId: draft.ownerUserId, workspaceId: draft.workspaceId },
    async () => {
      const lookup = destinationNameLookup(draft);
      if (lookup) {
        try {
          const prisma = DatabaseClient.getInstance();
          if (lookup.field === 'destinationChannelName') {
            const chan = await prisma.channel.findUnique({ where: { id: lookup.id }, select: { name: true } });
            if (chan?.name) draft.destinationChannelName = chan.name;
          } else {
            const target = await prisma.user.findUnique({ where: { id: lookup.id }, select: { name: true, displayName: true } });
            const name = target?.displayName || target?.name;
            if (name) draft.destinationUserName = name;
          }
        } catch (err) {
          logger.warn('[twin-reply-draft] destination name resolution failed', err);
        }
      }
      await createTwinReplyDraft(draft);
    },
  );
}

/** Relocated from api/internal/s2s.controller.ts (internalConversationAccess). Checks the named user's access to a conversation, in their workspace. */
export function checkConversationAccessForNamedUser(conversationId: string, userId: string) {
  return asNamedUser(userId, "internal conversation access: check the named user's access, in their workspace", async () => {
    const prisma = DatabaseClient.getInstance();
    const conv = await prisma.conversation.findUnique({
      where: { conversationId },
      select: { channelId: true },
    });
    if (!conv) {
      return { exists: false, canAccess: false };
    }
    const participant = await prisma.channelParticipant.findUnique({
      where: { channelId_userId: { channelId: conv.channelId, userId } },
      select: { id: true },
    });
    let canAccess = participant !== null;
    if (!canAccess) {
      const channel = await prisma.channel.findUnique({
        where: { id: conv.channelId },
        select: { visibility: true, workspaceId: true },
      });
      if (channel?.visibility === 'PUBLIC') {
        const user = await prisma.user.findUnique({ where: { id: userId }, select: { workspaceId: true } });
        canAccess = !!user?.workspaceId && user.workspaceId === channel.workspaceId;
      }
    }
    return { exists: true, canAccess };
  });
}

/** Relocated from api/internal/s2s.controller.ts (internalAutodraftCallback). Claw's auto-draft result, in the channel's workspace. */
export function handleAutoDraftClawCallbackInChannelWorkspace(params: Parameters<typeof handleAutoDraftCallback>[0], body: Parameters<typeof handleAutoDraftCallback>[1]) {
  return inRowWorkspace('channel', { id: params.channelId }, "claw auto-draft callback: in the channel's workspace", async () =>
    await handleAutoDraftCallback(params, body));
}

/** Relocated from api/internal/s2s.controller.ts (internalDeskReportCallback). Claw's desk report result, in the channel's workspace. */
export function handleDeskReportClawCallbackInChannelWorkspace(params: Parameters<typeof handleDeskReportCallback>[0], body: Parameters<typeof handleDeskReportCallback>[1]) {
  return inRowWorkspace('channel', { id: params.channelId }, "claw desk report callback: in the channel's workspace", async () =>
    await handleDeskReportCallback(params, body));
}

/** Relocated from api/internal/s2s.controller.ts (internalDeskCanvasCallback). Claw's desk thread canvas result, in the canvas's workspace. */
export function handleDeskCanvasClawCallbackInCanvasWorkspace(params: Parameters<typeof handleDeskThreadCanvasCallback>[0], body: Parameters<typeof handleDeskThreadCanvasCallback>[1]) {
  return inRowWorkspace('canvas', { id: params.canvasId }, "claw desk canvas callback: in the canvas's workspace", async () =>
    await handleDeskThreadCanvasCallback(params, body));
}

/** Relocated from api/internal/s2s.controller.ts (internalAutomationClawCallback). Claw's result for an automation's parked agent step, in the execution's workspace. */
export function handleAutomationClawCallbackInExecutionWorkspace(params: Parameters<typeof handleClawCallback>[0], body: Parameters<typeof handleClawCallback>[1]) {
  return inRowWorkspace('workflowExecution', { id: params.executionId }, "claw automation callback: in the execution's workspace", async () =>
    await handleClawCallback(params, body));
}

/** Relocated from api/internal/s2s.controller.ts (internalClawUserProfile). Reads the named user's profile for claw-auth, in their workspace. */
export function readClawUserProfileForNamedUser(userId: string) {
  return asNamedUser(userId, 'internal claw user profile: read the named user, in their workspace', async () =>
    await DatabaseClient.getInstance().user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        orgMemberId: true,
        workspaceId: true,
        workspace: { select: { orgId: true } },
      },
    }));
}

// ---------------------------------------------------------------------------
// internal/canvas
// ---------------------------------------------------------------------------

/**
 * Runs `fn` in the canvas's own workspace: as the acting user when one is named, else as the
 * service. A canvas that is gone runs unscoped, so its lookups fail and the route answers as before.
 */
async function inCanvasWorkspace<T>(canvasId: string, userId: unknown, fn: () => Promise<T>): Promise<T> {
  const workspaceId = await resolveWorkspaceIdFromModel(DatabaseClient.getInstance(), 'canvas', { id: canvasId }).catch(() => null);
  if (!workspaceId) return fn();
  const reason = "internal canvas: claw's read or write of one canvas, in the canvas's workspace";
  const tables: TableName[] = ['Canvas', 'User', 'Channel', 'ChannelParticipant'];
  return typeof userId === 'string' && userId
    ? inWorkspace(tables, reason, { userId, workspaceId }, fn)
    : asService(tables, reason, 'internal-canvas', workspaceId, fn);
}

/** Relocated from api/internal/canvas.controller.ts (internalCanvasRead). Claw's canvas read, in the canvas's workspace, as the acting user. */
export function readInternalCanvasAs(internalUser: Parameters<typeof readCanvasAs>[0], canvasId: string) {
  return inCanvasWorkspace(canvasId, internalUser?.id, async () => await readCanvasAs(internalUser, canvasId));
}

/** Relocated from api/internal/canvas.controller.ts (internalCanvasUpdate). Claw's canvas update, in the canvas's workspace, as the acting user. */
export function updateInternalCanvasAs(internalUser: Parameters<typeof updateCanvasAs>[0], canvasId: string, body: Parameters<typeof updateCanvasAs>[2]) {
  return inCanvasWorkspace(canvasId, internalUser?.id, async () => await updateCanvasAs(internalUser, canvasId, body));
}

// Keyed canvases (/internal/canvas/:canvasId/...): claw-auth reads and writes them, the backend never
// decrypts. Actor = `x-user-id`, or the canvas creator for `?as=creator`.

const canvasSdlcHub = new SdlcHubService();

type SdlcScope =
  | { artifact: true }
  | { wiki: { channelId: string; workspaceId?: string; repoId?: string; generationCommit?: string } };

type ContentQuery = z.infer<typeof api.internal.canvas.content.query>;
type WriteBody = z.infer<typeof api.internal.canvas.write.body>;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function sdlcFromQuery(q: ContentQuery): SdlcScope | undefined {
  if (q.sdlc === 'artifact') return { artifact: true };
  if (q.sdlc !== 'wiki') return undefined;
  if (!q.channelId) throw new AppError('sdlc=wiki needs channelId', 400);
  return { wiki: { channelId: q.channelId, ...(q.repoId ? { repoId: q.repoId } : {}) } };
}

/** `sdlc` swaps canvas ACL for the rules of the old SDLC section routes. */
async function authorize(
  input: { canvasId: string; as: unknown; userId: unknown },
  forEdit: boolean,
  sdlc: SdlcScope | undefined,
) {
  const prisma = DatabaseClient.getInstance();
  const requested = input.canvasId;
  const canvas = await prisma.canvas.findFirst({
    // a sheet has no BlockNote content.
    where: { OR: [{ id: requested }, { viewAccessId: requested }, { editAccessId: requested }], docType: { not: DocType.Sheet } },
    select: { id: true, workspaceId: true, title: true, content: true, metadata: true, isCollaborative: true, createdBy: true },
  });
  if (!canvas) throw new AppError('Canvas not found', 404);
  const actorId = input.as === 'creator' ? canvas.createdBy : str(input.userId);
  if (!actorId) throw new AppError('x-user-id header is required', 400);
  const actor = { userId: actorId, workspaceId: canvas.workspaceId };

  let channelId: string | undefined;
  let wikiPage: Awaited<ReturnType<typeof sdlcWikiPageStore.requireWritablePage>> | undefined;
  if (sdlc && 'artifact' in sdlc) {
    channelId = (await canvasSdlcHub.requireClawArtifact(actor, canvas.id)).channelId;
  } else if (sdlc) {
    wikiPage = await sdlcWikiPageStore.requireWritablePage({ ...sdlc.wiki, workspaceId: canvas.workspaceId, actorUserId: actorId }, canvas.id);
  } else {
    const auth = await canvasAuthService.checkCanvasAccess(canvas.id, actorId);
    if (!(forEdit ? auth.canEdit : auth.hasAccess)) throw new AppError('Access denied', 403);
  }
  return { canvas, actor, channelId, wikiPage };
}

function contentError(error: unknown, op: string): ContractError {
  if (error instanceof ContractError) return error;
  if (error instanceof AppError) {
    return new ContractError(error.statusCode, { error: error.message, ...(error.code ? { code: error.code } : {}) });
  }
  logger.error(`[InternalCanvas] ${op} failed:`, error);
  return new ContractError(500, { error: `Failed to ${op} canvas` });
}

/**
 * Relocated from api/internal/canvas.controller.ts (internalCanvasContent). GET /internal/canvas/:canvasId/content:
 * the DB JSON as ciphertext (keyed) or markdown (legacy); `forEdit` adds the Y-Sweet state. Runs in the
 * canvas's workspace, as the acting user (`x-user-id`) when one is named.
 */
export function readInternalCanvasContent(
  canvasId: string,
  query: ContentQuery,
  userId: unknown,
  lane?: ReturnType<typeof clawTransitLane>,
) {
  return inCanvasWorkspace(canvasId, userId, async () => {
  try {
    const forEdit = query.forEdit === '1';
    const { canvas } = await authorize({ canvasId, as: query.as, userId }, forEdit, sdlcFromQuery(query));
    if (forEdit && isCanvasMigrating(canvas.content)) throw new AppError('The canvas is being encrypted; try again shortly', 409, 'CANVAS_MIGRATING');
    const versionId = query.versionId;
    const reply: {
      id: string;
      workspaceId: string;
      title: UnreadableString;
      url: string;
      content: CanvasBlob | string | null;
      markdown?: string;
      state?: string;
    } = {
      id: canvas.id,
      workspaceId: canvas.workspaceId,
      title: canvas.title,
      url: getCanvasUrl(canvas.id, canvas.workspaceId),
      content: null,
    };

    if (versionId) {
      // claw-auth names its lane: the version leaves sealed to its pinned key.
      const content = await readCanvasVersionContent(canvas.workspaceId, canvas.id, versionId, lane ? { proxyClient: lane } : {});
      if (content === null) throw new AppError('Canvas version not found', 404);
      if (typeof content === 'string' || isEncryptedBlob(content)) reply.content = content;
      else reply.markdown = await convertBlockNoteToMarkdown(Array.isArray(content) ? content : []);
    } else {
      const content = await readCanvasContent(canvas, { strict: forEdit });
      if (content.encrypted) reply.content = content.blob;
      else reply.markdown = await convertBlockNoteToMarkdown(content.blocks);
    }
    if (forEdit) reply.state = Buffer.from(await ysweetGetAsUpdate(canvas.id)).toString('base64');
    return reply;
  } catch (error) {
    throw contentError(error, 'read');
  }
  });
}

/**
 * Relocated from api/internal/canvas.controller.ts (internalCanvasWrite). POST /internal/canvas/:canvasId/write:
 * claw-auth's edit, already encrypted when the canvas is keyed. Y-Sweet first, then the DB JSON with the
 * SDLC side effects. Runs in the canvas's workspace, as the acting user (`x-user-id`) when one is named.
 */
export function writeInternalCanvasContent(canvasId: string, asParam: unknown, userId: unknown, body: WriteBody) {
  return inCanvasWorkspace(canvasId, userId, async () => {
  try {
    // claw-auth's edits replace the whole doc: one at a time per canvas, the row read inside.
    return await withCanvasWriteLock(canvasId, async () => {
    const { update, content, title, markdown, sdlc, baseRev }: WriteBody = body;
    const { canvas, actor, channelId, wikiPage } = await authorize({ canvasId, as: asParam, userId }, true, sdlc);
    if (isCanvasMigrating(canvas.content)) throw new AppError('The canvas is being encrypted; try again shortly', 409, 'CANVAS_MIGRATING');
    // checked before the Y-Sweet write; the DB writes below are conditional on the same rev.
    let stored: CanvasStoredContent;
    try {
      stored = checkCanvasContentWrite(canvas, content, baseRev);
    } catch (error) {
      const code = (error as Error).message.split(':')[0];
      throw new AppError((error as Error).message, code === 'CANVAS_REV_CONFLICT' ? 409 : 400, code);
    }
    const rev = canvasContentRev(canvas.content);

    await ysweetUpdateDoc(canvas.id, new Uint8Array(Buffer.from(update, 'base64')));

    let artifact: Awaited<ReturnType<typeof writeArtifactContentTx>>['artifact'] | undefined;
    try {
      if (sdlc && 'artifact' in sdlc) {
        ({ artifact } = await writeArtifactContentTx(sdlcHub, actor, channelId!, canvas.id, stored, rev, title ? { title } : {}));
      } else if (sdlc) {
        const { scope, page: existing } = wikiPage!;
        const page = { action: 'update', canvasId: canvas.id, markdown: '', ...(title ? { title } : {}) } as PageAction<'update'>;
        // the version is a copy of `stored`; a legacy one hashes the markdown, as before.
        await editTx(sdlcWikiPageStore, existing, page, stored, rev, scope, markdown ?? '', sdlc.wiki.generationCommit);
      } else {
        const now = new Date();
        await writeCanvasEdit(canvas.id, stored, rev, { ...(title ? { title } : {}), lastEditedBy: actor.userId, lastEditedAt: now, updatedAt: now });
      }
    } catch (error) {
      // the live doc already has the edit, so a retry would apply it twice; the DB copy catches up on the next save.
      if (!isCanvasRevConflict(error)) throw error;
      logger.warn('[InternalCanvas] DB copy left behind the live doc by a concurrent write', { canvasId: canvas.id });
      return { id: canvas.id, title: canvas.title, url: getCanvasUrl(canvas.id, canvas.workspaceId), persisted: false };
    }
    await vespaQueue
      .addJob({ schema: fileSchema, jobType: 'feed', docId: canvas.id, userId: actor.userId, workspaceId: canvas.workspaceId, app: SubApp.CANVAS })
      .catch((error) => logger.warn('[InternalCanvas] feed enqueue failed', { canvasId: canvas.id, error }));

    return { id: canvas.id, title: title ? UnreadableString.make(title) : canvas.title, url: getCanvasUrl(canvas.id, canvas.workspaceId), ...(artifact ? { artifact } : {}) };
    });
  } catch (error) {
    throw contentError(error, 'write');
  }
  });
}

// ─── workspace lookups for unauthenticated webhooks (one workspace at a time, as the service) ───

/** automation webhook: the workspaces owning the series (the URL carries no workspace). */
export function findWorkspacesOwningWebhookSeriesData(seriesId: string): Promise<string[]> {
  return findWorkspacesWhere(
    ['Workflow'],
    'automation webhook: find the workspace owning the series',
    'automation-webhook',
    async () => await findActiveWebhookWorkflowBySeries(seriesId),
  );
}

/** facebook data deletion: the workspaces holding this Facebook user. */
export function findWorkspacesWithFacebookUserData(fbUserId: string): Promise<string[]> {
  return findWorkspacesWhere(
    ['ExternalSource'],
    'facebook data deletion: find the workspaces holding this Facebook user',
    'facebook-data-deletion',
    async () => await findFacebookSourcesByFbUser(fbUserId),
  );
}

/** instagram data deletion: the workspaces holding this Instagram user. */
export function findWorkspacesWithInstagramUserData(igUserId: string): Promise<string[]> {
  return findWorkspacesWhere(
    ['ExternalSource'],
    'instagram data deletion: find the workspaces holding this Instagram user',
    'instagram-data-deletion',
    async () => await findActiveInstagramSourcesByIgUser(igUserId),
  );
}
