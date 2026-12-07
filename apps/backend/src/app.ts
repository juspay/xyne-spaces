import { trackHttpHandler, drainHttpHandlers } from '@/utils/httpWork';
import { beginQueueDrain, drainQueues, closeQueues } from '@/utils/shutdownQueues';
import express, { Application, Request, Response } from 'express';
import { createServer, Server as HttpServer } from 'http';

import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { errorHandler, notFoundHandler } from '@/middleware/errorHandler';
import { aclMiddleware } from '@/middleware/acl';
import { authMiddleware } from '@/middleware/auth';
import { backfillMountGuard } from '@/middleware/backfillAdminAuth';
import { authenticateUserOrApp } from '@/middleware/authenticateUserOrApp';
import { DatabaseClient } from '@/database/client';
import { CommonDatabaseClient } from '@/database/commonClient';
import ticketRoutes from '@/routes/tickets';
// Disabled (LLM)
// import toolRoutes from '@/routes/tools';
// import agentToolsMappingRoutes from '@/routes/agent-tools-mappings';
import userManagementRoutes from '@/routes/userManagement';
// Disabled (Secrets vault) — re-enable together with the route mount below.
// import secretsVaultRoutes from '@/routes/secretsVault';
import conversationRoutes from '@/routes/conversations';
// Disabled (LLM)
// import threadTypeVocabularyRoutes from '@/routes/threadTypeVocabulary';
// Disabled (LLM)
// import radarExecutionRoutes from '@/routes/radarExecution';
import invitationRoutes from '@/routes/invitations';
import { workflowsPublicRouter, workflowsRouter } from '@/workflowsV2/router';
import { configSyncService } from '@/services/configSyncService';
import { websocketService } from '@/services/websocketService';
import { redisService } from '@/services/redisService';
import { superpositionClient } from '@/services/superpositionClient';
import { initializeOpenTelemetry, shutdownOpenTelemetry } from '@/services/otel';
import { externalSourceSyncRoutes } from '@/integrations';
import googleAuthRoutes from '@/integrations/routes/google-auth';
import notionMigrationRoutes from '@/routes/notionMigration';
import migrationRoutes from '@/migration';
// Disabled (all workers)
// import { slackMigrationWorker } from '@/workers/slackMigrationWorker';
import { registerAllExternalSources } from '@/integrations/core/externalSourceRegistry';
import callRoutes from '@/routes/calls';
import { attachVoiceInputStreamHandler } from '@/routes/voiceInputStream';
import { notificationService } from '@/notification-service';
import { scheduledCallNotificationService } from '@/services/scheduledCallNotificationService';
import { bookmarkReminderService } from '@/services/bookmarkReminderService';
import callRoutingBackfillRoutes from '@/routes/callRoutingBackfill';
// Disabled (LLM)
// import vespaSearchRoutes, {
//   discussionTitleRouter,
//   relatedContextRouter,
// } from '@/routes/vespaSearch';
import vespaSearchRoutes from '@/routes/vespaSearch';
// Disabled (LLM)
// import assistantRouteRoutes from '@/routes/assistantRoute';
import { dashboardClawRouter } from '@/routes/dashboardClaw';
import { registerPrivateBackfillRoutes } from '@/routes/privateBackfillRoutes';
// Disabled (LLM)
// import adminBackfillRoutes from '@/routes/adminBackfill';
import canvasRoutes from '@/routes/canvas';
import { dashboardRouter } from '@/routes/dashboard';
import unifiedBotRoutes from '@/routes/unifiedBotRoutes';
import { registerDeskEmailTags } from '@/tags';
import { tagGenerationPipeline } from '@/tags/pipeline';
import { automationRoutes, initializeAutomations } from '@/automations';
import { handleClawCallback } from '@/automations/routes/claw-callback.handler';
import { handleWorkflowClawCallback } from '@/workflowsV2/agents/callback';
import { handleClawCallAiCallback } from '@/controllers/clawCallAiCallback.handler';
import { CLAW_CALL_AI_CALLBACK_PATH } from '@/services/callAi/clawCallAiRunner';
// Disabled (LLM)
// import mettleTeamMembersRoutes from '@/routes/mettleTeamMembersRoutes';
// Disabled (LLM)
// import teamIntelligenceDashboardRoutes from '@/routes/teamIntelligenceDashboard';
// import teamIntelligenceTeamDashboardRoutes from '@/routes/teamIntelligenceTeamDashboard';
// import teamIntelligenceUserDashboardRoutes from '@/routes/teamIntelligenceUserDashboard';
import memoryRoutes from '@/routes/memory';
import { initializeBotRegistry } from '@/bots/registry';
import { unifiedBotUserService, botCatalog } from '@/bots/unified/index.js';
// Disabled (LLM)
// import { modelSyncQueue } from '@/queues/modelSyncQueue';
import { presenceCleanupQueue } from '@/queues/presenceCleanupQueue';
import { microsoftCalendarSyncQueue } from '@/queues/microsoftCalendarSyncQueue';
import { googleCalendarSyncQueue } from '@/queues/googleCalendarSyncQueue';
import { callCalendarPushQueue } from '@/queues/callCalendarPushQueue';
// Disabled (LLM)
// import { decisionEvaluationQueue } from '@/queues/decisionEvaluationQueue';
import { warmUserRegistryQueue } from '@/queues/warmUserRegistryQueue';
import { watchRenewalQueue } from '@/pubsub';
import { etaDeadlineQueue } from '@/queues/etaDeadlineQueue';
import { stageEtaDeadlineQueue } from '@/queues/stageEtaDeadlineQueue';
import { boardConfigCopyQueue } from '@/queues/boardConfigCopyQueue';
// Disabled (all workers)
// import { boardConfigCopyWorker } from '@/workers/boardConfigCopyWorker';
import { assignmentReactivationQueue } from '@/queues/assignmentReactivationQueue';
import { ticketReassignmentQueue } from '@/queues/ticketReassignmentQueue';
import { onCallRotationQueue } from '@/queues/onCallRotationQueue';
import { autoAssignSweepQueue } from '@/queues/autoAssignSweepQueue';
import { scheduledMessageQueue } from '@/queues/scheduledMessageQueue';
// Disabled (LLM)
// import { teamIntelligenceQueue } from '@/team-intelligence/queue';
import { emailClassificationQueue } from '@/queues/emailClassificationQueue';
import { callTranscriptionQueue } from '@/queues/callTranscriptionQueue';
import { autoDraftQueue } from '@/queues/autoDraftQueue';
// Disabled (LLM)
// import { entityExtractionQueue } from '@/queues/entityExtractionQueue';
import { initStorage } from '@/services/storage';

