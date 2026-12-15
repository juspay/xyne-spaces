import { Prisma } from '@prisma/client';
import { CallOrigin } from '@xyne/shared';
import { repositories } from '@/database/repositories';
import { db } from '@/database/client';
import { noteTakerCallRepository } from '@/database/repositories/noteTakerCallRepository';
import { logger } from '@/utils/logger';
import { vespaQueue } from '@/queues/vespaQueue';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { acquireLock, keepLockAlive, releaseLock } from '@/utils/distributedLock';
import {
  SealedSummaryFailedError,
  sealedTranscriptInput,
  sealedTranscriptNumberedPlaceholder,
  sealedTranscriptPlaceholder,
  transcriptService,
  type SealedTranscript,
  type TranscriptEntry,
} from '@/services/transcriptService';
import type { SummaryModelType } from '@/services/callLlmRetry';
import { isGatewayLlmEnabled } from '@/services/callAi/gatewayLlm';
import { runWithDekPassthrough } from '@/services/encryption';
import {
  callDocumentService,
  INITIAL_DETAILED_SUMMARY_CANVAS_VERSION,
  numberTranscriptSegments,
  type CitationContext,
  type SealedSummaryInput,
  type SummaryMarkedItem,
} from '@/services/callDocumentService';
import { findExistingDetailedSummaryCanvas } from '@/services/canvasService';
import { logDetailedSummaryFailed } from '@/services/detailedSummaryFailureLog';
import { canvasAuthService } from '@/services/canvasAuthService';
import { unifiedBotUserService } from '@/bots/unified/services/unified-bot-user-service.js';
import { tagRepository } from '@/database/repositories/tagRepository';
import { callLabelService } from '@/services/callLabelService';
import {
  TagMethod,
  EntityUserAccess,
  NotificationType,
  ActivityClassification,
} from '@xyne/shared';
import { recordingSharingService } from '@/services/recordingSharingService';
import { callSubject, isRecording } from '@/utils/callTypeUtils';
import { isTranscriptUnlinked } from '@/utils/transcriptUnlink';
import { notificationService } from '@/services/notificationService';
import { activityService } from '@/services/activity/activityService';
import { mergeRecordingSummaryMarkedItems } from '@xyne/transform';
import type { CanvasBlobEnvelope } from '@/services/encryption';
import { emitCallSummaryReadyToApp } from '@/services/callSummaryAppEventService';
import type { DbCall } from '@/database/db';
import type { MeetChatReport } from '@/queues/transcriptReadyQueue';

// Activity.actorAction for "the AI summary for this recording is ready".
// Rendered by the dashboard's RecordingSummaryActivity.
const RECORDING_SUMMARY_READY_ACTION = 'recording_summary_ready';

interface DetailedSummaryCanvasResult {
  canvasId: string;
  summaryTemplateId: string;
  markedItems: SummaryMarkedItem[];
  // The untouched model output of a bot-created call's template summary; a blob when sealed.
  rawSummary?: string | CanvasBlobEnvelope;
}

/**
 * NOTE_TAKER (HEADLESS / "Xyne Oats") call transcript pipeline.
 *
 * Entry points: transcriptionAgentController.transcriptReadyAnswer and
 * livekitWebhookController's room_finished reconcile fallback route
 * NOTE_TAKER calls here directly, before any channel/message-based logic runs.
 * Note-taker calls never have a channel and never have a message/conversation
 * — this file owns the whole path and must NEVER create or post a message
 * anywhere, and no LLM operation here posts anything anywhere by default. It
 * only:
 *   - uploads the formatted transcript directly to storage and persists the
 *     path onto the Call record (no message, no conversation, no
 *     MessageAttachment — nothing else reads or renders one for note-taker calls),
 *   - generates the AI summary and saves it directly on the Call record,
 *   - generates the detailed summary canvas and stores its id on
 *     Call.metadata.detailedSummaryCanvasId (same pattern as notesCanvasId) —
 *     the canvas is created/updated but never posted anywhere,
 *   - generates topical labels and stores them as generic Tag rows, with the
 *     resulting tag ids saved on Call.labels,
 *   - generates key decisions/action items (each anchored to a transcript
 *     timestamp) and stores them directly on Call.markedItems,
 *   - queues Vespa search indexing for the transcript.
 *
 * Dedup: the agent's transcript-ready webhook fires twice per call (initial +
 * post-STT-drain), and the room_finished reconcile fallback can also race it.
 * Rather than a MessageAttachment purely to track this, the raw transcript's
 * entry count already processed is stashed on Call.metadata.transcriptEntryCount
 * (mirroring detailedSummaryCanvasId) and checked once at the top of
 * processTranscript — a second run with no new entries is a cheap no-op.
 */
function sealedSummaryInput(call: DbCall, sealedTranscript: SealedTranscript): SealedSummaryInput {
  return {
    workspaceId: call.workspaceId,
    transcript: sealedTranscriptInput(sealedTranscript),
    segmentCount: sealedTranscript.stats.segmentCount ?? sealedTranscript.stats.entryCount,
  };
}

