import type { Application } from 'express';
import { createServer, Server as HttpServer } from 'http';

import { config } from '@/config/env';
import '@/queues/jobScopeHooks';
import { scopeSigningKey } from '@/services/encryption/scopeToken';
import { logger } from '@/utils/logger';
import { errorHandler, notFoundHandler } from '@/middleware/errorHandler';
import { DatabaseClient } from '@/database/client';
import { restoreCronSchedulesInEveryWorkspaceData, syncBotUsersInEveryWorkspaceData } from '@/bypassAcl/appCoreServices';
import { CommonDatabaseClient } from '@/database/commonClient';
// Disabled (LLM)
import { configSyncService } from '@/services/configSyncService';
import { websocketService } from '@/services/websocketService';
import { redisService } from '@/services/redisService';
import { superpositionClient } from '@/services/superpositionClient';
import { initializeOpenTelemetry, shutdownOpenTelemetry } from '@/services/otel';
import { registerQueueMetrics } from '@/services/otel/queueMetrics';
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
import { botCatalog } from '@/bots/unified/index.js';
// Disabled (LLM)
import { presenceCleanupQueue } from '@/queues/presenceCleanupQueue';
import { microsoftCalendarSyncQueue } from '@/queues/microsoftCalendarSyncQueue';
import { googleCalendarSyncQueue } from '@/queues/googleCalendarSyncQueue';
import { callCalendarPushQueue } from '@/queues/callCalendarPushQueue';
// Disabled (LLM)
// import { decisionEvaluationQueue } from '@/queues/decisionEvaluationQueue';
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
import { assignmentDrainQueue } from '@/queues/assignmentDrainQueue';
import { scheduledMessageQueue } from '@/queues/scheduledMessageQueue';
// Disabled (LLM)
// import { teamIntelligenceQueue } from '@/team-intelligence/queue';
import { emailClassificationQueue } from '@/queues/emailClassificationQueue';
import { callTranscriptionQueue } from '@/queues/callTranscriptionQueue';
import { transcriptReadyQueue } from '@/queues/transcriptReadyQueue';
import { autoDraftQueue } from '@/queues/autoDraftQueue';
import { initStorage } from '@/services/storage';

import { GenericFieldRegistry } from '@/services/queryService/genericFieldRegistry';
import { createApp } from '@/framework/createApp';
import { checkNoExpressRoutes } from '@/framework/legacyRoutes';
import { checkRequestRules, mountApi, mountInternalApi } from '@/framework/api';
import { routes } from '@/api/routes';
import { internalRoutes } from '@/api/internal-routes';
// Disabled (SDK)
// import { mountSdkRoutes } from '@/api/sdk';
// Disabled (Claw)
// import { proactiveEpisodeQueue } from '@/queues/proactiveEpisodeQueue';
// import { publicChannels, roomAllows, type RoomRef } from '@/services/proactivity/roomScope';
// import { decodeDraftContext, type DraftResult } from '@/services/proactivity/dispatch';


export class App {
  public app: Application;
  public httpServer: HttpServer;
  /** Closes the sweep ticks started in initialize (each loaded only when its flag is on). */
  private sweepClosers: Array<() => Promise<void>> = [];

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
    // contract, so no Express route is mounted here.
    //
    // The public SDK API (/api/sdk/v3/...), when it is on: its own routes and its copies of product
    // routes, each a typed route with the SDK API's login and error envelope (api/sdk/direct.ts),
    // mounted after the API's routes, which its copies are made from. Its SSO device flow, /health,
    // /version and the retired versions' endpoints are routes of the API (api.sdk, api.sdkRetired).
    // Disabled (SDK): no SDK route is mounted, whatever SDK_API_ENABLED says (see `sdk` in api/routes.ts).
    // if (config.sdk.enabled) {
    //   mountSdkRoutes();
    //   logger.info('Public SDK API mounted at /api/sdk/v3');
    // }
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
      // The backend signs the scope token every internal service call carries, and every queued job's
      // (workers carry their jobs' tokens and hold no key, so only this deployment needs it).
      if (!scopeSigningKey()) {
        throw new Error('TOKEN_SIGNING_KEY is not set');
      }
      // Every mounted typed route has its client manifest rule (loaded by connect): logs the list of
      // routes the manifest misses; boot goes on and only those routes are refused.
      await checkRequestRules();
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
    registerQueueMetrics();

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
          logger.info('Initializing assignment drain queue...');
          await assignmentDrainQueue.initialize();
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