import { GenericFieldRegistry } from '@/services/queryService/genericFieldRegistry';
import { appManagementRoutes, appRoutes } from '@/apps';
import { requireTransitProxyIngress } from '@/apps/middelware/requireTransitProxy';
import { createApp } from '@/framework/createApp';
import { mountApi, mountInternalApi } from '@/framework/api';
import { routes } from '@/api/routes';
import { internalRoutes } from '@/api/internal-routes';
import userMigrationRoutes from '@/routes/userMigration';
import { encryptResponseBodyMiddleware } from './middleware/decryptionMiddleware';
import sdlcClawRoutes from '@/routes/sdlcClaw';
import clawInternalRoutes from '@/routes/clawInternal';
import { createSdkPublicRouter, createSdkRouter } from '@/api/sdk';
import { RETIRED_SDK_VERSIONS, createSdkRetiredRouter } from '@/api/sdk/retired';
import { errorHandler as sdkErrorHandler } from '@/api/sdk/handler';
import sdkSsoRoutes from '@/routes/sdk-sso';
import { authenticateSdk } from '@/middleware/sdkAuth';
// Disabled (Claw)
// import { proactiveEpisodeQueue } from '@/queues/proactiveEpisodeQueue';
// import { publicChannels, roomAllows, type RoomRef } from '@/services/proactivity/roomScope';
// import { decodeDraftContext, type DraftResult } from '@/services/proactivity/dispatch';


export class App {
  public app: Application;
  public httpServer: HttpServer;
  private draining = false;

  constructor() {
    // createApp installs the contract gate, what every request gets (security headers, CORS,
    // logging, tenant scope...) and the typed routes; this file only adds the untyped routes.
    this.app = createApp((_req, res, next) => {
      if (this.draining) {
        res.status(503).set('Connection', 'close').json({ error: 'Service draining' });
        return;
      }
      next();
    });
    // Every typed route, once: the router tree of src/api over the API table (@xyne/shared).
    mountApi(routes);
    // The internal API's typed routes (`/internal/...`), mounted at the app's root.
    mountInternalApi(internalRoutes);
    this.httpServer = createServer(this.app);
    this.initializeRoutes();
    this.initializeErrorHandling();
  }

