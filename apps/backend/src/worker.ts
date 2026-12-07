import { beginQueueDrain, drainQueues, closeQueues } from '@/utils/shutdownQueues';
import { config } from 'dotenv'
import { config as appConfig } from '@/config/env'
// Disabled (LLM)
// import { startDoclingSchedulerRole } from '@/services/ingestion/docling/workers/scheduler'
// import { startRuntimeConfigPolling } from '@/services/ingestion/docling/runtime/config'
import { DatabaseClient } from '@/database/client'
import { CommonDatabaseClient } from '@/database/commonClient'
import { describeRejection, logger } from '@/utils/logger'
import { initTextHashKey } from '@/utils/formEntityValueHash'
import { vespaWorker } from './workers/vespaWorker'
import { vespaFileWorker } from './workers/vespaFileWorker'
// import {
//   startDriveImportWorker,
//   closeDriveImportQueue,
// } from '@/services/driveImport/driveImportWorker'
// Disabled (LLM)
// import { messageClassificationQueue } from '@/queues/messageClassificationQueue'
// import { proactiveNudgeWorker } from './workers/proactiveNudgeWorker'
// import { activityClassificationWorkerService } from '@/services/activity/activityClassificationWorkerService'
import { ticketCleanupWorkerService } from '@/services/tickets/descriptionCleaner/ticketCleanupWorkerService'
import { notificationWorker } from '@/notification-service/consumers/notificationWorker'
import { notificationService } from '@/notification-service'
import { redisService } from '@/services/redisService'
import type Bull from 'bull';
import {
  removeRetiredQueues,
  schedulerRedisConfig,
  startPersonalizationSyncQueue,
} from './workers/personalizationSchedule';
import { initializeOpenTelemetry, shutdownOpenTelemetry } from '@/services/otel';
import { callTimeoutWorker } from '@/workers/callTimeoutWorker';
// Disabled (not yet brought up)
// import { callValidationWorker } from '@/workers/callValidationWorker';
import { initializeBotRegistry } from '@/bots/registry';
import { vespaQueue } from '@/queues/vespaQueue';
import { dataSourceIngestionWorker } from '@/workers/dataSourceIngestionWorker';
import { delayedMessageWorker } from '@/workers/delayedMessageWorker';
import { scheduledMessageWorker } from '@/workers/scheduledMessageWorker';
// import { stageEtaDeadlineWorker } from '@/workers/stageEtaDeadlineWorker';
// import { etaDeadlineWorker } from '@/workers/etaDeadlineWorker';
import { emailFetchWorker } from '@/workers/emailFetchWorker';
import { gmailPubSubPullWorker } from '@/workers/gmailPubSubPullWorker';
import { gmailPollWorker } from '@/workers/gmailPollWorker';
import { xStreamSupervisor } from '@/integrations/adapters/social-media/x/streamWorker';
import { googleCalendarSyncQueue } from '@/queues/googleCalendarSyncQueue';
import { microsoftCalendarSyncQueue } from '@/queues/microsoftCalendarSyncQueue';
import { callCalendarPushQueue } from '@/queues/callCalendarPushQueue';
// Disabled (LLM)
// import { teamIntelligenceWorker } from '@/workers/teamIntelligenceWorker';
import { emailClassificationWorker } from '@/workers/emailClassificationWorker';
// import { decisionEvaluationWorker } from '@/workers/decisionEvaluationWorker';
import { emailClassificationQueue } from '@/queues/emailClassificationQueue';
import { autoDraftWorker } from '@/workers/autoDraftWorker';
// Disabled (LLM)
// import { radarExecutionWorker } from '@/workers/radarExecutionWorker';
// import { entityExtractionWorker } from '@/workers/entityExtractionWorker';
// import { aiProvisioningWorker } from '@/workers/aiProvisioningWorker';
import { tagGenerationPipeline, registerDeskEmailTags, DESK_EMAIL_SOURCE_TYPE, enqueueTagVespaRefeed } from '@/tags';
import { emitTagGenerated } from '@/automations/triggers/tag-generated.trigger';
import { socialMediaSyncWorker } from '@/workers/socialMediaSyncWorker';
import { workflowsWorker } from '@/workers/workflowsWorker';
import { conversationalFlowWorker } from '@/workers/conversationalFlowWorker';
// import { callTranscriptionQueue } from '@/queues/callTranscriptionQueue';
// import { heicRenditionQueue } from '@/queues/heicRenditionQueue';
import { videoRenditionQueue } from '@/queues/videoRenditionQueue';
config()

