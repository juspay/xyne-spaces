import { EgressClient, EgressStatus, SegmentedFileOutput, SegmentedFileProtocol, GCPUpload, S3Upload, EgressInfo } from 'livekit-server-sdk';
import { type CallRecording } from '@prisma/client';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { config } from '@/config/env';
import { callEncryptionService } from '@/services/callEncryptionService';
import { getEncryptionProvider } from '@/services/encryption';
import { openEgressObject, openRecordingGrant, parseClientKey } from '@/services/recordingSegmentCrypto';
import { traceCallE2ee, traceStoredObject, withCallE2eeTrace } from '@/utils/callE2eeTrace';
import { repositories } from '@/database/repositories';
import { logger } from '@/utils/logger';
import { sanitizeForLog } from '@/middleware/decryptionMiddleware';
import { getStorageService } from '@/services/storage';
import { uploadStitchedRecording } from '@/bypassAcl/callServices';
import { livekitService } from '@/services/liveKitService';
import { closeHlsPlaylist, stitchHlsToMp4 } from '@/utils/ffmpeg';
import {
  callRecorderJobs,
  isRecorderId,
  newRecorderId,
  RECORDER_JOB_TOKEN_TTL_SECONDS,
  type RecorderJob,
} from '@/services/callRecorderJobs';
import { unifiedBotUserService } from '@/bots/unified/services/unified-bot-user-service.js';
import { MessageType, AttachmentEntityType, RecordingType } from '@xyne/shared';
import { joinTextTemplate } from '@xyne/spec';
import { type UnreadableString } from '@xyne/spec';
import { isRecording } from '@/utils/callTypeUtils';
import type { CreateMessageAttachmentInput } from '@/database/repositories/messageAttachmentRepository';
import type { DbCall } from '@/database/db';
import { composeSafe } from '@/services/encryption/sealedBuilder';

/**
 * A recording attachment's filename, "<call title> - <recording name>.mp4" (or the recording name
 * alone without a title). A sealed title is joined by compose, so the name comes back sealed.
 */
async function recordingFilename(
  callTitle: string | UnreadableString | null,
  recordingName: string,
  workspaceId: string,
): Promise<string | UnreadableString> {
  if (callTitle === null || callTitle === '') return `${recordingName}.mp4`;
  if (typeof callTitle === 'string') return `${callTitle} - ${recordingName}.mp4`;
  const composed = await composeSafe(
    { template: joinTextTemplate, inputs: { parts: [{ sealed: callTitle, fallback: '' }, ` - ${recordingName}.mp4`] } },
    { workspaceId },
  );
  return composed.unchanged ? `${recordingName}.mp4` : composed.value;
}

/** HLS segment length. Smaller = more frequent uploads (less data lost on crash). */
const SEGMENT_DURATION_SECONDS = 6;

const recordingMimetype = (recordingType: string): string =>
  recordingType === RecordingType.AUDIO_ONLY ? 'audio/mp4' : 'video/mp4';

const RECORDER_SWEEP_AFTER_MS = 2 * 60 * 1000;
const RECORDER_UNSTARTED_LIMIT_MS = (RECORDER_JOB_TOKEN_TTL_SECONDS + 5 * 60) * 1000;

function recorderJob(
  room: string,
  recorderId: string,
  recordingType: RecordingType,
  paths: { filenamePrefix: string; playlistPath: string },
): RecorderJob {
  const layout =
    recordingType === RecordingType.AUDIO_ONLY ? undefined
      : recordingType === RecordingType.AUDIO_SCREEN ? 'speaker-dark' : 'grid-dark';
  return {
    room,
    recorderId,
    filenamePrefix: paths.filenamePrefix,
    playlistPath: paths.playlistPath,
    ...(layout && { layout }),
    trackFiles: 'none',
  };
}

type RecordingAttachmentTarget = Pick<
  CreateMessageAttachmentInput,
  'entityType' | 'entityId' | 'conversationId' | 'channelId' | 'workspaceId' | 'url' | 'size'
>;

export interface StartRecordingResult {
  recording: CallRecording;
  /** true when an ACTIVE recording already existed — no new egress was started (C3). */
  alreadyActive: boolean;
}

/**
 * In-call recording, backed by the `call_recordings` table (1 row per session).
 * The table is the single source of truth — the in-memory map below is only a
 * fast-path cache; egressId is always read back from the row. See
 * docs/call_recording_tech_review.md.
 */
