import { randomUUID } from 'crypto';
import { CallOrigin, CallStatus, CallType, RecordingType } from '@xyne/shared';
import { config } from '@/config/env';
import { db } from '@/database/client';
import type { DbCall } from '@/database/db';
import { repositories } from '@/database/repositories';
import { noteTakerCallRepository } from '@/database/repositories/noteTakerCallRepository';
import { canvasAuthService } from '@/services/canvasAuthService';
import { getStorageService } from '@/services/storage';
import { type TranscriptEntry, transcriptService } from '@/services/transcriptService';
import { keyNewCanvas } from '@/utils/canvasContentWriter';
import { logger } from '@/utils/logger';
import { asService } from './base';

/**
 * Database and storage access for the Oats recording socket (routes/oatsStream.ts): a WebSocket
 * upgrade is authenticated by hand and has no HTTP tenant context, so its writes run as the
 * signed-in user who opened the socket, in their workspace.
 */

export interface OatsRecorder {
  userId: string;
  workspaceId: string;
}

/**
 * The recording's Call row, live from the first moment: the open socket is the recorder's join,
 * so there is no PENDING step.
 *
 * With it, the notes canvas the recorder types into, made as Scribe's start makes it
 * (callController). `metadata.notesCanvasId` is set only if that worked: a recording without
 * notes beats no recording. No summary canvas: the summary pipeline creates its own when it
 * first writes (noteTakerTranscriptService).
 */
export function createOatsRecording(recorder: OatsRecorder, externalId: string, startedAt: Date): Promise<DbCall> {
  return asService(
    ['Call', 'Canvas', 'CanvasParticipant'],
    "oats recording socket has no HTTP tenant context; creates the signed-in user's own recording and its notes canvas",
    recorder.userId,
    recorder.workspaceId,
    async () => {
      let notesCanvasId: string | null = randomUUID();
      try {
        await canvasAuthService.createCanvasForUser(notesCanvasId, recorder.userId, {
          title: 'Untitled Notes',
          metadata: { source: 'call_notes', callId: externalId, isRecording: true },
        });
        await keyNewCanvas(notesCanvasId, { emptyRow: true });
      } catch (error) {
        logger.error('[OatsStream] notes_canvas_failed', { externalId, error: error instanceof Error ? error.message : String(error) });
        notesCanvasId = null;
      }
      return await db.call.create({
        data: {
          id: randomUUID(),
          externalId,
          workspaceId: recorder.workspaceId,
          createdByUserId: recorder.userId,
          channelId: null,
          callType: CallType.HEADLESS,
          callOrigin: CallOrigin.CHANNEL,
          status: CallStatus.ACTIVE,
          timezone: 'UTC',
          isRecurring: false,
          recordingEnabled: true,
          recordingParticipants: JSON.stringify([recorder.userId]),
          startedAt,
          lastActivityAt: startedAt,
          // `transport` tells these rows from Scribe's LiveKit recordings; both are HEADLESS.
          metadata: {
            detailedSummaryReady: false,
            detailedSummaryStatus: 'pending',
            transport: 'websocket',
            ...(notesCanvasId ? { notesCanvasId } : {}),
          },
        },
      });
    },
  );
}

/** Ends the recording's Call (status ENDED, endedAt), as Scribe's creator-leave does. */
export async function endOatsRecording(recorder: OatsRecorder, externalId: string): Promise<void> {
  await asService(
    ['Call', 'Conversation', 'Message'],
    "oats recording socket has no HTTP tenant context; ends the signed-in user's own recording",
    recorder.userId,
    recorder.workspaceId,
    () =>
      noteTakerCallRepository.handleParticipantLeave({
        callExternalId: externalId,
        userId: recorder.userId,
        leftAt: new Date(),
      }),
  );
}

/**
 * Stores the recording's audio (an audio-only MP4) where Scribe's recordings live and records it
 * in call_recordings as uploaded: from there the player, the download route, delete and expiry
 * treat it as any note-taker recording.
 *
 * ponytail: no RECORDING message attachment, which Scribe's stitch adds for a note-taker
 * recording; the detail screen plays through the download route, which reads storagePath only.
 * Add it (callRecordingService.attachNoteTakerRecording) if a surface needs the attachment.
 */
export function storeOatsAudio(recorder: OatsRecorder, call: DbCall, audio: Buffer): Promise<void> {
  return asService(
    ['Call', 'CallRecording'],
    "oats recording socket has no HTTP tenant context; saves the signed-in user's own recording audio",
    recorder.userId,
    recorder.workspaceId,
    async () => {
      const recording = await repositories.callRecordings.create({
        callId: call.id,
        workspaceId: recorder.workspaceId,
        recordingType: RecordingType.AUDIO_ONLY,
        startedBy: recorder.userId,
      });
      const storagePath = `recordings/${call.externalId}/${recording.id}.mp4`;
      try {
        await getStorageService(config.gcs.transcriptionBucketName).uploadFileV2(audio, {
          path: storagePath,
          contentType: 'audio/mp4',
        });
        await repositories.callRecordings.markUploaded(recording.id, { storagePath });
      } catch (error) {
        // Not left ACTIVE: the page would wait on a file that is not coming.
        await repositories.callRecordings.markUploadFailed(recording.id).catch(() => undefined);
        throw error;
      }
    },
  );
}

/** Saves the recording's transcript where the summary pipeline reads it, under the workspace's storage key. */
export function storeOatsTranscript(recorder: OatsRecorder, externalId: string, entries: TranscriptEntry[]): Promise<void> {
  return asService(
    [],
    "oats recording socket has no HTTP tenant context; saves the signed-in user's own recording transcript",
    recorder.userId,
    recorder.workspaceId,
    () => transcriptService.storeRawTranscript(externalId, entries),
  );
}