process.on('unhandledRejection', reason => {
  logger.error('WORKER UNHANDLED REJECTION', { error: describeRejection(reason) });
});

process.on('uncaughtException', error => {
  logger.error('WORKER UNCAUGHT EXCEPTION', { error });
});

class WorkerService {
  private isShuttingDown = false
  private personalizationQueue: Bull.Queue | null = null
  private automationTemplateCleanupTimer: NodeJS.Timeout | null = null

  private startup: Promise<void> | undefined;
  constructor() {
    process.on('SIGINT', () => void this.shutdown());
    process.on('SIGTERM', () => void this.shutdown());
  }
  start(): Promise<void> { return this.startup ??= this.initialize(); }
  private async initialize(): Promise<void> {
    try {
      // Initialize metrics
      initializeOpenTelemetry();
      initTextHashKey()

      await DatabaseClient.connect()
      const isCommonDatabaseConnected = await CommonDatabaseClient.connect()
      logger.info('Worker database initialization completed', {
        mainDatabase: 'connected',
        commonDatabase: isCommonDatabaseConnected ? 'connected' : 'unavailable',
      })

      initializeBotRegistry()
      //
      logger.info('Initializing Vespa queue (producer)...')
      await vespaQueue.initialize()

      const vespaEnabled = appConfig.vespaWorkerEnabled
      const vespaFileWorkerEnabled = appConfig.vespaFileWorkerEnabled
      // Disabled (LLM)
      // const activityClassificationEnabled =
      //   appConfig.activityClassificationWorkerEnabled
      const ticketCleanupEnabled = appConfig.ticketCleanupWorkerEnabled
      const notificationWorkerEnabled = appConfig.notificationWorkerEnabled
      const workerSchedulerEnabled = appConfig.workerSchedulerEnabled
      // Disabled (LLM)
      // const proactiveNudgeWorkerEnabled = appConfig.proactiveNudgeWorkerEnabled
      // Disabled (not yet brought up)
      // const callValidationEnabled = appConfig.callValidationWorkerEnabled
      const socialMediaSyncEnabled = appConfig.enableSocialMediaSyncWorker
      const workflowsEnabled = appConfig.workflows.workerEnabled
      // Disabled (LLM)
      // const messageClassificationEnabled = appConfig.messageClassificationEnabled
      const enableNotificationProducer = appConfig.notificationProducerEnabled;

      if (vespaEnabled) {
        await vespaWorker.start()
        if (workerSchedulerEnabled) {
          const redis = schedulerRedisConfig()
          this.personalizationQueue = await startPersonalizationSyncQueue(redis)
          await removeRetiredQueues(redis)
        } else {
          logger.info('Worker scheduler is disabled (ENABLE_WORKER_SCHEDULER=false)')
        }
      }
      else if (notificationWorkerEnabled) {
        logger.info('Starting notification worker service...')
        // Redis connection is required for notification worker checks
        await redisService.connect()

        // Initialize real-time notification service (Producer) for CallTimeoutWorker
        await notificationService.initialize()

        await notificationWorker.startWorker()

        logger.info('Starting call timeout worker service...')
        await callTimeoutWorker.startWorker()
      }

      if (vespaFileWorkerEnabled) {
        await vespaFileWorker.start()
      }

      // Google Drive import worker. When disabled, the API process runs imports
      // in-process as a fallback (see collectionController.uploadFromDriveLink).
      // Disabled (not yet brought up)
      // if (appConfig.enableDriveImportWorker) {
      //   logger.info('Starting Drive import worker...')
      //   startDriveImportWorker()
      // }

      // Async OCR (Docling/LightOn) scheduler roles — fire-and-forget loops.
      // Disabled (LLM)
      // if (appConfig.doclingScheduler.enabled && appConfig.doclingScheduler.role) {
      //   logger.info(
      //     `Starting Docling async OCR scheduler role: ${appConfig.doclingScheduler.role}`,
      //   )
      //   startRuntimeConfigPolling()
      //   void startDoclingSchedulerRole(appConfig.doclingScheduler.role)
      // }

      // Disabled (LLM)
      // if (activityClassificationEnabled) {
      //   logger.info('Starting activity classification worker service...')
      //   await activityClassificationWorkerService.start()
      // }

      if (ticketCleanupEnabled) {
        logger.info('Starting ticket cleanup worker service...')
        await ticketCleanupWorkerService.start()
      }


      // Disabled (LLM)
      // if (proactiveNudgeWorkerEnabled) {
      //   logger.info('Starting proactive nudge worker service...')
      //   await proactiveNudgeWorker.start()
      // }

      // Disabled (not yet brought up)
      // if (callValidationEnabled) {
      //   logger.info('Starting call validation worker service...');
      //   await callValidationWorker.start();
      // }

      if (socialMediaSyncEnabled) {
        logger.info('Initializing email classification queue (producer)...');
        await emailClassificationQueue.initialize();
        logger.info('Starting social media review sync worker...');
        socialMediaSyncWorker.start();
      }

      if (workflowsEnabled) {
        logger.info('Starting workflows worker...');
        await workflowsWorker.start();
      }

      if (appConfig.workflows.conversationalFlow.workerEnabled) {
        logger.info('Starting conversations worker...');
        await conversationalFlowWorker.start();
      }
      // LLM auto-tagging of messages (message act + thread type). The API process enqueues,
      // this worker consumes. Both sides call initialize(), which no-ops when the flag is
      // off — so with it off nothing is produced either, and no backlog builds up.
      // Disabled (LLM)
      // if (messageClassificationEnabled) {
      //   logger.info('Starting message classification worker service...')
      //   await messageClassificationQueue.initialize()
      //   messageClassificationQueue.startProcessing()
      // }
      // Runs the comparisons decisions queue with the other engines.
      // Disabled (LLM)
      // if (appConfig.decisionEval.enabled) {
      //   logger.info('Starting decision evaluation worker...');
      //   await decisionEvaluationWorker.start();
      // }

      // Disabled (not yet brought up)
      // logger.info('Initializing scheduled message queue...');
      // const { scheduledMessageQueue } = await import('@/queues/scheduledMessageQueue');
      // await scheduledMessageQueue.initialize();

      // Initialize recording cleanup queue (daily cron to delete expired recordings)
      // Disabled (not yet brought up)
      // logger.info('Initializing recording cleanup queue...');
      // const { recordingCleanupQueue } = await import('@/queues/recordingCleanupQueue');
      // await recordingCleanupQueue.initialize();

      // Google Meet's own transcripts for opted-in organisers' meetings (every minute).
      if (appConfig.meetTranscripts.enabled) {
        logger.info('Initializing Meet transcript queue...');
        const { meetTranscriptQueue } = await import('@/queues/meetTranscriptQueue');
        await meetTranscriptQueue.initialize();
      }

      // HLS → MP4 stitch worker. Queue-based and CPU/disk-heavy (ffmpeg), so it
      // is isolated behind its own flag (off by default): only a worker deployment that sets
      // ENABLE_STITCH_WORKER consumes. The API never consumes (enqueue is producer-only).
      if (appConfig.enableStitchWorker) {
        logger.info('Starting recording stitch worker...');
        const { stitchWorker } = await import('@/workers/stitchWorker');
        stitchWorker.start();
      }

      // Ozonetel call-recording transcription consumer. Holds a Bull job for up to ~45 min
      // while the Python agent works, so it runs only on pods with this flag set.
      // Disabled (not yet brought up)
      // if (appConfig.enableCallTranscriptionWorker) {
      //   logger.info('Starting call transcription worker...');
      //   callTranscriptionQueue.startConsumer();
      // }

      // HEIC → WebP renditions. Always consumed here: the decode runs on a
      // worker_threads pool
      // Disabled (not yet brought up)
      // logger.info('Starting HEIC rendition worker...');
      // await heicRenditionQueue.initialize();
      // heicRenditionQueue.startProcessing();

      // Compatible video renditions (ffmpeg H.264 SDR). CPU-heavy and needs the
      // ffmpeg binary, so opt-in per deployment like the stitch worker.
      if (appConfig.enableVideoRenditionWorker) {
        logger.info('Starting video rendition worker...');
        await videoRenditionQueue.initialize();
        videoRenditionQueue.startProcessing();
      }

      if (appConfig.enableScheduledMessageWorker) {
        logger.info('Initializing notification service for scheduled message worker...');
        await notificationService.initialize();
        logger.info('Starting scheduled message worker...');
        await scheduledMessageWorker.start();
      }

      // Disabled (not yet brought up)
      // if (appConfig.enableStageEtaDeadlineWorker) {
      //   logger.info('Starting stage ETA deadline worker...');
      //   await stageEtaDeadlineWorker.start();
      // }

      // Disabled (not yet brought up)
      // if (appConfig.enableEtaDeadlineWorker) {
      //   logger.info('Starting ETA deadline worker...');
      //   await etaDeadlineWorker.start();
      // }

      if (appConfig.enableAutomationWorker) {
        logger.info('Initializing notification service for automation worker...');
        await notificationService.initialize();
        logger.info('Initializing automations module...');
        const { initializeAutomations } = await import('@/automations');
        await initializeAutomations();
        const { automationWorker } = await import('@/automations/queue/automation.worker');
        logger.info('Starting automation run worker...');
        await automationWorker.start();
        const { automationScheduleWorker } = await import(
          '@/automations/queue/automation-schedule.worker'
        );
        logger.info('Starting automation schedule worker...');
        await automationScheduleWorker.start();

        const { deskLabelBackfillWorker } = await import(
          '@/automations/queue/desk-label-backfill.worker'
        );
        logger.info('Starting desk auto-label backfill worker...');
        await deskLabelBackfillWorker.start();

        // Disabled (deletes objects from the chat-documents bucket; the worker SA has no delete grant)
        // const { cleanupUnreferencedAutomationTemplates } = await import(
        //   '@/automations/services/automation-template.service'
        // );
        // const cleanupTemplates = (): void => {
        //   void cleanupUnreferencedAutomationTemplates()
        //     .then((removed) => {
        //       if (removed > 0) {
        //         logger.info(`[automations] Cleaned up ${removed} unreferenced templates`);
        //       }
        //     })
        //     .catch((error) => logger.error('[automations] Template cleanup failed', error));
        // };
        // cleanupTemplates();
        // this.automationTemplateCleanupTimer = setInterval(cleanupTemplates, 60 * 60 * 1000);
        // this.automationTemplateCleanupTimer.unref();
      }

      if (appConfig.enableEmailFetchWorker) {
        logger.info('Initializing notification service for email refetch worker...');
        await notificationService.initialize();
        logger.info('Starting email refetch worker...');
        await emailFetchWorker.start();
      }

      // Gmail notifications over Pub/Sub StreamingPull (no public push endpoint).
      if (appConfig.enableGmailPullWorker) {
        if (appConfig.google.pubsubDeliveryMode === 'pull') {
          logger.info('Initializing notification service for Gmail pull worker...');
          await notificationService.initialize();
          logger.info('Starting Gmail Pub/Sub pull worker...');
          await gmailPubSubPullWorker.start();
        } else {
          logger.warn(`ENABLE_GMAIL_PULL_WORKER is set but GOOGLE_PUBSUB_DELIVERY_MODE is ${appConfig.google.pubsubDeliveryMode}; not starting the Gmail pull worker`);
        }
      }

      // Gmail polled over the Gmail API (no Pub/Sub).
      if (appConfig.enableGmailPollWorker) {
        if (appConfig.google.pubsubDeliveryMode === 'poll') {
          logger.info('Initializing notification service for Gmail poll worker...');
          await notificationService.initialize();
          logger.info('Starting Gmail poll worker...');
          await gmailPollWorker.start();
        } else {
          logger.warn(`ENABLE_GMAIL_POLL_WORKER is set but GOOGLE_PUBSUB_DELIVERY_MODE is ${appConfig.google.pubsubDeliveryMode}; not starting the Gmail poll worker`);
        }
      }

      // X activity streams: one leased reader per tenant X app.
      if (appConfig.enableXStreamWorker) {
        logger.info('Starting X activity stream supervisor...');
        await xStreamSupervisor.start();
      }

      // Calendar sync consumers. The API owns the Google/Microsoft webhook
      // endpoints and only enqueues; the paging, upserts and cursor bookkeeping
      // run here so a webhook burst never lands on the request path.
      if (appConfig.enableCalendarSyncWorker) {
        logger.info('Starting Google Calendar sync worker...');
        await googleCalendarSyncQueue.startProcessing();

        logger.info('Starting Microsoft Calendar sync worker...');
        await microsoftCalendarSyncQueue.startProcessing();

        logger.info('Starting call calendar push worker...');
        await callCalendarPushQueue.startProcessing();
      } else {
        logger.info('Calendar sync worker is disabled (ENABLE_CALENDAR_SYNC_WORKER=false)');
      }

      // Disabled (LLM)
      // if (appConfig.enableTeamIntelligenceWorker) {
      //   logger.info('Starting team intelligence worker...');
      //   await teamIntelligenceWorker.start();
      // }

      if (appConfig.enableEmailClassificationWorker) {
        logger.info('Starting email classification worker...');
        await emailClassificationWorker.start();
      }

      // Disabled (LLM)
      // if (appConfig.radar.enabled) {
      //   logger.info('Starting radar execution worker...');
      //   // Guarded, unlike its neighbours: an unguarded throw reaches the outer
      //   // catch, which exits the process — taking unrelated workers down with
      //   // a dark-launched feature none of them depend on.
      //   try {
      //     await radarExecutionWorker.start();
      //   } catch (error) {
      //     logger.error(
      //       '[RADAR-EXECUTION-WORKER] Failed to start; continuing without it',
      //       error,
      //     );
      //   }
      // }

      // Disabled (LLM)
      // if (appConfig.enableAiProvisioningWorker) {
      //   logger.info('Starting AI provisioning worker...');
      //   await aiProvisioningWorker.start();
      // }

      logger.info('Starting auto draft worker...');
      await autoDraftWorker.start();

      // Disabled (LLM)
      // if (appConfig.entityExtraction.enabled) {
      //   logger.info('Starting entity extraction worker...');
      //   await entityExtractionWorker.start();
      // } else {
      //   logger.info('Entity extraction is disabled; skipping worker startup');
      // }

      if (appConfig.enableTagGenerationPipeline) {
        logger.info('Initializing tag generation pipeline...');
        registerDeskEmailTags(tagGenerationPipeline);
        await tagGenerationPipeline.initialize();
      
        tagGenerationPipeline.onCompleted(DESK_EMAIL_SOURCE_TYPE, (result) => {
          void enqueueTagVespaRefeed(DESK_EMAIL_SOURCE_TYPE, result.sourceId);
          logger.info(`Tag generation completed for sourceId=${result.sourceId}, emitting tagGenerated event...`);
          void emitTagGenerated({
            sourceId: result.sourceId,
            sourceType: result.sourceType,
            tags: result.tags.map(t => ({ category: t.tagCategory, tag: t.tag, reason: t.reason ?? null })),
          });
        });
      }

      const dataSourceIngestionWorkerEnabled = appConfig.dataSourceIngestionWorkerEnabled;
      if (dataSourceIngestionWorkerEnabled) {
        logger.info('Starting data source ingestion worker...');
        await dataSourceIngestionWorker.start();
      }

      const delayedMessageWorkerEnabled = appConfig.enableDelayedMessageWorker;
      if (delayedMessageWorkerEnabled) {
        logger.info('Starting delayed message worker...');
        await delayedMessageWorker.start();
        await delayedMessageWorker.reenqueuePendingMessages();
      }

      if (enableNotificationProducer) {
        logger.info('Starting notification producer for real-time notifications...');
        await notificationService.initialize();
      }


    } catch (error) {
      logger.error('Failed to start worker service:', error)
      process.exit(1)
    }
  }