class CallRecordingService {
  private egressClient: EgressClient;
  /** Optional fast-path cache of recordingId → egressId. The row is authoritative. */
  private activeEgress = new Map<string, string>();

  private get storageService() {
    return getStorageService(config.gcs.transcriptionBucketName);
  }

  constructor() {
    this.egressClient = new EgressClient(
      config.livekit.url,
      config.livekit.apiKey,
      config.livekit.apiSecret,
    );
  }

  getRetentionDays(): number {
    return config.callRecording.retentionDays;
  }

  isRecordingEnabled(): boolean {
    return config.callRecording.enabled;
  }

  /**
   * All GCS keys for one recording, keyed on the recording's own id so two
   * recordings in the same call never collide (C1). HLS segments live in a
   * per-recording dir; the stitched MP4 sits beside it at the same path
   * recordings used before, so every consumer that reads `storagePath` is
   * unchanged.
   */
  private buildPaths(callExternalId: string, recordingId: string) {
    const dir = `recordings/${callExternalId}/${recordingId}`;
    return {
      mp4Path: `${dir}.mp4`,
      segmentPrefix: `${dir}/`,
      filenamePrefix: `${dir}/segment`,
      playlistPath: `${dir}/index.m3u8`,
    };
  }

  private buildUploadOutput() {
    return config.fileStorage.provider === 's3'
      ? {
          case: 's3' as const,
          value: new S3Upload({
            bucket: config.gcs.transcriptionBucketName,
            region: config.s3.region,
            accessKey: config.s3.accessKeyId,
            secret: config.s3.secretAccessKey,
            ...((config.s3.endpoint) ? { endpoint: config.s3.endpoint, forcePathStyle: true } : {}),
          }),
        }
      : {
          case: 'gcp' as const,
          value: new GCPUpload({
            bucket: config.gcs.transcriptionBucketName,
          }),
        };
  }

  /**
   * Start a recording for a call. Any participant may call this. The DB partial
   * unique index enforces a single ACTIVE recording per call: the insert IS the
   * lock. Concurrent starts return the existing recording (alreadyActive=true)
   * instead of starting a second egress.
   *
   * Sequence: insert ACTIVE row → set per-recording storagePath → startEgress →
   * patch egressId. If egress fails to start the row is moved to RECORDING_FAILED
   * so the lock is freed immediately.
   */
  async startRecording(params: {
    call: DbCall;
    recordingType: RecordingType;
    startedBy: string;
    name?: string | null;
  }): Promise<StartRecordingResult | null> {
    const { call, recordingType, startedBy, name } = params;

    const { recording, created } = await repositories.callRecordings.startActive({
      callId: call.id,
      recordingType,
      startedBy,
      name: name ?? null,
    });

    // Single-active lock already held by another recording — idempotent no-op.
    if (!created) {
      logger.info(`[CallRecording] start ignored — recording ${recording.id} already ACTIVE for call ${call.externalId}`);
      return { recording, alreadyActive: true };
    }

    const paths = this.buildPaths(call.externalId, recording.id);
    await repositories.callRecordings.setSegmentPrefix(recording.id, paths.segmentPrefix);

    try {
      let egressId: string;
      if (config.callRecording.engine === 'recorder') {
        egressId = newRecorderId();
        await repositories.callRecordings.setEgressId(recording.id, egressId);
        await callRecorderJobs.start(recorderJob(call.externalId, egressId, recordingType, paths));
      } else {
        egressId = await this.startEgress(call, recordingType, paths);
        await repositories.callRecordings.setEgressId(recording.id, egressId);
      }
      this.activeEgress.set(recording.id, egressId);

      const encryptedCall = callEncryptionService.isCallEncrypted(call);
      traceCallE2ee(call.externalId, 'recording.started', 'ok', {
        recordingId: recording.id,
        egressId,
        engine: config.callRecording.engine,
        encryptedCall,
        viaTemplate: encryptedCall && Boolean(config.callRecording.templateUrl),
        segmentEncryption: config.callRecording.segmentEncryption,
      });

      logger.info(`[CallRecording] Started ${recordingType} HLS recording for call ${call.externalId}, recordingId=${recording.id}, egressId=${egressId}, segments=${paths.segmentPrefix}`);
      const withEgress = { ...recording, egressId, segmentPrefix: paths.segmentPrefix };

      // Publish active-recording state to room metadata so all clients (incl. late
      // joiners) show the indicator (H4). Non-blocking; the DB row is authoritative.
      const starter = await repositories.users.findById(startedBy).catch(() => null);
      void livekitService.setRecordingState(call.externalId, {
        recordingId: recording.id,
        startedBy,
        startedByName: starter?.name ?? null,
        startedAt: new Date(recording.startedAt).getTime(),
        recordingType: recording.recordingType,
      });

      return { recording: withEgress, alreadyActive: false };
    } catch (error) {
      // Free the single-active lock so the call is immediately recordable again (H1).
      logger.error(`[CallRecording] startEgress failed for call ${call.externalId}, recordingId=${recording.id}:`, error);
      traceCallE2ee(call.externalId, 'recording.started', 'failed', {
        recordingId: recording.id,
        error: error instanceof Error ? error.message : String(error),
      });
      await repositories.callRecordings.markRecordingFailed(recording.id).catch((e) =>
        logger.error(`[CallRecording] failed to mark recording ${recording.id} RECORDING_FAILED:`, e));
      return null;
    }
  }

