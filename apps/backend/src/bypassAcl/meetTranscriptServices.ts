import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import { type SealedTranscriptStats, type TranscriptEntry, transcriptService } from '@/services/transcriptService';
import { asService } from './base';
import type { DbCall } from '@/database/db';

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
  entries: TranscriptEntry[],
): Promise<void> {
  return asMeetTranscriptOwner(
    call,
    "meet transcript worker has no HTTP tenant context; saves the organiser's own meeting transcript on their call",
    () => transcriptService.storeRawTranscript(call.externalId, entries),
  );
}

/**
 * Seals a Meet transcript the egress proxy fetched (its encrypted `pages`) and stores it on the
 * organiser's call, as the organiser. Null when it has no entries.
 */
export function storeSealedMeetTranscriptAsOwner(
  call: OwnedCall & Pick<DbCall, 'externalId'>,
  pages: string[],
  names: Record<string, string>,
): Promise<SealedTranscriptStats | null> {
  const workspaceId = call.workspaceId;
  if (!workspaceId) throw new Error(`Call ${call.id} has no workspace`);
  return asMeetTranscriptOwner(
    call,
    "meet transcript worker has no HTTP tenant context; saves the organiser's own meeting transcript, sealed, on their call",
    () => transcriptService.storeSealedMeetTranscript(call.externalId, workspaceId, pages, names),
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