  async shutdown(): Promise<void> {
    if (this.isShuttingDown) {
      logger.info('Shutdown already in progress, ignoring duplicate signal')
      return
    }
    this.isShuttingDown = true
    beginQueueDrain();

    const deadline = setTimeout(() => {
      logger.error('Worker shutdown deadline exceeded; unfinished jobs require recovery');
      process.exit(1);
    }, 55_000);
    try {
      await this.startup;
      logger.info('Shutting down worker service...')
      if (this.automationTemplateCleanupTimer) {
        clearInterval(this.automationTemplateCleanupTimer)
        this.automationTemplateCleanupTimer = null
      }
      // Non-Bull intake stops concurrently with queue intake. Do not await one
      // role before telling the others to stop claiming work.
      await Promise.all([
        drainQueues(),
        socialMediaSyncWorker.stop(),
        gmailPubSubPullWorker.shutdown(),
        appConfig.enableXStreamWorker ? xStreamSupervisor.stop() : Promise.resolve(),
      ]);
      const vespaEnabled = appConfig.vespaWorkerEnabled
      const vespaFileWorkerEnabled = appConfig.vespaFileWorkerEnabled
      // Disabled (LLM)
      // const activityClassificationEnabled =
      //   appConfig.activityClassificationWorkerEnabled
      const ticketCleanupEnabled = appConfig.ticketCleanupWorkerEnabled
      const notificationWorkerEnabled = appConfig.notificationWorkerEnabled
      // Disabled (LLM)
      // const proactiveNudgeWorkerEnabled = appConfig.proactiveNudgeWorkerEnabled
      // Disabled (not yet brought up)
      // const callValidationEnabled = appConfig.callValidationWorkerEnabled
      const socialMediaSyncEnabled = appConfig.enableSocialMediaSyncWorker
      const workflowsEnabled = appConfig.workflows.workerEnabled
      // Disabled (LLM)
      // const messageClassificationEnabled = appConfig.messageClassificationEnabled

      if (vespaEnabled) {
        await vespaWorker.shutdown()
        if (this.personalizationQueue) {
          await this.personalizationQueue.close()
          this.personalizationQueue = null
        }
      }
      else if (notificationWorkerEnabled) {
        await notificationWorker.shutdown()
        await callTimeoutWorker.shutdown()
      }

      if (vespaFileWorkerEnabled) {
        await vespaFileWorker.shutdown()
      }
      // if (appConfig.enableDriveImportWorker) {
      //   await closeDriveImportQueue()
      // }
      // Disabled (LLM)
      // if (activityClassificationEnabled) {
      //   await activityClassificationWorkerService.stop()
      // }
      if (ticketCleanupEnabled) {
        await ticketCleanupWorkerService.stop()
      }

      // Disabled (LLM)
      // if (proactiveNudgeWorkerEnabled) {
      //   await proactiveNudgeWorker.shutdown()
      // }

      // Disabled (not yet brought up)
      // if (callValidationEnabled) {
      //   await callValidationWorker.stop();
      // }

      if (socialMediaSyncEnabled) {
        await socialMediaSyncWorker.stop();
        if (!appConfig.enableEmailClassificationWorker) {
          await emailClassificationQueue.close();
        }
      }
      // Disabled (LLM)
      // if (messageClassificationEnabled) {
      //   await messageClassificationQueue.shutdown()
      // }
      // Disabled (LLM)
      // if (appConfig.decisionEval.enabled) {
      //   await decisionEvaluationWorker.shutdown();
      // }

      if (appConfig.workflows.conversationalFlow.workerEnabled) {
        await conversationalFlowWorker.stop()
      }

      if (workflowsEnabled) {
        await workflowsWorker.stop()
        const { shutdownWorkflows } = await import('@/workflowsV2/runtime')
        await shutdownWorkflows()
      }

      // Disabled (not yet brought up)
      // await heicRenditionQueue.shutdown();

      if (appConfig.enableScheduledMessageWorker) {
        await scheduledMessageWorker.shutdown();
      }

      // Disabled (not yet brought up)
      // if (appConfig.enableStageEtaDeadlineWorker) {
      //   await stageEtaDeadlineWorker.shutdown();
      // }

      // Disabled (not yet brought up)
      // if (appConfig.enableEtaDeadlineWorker) {
      //   await etaDeadlineWorker.shutdown();
      // }

      if (appConfig.enableEmailFetchWorker) {
        await emailFetchWorker.shutdown();
      }

      await gmailPubSubPullWorker.shutdown();
      await gmailPollWorker.shutdown();

      if (appConfig.enableXStreamWorker) {
        await xStreamSupervisor.stop();
      }

      if (appConfig.meetTranscripts.enabled) {
        const { meetTranscriptQueue } = await import('@/queues/meetTranscriptQueue');
        await meetTranscriptQueue.close();
      }

      if (appConfig.enableCalendarSyncWorker) {
        await googleCalendarSyncQueue.close();
        await microsoftCalendarSyncQueue.close();
        await callCalendarPushQueue.close();
      }

      // Disabled (LLM)
      // if (appConfig.enableTeamIntelligenceWorker) {
      //   await teamIntelligenceWorker.shutdown();
      // }

      if (appConfig.enableEmailClassificationWorker) {
        await emailClassificationWorker.shutdown();
      }

      // Disabled (not yet brought up)
      // if (appConfig.enableCallTranscriptionWorker) {
      //   await callTranscriptionQueue.close();
      // }

      // Disabled (LLM)
      // if (appConfig.radar.enabled) {
      //   await radarExecutionWorker.shutdown();
      // }

      // Disabled (LLM)
      // if (appConfig.enableAiProvisioningWorker) {
      //   await aiProvisioningWorker.shutdown();
      // }

      if (appConfig.enableAutomationWorker) {
        const { deskLabelBackfillWorker } = await import(
          '@/automations/queue/desk-label-backfill.worker'
        );
        await deskLabelBackfillWorker.shutdown();
      }

      await autoDraftWorker.shutdown();

      if (appConfig.enableTagGenerationPipeline) {
        await tagGenerationPipeline.close();
      }

      const dataSourceIngestionWorkerEnabled = appConfig.dataSourceIngestionWorkerEnabled;
      if (dataSourceIngestionWorkerEnabled) {
        await dataSourceIngestionWorker.shutdown();
      }

      const delayedMessageWorkerEnabled = appConfig.enableDelayedMessageWorker;
      if (delayedMessageWorkerEnabled) {
        await delayedMessageWorker.shutdown();
      }

      await notificationService.shutdown();
      await closeQueues();
      await redisService.disconnect();
      await DatabaseClient.disconnect()
      await CommonDatabaseClient.disconnect()

      await shutdownOpenTelemetry();

      clearTimeout(deadline);
      logger.info('Worker service shutdown complete')
      process.exit(0)
    } catch (error) {
      logger.error('Error during worker shutdown:', error)
      process.exit(1)
    }
  }
}

const worker = new WorkerService()
worker.start()