  private async startEgress(
    call: DbCall,
    recordingType: RecordingType,
    paths: { filenamePrefix: string; playlistPath: string },
  ): Promise<string> {
    const output = new SegmentedFileOutput({
      protocol: SegmentedFileProtocol.HLS_PROTOCOL,
      filenamePrefix: paths.filenamePrefix,
      playlistName: paths.playlistPath,
      segmentDuration: SEGMENT_DURATION_SECONDS,
      output: this.buildUploadOutput(),
    });

    // An end-to-end encrypted call is recorded through our template page, which joins with
    // the call key (it fetches it with egress's recorder token), so egress records decrypted
    // media. The controller refuses encrypted calls when no template is configured.
    const customBaseUrl = callEncryptionService.isCallEncrypted(call) ? config.callRecording.templateUrl : undefined;
    let info: EgressInfo;
    if (recordingType === RecordingType.AUDIO_ONLY) {
      info = await this.egressClient.startRoomCompositeEgress(call.externalId, output, {
        audioOnly: true,
        ...(customBaseUrl ? { customBaseUrl } : {}),
      });
    } else {
      // AUDIO_SCREEN: speaker-dark keeps the active screen-share large.
      // AUDIO_VIDEO: grid-dark shows all camera tiles equally.
      const layout = recordingType === RecordingType.AUDIO_SCREEN ? 'speaker-dark' : 'grid-dark';
      info = await this.egressClient.startRoomCompositeEgress(call.externalId, output, {
        layout,
        audioOnly: false,
        ...(customBaseUrl ? { customBaseUrl } : {}),
      });
    }
    return info.egressId;
  }

  /**
   * Stop a specific recording. Moves ACTIVE → STOPPED (freeing the lock) and asks
   * the egress worker to flush + upload; the egress_ended webhook finalises it.
   * Authorization (starter-only) is enforced in the controller.
   */
  async stopRecording(recording: CallRecording, callExternalId: string): Promise<void> {
    await repositories.callRecordings.markStopped(recording.id);
    await this.stopEgress(recording, callExternalId);

    // Clear the active-recording indicator on every stop path (HTTP stop, call-end).
    // The egress_ended webhook still finalizes the file. Non-blocking; row is authoritative.
    const call = await repositories.calls.findById(recording.callId);
    if (call) void livekitService.setRecordingState(call.externalId, null);
  }

  /**
   * Stop the ACTIVE recording for a call (looked up by externalId / room name).
   * Used when the call ends so egress can flush to storage before the room tears
   * down (LiveKit also auto-ends egress, but this triggers a graceful stop).
   */
  async stopActiveRecordingsForCall(callExternalId: string): Promise<void> {
    const call = await repositories.calls.findByExternalId(callExternalId);
    if (!call) return;
    const active = await repositories.callRecordings.findActiveByCallId(call.id);
    if (!active) return;
    await this.stopRecording(active, call.externalId);
  }