class NoteTakerTranscriptService {
  async processTranscript(call: DbCall, hasTranscript: boolean, meetChat?: MeetChatReport): Promise<void> {
    const callId = call.externalId;

    // Serialize processing per call — the room_finished reconcile fallback can
    // race the agent's transcript-ready webhook (itself fired twice). Wait for
    // the lock rather than skip, so a later/larger transcript still reprocesses.
    const lockHandle = await acquireLock(`lock:note-taker-transcript-processing:${callId}`, {
      ttlSeconds: 180,
      waitTimeoutMs: 30_000,
      retryDelayMs: 300,
    });
    if (!lockHandle) {
      logger.warn(`[${callId}] note_taker_process_lock_timeout`, {
        reason: 'another worker held the processing lock beyond the wait window',
      });
      return;
    }
    // A run (LLM calls) can outlast the TTL: keep the lock held until it ends.
    const stopKeepingLock = keepLockAlive(lockHandle, 180);

    try {
      // The Meet bot's carrier: the meeting's chat goes to the same people as its transcript,
      // whether or not anyone spoke. First, under this same lock, so the two deliveries never
      // write the same calls at once.
      if (meetChat && call.callOrigin === CallOrigin.MEET_BOT) {
        const { meetBotService } = await import('@/services/meetBotService');
        await meetBotService.deliverMeetChat(call, meetChat);
      }

      if (!hasTranscript) {
        logger.warn('transcript_processing_skipped', {
          call_id: callId,
          reason: 'agent_reported_no_transcript',
          path: 'note_taker',
        });
        return;
      }

      // Admin unlink keeps the GCS files, so without this a late webhook or the
      // reconcile would re-attach the transcript. Read fresh: the unlink takes this
      // same lock, so `call` may predate it.
      if (isTranscriptUnlinked(await repositories.calls.findByExternalId(callId))) {
        logger.info(`[${callId}] note_taker_process_skipped`, { reason: 'transcript_unlinked' });
        return;
      }

      // A sealed transcript (TRANSCRIPT_SEALING_ENABLED) is never read here: only its stats.
      const sealedTranscript = await transcriptService.loadSealedTranscript(callId);
      // The Meet bot's carrier: its transcript belongs to the attendees' own calls, sealed or not.
      if (sealedTranscript && call.callOrigin === CallOrigin.MEET_BOT) {
        const storedEntryCount = this.getStoredEntryCount(call);
        if (sealedTranscript.stats.entryCount <= storedEntryCount) {
          logger.info(`[${callId}] note_taker_process_skipped`, {
            reason: 'already_processed',
            current_entry_count: sealedTranscript.stats.entryCount,
            stored_entry_count: storedEntryCount,
            transcript: 'sealed',
          });
          return;
        }
        const { meetBotService } = await import('@/services/meetBotService');
        await meetBotService.deliverTranscript(call, { sealed: sealedTranscript });
        return;
      }
      if (sealedTranscript) {
        await this.processSealedTranscript(call, sealedTranscript);
        await this.shareThreadRecordingIfLinked(call);
        return;
      }

      const rawContent = await transcriptService.retrieveTranscript(callId);
      if (!rawContent) {
        logger.warn(`[${callId}] note_taker_process_skipped`, { reason: 'no_gcs_transcript' });
        return;
      }
      const entries = transcriptService.parseTranscriptEntries(rawContent);
      if (entries.length === 0) {
        logger.warn(`[${callId}] note_taker_process_skipped`, { reason: 'no_transcript_entries' });
        return;
      }

      const storedEntryCount = this.getStoredEntryCount(call);
      if (entries.length <= storedEntryCount) {
        logger.info(`[${callId}] note_taker_process_skipped`, {
          reason: 'already_processed',
          current_entry_count: entries.length,
          stored_entry_count: storedEntryCount,
        });
        return;
      }

      // The Meet bot's carrier: its transcript belongs to the attendees' own calendar calls.
      // Imported here: meetBotService runs this pipeline on those calls itself.
      if (call.callOrigin === CallOrigin.MEET_BOT) {
        const { meetBotService } = await import('@/services/meetBotService');
        await meetBotService.deliverTranscript(call, { entries });
        return;
      }

      try {
        await this.attachTranscript(call, entries);
      } catch (transcriptError) {
        logger.error(`[${callId}] post_transcript_failed`, {
          stage: 'attach_transcript',
          path: 'note_taker',
          error: transcriptError,
          stack: transcriptError instanceof Error ? transcriptError.stack : undefined,
        });
        // Don't rethrow — summary generation below uses the entries we already have
        // in memory and may still succeed even if the storage upload above failed.
      }

      const formattedTranscript = await this.getFormattedTranscript(callId, entries);
      if (!formattedTranscript) return;

      // With the transit proxy AI outputs are sealed on the egress gateway; without it the
      // backend calls LiteLLM directly.
      const engine = isGatewayLlmEnabled() ? 'gateway' : 'direct';
      logger.info(`[${callId}] call_ai_engine_selected`, { engine, path: 'note_taker' });
      if (engine === 'gateway') {
        await this.generateSealedAiOutputs(call, formattedTranscript, entries.length);
      } else {
        await this.generateAiOutputs(call, formattedTranscript, entries.length);
      }
      await this.queueVespaIndexing(call);

      // Thread-linked recording: already auto-shared to the thread's channel
      // immediately when the recording ended (see
      // noteTakerWebhookController.handleParticipantLeft /
      // handleRoomFinished). This call is now just an idempotent fallback in
      // case that earlier attempt failed — recordingSharingService's grant
      // is a safe upsert, so re-running it here is harmless even when the
      // earlier share already succeeded.
      await this.shareThreadRecordingIfLinked(call);
    } finally {
      stopKeepingLock();
      await releaseLock(lockHandle);
    }
  }

  /**
   * Summary, title, detailed-summary canvas, labels and marked items for a
   * processed transcript, then the single Call write that records them.
   */
  private async generateAiOutputs(
    call: DbCall,
    formattedTranscript: string,
    entryCount: number,
  ): Promise<void> {
    const callId = call.externalId;

    // The recording creator's model preference (fast/thinking) drives which
    // LLM tier generates the summary, title, and detailed-summary canvas.
    const summaryModelType = await this.getSummaryModelPreference(call);

    // These workloads are independent once the transcript is available, so
    // start them together. The detailed-summary result is also the sole source
    // for generated decisions/actions and their transcript timestamps.
    const summaryPromise = this.generateAndSaveSummary(call, formattedTranscript, summaryModelType);
    const detailedSummaryPromise = this.generateDetailedSummaryCanvas(call, formattedTranscript, undefined, summaryModelType);
    const labelsPromise = transcriptService.generateAndSaveLabels(
      call,
      formattedTranscript,
      TagMethod.LLM,
      'note_taker',
    );

    const saveLabelsPromise = labelsPromise.then(async (labelIds) => {
      if (labelIds.length === 0) return labelIds;
      try {
        await repositories.calls.appendLabels(call.id, labelIds);
        logger.info(`[${callId}] call_record_updated`, { fields_updated: 'labels', path: 'note_taker' });
      } catch (error) {
        logger.error(`[${callId}] labels_save_failed`, { error, path: 'note_taker' });
      }
      return labelIds;
    });
    const [, detailedSummary] = await Promise.all([
      summaryPromise,
      detailedSummaryPromise,
      saveLabelsPromise,
    ]);
    await this.finalizeCallUpdates(call, {
      metadata: {
        transcriptEntryCount: entryCount,
        detailedSummaryCanvasId: detailedSummary?.canvasId,
        detailedSummaryReady: detailedSummary ? true : undefined,
        detailedSummaryStatus: detailedSummary ? 'ready' : 'failed',
        summaryModelUsed: summaryModelType,
      },
      summaryTemplateId: detailedSummary?.summaryTemplateId,
      ...(detailedSummary ? { markedItems: detailedSummary.markedItems } : {}),
    });
    if (detailedSummary) {
      await this.notifySummaryReady(call, detailedSummary.rawSummary);
    }
  }

  /**
   * With the transit proxy, on the egress gateway: the summary and title come back as workspace-DEK
   * ciphertext and are stored as-is (DEK passthrough: not re-encrypted, not decrypted). The
   * detailed-summary canvas runs as on the direct engine; its reply is decrypted here (executeStreamingLlmRequest).
   * Labels and title syncs are skipped.
   */
  /**
   * processTranscript for a sealed transcript: the backend sees only the header's counts. The
   * prompts carry the transcript's placeholders, filled in by the encryption service on the
   * gateway. The detailed-summary canvas is built from the reply, its citation chips carrying
   * segment numbers only. The plaintext transcript attachment, labels, marked items (they need
   * segment times) and search indexing are not done.
   */
  private async processSealedTranscript(call: DbCall, sealedTranscript: SealedTranscript): Promise<void> {
    const callId = call.externalId;
    const { entryCount } = sealedTranscript.stats;
    if (entryCount === 0) {
      logger.warn(`[${callId}] note_taker_process_skipped`, { reason: 'no_transcript_entries', transcript: 'sealed' });
      return;
    }
    const storedEntryCount = this.getStoredEntryCount(call);
    if (entryCount <= storedEntryCount) {
      logger.info(`[${callId}] note_taker_process_skipped`, {
        reason: 'already_processed',
        current_entry_count: entryCount,
        stored_entry_count: storedEntryCount,
        transcript: 'sealed',
      });
      return;
    }
    if (!isGatewayLlmEnabled()) {
      logger.error(`[${callId}] ai_summary_skipped`, { reason: 'sealed_transcript_needs_gateway', path: 'note_taker' });
      return;
    }
    await this.generateSealedAiOutputs(call, sealedTranscriptPlaceholder(sealedTranscript), entryCount, sealedTranscript);
    logger.info(`[${callId}] transcript_indexing_skipped`, { reason: 'sealed_transcript', path: 'note_taker' });
  }

