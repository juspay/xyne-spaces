import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import { type TranscriptEntry, transcriptService } from '@/services/transcriptService';
import type { ComposedTranscript } from '@/services/encryption/unreadableBuilder';
import { asService } from './base';
import { getUserIdentityData, identityRequest } from './userServices';
import { runInRequestContext } from '@/database/tenant/context';
import { logger } from '@/utils/logger';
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

/**
 * Saves a fetched Meet transcript on the organiser's call, as the organiser under the table ACLs
 * (the same as their own request would be). Skipped when the organiser can no longer act in the
 * call's workspace (missing, deactivated, left).
 */
export async function storeMeetTranscriptAsOwner(
  call: OwnedCall & Pick<DbCall, 'externalId'>,
  /** Plaintext entries (the Meet bot's), or a transcript compose built (Meet's own, read through the gateway). */
  transcript: TranscriptEntry[] | ComposedTranscript,
): Promise<void> {
  if (!call.workspaceId) throw new Error(`Call ${call.id} has no workspace`);
  const identity = await getUserIdentityData(call.createdByUserId, call.workspaceId);
  if (!identity) {
    logger.warn('[MEET-TRANSCRIPT] Organiser can no longer act in the workspace; transcript not stored', { callId: call.externalId });
    return;
  }
  await runInRequestContext(identityRequest(identity), async () =>
    await transcriptService.storeRawTranscript(call.externalId, transcript));
}

/** Runs the transcript pipeline (attach, AI outputs, indexing) for a saved Meet transcript, as the organiser. */
export function processMeetTranscriptAsOwner(call: DbCall): Promise<void> {
  return asMeetTranscriptOwner(
    call,
    "meet transcript worker has no HTTP tenant context; runs the transcript pipeline on the organiser's own call",
    () => noteTakerTranscriptService.processTranscript(call, true),
  );
}