  /** Tell the egress worker to stop, if it is still running. */
  private async stopEgress(recording: CallRecording, callExternalId: string): Promise<void> {
    let egressId = this.activeEgress.get(recording.id) ?? recording.egressId ?? undefined;
    if (!egressId) {
      logger.warn('[CallRecording] egress_tracking_lost', { recording: recording.id, call: callExternalId, reason: 'no_egressId_on_row' });
      return;
    }
    this.activeEgress.delete(recording.id);
    if (isRecorderId(egressId)) {
      try {
        await callRecorderJobs.stop(egressId);
        logger.info(`[CallRecording] Asked the recorder to stop ${egressId} for recording ${recording.id}`);
      } catch (err) {
        logger.error(`[CallRecording] Failed to stop recorder ${egressId} for recording ${recording.id}:`, err);
      }
      return;
    }
    try {
      const [egressInfo] = await this.egressClient.listEgress({ egressId });
      const stoppable =
        egressInfo?.status === EgressStatus.EGRESS_STARTING ||
        egressInfo?.status === EgressStatus.EGRESS_ACTIVE;
      if (!stoppable) {
        const statusName = egressInfo ? (EgressStatus[egressInfo.status] ?? egressInfo.status) : 'unknown';
        logger.info(`[CallRecording] Egress ${egressId} already in terminal state ${statusName}, skipping stop`);
        return;
      }
      await this.egressClient.stopEgress(egressId);
      logger.info(`[CallRecording] Gracefully stopped egress ${egressId} for recording ${recording.id}`);
    } catch (err) {
      logger.error(`[CallRecording] Failed to stop egress ${egressId} for recording ${recording.id}:`, err);
    }
  }