  private async generateSealedAiOutputs(
    call: DbCall,
    formattedTranscript: string,
    entryCount: number,
    sealedTranscript?: SealedTranscript,
  ): Promise<void> {
    const callId = call.externalId;
    const sealed = {
      workspaceId: call.workspaceId,
      ...(sealedTranscript ? { transcript: sealedTranscriptInput(sealedTranscript) } : {}),
    };
    const modelType = await this.getSummaryModelPreference(call);
    // A sealed transcript's numbered form is filled in by the encryption service too.
    const numbered = sealedTranscript ? sealedTranscriptNumberedPlaceholder(sealedTranscript) : numberTranscriptSegments(formattedTranscript).numbered;
    const threw = (event: string) => (error: unknown): null => {
      logger.error(`[${callId}] ${event}`, {
        path: 'note_taker',
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    };
    const [aiSummary, generatedTitle, detailedSummary] = await Promise.all([
      transcriptService.generateCallSummary(numbered, callId, modelType, undefined, { sealed }).catch(threw('generate_summary_threw')),
      call.title
        ? null
        : transcriptService
            .generateRecordingTitle(formattedTranscript, callId, modelType, { sealed })
            .catch(threw('generate_title_threw')),
      this.generateDetailedSummaryCanvas(
        call,
        formattedTranscript,
        undefined,
        modelType,
        sealedTranscript ? sealedSummaryInput(call, sealedTranscript) : undefined,
      ),
    ]);

    // Re-read the title so a user rename made while the LLM was working wins. (The title is
    // ciphertext here, so unlike the direct path it is stored as the model wrote it and the notes
    // canvas title is not synced.)
    let title = generatedTitle;
    if (title && (await repositories.calls.findByExternalId(callId))?.title) {
      logger.info(`[${callId}] ai_title_discarded`, { reason: 'renamed_during_processing', path: 'note_taker' });
      title = null;
    }
    const data = { ...(aiSummary ? { aiSummary } : {}), ...(title ? { title } : {}) };
    if (Object.keys(data).length === 0) {
      logger.error(`[${callId}] ai_summary_skipped`, { reason: 'generation_failed', path: 'note_taker' });
    } else {
      try {
        await runWithDekPassthrough(() => repositories.calls.update(call.id, data));
        logger.info(`[${callId}] call_record_updated`, {
          fields_updated: Object.keys(data).join(','),
          path: 'note_taker',
          engine: 'gateway',
          // Stored as-is: each must be workspace-DEK ciphertext (ENC:v1|<dekId>|…), never plaintext.
          stored: Object.fromEntries(
            Object.entries(data).map(([field, value]) => [field, /^ENC:v\d+\|[^|]+\|/.exec(value)?.[0] ?? 'NOT_CIPHERTEXT']),
          ),
        });
      } catch (error) {
        logger.error(`[${callId}] call_record_update_failed`, { stage: 'sealed_summary_save', path: 'note_taker', error });
      }
    }

    // A sealed transcript's count is recorded only once its summary is stored, so a failed run
    // leaves the version unprocessed and the queue job (rethrown below) or the reconcile retries it.
    const sealedSummaryFailed = sealedTranscript !== undefined && aiSummary === null;
    await this.finalizeCallUpdates(call, {
      metadata: {
        transcriptEntryCount: sealedSummaryFailed ? undefined : entryCount,
        detailedSummaryCanvasId: detailedSummary?.canvasId,
        detailedSummaryReady: detailedSummary ? true : undefined,
        detailedSummaryStatus: detailedSummary ? 'ready' : 'failed',
        summaryModelUsed: modelType,
      },
      summaryTemplateId: detailedSummary?.summaryTemplateId,
      ...(detailedSummary ? { markedItems: detailedSummary.markedItems } : {}),
    });
    logger.info(`[${callId}] call_ai_gateway_outputs`, {
      path: 'note_taker',
      summary: aiSummary ? 'ok' : 'failed',
      title: call.title ? 'kept' : title ? 'ok' : generatedTitle ? 'discarded' : 'failed',
      detailedSummary: detailedSummary ? 'ok' : 'failed',
      detailedSummaryCanvasId: detailedSummary?.canvasId,
      markedItems: detailedSummary?.markedItems.length ?? 0,
    });
    if (sealedTranscript) {
      logger.info(`[${callId}] e2ee: backend_outputs_stored`, {
        path: 'note_taker',
        // The backend holds the transcript only as the agent sealed it. It does read one reply in
        // plaintext, the detailed summary's (to build the canvas), and a prompt can make a reply
        // repeat the transcript: this protects storage and a passive backend, not a compromised one.
        transcriptHeldByBackend: 'sealed_only',
        plaintextReplyRead: detailedSummary ? 'detailed_summary' : 'none',
        aiSummaryStored: aiSummary ? (/^ENC:v\d+\|/.test(aiSummary) ? 'ciphertext' : 'PLAINTEXT') : 'none',
        titleStored: title ? (/^ENC:v\d+\|/.test(title) ? 'ciphertext' : 'PLAINTEXT') : 'none',
        detailedSummaryCanvas: detailedSummary ? 'written' : 'failed',
      });
    }
    if (sealedSummaryFailed) throw new SealedSummaryFailedError(callId);
    // Notified once everything is stored, as on the direct path.
    if (detailedSummary) {
      await this.notifySummaryReady(call, detailedSummary.rawSummary);
    }
  }


  /**
   * Regenerate only the detailed-summary canvas with an explicitly selected
   * built-in template (the default template when none is given). The normal
   * Call.aiSummary remains untouched.
   */
  async regenerateSummary(
    call: DbCall,
    templateId: string | undefined,
    modelType?: SummaryModelType,
  ): Promise<{
    summaryTemplateId: string;
    detailedSummaryCanvasId: string | null;
    detailedSummaryReady: boolean;
    summaryModelUsed: SummaryModelType;
  } | null> {
    // An admin-unlinked transcript still sits in storage; treat it as absent. A sealed one is
    // summarised through its placeholders, never read here.
    const sealedTranscript = isTranscriptUnlinked(call)
      ? null
      : await transcriptService.loadSealedTranscript(call.externalId);
    const formattedTranscript = isTranscriptUnlinked(call)
      ? null
      : sealedTranscript
        ? sealedTranscriptPlaceholder(sealedTranscript)
        : await transcriptService.getTranscriptContent(call.externalId);
    if (!formattedTranscript) {
      // No transcript at all is a terminal 'failed' state — the button offer
      // should still surface so the user isn't left staring at a stale 'ready'.
      await this.markDetailedSummaryStatus(call, 'failed');
      return null;
    }

    // Publish 'pending' up front so the UI can shimmer while the LLM runs
    // (the underlying call already retries transient failures internally).
    await this.markDetailedSummaryStatus(call, 'pending');

    // An explicit modelType (e.g. the "Try the thinking model" button) wins;
    // otherwise fall back to the creator's saved preference.
    const resolvedModelType = modelType ?? (await this.getSummaryModelPreference(call));

    let detailedSummary: DetailedSummaryCanvasResult | null;
    try {
      detailedSummary = await this.generateDetailedSummaryCanvas(
        call,
        formattedTranscript,
        templateId,
        resolvedModelType,
        sealedTranscript ? sealedSummaryInput(call, sealedTranscript) : undefined,
      );
    } catch (error) {
      // generateDetailedSummaryCanvas swallows its own failures, so reaching
      // here means something outside it threw and nothing has logged yet.
      logDetailedSummaryFailed(call.externalId, 'unexpected_error', error);
      await this.markDetailedSummaryStatus(call, 'failed');
      throw error;
    }
    if (!detailedSummary) {
      await this.markDetailedSummaryStatus(call, 'failed');
      return null;
    }

    const current = await repositories.calls.findByExternalId(call.externalId);
    const currentMetadata =
      current?.metadata && typeof current.metadata === 'object' && !Array.isArray(current.metadata)
        ? (current.metadata as Record<string, unknown>)
        : call.metadata && typeof call.metadata === 'object' && !Array.isArray(call.metadata)
          ? (call.metadata as Record<string, unknown>)
          : {};
    const markedItems = mergeRecordingSummaryMarkedItems(
      current?.markedItems ?? call.markedItems,
      detailedSummary.markedItems,
    ) as Prisma.InputJsonValue[];
    await repositories.calls.update(call.id, {
      metadata: {
        ...currentMetadata,
        detailedSummaryCanvasId: detailedSummary.canvasId,
        detailedSummaryReady: true,
        detailedSummaryStatus: 'ready',
        summaryModelUsed: resolvedModelType,
      },
      summaryTemplateId: detailedSummary.summaryTemplateId,
      markedItems,
    });

    await this.notifySummaryReady(call, detailedSummary.rawSummary);

    return {
      summaryTemplateId: detailedSummary.summaryTemplateId,
      detailedSummaryCanvasId: detailedSummary.canvasId,
      detailedSummaryReady: true,
      summaryModelUsed: resolvedModelType,
    };
  }

  /**
   * Notify the recording owner that the detailed summary finished generating:
   * an ephemeral notification plus a persistent Activity-feed entry.
   * Best-effort: neither may fail the generation flow, so each is wrapped
   * independently and its errors are logged and swallowed.
   */
  private async notifySummaryReady(call: DbCall, rawSummary?: string | CanvasBlobEnvelope): Promise<void> {
    const actionUrl = isRecording(call)
      ? `/recordings/${call.externalId}`
      : `/calls/${call.externalId}/detail`;
    try {
      if (!call.workspaceId) return;
      // The call title is sealed, so the notification does not name it.
      const recordingName = isRecording(call) ? 'your recording' : 'your call';
      await notificationService.createNotification(call.createdByUserId, {
        type: NotificationType.RECORDING_SUMMARY_READY,
        title: 'Summary ready',
        message: `The summary for ${recordingName} is ready to view`,
        relatedEntityType: 'call',
        relatedEntityId: call.externalId,
        actionUrl,
        workspaceId: call.workspaceId,
        metadata: { callExternalId: call.externalId },
      });
    } catch (error) {
      logger.error(`[${call.externalId}] summary_ready_notification_failed`, {
        path: 'note_taker',
        error: error instanceof Error ? error.message : String(error),
      });
    }

    await this.recordSummaryReadyActivity(call);

    // App-scheduled calls get the summary pushed to their app's webhook. This
    // covers the note-taker pipeline and every regeneration (both call types
    // route through regenerateSummary); regular calls are covered from
    // transcriptService.processCallWithSummary. No-ops unless the call carries
    // an initiatedByInstalledAppId, and never throws.
    // A bot-created call's template output goes out untouched, not via the canvas.
    await emitCallSummaryReadyToApp(call.externalId, rawSummary);
  }

  /**
   * Persist the Activity-feed entry for a finished summary, so the owner can
   * still find it after the notification toast is gone (same reasoning as the
   * KB ingestion activity). Regenerating a summary bumps the existing row back
   * to unread instead of stacking a second entry for the same recording.
   */
  private async recordSummaryReadyActivity(call: DbCall): Promise<void> {
    try {
      if (!call.workspaceId) return;
      // 'recording' vs 'call' — drives the dashboard's Recordings sidebar dot.
      const actionSource = callSubject(call);

      const existing = await db.activity.findFirst({
        where: {
          callId: call.id,
          userId: call.createdByUserId,
          actorAction: RECORDING_SUMMARY_READY_ACTION,
        },
        select: { id: true },
      });
      if (existing) {
        // Bump `updatedAt` deliberately: the feed orders by updatedAt desc, so this
        // re-sorts the row to the top rather than stacking a second entry.
        await db.activity.update({
          where: { id: existing.id },
          data: { isRead: false, updatedAt: new Date(), actionSource },
        });
        return;
      }

      await activityService.createActivity({
        userId: call.createdByUserId,
        // System event: the recording is the subject, and its owner is both the
        // notional actor and the only recipient.
        actorId: call.createdByUserId,
        actorAction: RECORDING_SUMMARY_READY_ACTION,
        actionSource,
        actionSourceId: call.id,
        callId: call.id,
        workspaceId: call.workspaceId,
        // Purely informational — classify up front so the LLM classifier
        // worker never picks it up (it claims every PENDING row).
        classification: ActivityClassification.FYI,
      });
    } catch (error) {
      logger.error(`[${call.externalId}] summary_ready_activity_failed`, {
        path: 'note_taker',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * On-demand label generation for a headless recording that has none yet
   * (list-view "Generate labels" action).
   */
  async regenerateLabels(call: DbCall): Promise<string[] | null> {
    if (isTranscriptUnlinked(call)) return null;
    const formattedTranscript = await transcriptService.getTranscriptContent(call.externalId);
    if (!formattedTranscript) return null;

    const labelIds = await transcriptService.generateAndSaveLabels(
      call,
      formattedTranscript,
      TagMethod.AUTOMATED,
      'note_taker',
    );
    if (labelIds.length > 0) {
      await repositories.calls.appendLabels(call.id, labelIds);
    }
    return labelIds;
  }

  /**
   * Resolve the recording creator's summary model preference (fast/thinking),
   * defaulting to 'fast' when there's no preference row or the lookup fails.
   * Resolve the recording's summary model tier (fast/thinking), read from the
   * detailed summary canvas metadata where the client stamped it at recording
   * start (see callController.initiateCall) — the browser's localStorage is
   * unreachable from this headless call-end path. Defaults to 'fast' when the
   * canvas is missing, predates this feature, or the lookup fails.
   */
  private async getSummaryModelPreference(call: DbCall): Promise<SummaryModelType> {
    const metadata =
      call.metadata && typeof call.metadata === 'object' && !Array.isArray(call.metadata)
        ? (call.metadata as Record<string, unknown>)
        : {};
    const detailedSummaryCanvasId =
      typeof metadata.detailedSummaryCanvasId === 'string'
        ? metadata.detailedSummaryCanvasId
        : null;
    if (!detailedSummaryCanvasId) return 'fast';
    try {
      const canvas = await db.canvas.findUnique({
        where: { id: detailedSummaryCanvasId },
        select: { metadata: true },
      });
      const canvasMeta =
        canvas?.metadata && typeof canvas.metadata === 'object' && !Array.isArray(canvas.metadata)
          ? (canvas.metadata as Record<string, unknown>)
          : {};
      return canvasMeta.summaryModelPreference === 'thinking' ? 'thinking' : 'fast';
    } catch (error) {
      logger.warn('summary_model_preference_lookup_failed', { callId: call.externalId, error });
      return 'fast';
    }
  }

  /**
   * Fallback for when the agent's transcript-ready webhook never arrives (agent
   * OOM/SIGKILLed mid-call): reconcile whatever was already streamed to GCS.
   * processTranscript's own entryCount gate makes this a safe no-op when
   * transcript-ready already handled the call, so this is just a thin wrapper.
   */
  async reconcileTranscript(callId: string): Promise<void> {
    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        logger.info(`[${callId}] note_taker_reconcile_skipped`, { reason: 'call_not_found' });
        return;
      }
      await this.processTranscript(call, true);
    } catch (error) {
      logger.error(`[${callId}] note_taker_reconcile_failed`, {
        error,
        stack: error instanceof Error ? error.stack : undefined,
      });
    }
  }

  private getStoredEntryCount(call: DbCall): number {
    const metadata =
      call.metadata && typeof call.metadata === 'object' && !Array.isArray(call.metadata)
        ? (call.metadata as Record<string, unknown>)
        : null;
    const stored = metadata?.transcriptEntryCount;
    return typeof stored === 'number' ? stored : -1;
  }

  /**
   * Grants the thread's channel VIEW access to this recording (same
   * EntityAccess/NOTE_TAKER share the manual "share to channel" flow uses,
   * minus the share post), so every thread/channel member can see the
   * recording message card and open /recordings/:callId. No-op for
   * recordings not started from a thread (no channelId on Call.metadata).
   * Best-effort — a failure here must never block transcript/summary
   * processing. Public so
   * noteTakerWebhookController can call this immediately once the recording
   * ends (handleParticipantLeft / handleRoomFinished) — both canvases
   * already exist by then via eager creation, so there's no reason to wait
   * for the detailed-summary pipeline anymore.
   */
  async shareThreadRecordingIfLinked(call: DbCall): Promise<void> {
    const metadata =
      call.metadata && typeof call.metadata === 'object' && !Array.isArray(call.metadata)
        ? (call.metadata as Record<string, unknown>)
        : {};
    const channelId = typeof metadata.channelId === 'string' ? metadata.channelId : undefined;
    if (!channelId) return;

    try {
      await recordingSharingService.execute(
        call.externalId,
        { userId: call.createdByUserId, workspaceId: call.workspaceId },
        {
          action: 'grant',
          targets: [{ type: 'channel', id: channelId }],
          access: EntityUserAccess.VIEW,
          // Access only: the thread anchor message is already the recording's
          // post, so a share post here would duplicate it at the channel's top level.
          post: false,
        },
      );
    } catch (error) {
      logger.error(`[${call.externalId}] thread_channel_share_failed`, {
        channelId,
        error,
        path: 'note_taker',
      });
    }
  }

  /**
   * Single combined Call write for anything computed during this run
   * (metadata fields, labels, markedItems). Merging everything here — instead
   * of each step writing independently — avoids one step's write clobbering
   * another's, since all start from the same in-memory `call` snapshot.
   * Metadata entries that are null/undefined are skipped (e.g. canvas
   * generation failed); labels/markedItems are only written when non-empty,
   * so a transient LLM failure never clobbers a previously-saved good result.
   *
   * markedItems is a full-column overwrite, but the user's own marked moments
   * live in that same column (written mid-recording by calls.markMoment), so
   * they are carried over here — otherwise finishing a call would erase every
   * moment the user flagged during it. Those are re-read below rather than taken
   * from `call`, which is the one field where the snapshot is not good enough.
   */
  private async finalizeCallUpdates(
    call: DbCall,
    updates: {
      metadata?: Record<string, unknown>;
      labels?: string[];
      markedItems?: SummaryMarkedItem[];
      summaryTemplateId?: string | null;
    },
  ): Promise<void> {
    const metadataChanges = updates.metadata
      ? Object.entries(updates.metadata).filter(([, v]) => v !== null && v !== undefined)
      : [];

    // Fetch the current DB row once (rather than trusting `call`, which is the
    // in-memory snapshot from the top of processTranscript) whenever we're about
    // to merge onto either JSON column. Generation can take minutes, during
    // which another write — e.g. ensureStreamingCanvas's early publish of
    // detailedSummaryCanvasId, or a user's mid-call markMoment — can land in
    // the DB. Merging onto the stale snapshot would silently erase that write.
    const needsFreshRead = metadataChanges.length > 0 || updates.markedItems !== undefined;
    const current = needsFreshRead
      ? await repositories.calls.findByExternalId(call.externalId)
      : undefined;

    const data: {
      metadata?: Record<string, unknown>;
      labels?: string[];
      markedItems?: Prisma.InputJsonValue[];
      summaryTemplateId?: string | null;
    } = {};
    if (metadataChanges.length > 0) {
      const currentMetadataSource = current?.metadata ?? call.metadata;
      const currentMetadata =
        currentMetadataSource &&
        typeof currentMetadataSource === 'object' &&
        !Array.isArray(currentMetadataSource)
          ? (currentMetadataSource as Record<string, unknown>)
          : {};
      data.metadata = { ...currentMetadata, ...Object.fromEntries(metadataChanges) };
    }
    if (updates.labels && updates.labels.length > 0) {
      data.labels = updates.labels;
    }
    if (updates.markedItems !== undefined) {
      data.markedItems = mergeRecordingSummaryMarkedItems(
        current?.markedItems ?? call.markedItems,
        updates.markedItems,
      ) as Prisma.InputJsonValue[];
    }
    if (updates.summaryTemplateId !== undefined) {
      data.summaryTemplateId = updates.summaryTemplateId;
    }

    if (Object.keys(data).length === 0) return;

    try {
      await repositories.calls.update(call.id, data);
      logger.info(`[${call.externalId}] call_record_updated`, {
        fields_updated: Object.keys(data).join(','),
        path: 'note_taker',
      });
    } catch (error) {
      logger.error(`[${call.externalId}] metadata_update_failed`, { error, path: 'note_taker' });
    }
  }

  /**
   * Merge just the detailed-summary status onto Call.metadata. Used by
   * regenerateSummary and by the CallValidationWorker stale-'pending' sweep to
   * publish 'pending'/'failed' transitions without touching
   * detailedSummaryCanvasId or detailedSummaryReady — those are owned by the
   * success paths in processFinalTranscript and regenerateSummary and must
   * remain the source of truth for readers on older recordings.
   */
  async markDetailedSummaryStatus(
    call: Pick<DbCall, 'id' | 'externalId'>,
    status: 'pending' | 'ready' | 'failed',
  ): Promise<void> {
    try {
      const current = await repositories.calls.findByExternalId(call.externalId);
      const currentMetadata =
        current?.metadata && typeof current.metadata === 'object' && !Array.isArray(current.metadata)
          ? (current.metadata as Record<string, unknown>)
          : {};
      await repositories.calls.update(call.id, {
        metadata: { ...currentMetadata, detailedSummaryStatus: status },
      });
    } catch (error) {
      logger.error(`[${call.externalId}] detailed_summary_status_update_failed`, {
        error: error instanceof Error ? error.message : String(error),
        status,
      });
    }
  }

  /**
   * Upload the formatted transcript to storage and persist the path onto the
   * Call record directly — no message, no conversation, no MessageAttachment.
   * `entries` is passed in from processTranscript (which already fetched/parsed
   * it for the dedup check) so this doesn't refetch/reparse from GCS.
   */
  private async attachTranscript(call: DbCall, entries: TranscriptEntry[]): Promise<void> {
    const callId = call.externalId;

    const formattedTranscript = transcriptService.formatTranscript(entries, callId);
    const storagePath = await transcriptService.uploadFormattedTranscript(callId, formattedTranscript);

    await repositories.calls.update(call.id, { transcript: storagePath });
    logger.info(`[${callId}] call_record_updated`, { fields_updated: 'transcript', path: 'note_taker' });
  }

  /**
   * Prefer the identified transcript (real speaker names) for the summary when
   * available, falling back to the already-parsed plain entries. Returns null
   * (having already logged why) when there's nothing usable to summarize.
   */
  private async getFormattedTranscript(callId: string, plainEntries: TranscriptEntry[]): Promise<string | null> {
    const speakerIdentificationEnabled = await transcriptService.isSpeakerIdentificationEnabled();

    if (speakerIdentificationEnabled) {
      const identifiedContent = await transcriptService.getIdentifiedTranscriptContent(callId);
      if (identifiedContent) return identifiedContent;
      logger.warn(`[${callId}] identified_transcript_unavailable`, { action: 'fallback_to_plain', path: 'note_taker' });
    }

    return transcriptService.formatTranscript(plainEntries, callId);
  }

  private async generateAndSaveSummary(
    call: DbCall,
    formattedTranscript: string,
    modelType?: SummaryModelType,
  ): Promise<void> {
    const callId = call.externalId;

    // Number the transcript so the LLM can cite segments with [clf-N] tokens.
    // The tokens stay inline in the stored aiSummary and are parsed client-side.
    const { numbered: numberedTranscript } = numberTranscriptSegments(formattedTranscript);

    const summaryPromise = transcriptService.generateCallSummary(numberedTranscript, callId, modelType).catch((err) => {
        logger.error(`[${callId}] generate_summary_threw`, {
          path: 'note_taker',
          error: err,
          stack: err instanceof Error ? err.stack : undefined,
        });
        return null;
      });
    const titlePromise = call.title
      ? Promise.resolve(null)
      : transcriptService.generateRecordingTitle(formattedTranscript, callId, modelType).catch((err) => {
            logger.error(`[${callId}] generate_title_threw`, {
              path: 'note_taker',
              error: err,
              stack: err instanceof Error ? err.stack : undefined,
            });
            return null;
          });

    const saveSummaryPromise = summaryPromise.then(async (summary) => {
      if (!summary) return false;
      try {
        await repositories.calls.update(call.id, { aiSummary: summary });
        logger.info(`[${callId}] call_record_updated`, { fields_updated: 'aiSummary', path: 'note_taker' });
        return true;
      } catch (error) {
        logger.error(`[${callId}] call_record_update_failed`, {
          stage: 'summary_save', path: 'note_taker', error,
        });
        return false;
      }
    });

    const saveTitlePromise = titlePromise.then(async (generatedTitle) => {
      const title = generatedTitle
        ?.split(/\r?\n/, 1)[0]
        ?.trim()
        .replace(/^['"]|['"]$/g, '')
        .slice(0, 100);
      if (!title) return false;

      // Re-read the title so a user rename made while the LLM was working wins.
      if ((await repositories.calls.findByExternalId(callId))?.title) {
        logger.info(`[${callId}] ai_title_discarded`, { reason: 'renamed_during_processing', path: 'note_taker' });
        return false;
      }
      try {
        await repositories.calls.update(call.id, { title });
        logger.info(`[${callId}] call_record_updated`, { fields_updated: 'title', path: 'note_taker' });
        try {
          await canvasAuthService.syncNotesCanvasTitle(call.id, title);
        } catch (syncError) {
          logger.error(`[${callId}] notes_canvas_title_sync_failed`, { path: 'note_taker', error: syncError });
        }
        try {
          await canvasAuthService.syncDetailedSummaryCanvasTitle(call.id, title);
        } catch (syncError) {
          logger.error(`[${callId}] detailed_summary_canvas_title_sync_failed`, { path: 'note_taker', error: syncError });
        }
        // Thread-linked recording: patch the anchor message's content with
        // this title too (mirrors how a regular call's ended message shows its
        // AI text as message.content) so RecordingBubble never needs its own
        // live query on the Call row just to display the ended-state title.
        // Best-effort — a failure here must not affect the saved Call.title.
        try {
          await noteTakerCallRepository.updateThreadMessageTitle(call.id, title);
        } catch (messageError) {
          logger.error(`[${callId}] thread_message_title_update_failed`, {
            path: 'note_taker',
            error: messageError,
          });
        }
        return true;
      } catch (error) {
        logger.error(`[${callId}] call_record_update_failed`, {
          stage: 'title_save', path: 'note_taker', error,
        });
        return false;
      }
    });

    const [savedSummary, savedTitle] = await Promise.all([saveSummaryPromise, saveTitlePromise]);
    if (!savedSummary && !savedTitle) {
      logger.error(`[${callId}] ai_summary_skipped`, { reason: 'generation_failed', path: 'note_taker' });
    }
  }

  /**
   * Generate the detailed summary and create/update its canvas. A brand-new
   * canvas is created from the first content delta and attached directly to the
   * Call so the recording UI can watch later Y-Sweet writes live. Regeneration
   * keeps the previous good canvas until the replacement is complete. No
   * channel or message is created — workspaceId comes from the Call record.
   */
  private async generateDetailedSummaryCanvas(
    call: DbCall,
    formattedTranscript: string,
    templateId?: string,
    modelType?: SummaryModelType,
    sealed?: SealedSummaryInput,
  ): Promise<DetailedSummaryCanvasResult | null> {
    const callId = call.externalId;

    const workspaceId = call.workspaceId;
    if (!workspaceId) {
      logger.warn(`[${callId}] detailed_summary_skipped`, { reason: 'no_workspace', path: 'note_taker' });
      return null;
    }

    try {
      // Number the transcript segments so the LLM can cite them, and build the
      // token→segment map used to turn `[clf-n]` tokens into canvas citation chips.
      // Note-taker calls have no channel, so speaker→userId resolution is skipped
      // (the frontend falls back to initials for unknown speakers).
      // A sealed transcript is never here: the prompts carry its placeholders, and the chips
      // carry segment numbers only, filled in by the viewer's browser.
      if (sealed) formattedTranscript = sealedTranscriptPlaceholder(sealed.transcript);
      const { numbered: numberedTranscript, segments } = sealed
        ? { numbered: sealedTranscriptNumberedPlaceholder(sealed.transcript), segments: [] }
        : numberTranscriptSegments(formattedTranscript);
      const citationCtx: CitationContext = {
        callId,
        segments: new Map(segments.map(s => [s.n, s])),
        ...(sealed ? { sealedSegmentLimit: sealed.segmentCount } : {}),
      };

      const latestCall = await repositories.calls.findByExternalId(callId);
      const resolvedCallTitle = latestCall?.title ?? call.title;
      const xyneAutomaticBotPromise = unifiedBotUserService
        .getBotByBotId('xyne-automatic', workspaceId)
        .catch(error => {
          logger.error(`[${callId}] detailed_summary_bot_lookup_failed`, {
            path: 'note_taker',
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        });

      // Regeneration deliberately keeps the last good canvas visible until the
      // replacement is complete. Only a brand-new recording summary streams.
      const existingCanvas = await findExistingDetailedSummaryCanvas(callId);

      // Enc builds and seals the canvas from the reply; the id reaches the call (and the
      // recording screen) only once the blob is stored, so the editor opens on the summary.
      const sealsCanvas = await callDocumentService.sealsSummary(existingCanvas?.canvasId);
      const sealBot = sealsCanvas ? await xyneAutomaticBotPromise : null;
      if (sealsCanvas && !sealBot) {
        logDetailedSummaryFailed(callId, 'bot_not_found');
        return null;
      }
      let sealedCanvasId: string | null | undefined;
      if (sealBot) {
        sealedCanvasId = existingCanvas?.canvasId ?? (await callDocumentService.createDetailedSummaryCanvas(
          callId,
          '',
          sealBot.id,
          null,
          null,
          call.startedAt,
          call.createdByUserId,
          resolvedCallTitle,
          undefined,
          workspaceId,
          { deferInsertSideEffects: true, isRecording: true, keyOnly: true },
        ));
        if (sealedCanvasId && !existingCanvas && !(await callDocumentService.keepKeyedSummaryCanvas(sealedCanvasId, null, callId, sealBot.id))) {
          sealedCanvasId = undefined;
        }
      }
      if (sealBot && sealedCanvasId !== undefined) {
        const xyneAutomaticBot = sealBot;
        const canvasId = sealedCanvasId;
        if (!canvasId) {
          logDetailedSummaryFailed(callId, 'canvas_create_failed');
          return null;
        }
        // a new canvas that never got its summary is removed, as on the conversation path.
        const dropNew = async () => {
          if (!existingCanvas) await callDocumentService.cleanupFailedDetailedSummaryCanvas(canvasId, null, callId, xyneAutomaticBot.id);
        };
        const replyCanvas = callDocumentService.summaryReplyCanvas(canvasId, workspaceId, citationCtx);
        const generated = await callDocumentService.generateRecordingSummary(
          numberedTranscript,
          callId,
          templateId,
          undefined,
          citationCtx.segments,
          modelType,
          formattedTranscript,
          replyCanvas,
          sealed,
        );
        if (!generated || !replyCanvas.sealed) {
          logDetailedSummaryFailed(callId, 'generation_failed');
          await dropNew();
          return null;
        }
        const freshCallTitle = (await repositories.calls.findByExternalId(callId))?.title ?? resolvedCallTitle;
        const written = await callDocumentService.writeSealedSummaryCanvas(canvasId, replyCanvas.sealed, {
          updatedByUserId: xyneAutomaticBot.id,
          callId,
          callStartedAt: call.startedAt,
          callTitle: freshCallTitle,
          isRecording: true,
          version: existingCanvas ? existingCanvas.version + 1 : INITIAL_DETAILED_SUMMARY_CANVAS_VERSION,
          inserted: !existingCanvas,
        });
        if (!written) {
          logDetailedSummaryFailed(callId, existingCanvas ? 'canvas_update_failed' : 'canvas_finalize_failed');
          await dropNew();
          return null;
        }
        return {
          canvasId,
          summaryTemplateId: generated.template.id,
          markedItems: generated.markedItems,
          ...(generated.rawSummary && { rawSummary: generated.rawSummary }),
        };
      }

      if (existingCanvas) {
        const generated = await callDocumentService.generateRecordingSummary(
          numberedTranscript,
          callId,
          templateId,
          undefined,
          citationCtx.segments,
          modelType,
          formattedTranscript,
          undefined,
          sealed,
        );
        if (!generated) {
          logDetailedSummaryFailed(callId, 'generation_failed');
          return null;
        }

        const xyneAutomaticBot = await xyneAutomaticBotPromise;
        if (!xyneAutomaticBot) {
          logDetailedSummaryFailed(callId, 'bot_not_found');
          return null;
        }

        // Re-read the title here rather than reuse resolvedCallTitle: the AI title
        // generation runs concurrently with generateRecordingSummary above and may
        // have finished (and already synced the canvas title) while that LLM call
        // was in flight. Using the stale value would clobber that sync right back.
        const freshCallTitle = (await repositories.calls.findByExternalId(callId))?.title ?? resolvedCallTitle;

        const { canvasId } = await callDocumentService.createOrUpdateDetailedSummaryCanvas(
          callId,
          generated.summary,
          xyneAutomaticBot.id,
          null,
          null,
          call.startedAt,
          call.createdByUserId,
          freshCallTitle,
          citationCtx,
          workspaceId,
          true,
        );
        if (!canvasId) {
          logDetailedSummaryFailed(callId, 'canvas_update_failed');
          return null;
        }

        return {
          canvasId,
          summaryTemplateId: generated.template.id,
          markedItems: generated.markedItems,
          rawSummary: generated.rawSummary,
        };
      }

      const SYNC_INTERVAL_MS = 300;
      const sleepMs = (ms: number): Promise<void> =>
        new Promise(resolve => setTimeout(resolve, ms));
      let latestMarkdown = '';
      let renderedMarkdown = '';
      let newCanvasId: string | null = null;
      let canvasInitialization: Promise<void> | null = null;
      let canvasInitializationError: Error | null = null;
      const getCanvasInitializationError = (): Error | null => canvasInitializationError;
      let writerActive = false;
      let writerLoop: Promise<void> | null = null;

      const flushLatest = async (): Promise<void> => {
        if (!newCanvasId || latestMarkdown === renderedMarkdown) return;

        const snapshot = latestMarkdown;
        const xyneAutomaticBot = await xyneAutomaticBotPromise;
        if (!xyneAutomaticBot) {
          logger.warn(`[${callId}] recording_summary_canvas_stream_sync_failed`, {
            canvas_id: newCanvasId,
            reason: 'xyne_automatic_bot_not_found',
          });
          return;
        }
        const synced = await callDocumentService.syncStreamingDetailedSummaryCanvas(
          newCanvasId,
          snapshot,
          xyneAutomaticBot.id,
          citationCtx,
        );
        if (synced) {
          renderedMarkdown = snapshot;
        } else {
          logger.warn(`[${callId}] recording_summary_canvas_stream_sync_failed`, {
            canvas_id: newCanvasId,
          });
        }
      };

      const startWriter = (): void => {
        if (writerLoop) return;
        writerActive = true;
        writerLoop = (async (): Promise<void> => {
          while (writerActive) {
            await flushLatest();
            await sleepMs(SYNC_INTERVAL_MS);
          }
        })();
      };

      const ensureStreamingCanvas = async (
        firstMarkdown: string,
        startLiveWriter = true,
      ): Promise<void> => {
        if (canvasInitialization || canvasInitializationError) {
          if (canvasInitialization) await canvasInitialization;
          return;
        }

        canvasInitialization = (async (): Promise<void> => {
          const xyneAutomaticBot = await xyneAutomaticBotPromise;
          if (!xyneAutomaticBot) {
            throw new Error('Xyne Automatic bot not found');
          }

          const canvasId = await callDocumentService.createDetailedSummaryCanvas(
            callId,
            firstMarkdown,
            xyneAutomaticBot.id,
            null,
            null,
            call.startedAt,
            call.createdByUserId,
            resolvedCallTitle,
            citationCtx,
            workspaceId,
            { deferInsertSideEffects: true, isRecording: true },
          );
          if (!canvasId) {
            throw new Error('Failed to create detailed summary canvas');
          }

          // Publish the id as soon as the initial Y-Sweet document exists. The
          // V2 recording screen observes this metadata through Zero and mounts
          // its collaborative editor while later chunks are still arriving.
          const currentCall = await repositories.calls.findByExternalId(callId);
          const currentMetadata =
            currentCall?.metadata &&
            typeof currentCall.metadata === 'object' &&
            !Array.isArray(currentCall.metadata)
              ? (currentCall.metadata as Record<string, unknown>)
              : {};
          await repositories.calls.update(call.id, {
            metadata: { ...currentMetadata, detailedSummaryCanvasId: canvasId },
          });

          newCanvasId = canvasId;
          renderedMarkdown = firstMarkdown;
          logger.info(`[${callId}] recording_summary_canvas_stream_started`, {
            canvas_id: canvasId,
          });
          if (startLiveWriter) startWriter();
        })().catch(error => {
          canvasInitializationError =
            error instanceof Error ? error : new Error(String(error));
          logger.error(`[${callId}] recording_summary_canvas_initialization_failed`, {
            error: canvasInitializationError.message,
          });
        });

        await canvasInitialization;
      };

      let generated: Awaited<ReturnType<typeof callDocumentService.generateRecordingSummary>>;
      try {
        generated = await callDocumentService.generateRecordingSummary(
          numberedTranscript,
          callId,
          templateId,
          async accumulated => {
            latestMarkdown = accumulated;
            await ensureStreamingCanvas(accumulated);
          },
          citationCtx.segments,
          modelType,
          formattedTranscript,
          undefined,
          sealed,
        );
      } finally {
        writerActive = false;
        if (writerLoop) await writerLoop;
        await flushLatest();
      }

      if (!generated) {
        logDetailedSummaryFailed(callId, 'generation_failed');
        return null;
      }

      // Defensive fallback for providers that return final content without any
      // content delta. There is no live writer to start because generation is done.
      if (!newCanvasId && !canvasInitializationError) {
        latestMarkdown = generated.summary;
        await ensureStreamingCanvas(generated.summary, false);
      }

      const initializationFailure = getCanvasInitializationError();
      if (initializationFailure || !newCanvasId) {
        logDetailedSummaryFailed(callId, 'canvas_create_failed', initializationFailure);
        return null;
      }

      const xyneAutomaticBot = await xyneAutomaticBotPromise;
      if (!xyneAutomaticBot) {
        logDetailedSummaryFailed(callId, 'bot_not_found');
        return null;
      }

      // Re-read the title here rather than reuse resolvedCallTitle: the AI title
      // generation runs concurrently with the summary streaming above and may have
      // finished (and already synced the canvas title) while that was in flight.
      // Using the stale value would clobber that sync right back on finalize.
      const freshCallTitle = (await repositories.calls.findByExternalId(callId))?.title ?? resolvedCallTitle;

      const finalized = await callDocumentService.finalizeDetailedSummaryCanvas(
        newCanvasId,
        generated.summary,
        xyneAutomaticBot.id,
        null,
        callId,
        call.startedAt,
        freshCallTitle,
        citationCtx,
        undefined,
        true,
      );
      if (!finalized) {
        logDetailedSummaryFailed(callId, 'canvas_finalize_failed');
        return null;
      }

      return {
        canvasId: newCanvasId,
        summaryTemplateId: generated.template.id,
        markedItems: generated.markedItems,
        rawSummary: generated.rawSummary,
      };
    } catch (error) {
      logDetailedSummaryFailed(callId, 'unexpected_error', error);
      return null;
    }
  }

  /**
   * Labels arrive as a mix of Tag ids (already applied) and raw text (just typed), and
   * leave as ids only — typed text becomes a real Tag marked `manual`.
   */
  async resolveLabelsToTagIds(call: DbCall, incoming: string[]): Promise<string[]> {
    if (!call.workspaceId) return [...new Set(incoming)];

    const known = await tagRepository.findByIds(incoming, call.workspaceId);
    const knownIds = new Set(known.map((tag) => tag.id));
    const ids: string[] = [];

    for (const entry of incoming) {
      if (knownIds.has(entry)) {
        ids.push(entry);
        continue;
      }
      const slug = callLabelService.slugifyLabel(entry);
      if (!slug) continue;
      const id = await callLabelService.getOrCreateLabelTag(call, slug, TagMethod.MANUAL);
      if (id) ids.push(id);
    }

    return [...new Set(ids)];
  }

  // Indexing only — not a message post. Uses the Call's own denormalized
  // workspaceId directly since note-taker calls have no channel to look up.
  private async queueVespaIndexing(call: DbCall): Promise<void> {
    try {
      await vespaQueue.addJob({
        schema: fileSchema,
        docId: call.id,
        jobType: 'feed',
        userId: call.createdByUserId,
        app: SubApp.TRANSCRIPT,
        ...(call.workspaceId ? { workspaceId: call.workspaceId } : {}),
      });
      logger.info(`[NoteTakerTranscriptService] Queued Vespa indexing for transcript ${call.externalId}`, { path: 'note_taker' });
    } catch (vespaError) {
      logger.error(`[NoteTakerTranscriptService] Failed to queue Vespa job for transcript ${call.externalId}:`, vespaError);
    }
  }
}

export const noteTakerTranscriptService = new NoteTakerTranscriptService();
