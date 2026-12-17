import { logger } from '@/utils/logger';
import { CallStatus, CallOrigin, CallType } from '@xyne/shared';
import { isHumanParticipant, livekitService } from '@/services/liveKitService';
import { repositories } from '@/database/repositories';
import { PENDING_CALL_TTL_MS } from '@/database/repositories/callRepository';
import { callActivationService } from '@/services/callActivationService';
import { recurringCallService } from '@/services/recurringCallService';
import { callSideEffectService } from '@/services/callSideEffectService';
import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import { logDetailedSummaryFailed } from '@/services/detailedSummaryFailureLog';
import { userActivityStatusService } from '@/services/userActivityStatusService';
import type { DbCall } from '@/database/db';
import { forEachWorkspace } from '@/bypassAcl/tenantUtils';

const POLL_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

// A recording whose detailed summary has been 'pending' this long with no row
// activity is treated as stranded (the API process that owned the in-flight
// generation is gone). Must stay above the worst-case honest run — roughly
// 55 min with callLlmRetry's 5 attempts × 5 min timeout plus 2/4/8/16 min
// backoff — so a slow-but-alive run is not swept prematurely. If one is, it
// simply overwrites 'failed' with 'ready' when it finishes.
const SUMMARY_PENDING_STALE_MS = 60 * 60 * 1000; // 1 hour
const SUMMARY_SWEEP_BATCH_SIZE = 50;

const ACTIVE_CALL_BATCH_SIZE = 100;
const STALE_SCHEDULED_BATCH_SIZE = 100;
/** Grace for participant_joined to arrive before an occupied PENDING room is activated from here. */
const PENDING_ACTIVATION_RETRY_AGE_MS = 60 * 1000;
const STRANDED_PARTICIPANT_BATCH_SIZE = 100;
const IN_CALL_SWEEP_BATCH_SIZE = 500;

/**
 * Call Validation Worker
 *
 * Runs periodically to validate active calls against LiveKit room state.
 * Automatically ends calls that:
 * - Have no corresponding LiveKit room
 * - Have zero active participants in LiveKit
 *
 * Also sweeps HEADLESS recordings whose detailed summary has been stuck in
 * 'pending' for over an hour, marking them 'failed' so the recording screen
 * offers "Try again" instead of shimmering forever.

 *
 * This replaces the frontend-triggered validateRooms endpoint to avoid
 * unnecessary API calls triggered by participant updates.
 */
export class CallValidationWorker {
  private static instance: CallValidationWorker;
  private intervalId: NodeJS.Timeout | null = null;
  private isRunning = false;

  private constructor() {}

  public static getInstance(): CallValidationWorker {
    if (!CallValidationWorker.instance) {
      CallValidationWorker.instance = new CallValidationWorker();
    }
    return CallValidationWorker.instance;
  }

  public async start(): Promise<void> {
    if (this.intervalId) {
      logger.warn('[CallValidationWorker] Worker already running');
      return;
    }

    logger.info(`[CallValidationWorker] Starting worker (interval: ${POLL_INTERVAL_MS}ms)`);

    // Run immediately on start
    await this.validateActiveCalls();

    // Schedule periodic validation
    this.intervalId = setInterval(() => {
      void this.validateActiveCalls();
    }, POLL_INTERVAL_MS);

    logger.info('[CallValidationWorker] Worker started successfully');
  }