  private initializeRoutes(): void {
    // Public routes (no ACL protection)

    // External source sync routes (body parsing handled in route file)
    //Don't add any middleware here, add in api/external-source-sync.ts file otherwise API will not work.
    this.app.use('/api/external-source-sync', trackHttpHandler(externalSourceSyncRoutes));

    // Google OAuth routes (public - no auth required)
    this.app.use('/api/integrations/google', trackHttpHandler(googleAuthRoutes));

    // Desk integration management (disconnect / reconnect-init) — auth-gated
    // per-route via the desk-owner check inside each handler.
    // Notion → Canvas migration: an admin pastes a merchant's Notion integration token, reviews, imports.
    this.app.use('/api/notion-migration', trackHttpHandler(notionMigrationRoutes));

    // Migration routes (body parsing handled in route file). Only mounted when
    // MIGRATION_ROUTES_ENABLED=true; otherwise these paths fall through to 404.
    if (config.migrationRoutes.enabled) {
      this.app.use('/api/migration', trackHttpHandler(migrationRoutes));
      this.app.use('/migrate/api/migration', trackHttpHandler(migrationRoutes));
      logger.info('Migration routes mounted at /api/migration and /migrate/api/migration');
    }

    // Google Calendar webhook route (Microsoft's is a typed route)

    this.app.use('/api/workflows-v2', trackHttpHandler(workflowsPublicRouter));

    // Body parsing for all other routes (10mb limit)
    this.app.use(express.json({ limit: '10mb' }));
    this.app.use(express.urlencoded({ extended: true, limit: '10mb' }));
    // Request-body decryption needs the auth session (JWT sid), so the auth middlewares run
    // it after authenticating instead of it being mounted here.
    this.app.use(encryptResponseBodyMiddleware);

    // Retired SDK API versions (v1: @xyne/spaces-sdk 0.1.x, v2: 0.2.x) answer 503 whether or
    // not the SDK API is enabled, and before authentication, so an old client always gets the
    // upgrade message rather than a 404 or a 401.
    for (const version of RETIRED_SDK_VERSIONS) {
      this.app.use(`/api/sdk/${version}`, createSdkRetiredRouter(version));
    }

    // Public SDK API. Uses the same cookie-based auth as the dashboard via
    // authMiddleware.authenticate. When disabled, nothing is mounted here
    // and a request falls through to the app's own `notFoundHandler` further down.
    //
    // Two routers at the same prefix: the public one (version/health) is
    // tried first and falls through on no match, then authMiddleware runs for
    // everything else. The trailing `sdkErrorHandler` gives auth failures the
    // SDK's own error envelope.
    if (config.sdk.enabled) {
      // Xyne SSO device flow, mounted before authMiddleware: init/poll/consent
      // are public, status/approve authenticate the dashboard session themselves.
      this.app.use('/api/sdk/auth/sso', trackHttpHandler(sdkSsoRoutes));
      this.app.use('/api/sdk', createSdkPublicRouter());
      this.app.use('/api/sdk', trackHttpHandler(authenticateSdk), createSdkRouter(), sdkErrorHandler);
      logger.info('Public SDK API mounted at /api/sdk');
    }




    // Commit analysis routes (auth and ACL required)


    // Meet callback route (API key auth - called by SAM service)

    // Mettle team members lookup route (authenticated wrapper around external Mettle API)
    // Disabled (LLM)
    // this.app.use('/api/mettle/team-members', authMiddleware.authenticate, mettleTeamMembersRoutes);

    // Team intelligence dashboard routes (JWT auth - called by dashboard)
    // Disabled (LLM)
    // this.app.use('/api/team-intelligence-dashboard/org', authMiddleware.authenticate, aclMiddleware.checkAccess, teamIntelligenceDashboardRoutes);
    // this.app.use('/api/team-intelligence-dashboard/team', authMiddleware.authenticate, aclMiddleware.checkAccess, teamIntelligenceTeamDashboardRoutes);
    // this.app.use('/api/team-intelligence-dashboard/user', authMiddleware.authenticate, aclMiddleware.checkAccess, teamIntelligenceUserDashboardRoutes);

    // Mettle employee details route (JWT auth - fetch employee information)

    // External call lobby — PUBLIC, no auth middleware


    // /internal/transcription-agent/* is typed (api/internal-api/transcription-agent).

    this.app.use('/api/admin', trackHttpHandler(backfillMountGuard));
    this.app.use('/migrate/api/admin', trackHttpHandler(backfillMountGuard));

    // Internal-only migration/backfill admin routes (Postman/curl-invoked one-off
    // data-fix endpoints, not part of the public product). Real implementation
    // lives in the private overlay repo; the checked-in stub here no-ops when
    // it isn't present (i.e. in a standalone public build).
    registerPrivateBackfillRoutes(this.app);

    // Ticket migration route (admin-only)
    // No workspaceScopedRoute: the controller opens its own runAsSystem scope, since
    // this one-off repair links summary canvases across every workspace. The
    // '-backfill' path suffix also puts it behind backfillMountGuard above.
    // Copies custom-field values written before the typed columns existed; spans every workspace
    // (runs as the system actor), and the '-backfill' suffix puts it behind backfillMountGuard.
    // Moves call routing saved on connections before per-desk settings onto the desks; caller's workspace only.
    this.app.use('/api/admin/call-routing-backfill', trackHttpHandler(callRoutingBackfillRoutes));
    // Same shape: the one-off SDLC multi-repo data migration spans every workspace,
    // so it opens its own runAsSystem scope rather than taking workspaceScopedRoute.

    this.app.use('/migrate/api/users-data-migration', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(userMigrationRoutes));

    // Apply general rate limiter to all API routes from this point onward

    // Apply general rate limiter to all API routes from this point onward
    // /api/join-requests and the legacy /api/community join request paths are typed (api/join-requests).
    this.app.use('/api/bots', trackHttpHandler(unifiedBotRoutes)); // Unified bot framework routes

    // Protected routes (auth first, then ACL middleware)
    // Claw MCP route (user + app auth) — must be before /api/tickets
    this.app.use('/api/tickets/claw', trackHttpHandler(authenticateUserOrApp), trackHttpHandler(ticketRoutes));
    this.app.use(
      '/api/tickets',
      trackHttpHandler(authMiddleware.authenticate),
      trackHttpHandler(aclMiddleware.checkAccess),
      trackHttpHandler(ticketRoutes)
    );
    this.app.use('/api/workflows-v2', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(workflowsRouter));
    // Disabled (LLM)
    // this.app.use('/api/tools', authMiddleware.authenticate, aclMiddleware.checkAccess, toolRoutes);
    // this.app.use(
    //   '/api/agent-tools-mappings',
    //   authMiddleware.authenticate,
    //   aclMiddleware.checkAccess,
    //   agentToolsMappingRoutes
    // );

    // Chat routes (auth only, no ACL for now)

    // New chat schema routes
    // Claw MCP route (user + app auth) — must be before /api/conversations
    this.app.use('/api/conversations/claw', trackHttpHandler(authenticateUserOrApp), trackHttpHandler(conversationRoutes));
    this.app.use('/api/conversations', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(conversationRoutes));
    // Disabled (LLM)
    // this.app.use('/api/radar', authMiddleware.authenticate, radarExecutionRoutes);
    this.app.use('/api/invitations', trackHttpHandler(invitationRoutes));
    // POST /api/flow/action (flow card actions) is typed (api.flow); kept out of /api/apps on purpose.

    // Calls admin panel — must be before /api/calls, whose /:callId routes would shadow it
    // Claw MCP route (user + app auth) — must be before /api/calls
    this.app.use('/api/calls/claw', trackHttpHandler(authenticateUserOrApp), trackHttpHandler(callRoutes));
    this.app.use('/api/calls', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(callRoutes)); // Calling feature routes

    // App routes
    // With the ingress transit proxy deployed, every /api/apps call must come through it.
    // (Typed /apps routes get the same check from the framework.)
    this.app.use('/api/apps', trackHttpHandler(requireTransitProxyIngress), trackHttpHandler(appRoutes));
    // The dashboard side of Xyne Apps (a user's login): kept out of /api/apps, which goes through the ingress
    // transit proxy (bot traffic only). The typed ones are under api.appManagement.
    this.app.use('/api/app-management', trackHttpHandler(appManagementRoutes));
    // /api/internal/transit-proxy is typed (api/internal/transitProxy.controller.ts).

    // Internal S2S endpoints (trusted service-to-service calls)
    const validateS2SKey = (req: Request, res: Response, next: express.NextFunction): void => {
      const supplied = req.headers['x-s2s-key'];
      const accepted = [config.internalS2sKey, config.xyneClaw.s2sKey].filter(Boolean);
      if (accepted.length === 0 || !accepted.includes(String(supplied || ''))) {
        res.status(401).json({ error: 'Invalid or missing S2S key' });
        return;
      }
      next();
    };

    // /api/internal/{postAsUser,reactAsUser,content/*,getOrCreateDm,twin-reply-draft,conversation-access}
    // and the email auto-draft, desk report and desk canvas callbacks are typed (api/internal/s2s.controller.ts).

    // Only the Claw services (XYNE_CLAW_S2S_KEY).
    this.app.use('/api/internal/claw', trackHttpHandler(clawInternalRoutes));
    this.app.post(
      '/api/internal/automations/claw-callback/:executionId/:stepName',
      trackHttpHandler(validateS2SKey),
      trackHttpHandler(handleClawCallback),
    );
    // Claw's completion callback for a parked RUN_AGENT step. The node path and
    // attempt in the query string say which gate it answers and whether that
    // gate is still current.
    this.app.post(
      '/api/internal/workflows-v2/claw-callback/:executionId',
      trackHttpHandler(validateS2SKey),
      trackHttpHandler(handleWorkflowClawCallback),
    );
    // /api/internal/sdlc/{vcs,agent,wiki,artifact-versions} are typed (api/internal/sdlc.controller.ts).
    // Claw's terminal result for a call AI run (CALL_AI_USE_CLAW_AGENT); the
    // dispatching worker picks it up from Redis.
    this.app.post(
      `${CLAW_CALL_AI_CALLBACK_PATH}/:runKey`,
      trackHttpHandler(validateS2SKey),
      trackHttpHandler(handleClawCallAiCallback),
    );

    // Internal canvas read/update (S2S-only, used by MCP tools) is typed (api/internal/canvas.controller.ts).
    this.app.use('/api/canvas/claw', trackHttpHandler(authenticateUserOrApp), trackHttpHandler(canvasRoutes));
    this.app.use('/api/vespaSearch/claw', trackHttpHandler(authenticateUserOrApp), trackHttpHandler(vespaSearchRoutes));
    this.app.use('/api/dashboard/claw', trackHttpHandler(authenticateUserOrApp), trackHttpHandler(dashboardClawRouter));


    // /api/ysweet/{auth,validate} and /internal/ysweet/{validate,storage-key} are typed (api/ysweet,
    // api/internal-api/ysweet); the y-sweet server's calls take the `ysweet-token` login.
    // The session login for every /api route below that has none of its own,
    // as the attachment routers mounted here used to run it (their uploads are typed routes now).
    this.app.use('/api', trackHttpHandler(authMiddleware.authenticate));

    // User management routes - admin operations with ACL protection
    this.app.use(
      '/api/user-management',
      trackHttpHandler(authMiddleware.authenticate),
      trackHttpHandler(aclMiddleware.checkAccess),
      trackHttpHandler(userManagementRoutes)
    );


    // Disabled (Secrets vault): access survives role downgrade and the vault is platform-wide;
    // blocked until access control is fixed. Router logic in routes/secretsVault.ts is untouched.
    // this.app.use('/api/secrets-vault', authMiddleware.authenticate, secretsVaultRoutes);

    // The SDLC screen creates artifacts, artifact types and links through these routes.
    // User auth only: 25c3a5cc3 took this router away from Claw app tokens
    // (authenticateUserOrApp), and that stays so.
    this.app.use('/api/sdlc/claw', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(sdlcClawRoutes));
    // The rest of /api/sdlc is typed (api/sdlc).


    // Knowledge routes (auth required)

    // Memory routes (auth handled internally by dualAuthenticate middleware)
    this.app.use('/api/memory', trackHttpHandler(memoryRoutes));


    // Generic query route (auth required)

    // Canvas file upload routes (auth required)
    this.app.use('/api/canvas', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(canvasRoutes));

    this.app.use('/api/dashboard', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(dashboardRouter));


    // Summarization routes (auth required, uses JAF agent)




    // Custom instruction routes (auth required)





    // Automations routes (auth required, no ACL — matches /api/calls)
    this.app.use('/api/automations', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(automationRoutes));

    // /api/form-field-values and /api/office-conversion/pdf are typed (api.formFieldValues, api.officeConversion).



    // Chat routes (auth only, no ACL for now)

    // New chat schema routes
    this.app.use('/api/conversations', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(conversationRoutes));
    // Disabled (LLM)
    // this.app.use('/api/thread-type-vocabulary', authMiddleware.authenticate, threadTypeVocabularyRoutes);

    // Vespa search routes (auth required)
    // Ahead of the general mount, so a lookup is answered here and nothing else runs.
    // Disabled (LLM)
    // this.app.use('/api/vespaSearch/related', authMiddleware.authenticate, relatedContextRouter);
    // this.app.use(
    //   '/api/vespaSearch/discussion-title',
    //   authMiddleware.authenticate,
    //   discussionTitleRouter
    // );
    this.app.use('/api/vespaSearch', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(vespaSearchRoutes));

    // Disabled (LLM)
    // this.app.use('/api/assistant/route', authMiddleware.authenticate, assistantRouteRoutes);

    // GET /api/user-management/users is typed (api.userManagement.users, behind the URL ACL).

    // /internal/org-members/check and /internal/auth/email/login are typed (api/internal-api).

    // API versioning placeholder
    this.app.use('/api/v1', trackHttpHandler((_req, res) => {
      res.json({
        success: true,
        message: 'API v1 endpoint - ready for implementation',
        timestamp: new Date().toISOString(),
      });
    }));
  }