      logger.info('Initializing assignment drain queue...');
      await assignmentDrainQueue.initialize();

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

    // Ensure default tools, groups and resources exist
    await configSyncService.ensureDefaults();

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

    // Sweeps and polls whose per-row work needs a scope token: the tick runs here and queues one
    // job per row from the row's workspace; the worker runs those jobs (worker.ts, same flags).
    if (config.meetBot.enabled) {
      // Xyne Automatic takes the notes instead of Meet's own transcripts. Its whole pass runs here.
      logger.info('Initializing Meet bot pass...');
      const { meetBotQueue } = await import('@/queues/meetBotQueue');
      await meetBotQueue.initialize();
      this.sweepClosers.push(() => meetBotQueue.close());
    } else if (config.meetTranscripts.enabled) {
      logger.info('Initializing Meet transcript pass...');
      const { meetTranscriptQueue } = await import('@/queues/meetTranscriptQueue');
      await meetTranscriptQueue.initialize();
      this.sweepClosers.push(() => meetTranscriptQueue.close());
    }
    if (config.enableGmailPollWorker && config.google.pubsubDeliveryMode === 'poll') {
      logger.info('Starting Gmail poll tick...');
      const { gmailPollWorker } = await import('@/workers/gmailPollWorker');
      await gmailPollWorker.startTick();
      this.sweepClosers.push(() => gmailPollWorker.shutdown());
    }
    if (config.workerSchedulerEnabled) {
      logger.info('Scheduling personalization sync sweep...');
      const { schedulerRedisConfig, startPersonalizationSyncQueue } = await import('@/workers/personalizationSchedule');
      const personalizationSyncQueue = await startPersonalizationSyncQueue(schedulerRedisConfig());
      this.sweepClosers.push(() => personalizationSyncQueue.close());
    }
    // Gmail notifications over Pub/Sub StreamingPull (no public push endpoint), handled here like the push
    // route's: each ingest runs in the mailbox's workspace, and its follow-up jobs are queued from there.
    if (config.enableGmailPullWorker) {
      if (config.google.pubsubDeliveryMode === 'pull') {
        logger.info('Starting Gmail Pub/Sub pull subscriber...');
        const { gmailPubSubPullWorker } = await import('@/workers/gmailPubSubPullWorker');
        await gmailPubSubPullWorker.start();
        this.sweepClosers.push(() => gmailPubSubPullWorker.shutdown());
      } else {
        logger.warn(`ENABLE_GMAIL_PULL_WORKER is set but GOOGLE_PUBSUB_DELIVERY_MODE is ${config.google.pubsubDeliveryMode}; not starting the Gmail pull subscriber`);
      }
    }

    // Initialize Superposition client early to fail fast if misconfigured
    logger.info('Initializing Superposition client...');
    try {
      await superpositionClient.initialize();
      logger.info('Superposition client initialized successfully');
    } catch (error) {
      logger.error('Failed to initialize Superposition client:', error);
      logger.warn('Continuing startup without Superposition client...');
    }