  public stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
      logger.info('[CallValidationWorker] Worker stopped');
    }
  }

  private async validateActiveCalls(): Promise<void> {
    // Prevent concurrent executions
    if (this.isRunning) {
      logger.debug('[CallValidationWorker] Validation already in progress, skipping');
      return;
    }

    this.isRunning = true;

    try {
      logger.info('[CallValidationWorker] Starting validation cycle');

      // One workspace at a time, each cycle inside that workspace's scope; the checks run in parallel.
      await forEachWorkspace(
        ['Call', 'CallParticipant', 'User', 'Message'],
        'call validation: settle stale calls, participants and summaries, one workspace at a time',
        'call-validation-worker',
        async () =>
          await Promise.all([
            this.validateLiveActiveCalls(),
            this.cleanupStaleScheduledCalls(),
            this.cleanupStalePendingCalls(),
            this.failStalePendingSummaries(),
            this.clearStaleInCallUsers(),
            this.markStrandedParticipantsAsLeft(),
          ]),
      );

      logger.info('[CallValidationWorker] Validation cycle completed');
    } catch (error) {
      logger.error('[CallValidationWorker] Error during validation cycle:', error);
    } finally {
      this.isRunning = false;
    }
  }

  private async validateLiveActiveCalls(): Promise<void> {
    try {
      const activeCalls = await repositories.calls.findAllActiveCalls(ACTIVE_CALL_BATCH_SIZE);

      if (activeCalls.length === 0) {
        logger.debug('[CallValidationWorker] No active calls to validate');
        return;
      }

      logger.info(`[CallValidationWorker] Validating ${activeCalls.length} active calls`);

      // Fetch all room info in a single API call (much more efficient than one call per room)
      const roomNames = activeCalls.map(call => call.externalId);
      const roomInfos = await livekitService.listRooms(roomNames);
      
      // Create a map for quick lookup: roomName -> roomInfo
      const roomInfoMap = new Map(roomInfos.map(room => [room.name, room]));

      logger.debug(`[CallValidationWorker] Fetched info for ${roomInfos.length}/${roomNames.length} rooms from LiveKit`);

      // Validate each call sequentially using the fetched room data
      for (const call of activeCalls) {
        await this.validateCall(call, roomInfoMap);
      }
    } catch (error) {
      logger.error('[CallValidationWorker] Error validating live active calls:', error);
    }
  }

  /**
   * Defense mechanism: find SCHEDULED calls whose endsAt has passed and
   * verify there is no active LiveKit room for them. If there is no room,
   * mark the call as ENDED. This catches cases where the Bull auto-end job
   * was lost (e.g. Redis restart, cancelled instance chain broken, etc.).
   */
  private async cleanupStaleScheduledCalls(): Promise<void> {
    try {
      const staleCalls = await repositories.calls.findStaleScheduledCalls(STALE_SCHEDULED_BATCH_SIZE, [
        CallOrigin.GOOGLE_CALENDAR,
        CallOrigin.MICROSOFT_CALENDAR,
      ]);

      if (staleCalls.length === 0) {
        logger.debug('[CallValidationWorker] No stale scheduled calls found');
        return;
      }

      logger.info(`[CallValidationWorker] Found ${staleCalls.length} stale scheduled call(s) to inspect`);

      // Batch-fetch room info for all stale calls
      const roomNames = staleCalls.map(call => call.externalId);
      const roomInfos = await livekitService.listRooms(roomNames);
      const roomInfoMap = new Map(roomInfos.map(room => [room.name, room]));

      for (const call of staleCalls) {
        await this.endStaleScheduledCall(call, roomInfoMap);
      }
    } catch (error) {
      logger.error('[CallValidationWorker] Error cleaning up stale scheduled calls:', error);
    }
  }

  /**
   * A PENDING row is normally activated by the first participant_joined or cancelled
   * by room_finished. Two things can leave it behind: the activation failed (or the
   * webhook never arrived) while people are in the room, or nobody ever joined and
   * room_finished was lost. The first is retried from the stored intent once the row
   * is a minute old; the second is cancelled after PENDING_CALL_TTL_MS. A room with a
   * person in it is never cancelled: a real call must not end up CANCELLED with its
   * participants, conversation and history missing.
   *
   * Only people count. numParticipants includes agents and egress, and an agent
   * dispatched at room creation sits in the room before anyone joins; activating on
   * that would ring the invitees for a call nobody is in.
   */
  private async cleanupStalePendingCalls(): Promise<void> {
    try {
      const now = Date.now();
      const retryBefore = new Date(now - PENDING_ACTIVATION_RETRY_AGE_MS);
      const cancelBefore = new Date(now - PENDING_CALL_TTL_MS);
      const staleCalls = await repositories.calls.findStalePendingCalls(STALE_SCHEDULED_BATCH_SIZE, retryBefore);
      if (staleCalls.length === 0) return;

      const roomInfos = await livekitService.listRooms(staleCalls.map(call => call.externalId));
      const nonEmptyRooms = new Set(
        roomInfos.filter(room => room.numParticipants > 0).map(room => room.name as string),
      );

      for (const call of staleCalls) {
        if (nonEmptyRooms.has(call.externalId)) {
          let joinerId: string | undefined;
          try {
            const participants = await livekitService.listParticipantsOrThrow(call.externalId);
            joinerId = participants.find(isHumanParticipant)?.identity;
          } catch (error) {
            // Unknown occupancy: neither activate nor cancel; the next sweep looks again.
            logger.error(`[CallValidationWorker] Failed to list participants for pending call ${call.externalId}:`, error);
            continue;
          }
          if (joinerId) {
            // Note-taker recordings activate through noteTakerCallRepository, not the
            // channel-call path; leave an occupied one for its own webhook.
            if (call.callType !== CallType.HEADLESS) {
              await this.retryPendingActivation(call, joinerId);
            }
            continue;
          }
          // Only agents or egress: nobody has joined, so treat it like an empty room.
        }
        if (call.createdAt >= cancelBefore) continue;
        const cancelled = await repositories.calls.cancelPendingCall(call.id, new Date());
        if (cancelled) {
          logger.info(`[CallValidationWorker] Cancelled stale pending call ${call.externalId}`);
        }
      }
    } catch (error) {
      logger.error('[CallValidationWorker] Error cleaning up stale pending calls:', error);
    }
  }

  /** A person is in the room but its participant_joined never activated the row: do it now. */
  private async retryPendingActivation(call: DbCall, joiningUserId: string): Promise<void> {
    try {
      logger.warn(`[CallValidationWorker] pending_call_activation_retry | room=${call.externalId}, joiner=${joiningUserId}`);
      const activated = await callActivationService.activatePendingCall(call, joiningUserId);
      if (activated) {
        logger.info(`[CallValidationWorker] Activated pending call ${call.externalId} from its stored intent`);
      }
    } catch (error) {
      logger.error(`[CallValidationWorker] Failed to retry activation for pending call ${call.externalId}:`, error);
    }
  }

  private async endStaleScheduledCall(call: DbCall, roomInfoMap: Map<string, any>): Promise<void> {
    const { id: callId, externalId, recurringSeriesId } = call;

    try {
      const roomInfo = roomInfoMap.get(externalId);

      if (roomInfo && roomInfo.numParticipants > 0) {
        // A live room exists with active participants — the call is actually ongoing.
        // The webhook will handle transitioning it to ENDED when the room finishes.
        logger.info(
          `[CallValidationWorker] Stale scheduled call ${externalId} has an active LiveKit room (${roomInfo.numParticipants} participant(s)) — skipping`,
        );
        return;
      }

      // No room or empty room — safe to end
      await repositories.calls.update(callId, { status: CallStatus.ENDED });
      logger.info(
        `[CallValidationWorker] Ended stale scheduled call ${externalId} — endsAt passed with no active LiveKit room`,
      );

      // Trigger recurring series chain so the next instance gets its Bull jobs
      if (recurringSeriesId) {
        try {
          await Promise.all([
            recurringCallService.replenishInstanceBuffer(recurringSeriesId),
            recurringCallService.scheduleJobsForNextInstance(recurringSeriesId, call.endsAt ?? new Date()),
          ]);
          logger.info(
            `[CallValidationWorker] Replenished buffer and scheduled next Bull jobs for series ${recurringSeriesId}`,
          );
        } catch (err) {
          logger.error(
            `[CallValidationWorker] Failed to replenish/schedule next jobs for series ${recurringSeriesId}:`,
            err,
          );
        }
      }
    } catch (error) {
      logger.error(`[CallValidationWorker] Failed to clean up stale scheduled call ${externalId}:`, error);
    }
  }

  /**
   * Defense mechanism for stranded summary generation: summary work runs
   * in-process in the API (awaited in the transcript-ready webhook, or
   * fire-and-forget from the regenerate endpoint), so a backend restart
   * mid-run leaves Call.metadata.detailedSummaryStatus at 'pending' with
   * nothing to ever flip it. Marking such rows 'failed' lets the recording
   * screen (which trusts the backend status) surface "Try again" — the
   * status change reaches open screens through Zero sync.
   */
  private async failStalePendingSummaries(): Promise<void> {
    try {
      const staleBefore = new Date(Date.now() - SUMMARY_PENDING_STALE_MS);
      const staleCalls = await repositories.calls.findStalePendingSummaryCalls(
        SUMMARY_SWEEP_BATCH_SIZE,
        staleBefore,
      );

      if (staleCalls.length === 0) {
        logger.debug('[CallValidationWorker] No stale pending summaries found');
        return;
      }

      logger.info(
        `[CallValidationWorker] Found ${staleCalls.length} recording(s) with a summary stuck in 'pending'`,
      );

      for (const call of staleCalls) {
        await this.failStalePendingSummary(call);
      }
    } catch (error) {
      logger.error('[CallValidationWorker] Error sweeping stale pending summaries:', error);
    }
  }

  private async failStalePendingSummary(call: DbCall): Promise<void> {
    const { externalId, endedAt, updatedAt } = call;

    try {
      await noteTakerTranscriptService.markDetailedSummaryStatus(call, 'failed');
      logDetailedSummaryFailed(externalId, 'stale_pending_swept');
      logger.info(
        `[CallValidationWorker] [${externalId}] detailed_summary_status_updated | from=pending, to=failed, reason=stale_pending_swept`,
        { endedAt, updatedAt },
      );
    } catch (error) {
      logger.error(`[CallValidationWorker] Failed to sweep stale pending summary ${externalId}:`, error);
    }
  }

  /**
   * Clear activityStatus = IN_CALL for users who are no longer in any active call.
   */
  private async clearStaleInCallUsers(): Promise<void> {
    try {
      const cleared = await userActivityStatusService.reconcileInCallUsers(IN_CALL_SWEEP_BATCH_SIZE);

      if (cleared > 0) {
        logger.info(`[CallValidationWorker] Cleared stale IN_CALL activity status for ${cleared} user(s)`);
      } else {
        logger.debug('[CallValidationWorker] No stale IN_CALL users found');
      }
    } catch (error) {
      logger.error('[CallValidationWorker] Error clearing stale IN_CALL users:', error);
    }
  }

  /**
   * Mark ACCEPTED participants of calls that are no longer live as LEFT.
   */
  private async markStrandedParticipantsAsLeft(): Promise<void> {
    try {
      const calls = await repositories.calls.findCallsWithStrandedParticipants(
        STRANDED_PARTICIPANT_BATCH_SIZE,
      );

      if (calls.length === 0) {
        logger.debug('[CallValidationWorker] No stranded ACCEPTED participants found');
        return;
      }

      let repaired = 0;

      for (const call of calls) {
        try {
          repaired += await repositories.calls.markStrandedParticipantsAsLeft(
            call.id,
            call.endedAt ?? new Date(),
          );
        } catch (error) {
          logger.error(
            `[CallValidationWorker] Failed to repair stranded participants for call ${call.externalId}:`,
            error,
          );
        }
      }

      logger.info(
        `[CallValidationWorker] Marked ${repaired} stranded participant(s) as LEFT across ${calls.length} non-live call(s)`,
      );
    } catch (error) {
      logger.error('[CallValidationWorker] Error repairing stranded participants:', error);
    }
  }

  private async validateCall(call: DbCall, roomInfoMap: Map<string, any>): Promise<void> {
    const { externalId } = call;
    
    try {
      // Get room info from the pre-fetched map (no API call needed)
      const roomInfo = roomInfoMap.get(externalId);

      let shouldEndCall = false;
      let reason = '';

      // Check if room doesn't exist
      if (!roomInfo) {
        shouldEndCall = true;
        reason = 'room not found';
      } else {
        // Use numParticipants from room info (no need for separate listParticipants call)
        logger.debug(
          `[CallValidationWorker] Room ${externalId} - numParticipants: ${roomInfo.numParticipants}`,
        );

        // Check if room has no active participants
        if (roomInfo.numParticipants === 0) {
          shouldEndCall = true;
          reason = 'no active participants';
        }
      }

      // Mark call as ended if either condition is true
      if (shouldEndCall) {
        await callSideEffectService.endOrphanedCall(call, reason);

        logger.info('[CallValidationWorker] Transcript will be processed when user views the ended call message');
      }
    } catch (error) {
      logger.error(`[CallValidationWorker] Failed to validate call ${externalId}:`, error);
      // Continue with other calls even if one fails
    }
  }
}

export const callValidationWorker = CallValidationWorker.getInstance();

