import express, { type Application } from 'express';
import { createServer, Server as HttpServer } from 'http';

import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { errorHandler, notFoundHandler } from '@/middleware/errorHandler';
import { DatabaseClient } from '@/database/client';
import { CommonDatabaseClient } from '@/database/commonClient';
// Disabled (Secrets vault) — re-enable together with the route mount below.
// import secretsVaultRoutes from '@/routes/secretsVault';
// Disabled (LLM)
import { configSyncService } from '@/services/configSyncService';
import { websocketService } from '@/services/websocketService';
import { redisService } from '@/services/redisService';
import { superpositionClient } from '@/services/superpositionClient';
import { initializeOpenTelemetry, shutdownOpenTelemetry } from '@/services/otel';
// Side-effect import: boots the self-serve Slack migration workers when RUN_SLACK_MIGRATION_WORKERS
// is set (previously pulled in via the now-removed /api/migration router).
// DISABLED: route removed (/api/migration, /migrate/api/migration); kept for reference. Re-enable by uncommenting.
// Commenting this out stops the self-serve Slack migration workers (RUN_SLACK_MIGRATION_WORKERS) from starting.
// import '@/migration/self-serve';
// Disabled (all workers)
// import { slackMigrationWorker } from '@/workers/slackMigrationWorker';
import { registerAllExternalSources } from '@/integrations/core/externalSourceRegistry';
import { attachVoiceInputStreamHandler } from '@/routes/voiceInputStream';
import { notificationService } from '@/notification-service';
import { scheduledCallNotificationService } from '@/services/scheduledCallNotificationService';
import { bookmarkReminderService } from '@/services/bookmarkReminderService';
// Disabled (LLM)
// import adminBackfillRoutes from '@/routes/adminBackfill';
import { registerDeskEmailTags } from '@/tags';
import { tagGenerationPipeline } from '@/tags/pipeline';
import { initializeAutomations } from '@/automations';
// Disabled (LLM)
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
import { transcriptReadyQueue } from '@/queues/transcriptReadyQueue';
import { autoDraftQueue } from '@/queues/autoDraftQueue';
// Disabled (LLM)
// import { entityExtractionQueue } from '@/queues/entityExtractionQueue';
import { initStorage } from '@/services/storage';

import { GenericFieldRegistry } from '@/services/queryService/genericFieldRegistry';
import { createApp } from '@/framework/createApp';
import { checkNoExpressRoutes } from '@/framework/legacyRoutes';
import { mountApi, mountInternalApi, mountSdkApi } from '@/framework/api';
import { routes } from '@/api/routes';
import { internalRoutes } from '@/api/internal-routes';
import { sdkRoutes } from '@/api/sdk/sdk-routes';
import { encryptResponseBodyMiddleware } from './middleware/decryptionMiddleware';
import { createSdkPublicRouter, createSdkRouter } from '@/api/sdk';
import { leaveSdkBodiesForRoutes } from '@/api/sdk/direct';
import { RETIRED_SDK_VERSIONS, createSdkRetiredRouter } from '@/api/sdk/retired';
import { errorHandler as sdkErrorHandler } from '@/api/sdk/handler';
import { authenticateSdk } from '@/middleware/sdkAuth';
// Disabled (Claw)
// import { proactiveEpisodeQueue } from '@/queues/proactiveEpisodeQueue';
// import { publicChannels, roomAllows, type RoomRef } from '@/services/proactivity/roomScope';
// import { decodeDraftContext, type DraftResult } from '@/services/proactivity/dispatch';


export class App {
  public app: Application;
  public httpServer: HttpServer;

  constructor() {
    // createApp installs the contract gate, what every request gets (security headers, CORS,
    // logging, tenant scope...) and the typed routes; this file only adds the untyped routes.
    this.app = createApp();
    // Every typed route, once: the router tree of src/api over the API table (@xyne/shared).
    mountApi(routes);
    // The internal API's typed routes (`/internal/...`), mounted at the app's root.
    mountInternalApi(internalRoutes);
    this.httpServer = createServer(this.app);
    this.initializeRoutes();
    // Every route is mounted now: there must be no Express route (every route is a typed route).
    checkNoExpressRoutes(this.app);
    this.initializeErrorHandling();
  }