  private initializeErrorHandling(): void {
    // 404 handler
    this.app.use(notFoundHandler);

    // Global error handler
    this.app.use(errorHandler);
  }

  public async initializeDatabase(): Promise<void> {
    try {
      await DatabaseClient.connect();
      const isCommonDatabaseConnected = await CommonDatabaseClient.connect();
      logger.info('Database initialization completed', {
        mainDatabase: 'connected',
        commonDatabase: isCommonDatabaseConnected ? 'connected' : 'unavailable',
      });
    } catch (error) {
      logger.error('Failed to initialize database:', error);
      throw error;
    }
  }

  public async listen(): Promise<void> {
    // Initialize metrics
    initializeOpenTelemetry();

    // Phase 2 Optimization: Parallelize initialization in TEST environment only
    const isTestEnv = config.isTestEnv;

    if (isTestEnv) {
      logger.info('[TEST MODE] Starting parallel initialization of core services...');

      // Group 1: Parallelize independent operations (DB, Redis, Storage)
      await Promise.all([
        (async () => {
          await this.initializeDatabase();
        })(),
        (async () => {
          logger.info('Initializing Redis connection...');
          await redisService.connect();
        })(),
        (async () => {
          logger.info('Initializing storage bucket...');
          await initStorage();
        })(),
      ]);

      logger.info('[TEST MODE] Core services initialized (DB, Redis, Storage)');

      // Group 2: DB-dependent operations (run after DB is ready)
      logger.info('Initializing query service schema cache...');
      await GenericFieldRegistry.initialize();

      // Group 3: Parallelize all Redis-dependent queue initializations
      logger.info('[TEST MODE] Initializing queues in parallel...');
      await Promise.all([
        (async () => {
          logger.info('Initializing presence cleanup queue...');
          await presenceCleanupQueue.initialize();
        })(),
        (async () => {
          logger.info('Initializing ETA deadline queue...');
          await etaDeadlineQueue.initialize();
        })(),
        (async () => {
          logger.info('Initializing stage ETA deadline queue...');
          await stageEtaDeadlineQueue.initialize();
        })(),
        (async () => {
          logger.info('Initializing board config copy queue...');
          await boardConfigCopyQueue.initialize();
          // Disabled (all workers)
          // boardConfigCopyWorker.start();
        })(),
        (async () => {
          logger.info('Initializing assignment reactivation queue...');
          await assignmentReactivationQueue.initialize();
        })(),
        (async () => {
          logger.info('Initializing ticket reassignment queue...');
          await ticketReassignmentQueue.initialize();
        })(),
        (async () => {
          logger.info('Initializing on-call rotation queue...');
          await onCallRotationQueue.initialize();
        })(),
        (async () => {
          logger.info('Initializing scheduled message queue...');
          await scheduledMessageQueue.initialize();
        })(),
        // Disabled (LLM)
        // (async () => {
        //   logger.info('Initializing team intelligence queue...');
        //   await teamIntelligenceQueue.initialize();
        // })(),
        (async () => {
          logger.info('Initializing email classification queue...');
          await emailClassificationQueue.initialize();
          // A sweep job does nothing but enqueue classification jobs.
          logger.info('Initializing auto-assign sweep queue...');
          await autoAssignSweepQueue.initialize();
        })(),
      ]);

      logger.info('[TEST MODE] All queues initialized');
    } else {
      // Production/Dev: Keep sequential initialization (proven stable)
      await this.initializeDatabase();

      logger.info('Initializing query service schema cache...');
      await GenericFieldRegistry.initialize();

      logger.info('Initializing Redis connection...');
      await redisService.connect();

      await initStorage();

      logger.info('Initializing presence cleanup queue...');
      await presenceCleanupQueue.initialize();

      logger.info('Initializing ETA deadline queue...');
      await etaDeadlineQueue.initialize();

      logger.info('Initializing stage ETA deadline queue...');
      await stageEtaDeadlineQueue.initialize();

      logger.info('Initializing board config copy queue...');
      await boardConfigCopyQueue.initialize();
      // Disabled (all workers)
      // boardConfigCopyWorker.start();

      logger.info('Initializing assignment reactivation queue...');
      await assignmentReactivationQueue.initialize();

      logger.info('Initializing ticket reassignment queue...');
      await ticketReassignmentQueue.initialize();

      logger.info('Initializing on-call rotation queue...');
      await onCallRotationQueue.initialize();

      logger.info('Initializing scheduled message queue...');
      await scheduledMessageQueue.initialize();

      // Disabled (LLM)
      // logger.info('Initializing team intelligence queue...');
      // await teamIntelligenceQueue.initialize();

      logger.info('Initializing email classification queue...');
      await emailClassificationQueue.initialize();

      logger.info('Initializing auto-assign sweep queue...');
      await autoAssignSweepQueue.initialize();

      // Call transcription is producer-only here (lazy queue on enqueue); the consumer
      // runs in the worker process — see ENABLE_CALL_TRANSCRIPTION_WORKER.

      // Producer only — messages are enqueued here at ingest; the worker (a
      // separate process) drains each thread once its debounce window elapses.
      // Disabled (LLM)
      // logger.info('Initializing entity extraction queue...');
      // await entityExtractionQueue.initialize();

      logger.info('Initializing auto draft queue...');
      await autoDraftQueue.initialize();
    }

    logger.info('Initializing automations module (registries + queue producers)...');
    await initializeAutomations();

    // Initialize WebSocket server
    logger.info('Initializing WebSocket server...');
    websocketService.initialize(this.httpServer);
    attachVoiceInputStreamHandler(this.httpServer);

    // Initialize notification service
    logger.info('Initializing notification service...');
    await notificationService.initialize();

    // Initialize scheduled call notification service
    logger.info('Initializing scheduled call notification service...');
    await scheduledCallNotificationService.initialize();

    // Initialize bookmark reminder service
    logger.info('Initializing bookmark reminder service...');
    await bookmarkReminderService.initialize();

    // Ensure default model and tools exist
    await configSyncService.ensureDefaultModelAndTools();

    // Initialize and start model sync queue (Bull-based scheduling)
    // Only run when LiteLLM is configured; otherwise there is nothing to sync
    // and we must not fire requests to LiteLLM (e.g. local `pnpm run dev`).
    // Disabled (LLM)
    // if (config.litellm.apiKey && config.litellm.baseUrl) {
    //   logger.info('Initializing model sync queue...');
    //   await modelSyncQueue.initialize();
    //   await modelSyncQueue.runInitialSync();
    // } else {
    //   logger.info(
    //     'Skipping model sync queue: LITELLM_API_KEY / LITELLM_BASE_URL not configured',
    //   );
    // }

    // Initialize calendar sync queues as PRODUCERS only. The calendar webhook
    // routes live here and must stay here (they are the publicly reachable
    // endpoints Google/Microsoft push to), but the sync work they enqueue is
    // drained by the worker process — see ENABLE_CALENDAR_SYNC_WORKER.
    logger.info('Initializing Microsoft Calendar sync queue (producer)...');
    await microsoftCalendarSyncQueue.initialize();

    logger.info('Initializing Google Calendar sync queue (producer)...');
    await googleCalendarSyncQueue.initialize();

    // Outbound side of the same story: scheduling a call here enqueues a push
    // onto the organizer's calendar, drained by the worker.
    logger.info('Initializing call calendar push queue (producer)...');
    await callCalendarPushQueue.initialize();

    // Initialize unified watch renewal queue (replaces Gmail + Calendar renewal queues)
    logger.info('Initializing unified watch renewal queue...');
    await watchRenewalQueue.initialize();

    logger.info('Initializing warm user registry queue...');
    await warmUserRegistryQueue.initialize();

    // Initialize Superposition client early to fail fast if misconfigured
    logger.info('Initializing Superposition client...');
    try {
      await superpositionClient.initialize();
      logger.info('Superposition client initialized successfully');
    } catch (error) {
      logger.error('Failed to initialize Superposition client:', error);
      logger.warn('Continuing startup without Superposition client...');
    }

    // Y_SWEET_SERVER_TOKEN gates /internal/ysweet/validate and /internal/ysweet/storage-key
    // (the `ysweet-token` login, requireYSweetServerToken, fails closed with 401 if it's empty). A missing
    // token here is silent at request time — every canvas connect, every 10s
    // revalidation poll and every doc storage-key request just 401s — so surface
    // it loudly at boot instead. Warn, don't crash: an empty value is expected in
    // local dev where nothing calls these routes.
    if (!config.ysweet.serverToken) {
      logger.warn(
        'Y_SWEET_SERVER_TOKEN is not set.' +
          'if y-sweet auth validation is enabled in this environment, canvas collaboration will be down.'
      );
    }

    if (config.enableExternalSourceRegistration) {
      try {
        await registerAllExternalSources();
      } catch (error) {
        logger.error('Failed to register external sources:', error);
        logger.warn('Continuing startup without external sources...');
      }
    } else {
      logger.info('Skipping external-source bot registration (ENABLE_EXTERNAL_SOURCE_REGISTRATION=false)');
    }

    // Initialize bot framework
    logger.info('Initializing bot framework...');
    await import('@/bots');

    // Initialize bot processor
    logger.info('Initializing bot processor...');
    const { botProcessor } = await import('@/services/bots');
    await botProcessor.initialize();

    // Initialize unified bot framework
    logger.info('Initializing unified bot framework...');
    initializeBotRegistry(); // Register all bots (internal + external) with unified catalog

    // Vespa queue MUST be initialized before syncing bot users below: each bot User
    // upsert transparently fires the setupUserVespaSync Prisma middleware, which enqueues
    // a user-index job on vespaQueue. If the queue isn't ready the enqueue is swallowed and
    // logged ("Vespa queue not initialized Properly") — sync still succeeds, but the first
    // bots' index jobs are silently dropped. The dependency is invisible at the sync call
    // site (it lives in a Prisma $use hook), so keep these ordered explicitly.
    logger.info('Initializing Vespa queue...');
    const { vespaQueue, vespaBackfillQueue } = await import('@/queues/vespaQueue');
    await vespaQueue.initialize();
    // Backfill producer (backfill + migration) → isolated queues, drained by dedicated backfill worker pods
    await vespaBackfillQueue.initialize();

    const { initWorkflows } = await import('@/workflowsV2/runtime');
    await initWorkflows();

    // Sync bots for all existing workspaces
    const dbClient = DatabaseClient.getInstance();
    const workspaces = await dbClient.workspace.findMany({ select: { id: true } });
    for (const ws of workspaces) {
      await unifiedBotUserService.syncAllBotUsers(ws.id);
    }
    botCatalog.markInitialized();
    logger.info(`Unified bot framework initialized with ${botCatalog.count} bot(s)`);

    // Disabled (LLM)
    // logger.info('Initializing team intelligence queue (producer)...');
    // await teamIntelligenceQueue.initialize();

    logger.info('Initializing data source ingest queue (producer)...');
    const { dataSourceIngestQueue } = await import('@/queues/dataSourceIngestQueue');
    await dataSourceIngestQueue.initialize();

    logger.info('Initializing delayed message queue (producer)...');
    const { delayedMessageQueue } = await import('@/queues/delayedMessageQueue');
    await delayedMessageQueue.initialize();

    // Disabled (LLM)
    // const { radarExecutionQueue, isRadarExecutionEnabled } = await import('@/queues/radarExecutionQueue');
    // if (isRadarExecutionEnabled()) {
    //   logger.info('Initializing radar execution queue (producer)...');
    //   await radarExecutionQueue.initialize();
    // }

    // Disabled (LLM)
    // logger.info('Initializing message classification queue (producer)...');
    // const { messageClassificationQueue } = await import('@/queues/messageClassificationQueue');
    // await messageClassificationQueue.initialize();

    // Disabled (LLM)
    // if (config.decisionEval.enabled) {
    //   logger.info('Initializing decision evaluation queue (producer)...');
    //   await decisionEvaluationQueue.initialize();
    // }

    logger.info('Initializing HEIC rendition queue (producer)...');
    const { heicRenditionQueue } = await import('@/queues/heicRenditionQueue');
    await heicRenditionQueue.initialize();

    if (config.enableTagGenerationPipeline) {
      logger.info('Initializing tag generation pipeline queue (producer)...');
      registerDeskEmailTags(tagGenerationPipeline);
      await tagGenerationPipeline.connectQueue();
    }

    // Nightly automated Slack migration cron (runs only on migration pod)
    // Disabled (all workers)
    // if (config.autoSyncSlackChannel.enabled) {
    //   logger.info('[APP] Starting Slack migration nightly worker...');
    //   await slackMigrationWorker.start();
    // }

    if (this.draining) return;
    this.httpServer.listen(config.port, config.host, () => {
      logger.info(`Server is running on ${config.host}:${config.port} in ${config.env} mode`);
      logger.info('WebSocket server ready for connections');
    });
  }