    // Y_SWEET_SERVICE_PUBLIC_KEYS gates /internal/ysweet/validate
    // (the `ysweet-token` login, requireYSweetServerToken, fails closed with 401 without one). A missing
    // value here is silent at request time — every canvas connect, every 10s
    // revalidation poll just 401s — so surface
    // it loudly at boot instead. Warn, don't crash: an empty value is expected in
    // local dev where nothing calls these routes.
    if (!config.ysweet.servicePublicKeys) {
      logger.warn(
        'Y_SWEET_SERVICE_PUBLIC_KEYS is not set. ' +
          'if y-sweet auth validation is enabled in this environment, canvas collaboration will be down.'
      );
    }
    if (!config.ysweet.backendPrivateKey) {
      logger.warn('Y_SWEET_BACKEND_PRIVATE_KEY is not set. Canvases will not open: the backend cannot call y-sweet.');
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

    // Sync bots for all existing workspaces, each inside its own workspace scope (service actor).
    // A workspace that fails is logged and skipped.
    await syncBotUsersInEveryWorkspaceData();
    botCatalog.markInitialized();
    logger.info(`Unified bot framework initialized with ${botCatalog.count} bot(s)`);

    // Disabled (LLM)
    // logger.info('Initializing team intelligence queue (producer)...');
    // await teamIntelligenceQueue.initialize();

    logger.info('Initializing delayed message queue (producer)...');
    const { delayedMessageQueue } = await import('@/queues/delayedMessageQueue');
    await delayedMessageQueue.initialize();

    await this.startJobQueuingLoops();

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

    // Jobs queued before jobs carried scope tokens get theirs, in the background (remove one release after deploy).
    if (scopeSigningKey()) {
      const { backfillJobScopes } = await import('@/queues/scopeBackfill');
      void backfillJobScopes();
    }

    this.httpServer.listen(config.port, config.host, () => {
      logger.info(`Server is running on ${config.host}:${config.port} in ${config.env} mode`);
      logger.info('WebSocket server ready for connections');
    });
  }

  /**
   * Loops that run outside any queued job and queue jobs (each behind the flag that started it in the worker). They
   * run here, not in the worker: a job's scope token is signed only where TOKEN_SIGNING_KEY is, for the workspace the
   * work is in, and a worker outside a job has no token to queue under. Each loop works one workspace at a time,
   * inside that workspace's scope, so what it queues is signed for that workspace. Their consumers stay in the worker.
   */
  private async startJobQueuingLoops(): Promise<void> {
    // Cron workflow schedules, re-registered from postgres on boot (ENABLE_WORKFLOWS_WORKER).
    if (config.workflows.workerEnabled) {
      logger.info('Restoring cron workflow schedules...');
      void restoreCronSchedulesInEveryWorkspaceData();
    }

    // Pending delayed messages, queued again after a restart (ENABLE_DELAYED_MESSAGE_WORKER).
    if (config.enableDelayedMessageWorker) {
      logger.info('Re-enqueuing pending delayed messages...');
      const { delayedMessageWorker } = await import('@/workers/delayedMessageWorker');
      void delayedMessageWorker
        .reenqueuePendingMessages()
        .catch((error) => logger.error('[DelayedMessageWorker] Re-enqueue of pending messages failed', error));
      const { closeDelayedMessageQueue } = await import('@/bypassAcl/workerServices');
      this.sweepClosers.push(() => closeDelayedMessageQueue());
    }

    // Social media review polls and App Store reply reconciliation (ENABLE_SOCIAL_MEDIA_SYNC_WORKER): each ingest
    // queues its follow-up jobs (indexing, email classification).
    if (config.enableSocialMediaSyncWorker) {
      logger.info('Starting social media review sync...');
      const { socialMediaSyncWorker } = await import('@/workers/socialMediaSyncWorker');
      socialMediaSyncWorker.start();
      this.sweepClosers.push(async () => socialMediaSyncWorker.stop());
    }

    // X activity streams, one leased reader per tenant X app (ENABLE_X_STREAM_WORKER): each event is ingested in its
    // source's workspace.
    if (config.enableXStreamWorker) {
      logger.info('Starting X activity stream supervisor...');
      const { xStreamSupervisor } = await import('@/integrations/adapters/social-media/x/streamWorker');
      await xStreamSupervisor.start();
      this.sweepClosers.push(() => xStreamSupervisor.stop());
    }

    // Active calls checked against LiveKit (ENABLE_CALL_VALIDATION_WORKER): ending a stale recurring instance
    // schedules the next instance's reminder jobs.
    if (config.callValidationWorkerEnabled) {
      logger.info('Starting call validation...');
      const { callValidationWorker } = await import('@/workers/callValidationWorker');
      void callValidationWorker.start();
      this.sweepClosers.push(async () => callValidationWorker.stop());
    }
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
      for (const close of this.sweepClosers.splice(0)) await close();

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

      await assignmentDrainQueue.close();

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