  /**
   * Retry fileExists with exponential backoff to handle the race between the
   * egress_ended webhook arriving and GCS propagation completing.
   * Attempts: 1s → 4s → 16s → 64s → 256s (341s total max wait)
   */
  private async waitForFileExists(path: string, maxAttempts = 5, initialDelayMs = 1000): Promise<boolean> {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const exists = await this.storageService.fileExists(path);
        if (exists) return true;
      } catch (err) {
        logger.warn(`[CallRecording] fileExists check threw on attempt ${attempt} for ${path}: ${err}`);
      }
      if (attempt < maxAttempts) {
        const delay = initialDelayMs * Math.pow(4, attempt - 1);
        logger.info(`[CallRecording] File not yet available at ${path}, retrying in ${delay}ms (attempt ${attempt}/${maxAttempts})`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
    return false;
  }

  /**
   * Handle the egress_ended webhook, correlated by egressId (C2). Egress now
   * produces HLS segments, so this moves the row to PROCESSING and enqueues the
   * stitch job rather than finalising directly. Even on egress failure we salvage
   * a partial recording if any segments landed; only a truly empty recording
   * moves to UPLOAD_FAILED (freeing the lock).
   */
  async handleEgressEnded(egressId: string, completedSuccessfully: boolean): Promise<void> {
    const recording = await repositories.callRecordings.findByEgressId(egressId);
    if (!recording) {
      logger.warn('[CallRecording] egress_ended_no_recording', { egressId, reason: 'no_row_for_egressId' });
      return;
    }
    // activeEgress is keyed by recording.id — delete by that, not egressId, or the entry leaks.
    this.activeEgress.delete(recording.id);

    // Only rows still awaiting egress act on this; anything else is a redelivery.
    if (recording.status !== 'RECORDING_ACTIVE' && recording.status !== 'RECORDING_STOPPED') {
      logger.info(`[CallRecording] egress_ended ignored — recording ${recording.id} already in state ${recording.status}`);
      return;
    }

    if (!(await this.hasSegments(recording.segmentPrefix))) {
      await repositories.callRecordings.markUploadFailed(recording.id);
      logger.warn('[CallRecording] recording_upload_failed', { recording: recording.id, egressId, completedSuccessfully, reason: 'no_segments' });
      return;
    }

    await repositories.callRecordings.markProcessing(recording.id);
    const { recordingStitchQueue } = await import('@/queues/recordingStitchQueue');
    await recordingStitchQueue.enqueue(recording.id);
    logger.info(`[CallRecording] recording ${recording.id} PROCESSING — stitch enqueued (completedSuccessfully=${completedSuccessfully})`);
  }

  /**
   * Stitch a recording's HLS segments into a single MP4 (called by the stitch
   * queue). Downloads the playlist + segments, remuxes with ffmpeg, uploads the
   * MP4, marks UPLOADED, deletes the segments, then posts the thread message.
   * Throws on a stitch/upload failure (after marking PROCESSING_FAILED) so the
   * queue retries; message posting is best-effort and never reverts the upload.
   */
  async stitchRecording(recordingId: string): Promise<void> {
    const recording = await repositories.callRecordings.findById(recordingId);
    if (!recording) {
      logger.warn('[CallRecording] stitch_no_recording', { recordingId });
      return;
    }
    if (recording.status !== 'PROCESSING_RECORDING' && recording.status !== 'PROCESSING_FAILED') {
      logger.info(`[CallRecording] stitch skipped — recording ${recordingId} in state ${recording.status}`);
      return;
    }
    const call = await repositories.calls.findById(recording.callId);
    if (!call || !recording.segmentPrefix) {
      await repositories.callRecordings.markProcessingFailed(recordingId);
      logger.error('[CallRecording] stitch_missing_context', { recordingId, hasCall: !!call, segmentPrefix: recording.segmentPrefix });
      return;
    }

    const paths = this.buildPaths(call.externalId, recordingId);
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), `rec-${recordingId}-`));
    try {
      await this.downloadSegments(recording.segmentPrefix, workDir);
      if (config.callRecording.segmentEncryption && callEncryptionService.isCallEncrypted(call)) {
        await this.decryptEgressSegments(call, recording, workDir);
      } else {
        // Segments of this call were uploaded without egress segment encryption.
        traceCallE2ee(call.externalId, 'recording.segments_opened', 'skipped', {
          recordingId,
          segmentsLocked: false,
          encryptedCall: callEncryptionService.isCallEncrypted(call),
        });
      }
      const localOut = path.join(workDir, 'out.mp4');
      const localPlaylist = path.join(workDir, path.basename(paths.playlistPath));
      await closeHlsPlaylist(localPlaylist);
      await stitchHlsToMp4(localPlaylist, localOut);

      const mimetype = recordingMimetype(recording.recordingType);
      const buffer = await fs.readFile(localOut);
      // As the workspace (bypassAcl): stored under its storage key when storage encryption is on.
      await uploadStitchedRecording({
        startedBy: recording.startedBy,
        workspaceId: call.workspaceId,
        path: paths.mp4Path,
        buffer,
        contentType: mimetype,
      });
      if (!(await this.waitForFileExists(paths.mp4Path))) {
        throw new Error(`stitched MP4 not found at ${paths.mp4Path}`);
      }
      void traceStoredObject(call.externalId, 'recording.stored', this.storageService, paths.mp4Path, { recordingId });

      // Before markUploaded, so a recording is never reported playable without its attachment.
      if (isRecording(call)) {
        await this.attachNoteTakerRecording(call, recording, paths.mp4Path, buffer.length);
      }

      await repositories.callRecordings.markUploaded(recordingId, { storagePath: paths.mp4Path });
      logger.info(`[CallRecording] recording ${recordingId} UPLOADED (stitched), path=${paths.mp4Path}`);
      await this.deleteSegments(recording.segmentPrefix);

      // NOTE_TAKER (headless) calls have no thread to post into.
      if (!isRecording(call)) {
        try {
          await this.postRecordingMessageAndAttachment(call, { ...recording, storagePath: paths.mp4Path });
        } catch (err) {
          logger.error(`[CallRecording] Failed to post recording message/attachment for recording ${recordingId}:`, err);
        }
      }
    } catch (err) {
      await repositories.callRecordings.markProcessingFailed(recordingId).catch(() => {});
      logger.error(`[CallRecording] stitch failed for recording ${recordingId}:`, err);
      throw err;
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async sweepRecorderJobs(): Promise<void> {
    const recordings = await repositories.callRecordings.findAwaitingRecorder(new Date(Date.now() - RECORDER_SWEEP_AFTER_MS));
    for (const recording of recordings) {
      const recorderId = recording.egressId;
      if (!isRecorderId(recorderId)) continue;
      try {
        const state = await callRecorderJobs.state(recorderId);
        if (state === 'failed' || state === 'completed' || state === 'unknown') {
          logger.warn('[CallRecording] recorder_job_ended_unreported', { recording: recording.id, recorderId, state });
          await this.handleEgressEnded(recorderId, false);
          continue;
        }
        const waitedMs = Date.now() - new Date(recording.startedAt).getTime();
        const unstarted = state === 'waiting' || state === 'prioritized' || state === 'delayed';
        if (unstarted && waitedMs > RECORDER_UNSTARTED_LIMIT_MS && (await callRecorderJobs.removeUnstarted(recorderId))) {
          logger.warn('[CallRecording] recorder_job_never_started', { recording: recording.id, recorderId, waitedMs });
          await this.handleEgressEnded(recorderId, false);
        }
      } catch (err) {
        logger.error(`[CallRecording] recorder sweep failed for recording ${recording.id}:`, err);
      }
    }
  }

  /** True if any HLS object landed under the prefix (segments or playlist). */
  private async hasSegments(segmentPrefix: string | null): Promise<boolean> {
    if (!segmentPrefix) return false;
    try {
      const files = await this.storageService.listFiles(segmentPrefix);
      return files.length > 0;
    } catch (err) {
      logger.warn(`[CallRecording] listFiles failed for ${segmentPrefix}: ${err}`);
      return false;
    }
  }

  /** Download every object under the HLS prefix into a flat local dir (by basename). */
  private async downloadSegments(segmentPrefix: string, destDir: string): Promise<void> {
    const files = await this.storageService.listFiles(segmentPrefix);
    if (files.length === 0) throw new Error(`no segments under ${segmentPrefix}`);
    await Promise.all(files.map(async (f) => {
      const buffer = await this.storageService.getFileBuffer(f.name);
      await fs.writeFile(path.join(destDir, path.basename(f.name)), buffer);
    }));
  }

  /**
   * An encrypted call's segments come from the Xyne egress fork sealed with the recording's
   * storage key. The stitch worker is the recording's `stitch` client: the encryption service
   * grants it the same key, which only its own pinned key opens. Every object is decrypted in
   * place in this worker's private temp dir; anything that does not open fails the stitch.
   */
  private async decryptEgressSegments(call: DbCall, recording: CallRecording, workDir: string): Promise<void> {
    const { stitchClientKey, proxyServerKeys } = config.callRecording;
    if (!stitchClientKey || !proxyServerKeys) {
      throw new Error('CALL_RECORDING_STITCH_CLIENT_KEY and CALL_RECORDING_PROXY_SERVER_KEYS are required to stitch encrypted segments');
    }
    const sealed = await withCallE2eeTrace(call.externalId, () => getEncryptionProvider().sealRecordingStorageKey({
      workspaceId: call.workspaceId,
      recordingId: recording.id,
      proxyClient: { role: 'stitch', version: parseClientKey(stitchClientKey).version },
    }));
    const key = openRecordingGrant({
      clientKey: stitchClientKey,
      serverKeys: proxyServerKeys,
      keyVersion: sealed.keyVersion,
      recordingId: recording.id,
      grant: sealed.grant,
    });
    const names = await fs.readdir(workDir);
    for (const name of names) {
      const file = path.join(workDir, name);
      await fs.writeFile(file, openEgressObject(key, recording.id, name, await fs.readFile(file)), { mode: 0o600 });
    }
    logger.info(`[CallRecording] decrypted ${names.length} egress objects for recording ${recording.id}`);
    traceCallE2ee(call.externalId, 'recording.segments_opened', 'ok', {
      recordingId: recording.id,
      segmentsLocked: true,
      objects: names.length,
      boundary: 'plaintext_in_stitch_worker',
    });
  }

  /** Remove all HLS segments + playlist once the MP4 is safely stored. */
  private async deleteSegments(segmentPrefix: string): Promise<void> {
    try {
      const files = await this.storageService.listFiles(segmentPrefix);
      await Promise.all(files.map((f) => this.storageService.deleteFile(f.name).catch((e) =>
        logger.warn(`[CallRecording] failed to delete segment ${f.name}: ${e}`))));
    } catch (err) {
      logger.warn(`[CallRecording] deleteSegments failed for ${segmentPrefix}: ${err}`);
    }
  }

  /**
   * Post one thread message per recording (M3), carrying its own attachment.
   * The attachment metadata uses the 'recording' discriminator and carries
   * recordingId so cleanup can target exactly this recording.
   */
  private async postRecordingMessageAndAttachment(call: DbCall, recording: CallRecording): Promise<void> {
    const headMessage = await repositories.messages.findHeadMessageByCallId(call.externalId);
    if (!headMessage) {
      logger.warn('[CallRecording] recording_message_skipped', { recording: recording.id, reason: 'head_message_not_found' });
      return;
    }

    const callCreator = await repositories.users.findById(call.createdByUserId);
    if (!callCreator?.workspaceId) {
      logger.warn('[CallRecording] recording_message_skipped', { recording: recording.id, reason: 'workspace_not_found' });
      return;
    }
    const workspaceId = callCreator.workspaceId;

    const bot = await unifiedBotUserService.getBotByBotId('xyne-automatic', workspaceId);
    const senderId = bot?.id ?? call.createdByUserId;

    const recordingName = recording.name?.trim() || 'Recording';

    // Post the per-recording thread message first so the attachment hangs off it.
    const message = await repositories.messages.create({
      conversationId: headMessage.conversationId,
      senderId,
      content: `🎙️ **${recordingName}** ready`,
      msgType: bot ? MessageType.BOT : MessageType.SYSTEM,
      showInChannel: false,
      hasAttachment: true,
      metadata: {
        messageSubtype: 'recording',
        callId: call.externalId,
        recordingId: recording.id,
        recordingType: recording.recordingType,
        contentFormat: 'markdown',
      },
    });
    await repositories.callRecordings.setMessageId(recording.id, message.messageId);

    let fileSize = 0;
    try {
      const meta = await this.storageService.getFileMetadata(recording.storagePath!);
      fileSize = parseInt(String(meta.size || '0'), 10);
    } catch (err) {
      logger.warn(`[CallRecording] Could not get file size for ${recording.storagePath}: ${err}`);
    }

    await repositories.messageAttachments.create(
      await this.buildRecordingAttachment(call, recording, {
        entityType: AttachmentEntityType.CHAT,
        entityId: message.messageId,
        conversationId: headMessage.conversationId,
        channelId: call.channelId ?? null,
        workspaceId,
        url: recording.storagePath!,
        size: fileSize,
      }),
    );

    await repositories.conversations.incrementReplyCount(headMessage.conversationId);
    logger.info(`[CallRecording] Posted recording message ${message.messageId} + attachment for recording ${recording.id}`);
  }

  /**
   * Note-taker recordings have no thread message, so their attachment belongs to the
   * recording itself and lets the player stream the file. Best-effort and retry-safe.
   */
  private async attachNoteTakerRecording(
    call: DbCall,
    recording: CallRecording,
    storagePath: string,
    size: number,
  ): Promise<void> {
    try {
      const [existing] = await repositories.messageAttachments.findByEntityIdAndType(
        recording.id,
        AttachmentEntityType.RECORDING,
      );
      const attachment =
        existing ??
        (await repositories.messageAttachments.create(
          await this.buildRecordingAttachment(call, recording, {
            entityType: AttachmentEntityType.RECORDING,
            entityId: recording.id,
            conversationId: null,
            channelId: null,
            workspaceId: recording.workspaceId,
            url: storagePath,
            size,
          }),
        ));

      if (recording.attachmentId !== attachment.id) {
        await repositories.callRecordings.setAttachmentId(recording.id, attachment.id);
      }
    } catch (err) {
      logger.error(`[CallRecording] Failed to attach note-taker recording ${recording.id}:`, err);
    }
  }

  private async buildRecordingAttachment(
    call: DbCall,
    recording: CallRecording,
    target: RecordingAttachmentTarget,
  ): Promise<CreateMessageAttachmentInput> {
    const recordingName = recording.name?.trim() || 'Recording';
    const uploader = recording.startedBy ?? call.createdByUserId;

    return {
      ...target,
      originalFilename: await recordingFilename(call.title, recordingName, target.workspaceId),
      mimetype: recordingMimetype(recording.recordingType),
      uploadedByUserId: uploader,
      createdBy: uploader,
      storageProvider: config.fileStorage.provider,
      metadata: { callId: call.externalId, recordingId: recording.id, type: 'recording' },
    };
  }

  /**
   * Update the display filename of a call's recording attachments to include the
   * (newly generated) call title. Called when a call title is generated late.
   * Operates per-recording — each recording owns its own thread message + attachment.
   */
  async updateRecordingFilename(callExternalId: string, callTitle: string | UnreadableString): Promise<void> {
    try {
      const call = await repositories.calls.findByExternalId(callExternalId);
      if (!call) return;
      const recordings = await repositories.callRecordings.listByCallId(call.id);
      for (const recording of recordings) {
        if (!recording.messageId) continue;
        const attachments = await repositories.messageAttachments.findByEntityIdAndType(
          recording.messageId,
          AttachmentEntityType.CHAT,
        );
        const label = recording.name?.trim() || 'Recording';
        const originalFilename = await recordingFilename(callTitle, label, call.workspaceId);
        for (const attachment of attachments) {
          await repositories.messageAttachments.update(attachment.id, { originalFilename });
        }
      }
      logger.info(`[CallRecording] Updated recording filenames for call ${sanitizeForLog(callExternalId)}`);
    } catch (err) {
      logger.warn(`[CallRecording] Failed to update recording filename for call ${sanitizeForLog(callExternalId)}:`, err);
    }
  }

  /**
   * Manual user delete (starter-only authz is enforced in the controller). Soft
   * delete: status → DELETED (row kept for audit), file + attachment + thread
   * message removed so the chat doesn't show a dead player.
   */
  async deleteRecording(recording: CallRecording): Promise<void> {
    if (recording.storagePath) {
      try {
        await this.storageService.deleteFile(recording.storagePath);
      } catch (err) {
        logger.warn(`[CallRecording] Could not delete file ${recording.storagePath} for recording ${recording.id}: ${err}`);
      }
    }
    // Drop any HLS segments left behind (recording deleted mid-processing).
    if (recording.segmentPrefix) {
      await this.deleteSegments(recording.segmentPrefix);
    }
    await repositories.messageAttachments.deleteByRecordingIds([recording.id]).catch((err) =>
      logger.warn(`[CallRecording] Could not delete attachment for recording ${recording.id}: ${err}`));
    if (recording.messageId) {
      try {
        await repositories.messageAttachments.deleteByMessageId(recording.messageId);
        await repositories.messages.update(recording.messageId, {
          content: 'Recording deleted',
          hasAttachment: false,
        });
      } catch (err) {
        logger.warn(`[CallRecording] Could not clean message ${recording.messageId} for recording ${recording.id}: ${err}`);
      }
    }
    await repositories.callRecordings.markDeleted(recording.id);
    logger.info(`[CallRecording] Soft-deleted recording ${recording.id}`);
  }

  /** Create a readable stream for a recording file from storage, by recording id. */
  async streamRecordingById(recordingId: string): Promise<{ stream: NodeJS.ReadableStream; filename: string } | null> {
    const path = await this.getStoragePathById(recordingId);
    if (!path) return null;
    const stream = await this.storageService.createReadStream(path);
    const filename = path.split('/').pop() ?? `recording-${recordingId}.mp4`;
    return { stream, filename };
  }

  async getRecordingMetadataById(recordingId: string): Promise<Record<string, unknown> | null> {
    const path = await this.getStoragePathById(recordingId);
    if (!path) return null;
    try {
      return await this.storageService.getFileMetadata(path) as Record<string, unknown>;
    } catch (err) {
      logger.warn(`[CallRecording] getRecordingMetadataById failed for ${recordingId}: ${err}`);
      return null;
    }
  }

  /** Resolve a recording's storage path, verifying the file still exists. */
  async getStoragePathById(recordingId: string): Promise<string | null> {
    const recording = await repositories.callRecordings.findById(recordingId);
    if (!recording?.storagePath) {
      logger.warn(`[CallRecording] getStoragePathById: no storagePath for recording ${recordingId}`);
      return null;
    }
    try {
      const exists = await this.storageService.fileExists(recording.storagePath);
      if (!exists) {
        logger.warn(`[CallRecording] getStoragePathById: file not found at ${recording.storagePath}`);
        return null;
      }
    } catch (err) {
      logger.error(`[CallRecording] getStoragePathById: fileExists threw for ${recording.storagePath}:`, err);
      return null;
    }
    return recording.storagePath;
  }

  /**
   * Cleanup expired recordings (cron). Two passes for different retention windows.
   * Deletes the file, marks the row EXPIRED, and removes the recording's thread
   * message attachment so the chat doesn't show a dead player (H2).
   */
  async cleanupExpiredRecordings(): Promise<void> {
    let totalCleaned = 0;

    const passes: Array<{ days: number; types: RecordingType[] }> = [
      { days: this.getRetentionDays(), types: [RecordingType.AUDIO_ONLY] },
      { days: config.screenRecording.retentionDays, types: [RecordingType.AUDIO_SCREEN, RecordingType.AUDIO_VIDEO] },
    ];

    for (const pass of passes) {
      if (pass.days <= 0) continue;
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - pass.days);
      for (const type of pass.types) {
        const expired = await repositories.callRecordings.findExpiredUploaded(cutoff, type);
        for (const recording of expired) {
          try {
            if (recording.storagePath) {
              await this.storageService.deleteFile(recording.storagePath);
            }
            await repositories.callRecordings.markExpired(recording.id);
            await repositories.messageAttachments.deleteByRecordingIds([recording.id]);
            if (recording.messageId) {
              await repositories.messageAttachments.deleteByMessageId(recording.messageId);
              await repositories.messages.update(recording.messageId, {
                content: 'Recording expired',
                hasAttachment: false,
              });
            }
            logger.info(`[CallRecording] Expired recording ${recording.id} (${type}), path=${recording.storagePath}`);
            totalCleaned++;
          } catch (err) {
            logger.error(`[CallRecording] Failed to expire recording ${recording.id}:`, err);
          }
        }
      }
    }

    if (totalCleaned > 0) {
      logger.info(`[CallRecording] Cleaned up ${totalCleaned} expired recordings`);
    }
  }
}

export const callRecordingService = new CallRecordingService();