  public beginDrain(): void { this.draining = true; beginQueueDrain(); }

  public async shutdown(): Promise<void> {
    this.draining = true;
    try {
      // Stop intake and join HTTP + Socket.IO cleanup while DB, Redis and
      // producers remain available. Socket.IO also closes the shared server.
      const httpClosed = new Promise<void>((resolve, reject) => {
        this.httpServer.close(error => {
          if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
          else resolve();
        });
      });
      this.httpServer.closeIdleConnections();
      await Promise.all([websocketService.shutdown(), httpClosed, drainQueues()]);
      await drainHttpHandlers();

      // Close superposition client
      await superpositionClient.close();

      // Close calendar sync queues
      await microsoftCalendarSyncQueue.close();
      await googleCalendarSyncQueue.close();
      await callCalendarPushQueue.close();
      await watchRenewalQueue.close();

      // Close warm user registry queue
      await warmUserRegistryQueue.close();

      // Close presence cleanup queue
      await presenceCleanupQueue.close();

      // Close ETA deadline queue
      await etaDeadlineQueue.close();

      // Close stage ETA deadline queue
      await stageEtaDeadlineQueue.close();

      // Close board config copy queue
      await boardConfigCopyQueue.close();

      // Close assignment reactivation queue
      await assignmentReactivationQueue.close();

      // Close ticket reassignment queue
      await ticketReassignmentQueue.close();

      // Close on-call rotation queue
      await onCallRotationQueue.close();

      // Close auto-assign sweep queue
      await autoAssignSweepQueue.close();

      // Close scheduled message queue
      await scheduledMessageQueue.close();

      // Close email classification queue
      await emailClassificationQueue.close();

      // Close auto draft queue
      await autoDraftQueue.close();

      // Close call transcription queue
      await callTranscriptionQueue.close();

      // Close radar execution producer queue (initialized above when enabled)
      // Disabled (LLM)
      // const { radarExecutionQueue: radarQueue } = await import('@/queues/radarExecutionQueue');
      // await radarQueue.close();

      // Close tag generation pipeline queue
      await tagGenerationPipeline.close();

      const { shutdownWorkflows } = await import('@/workflowsV2/runtime');
      await shutdownWorkflows();

      // Shutdown notification service
      await notificationService.shutdown();

      // Shutdown scheduled call notification service
      await scheduledCallNotificationService.shutdown();

      // Shutdown bookmark reminder service
      await bookmarkReminderService.shutdown();

      await closeQueues();
      await DatabaseClient.disconnect();
      await CommonDatabaseClient.disconnect();
      await redisService.disconnect();

      // Disabled (all workers)
      // // Stop Slack migration nightly worker if running
      // await slackMigrationWorker.stop();

      await shutdownOpenTelemetry();

      logger.info('Application shutdown complete');
    } catch (error) {
      logger.error('Error during shutdown:', error);
      throw error;
    }
  }
}