  private initializeRoutes(): void {
    // Every route is a typed route (src/api/routes.ts and src/api/internal-routes.ts, mounted by
    // createApp and the constructor): the contract gate answers 404 to any /api address with no
    // contract, so no Express route is mounted here. The SDK API below is the SDK dispatcher, whose
    // every route runs a typed route.

    // Retired SDK API versions (v1: @xyne/spaces-sdk 0.1.x, v2: 0.2.x) answer 503 whether or
    // not the SDK API is enabled, and before authentication, so an old client always gets the
    // upgrade message rather than a 404 or a 401.
    for (const version of RETIRED_SDK_VERSIONS) {
      this.app.use(`/api/sdk/${version}`, createSdkRetiredRouter(version));
    }

    // Public SDK API. authenticateSdk: the dashboard's session login, which here also takes the
    // session as a Bearer header (browser clients). When disabled, nothing is mounted here.
    // The SSO device flow (/api/sdk/auth/sso), /api/sdk/health and /api/sdk/version are typed
    // routes (api.sdk); the trailing `sdkErrorHandler` gives auth failures the SDK's own envelope.
    if (config.sdk.enabled) {
      // The SDK API's own typed routes (sdkApi): registered for the SDK dispatcher, mounted on no
      // router of the app, so they answer only at /api/sdk/v3/..., behind authenticateSdk.
      mountSdkApi(sdkRoutes);
      // Typed routes parse their own bodies and encrypt their own answers; the SDK API does both
      // for its requests here, as app.ts once did for every route.
      this.app.use(
        '/api/sdk',
        express.json({ limit: '10mb' }),
        express.urlencoded({ extended: true, limit: '10mb' }),
        encryptResponseBodyMiddleware,
        createSdkPublicRouter(),
      );
      // A route with encrypted fields keeps them past the login for its own encryption steps.
      this.app.use('/api/sdk', leaveSdkBodiesForRoutes, authenticateSdk, createSdkRouter(), sdkErrorHandler);
      logger.info('Public SDK API mounted at /api/sdk');
    }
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
          // The agent's transcript-ready work (summary): the webhook only enqueues.
          logger.info('Starting transcript-ready consumer...');
          transcriptReadyQueue.startConsumer();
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

      // The agent's transcript-ready work (summary): consumed here, where it ran before it was
      // queued; the webhook only enqueues.
      logger.info('Starting transcript-ready consumer...');
      transcriptReadyQueue.startConsumer();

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

    // Y_SWEET_SERVER_TOKEN gates /internal/ysweet/validate
    // (the `ysweet-token` login, requireYSweetServerToken, fails closed with 401 if it's empty). A missing
    // token here is silent at request time — every canvas connect, every 10s
    // revalidation poll just 401s — so surface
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

    this.httpServer.listen(config.port, config.host, () => {
      logger.info(`Server is running on ${config.host}:${config.port} in ${config.env} mode`);
      logger.info('WebSocket server ready for connections');
    });
  }

  public async shutdown(): Promise<void> {
    try {
      // Shutdown OpenTelemetry
      await shutdownOpenTelemetry();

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

      await transcriptReadyQueue.close();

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

      await DatabaseClient.disconnect();
      await CommonDatabaseClient.disconnect();
      await redisService.disconnect();

      // Disabled (all workers)
      // // Stop Slack migration nightly worker if running
      // await slackMigrationWorker.stop();

      // Close HTTP server
      this.httpServer.close(() => {
        logger.info('HTTP server closed');
      });

      logger.info('Application shutdown complete');
    } catch (error) {
      logger.error('Error during shutdown:', error);
    }
  }
}
