import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import { type TranscriptEntry, transcriptService } from '@/services/transcriptService';
import type { ComposedTranscript } from '@/services/encryption/unreadableBuilder';
import { asService } from './base';
import type { DbCall } from '@/database/db';
import { findCalendarMeetCallByExternalId, findMeetTranscriptUserIds, type MeetTranscriptCall } from '@/services/meetTranscriptQueries';

/**
 * Database access for the Google Meet transcript worker (services/meetTranscriptService.ts),
 * which runs in the worker process with no user session.
 */

type OwnedCall = Pick<DbCall, 'id' | 'createdByUserId' | 'workspaceId'>;

/** `fn` as the organiser of `call`, in its workspace. Not exported: callers use the named operations below. */
function asMeetTranscriptOwner<T>(call: OwnedCall, reason: string, fn: () => Promise<T>): Promise<T> {
  if (!call.workspaceId) throw new Error(`Call ${call.id} has no workspace`);
  return asService(['Call'], reason, call.createdByUserId, call.workspaceId, fn);
}

/** Saves a fetched Meet transcript on the organiser's call, as the organiser. */
export function storeMeetTranscriptAsOwner(
  call: OwnedCall & Pick<DbCall, 'externalId'>,
  /** Plaintext entries (the Meet bot's), or a transcript compose built (Meet's own, read through the gateway). */
  transcript: TranscriptEntry[] | ComposedTranscript,
): Promise<void> {
  return asMeetTranscriptOwner(
    call,
    "meet transcript worker has no HTTP tenant context; saves the organiser's own meeting transcript on their call",
    () => transcriptService.storeRawTranscript(call.externalId, transcript),
  );
}

/** Runs the transcript pipeline (attach, AI outputs, indexing) for a saved Meet transcript, as the organiser. */
export function processMeetTranscriptAsOwner(call: DbCall): Promise<void> {
  return asMeetTranscriptOwner(
    call,
    "meet transcript worker has no HTTP tenant context; runs the transcript pipeline on the organiser's own call",
    () => noteTakerTranscriptService.processTranscript(call, true),
  );
}

/**
 * The calendar Call a job of the transcript pass is for, by its external id, read in its workspace
 * (workspace filter only: the job runs for no user).
 */
export function findMeetTranscriptCallInWorkspace(externalId: string, workspaceId: string): Promise<MeetTranscriptCall | null> {
  return asService(
    ['Call'],
    'meet transcript worker: loads the calendar call a queued job is for, in its workspace',
    'meet-transcript-worker',
    workspaceId,
    async () => await findCalendarMeetCallByExternalId(externalId),
  );
}

/** Whether `userId` has Meet transcripts on, read in `workspaceId` (the job runs for no user). */
export function meetTranscriptOptedInInWorkspace(userId: string, workspaceId: string): Promise<boolean> {
  return asService(
    ['UserPreference'],
    "meet transcript worker: checks that a queued job's organiser has Meet transcripts on, in its workspace",
    'meet-transcript-worker',
    workspaceId,
    async () => (await findMeetTranscriptUserIds([userId])).has(userId),
  );
}
