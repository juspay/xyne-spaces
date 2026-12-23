import { WebhookReceiver, WebhookEvent } from 'livekit-server-sdk';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { CallOrigin, CallStatus, CallType, InvitationResponse } from '@xyne/shared';
import { DatabaseClient, db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { handleLivekitWebhookEventInCallWorkspaceData } from '@/bypassAcl/appCoreServices';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';

import { v4 as uuidv4 } from 'uuid';
import { callSideEffectService } from '@/services/callSideEffectService';
import { callActivationService } from '@/services/callActivationService';
import { gatewaySigns, gatewayVerifiesWebhook } from '@/services/livekitGateway';
import { livekitWebhookACL } from './livekitWebhookACL';
import { transcriptService } from '@/services/transcriptService';
import {
  livekitService,
  getHostControls,
  hasTurnedOffHostControl,
  isVoiceAgentIdentity,
} from '@/services/liveKitService';
import { callHostControlService } from '@/services/callHostControlService';
import { isTrackTurnedOffByHostControls } from '@/services/callHostControlUtils';
import { callRecordingService } from '@/services/callRecordingService';
import { EgressStatus } from 'livekit-server-sdk';
import { ParticipantInfo_Kind } from '@livekit/protocol';
import { emitCallEnded } from '@/automations/triggers/call.trigger';
import { noteTakerWebhookController } from '@/controllers/noteTakerWebhookController';
import { userActivityStatusService } from '@/services/userActivityStatusService';
import { handleParticipantJoinedTx } from '@/bypassAcl/transactions/livekitWebhookController';
import type { DbCall } from '@/database/db';

export class LiveKitWebhookController {
  private receiver: WebhookReceiver;

  get db() {
    return DatabaseClient.getInstance();
  }

  private async emitCallEndedAutomation(
    call: DbCall,
    endedAt: Date,
    source: 'room_finished' | 'participant_left',
  ): Promise<void> {
    try {
      const metadata = call.metadata as { conversationId?: string } | null;
      await emitCallEnded({
        id: call.id,
        externalId: call.externalId,
        channelId: call.channelId,
        callType: call.callType as CallType,
        startedAt: call.startedAt,
        endedAt,
        transcript: call.transcript,
        conversationId: metadata?.conversationId ?? null,
      });
      logger.info(`[LiveKit Webhook] Emitted call-ended automation event (${source}) for ${call.externalId}`);
    } catch (autoError) {
      logger.error(`[LiveKit Webhook] Failed to emit call-ended automation event (${source}):`, autoError);
    }
  }

  constructor() {
    // Initialize webhook receiver with existing API credentials
    // LiveKit uses the same API secret for webhook signature verification
    this.receiver = new WebhookReceiver(
      config.livekit.apiKey,
      config.livekit.apiSecret
    );
    logger.info('[LiveKit Webhook] Controller initialized');
  }

  /**
   * POST /api/livekit/webhook
   * Receives webhooks from LiveKit server
   * 
   * LiveKit sends cryptographically signed webhooks for room events.
   * This is the authoritative source for room lifecycle events.
   *
   * `body` is the request body as `express.raw({ type: 'application/webhook+json' })` leaves it
   * (the exact bytes, else undefined); `contentType` and `authorization` are the request's
   * headers. The answer's status and JSON body.
   */
  processWebhook = async (
    body: unknown,
    contentType: string | undefined,
    authorization: string | undefined,
  ): Promise<{ status: number; body: { success: true } | { error: string } }> => {
    // Verify the body was parsed as a raw Buffer by express.raw().
    // If the content-type didn't match 'application/webhook+json', express skips the
    // raw parser and req.body may be an empty object — signature verification would
    // then silently fail on garbage input rather than giving a useful error.
    if (!Buffer.isBuffer(body)) {
      logger.error('[LiveKit Webhook] webhook_body_not_buffer', {
        content_type: contentType,
        body_type: typeof body,
        action: 'returning_400',
        likely_cause: 'content_type_mismatch_or_missing_raw_middleware',
      });
      return { status: 400, body: { error: 'Invalid webhook body — expected raw buffer' } };
    }

    logger.info('[LiveKit Webhook] webhook_received', { body_bytes: body.length });

    // With the gateway holding the key pair, it checks the signature. An event nobody could check is
    // refused as unavailable, not as forged, and never handled.
    const checkedByGateway = gatewaySigns();
    let signed = false;
    if (checkedByGateway && authorization) {
      try {
        signed = await gatewayVerifiesWebhook(body, authorization);
      } catch (error) {
        logger.error('[LiveKit Webhook] webhook_check_unavailable', { error });
        return { status: 503, body: { error: 'Webhook signature could not be checked' } };
      }
    }

    // Separate the signature verification from handler errors so auth failures
    // are distinguishable from processing errors in logs.
    let event: WebhookEvent;
    try {
      if (checkedByGateway && !signed) throw new Error('not signed by LiveKit');
      event = await this.receiver.receive(
        body.toString('utf8'),
        authorization,
        checkedByGateway,
      );
    } catch (authError) {
      logger.error('[LiveKit Webhook] webhook_auth_failed', {
        content_type: contentType,
        error: authError,
        likely_cause: 'wrong_api_secret_or_tampered_body',
      });
      return { status: 400, body: { error: 'Webhook signature verification failed' } };
    }

    logger.info('[LiveKit Webhook] webhook_parsed', { event: event.event, room: event.room?.name ?? 'none' });

    // The call the room names lives in one workspace; its events are handled in that workspace only.
    // No such call (or no room): nothing is handled, answered as a handled event always is.
    // Egress events leave `room` empty and name the room in egressInfo.
    const roomName = event.egressInfo?.roomName || event.room?.name;
    const workspaceId = roomName ? await resolveWorkspaceIdFromModel(db, 'call', { externalId: roomName }).catch(() => null) : null;
    if (!workspaceId) {
      logger.warn('[LiveKit Webhook] No call for the room; event not handled', { event: event.event, room: roomName ?? 'none' });
      return { status: 200, body: { success: true } };
    }

    return await handleLivekitWebhookEventInCallWorkspaceData(workspaceId, event);
  };

  /**
   * Handles one verified LiveKit event; runs inside the call's workspace scope (opened by
   * handleLivekitWebhookEventInCallWorkspaceData in bypassAcl/appCoreServices.ts).
   */
  async handleEventInWorkspace(event: WebhookEvent): Promise<{ status: number; body: { success: true } | { error: string } }> {
    try {
      // Global routing: NOTE_TAKER (HEADLESS / "Xyne Oats") rooms never have a
      // channel/message/conversation, so their events go to noteTakerWebhookController.
      // Egress events are shared: callRecordingService handles them by egressId.
      const isEgressEvent = event.event === 'egress_started' || event.event === 'egress_ended';
      if (!isEgressEvent && (await this.isNoteTakerRoom(event))) {
        await noteTakerWebhookController.handleEvent(event);
        return { status: 200, body: { success: true } };
      }

      // Handle different event types
      switch (event.event) {
        case 'room_started':
          await this.handleRoomStarted(event);
          break;

        case 'room_finished':
          await this.handleRoomFinished(event);
          break;

        case 'participant_joined':
          await this.handleParticipantJoined(event);
          break;

        case 'participant_left':
          await this.handleParticipantLeft(event);
          break;

        case 'track_published':
          await this.handleTrackPublished(event);
          break;

        case 'egress_started':
          await this.handleEgressStarted(event);
          break;

        case 'egress_ended':
          await this.handleEgressEnded(event);
          break;

        default:
          logger.info(`[LiveKit Webhook] Unhandled event type: ${event.event}`);
      }

      return { status: 200, body: { success: true } };
    } catch (error) {
      logger.error('[LiveKit Webhook] Error processing webhook:', error);
      return { status: 500, body: { error: 'Failed to process webhook' } };
    }
  }

  /**
   * Determine whether a webhook event belongs to a NOTE_TAKER (HEADLESS) room.
   * Decided from the Call row alone, which /initiate writes before the room
   * exists; room metadata is never consulted. Unknown rooms fall through to the
   * channel handlers, which drop them.
   */
  private async isNoteTakerRoom(event: WebhookEvent): Promise<boolean> {
    const roomName = event.room?.name;
    if (!roomName) return false;

    const call = await repositories.calls.findByExternalId(roomName);
    return call?.callType === CallType.HEADLESS;
  }

  /**
   * Handle room_started event
   * Called when a room is first created and becomes active
   *
   * Note: We only log this event. All DB operations happen when the first participant joins.
   */
  private async handleRoomStarted(event: WebhookEvent): Promise<void> {
    const roomName = event.room?.name;
    if (!roomName) return;

    logger.info(`[LiveKit Webhook] Room started: ${roomName}`, {
      sid: event.room?.sid,
      creationTime: event.room?.creationTime ? Number(event.room.creationTime) : undefined,
    });
  }

  private async handleTrackPublished(event: WebhookEvent): Promise<void> {
    const roomName = event.room?.name;
    const participant = event.participant;
    const track = event.track;

    if (!roomName || !participant?.identity || !track?.sid) return;
    if (participant.identity.startsWith('agent-')) return;
    if (participant.kind === ParticipantInfo_Kind.EGRESS) return;

    try {
      const call = await repositories.calls.findByExternalId(roomName);
      if (!call || call.createdByUserId === participant.identity) return;

      const hostControls = getHostControls(call);
      if (!hasTurnedOffHostControl(hostControls)) return;

      await callHostControlService.applyHostControlsToParticipant(
        roomName,
        participant.identity,
        'track_published',
      );

      if (!track.muted && isTrackTurnedOffByHostControls(track.source, hostControls)) {
        await livekitService.muteTrack(roomName, participant.identity, track.sid, true);
        logger.info(
          `[LiveKit Webhook] Muted turned-off published track | room=${roomName}, participant=${participant.identity}, source=${track.source}, trackSid=${track.sid}`,
        );
      }
    } catch (error) {
      logger.warn(
        `[LiveKit Webhook] Failed to enforce host controls for published track | room=${roomName}, participant=${participant.identity}, trackSid=${track.sid}, error=${error}`,
      );
    }
  }

  /**
   * Handle room_finished event - MOST IMPORTANT
   *
   * This is the authoritative signal that the room has closed.
   * Called when all participants have left and the room is being cleaned up.
   * This is guaranteed to fire AFTER the room is actually closed.
   */
  private async handleRoomFinished(event: WebhookEvent): Promise<void> {
    const callId = event.room?.name;
    if (!callId) {
      logger.warn('[LiveKit Webhook] room_finished event missing room name');
      return;
    }

    logger.info(`[LiveKit Webhook] Room finished: ${callId}`, {
      sid: event.room?.sid,
      numParticipants: event.room?.numParticipants,
    });

    // Tear down this room's redispatch retry chain — without this it survives the call it
    // exists for, sleeping up to 10 minutes before rediscovering the room is already gone.
    livekitService.cancelRedispatchWatch(callId);

    try {
      const now = new Date();

      // Use repository method to handle room finished atomically (includes system message update)
      const result = await repositories.calls.handleRoomFinished({
        callExternalId: callId,
        endedAt: now,
      });

      if (!result.call) {
        logger.error(`[LiveKit Webhook] Call not found: ${callId}`);
        return;
      }

      if (result.shouldEndCall) {
        logger.info(`[LiveKit Webhook] Marked call ${callId} as ENDED`);

        void userActivityStatusService.clearInCallForEndedCall(result.call);

        await this.emitCallEndedAutomation(result.call, now, 'room_finished');

        // Track call metrics (count + duration) as a side effect
        try {
          await callSideEffectService.logCallAnalytics(
            { ...result.call, callOrigin: result.call.callOrigin as CallOrigin },
            now,
          );
        } catch (analyticsError) {
          logger.error(`[LiveKit Webhook] Failed to log call analytics for ${callId}:`, analyticsError);
        }

        // Post external chat summary if external participants sent messages
        try {
          await callSideEffectService.postExternalChatSummary(result.call.id, callId);
        } catch (sideEffectError) {
          logger.error(`[LiveKit Webhook] Failed to post external chat summary for ${callId}:`, sideEffectError);
        }
      } else {
        logger.info(`[LiveKit Webhook] Call ${callId} did not transition to ENDED`);
      }

      // Transcript reconciliation fallback — scheduled on EVERY room_finished, regardless of
      // whether participant_left already marked the call ENDED (so it must live outside
      // the shouldEndCall branch above). It exists for when the agent's transcript-ready
      // webhook never arrives (agent OOM/SIGKILLed mid-call): reconcile then processes
      // whatever it had already streamed to GCS.
      //
      // Deferred ~30s on a detached timer (NOT awaited) rather than run inline. room_finished
      // almost always beats transcript-ready, so reconciling immediately would make this
      // fallback the primary processor and race the agent path. The grace lets transcript-ready
      // (the intended primary) process first; reconcile then no-ops via its entryCount dedup
      // when the agent path already handled the call, and only does real work when
      // transcript-ready never arrived. Deduped by entryCount + serialized by a per-call lock,
      // so a late reconcile neither repeats the LLM work nor duplicates rows.
      //
      // Trade-off (accepted): the timer lives only in this process, so a backend restart inside
      // the 30s window drops the scheduled reconcile. Harmless in the normal case (transcript-ready
      // already did the work); it only loses the fallback in the rare double-failure of the agent
      // dying AND the backend restarting within the window. A durable queue-backed job / ENDED-calls
      // sweeper is the fast-follow if that edge ever needs closing.
      const RECONCILE_GRACE_MS = 30_000;
      setTimeout(() => {
        // reconcileTranscriptFromGcs catches its own errors today, but this timer runs
        // detached from any request context — a future edit that lets a rejection escape
        // would become an unhandled rejection and crash the process. Catch defensively.
        transcriptService.reconcileTranscriptFromGcs(callId).catch((err) => {
          logger.error(`[LiveKit Webhook] Deferred reconcile failed for ${callId}:`, err);
        });
      }, RECONCILE_GRACE_MS);

      if (result.messageUpdated) {
        logger.info(`[LiveKit Webhook] Updated system message for call ${callId}`);
      }
    } catch (error) {
      logger.error(`[LiveKit Webhook] Error handling room_finished for ${callId}:`, error);
      throw error;
    }
  }

  /**
   * Handle participant_joined event
   * When the first participant joins, create the call record, participants, and system message
   */
  private async handleParticipantJoined(event: WebhookEvent): Promise<void> {
    const roomName = event.room?.name;
    const participant = event.participant;

    if (!participant?.identity || !roomName) return;

    logger.info(`[LiveKit Webhook] Participant joined: ${participant?.identity} in room ${roomName}`, {
      sid: participant?.sid,
      name: participant?.name,
    });

    // Skip agent participants — but record that this call's dispatched agent actually
    // joined, so dispatchStatus reflects reality (and the ~9s unclaimed-job check
    // doesn't fire a needless redispatch for a dispatch that in fact succeeded).
    // A voice agent isn't the dispatched transcription agent, so it doesn't count.
    if (participant.identity.startsWith('agent-')) {
      logger.info(`[LiveKit Webhook] Skipping agent participant: ${participant.identity}`);
      if (isVoiceAgentIdentity(participant.identity)) return;
      const existingCall = await repositories.calls.findByExternalId(roomName).catch(() => null);
      if (existingCall) {
        await repositories.calls.update(existingCall.id, {
          metadata: { ...(existingCall.metadata as Record<string, unknown> ?? {}), dispatchStatus: 'joined' },
        }).catch((error) => {
          logger.warn(`[LiveKit Webhook] dispatch_status_update_failed | room=${roomName}, error=${error}`);
        });
      }
      return;
    }

    // Skip egress participants (the recording bot that joins to capture audio)
    if (participant.kind === ParticipantInfo_Kind.EGRESS) {
      logger.info(`[LiveKit Webhook] Skipping egress participant: ${participant.identity}`);
      return;
    }

    try {
      let call = await repositories.calls.findByExternalId(roomName);

      // Only the backend creates Call rows (/initiate, scheduling, automations). An
      // event for a room it never created is dropped: whoever holds the LiveKit API
      // secret can sign webhooks and edit room metadata, so neither is trusted as intent.
      if (!call) {
        logger.warn('[LiveKit Webhook] unknown_room_dropped', {
          room: roomName,
          participant: participant.identity,
        });
        return;
      }

      // First join of a PENDING call: activate it from the intent /initiate persisted.
      if (call.status === CallStatus.PENDING) {
        const activated = await callActivationService.activatePendingCall(call, participant.identity);
        if (!activated) return;
        call = activated;
      } else if (call.status === CallStatus.CANCELLED || call.status === CallStatus.ENDED) {
        // Joins are refused for finished calls, so only a token issued earlier can land
        // here; with room auto-create off the room is gone too. Never revive the row.
        logger.warn('[LiveKit Webhook] finished_call_join_dropped', {
          room: roomName,
          status: call.status,
          participant: participant.identity,
        });
        return;
      } else {
        // If it's a scheduled call, activate it FIRST
        if (call.status === CallStatus.SCHEDULED) {
          // ── Scheduled call activation ──────────────────────────────────────────
          // Delegate entirely to the repository, which handles the two sub-cases
          // (first join vs. rejoin) atomically inside a single $transaction.

          const now = new Date();

          // Resolve the initiator's display name for the system message
          const joiningUser = await this.db.user.findUnique({
            where: { id: participant.identity },
            select: { name: true },
          });
          const initiatorName = joiningUser?.name || participant.name;

          const callChannelRecord = await this.db.channel.findUnique({
            where: { id: call.channelId ?? '' },
            select: { workspaceId: true },
          });

          await repositories.calls.activateScheduledCall({
            call,
            initiatorName,
            now,
            workspaceId: callChannelRecord?.workspaceId,
          });

          logger.info(`[LiveKit Webhook] Scheduled call ${roomName} activated (status → ACTIVE)`);
          // ── End scheduled call activation ──────────────────────────────────────
        }

        // Now proceed with normal participant join tracking for ALL existing calls
        const existingParticipant = await repositories.calls.findParticipant(call.id, participant.identity);

        if (!existingParticipant) {
          // Create participant if doesn't exist (handles edge cases like external users)
          await repositories.calls.createParticipant({
            id: uuidv4(),
            callId: call.id,
            userId: participant.identity,
            invitedBy: call.createdByUserId,
            invitedAt: new Date(),
            response: InvitationResponse.ACCEPTED,
            joinedAt: new Date()
          });
          logger.info(`[LiveKit Webhook] Created new participant record for ${participant.identity}`);
        } else {
          // Update participant to ACCEPTED with joinedAt timestamp using repository method
          const now = new Date();
          await handleParticipantJoinedTx(this, existingParticipant, now);
          logger.info(`[LiveKit Webhook] Updated participant ${participant.identity} to ACCEPTED for call ${roomName}`);

          // Trigger side effects for participant response (dismiss notification, cleanup timeout).
          // Skip for scheduled calls entirely — they never go through handleParticipantInvited,
          // so no INCOMING_CALL notification or timeout job was created for them. Sending
          // CALL_DISMISS here would be a spurious push with no corresponding incoming-call UI.
          const isScheduledCall = call.startsAt !== null;
          if (isScheduledCall) {
            logger.info(`[LiveKit Webhook] Skipping participant response side effects for ${participant.identity} — scheduled call has no pending INCOMING_CALL notification`);
          } else {
            try {
              await callSideEffectService.handleParticipantResponse(
                existingParticipant.id,
                InvitationResponse.ACCEPTED
              );
              logger.info(`[LiveKit Webhook] Triggered participant response side effects for ${participant.identity}`);
            } catch (sideEffectError) {
              logger.error(`[LiveKit Webhook] Failed to trigger participant response side effects:`, sideEffectError);
            }
          }
        }
      }
      void userActivityStatusService.markInCall(participant.identity, roomName);

      // Notify all connected clients that participants changed
      if (roomName) {
        await callHostControlService.applyHostControlsToParticipant(
          roomName,
          participant.identity,
          'participant_joined',
        );
        void livekitService.sendParticipantsChanged(roomName);
      }
    } catch (error) {
      logger.error(`[LiveKit Webhook] Error handling participant join:`, error);
    }
  }

  /**
   * Handle participant_left event
   */
  private async handleParticipantLeft(event: WebhookEvent): Promise<void> {
    const callId = event.room?.name;
    const participant = event.participant;

    if (!participant?.identity || !callId) return;

    logger.info(`[LiveKit Webhook] Participant left: ${participant?.identity} from call ${callId}`, {
      sid: participant?.sid,
      name: participant?.name,
    });

    // Skip agent participants early — but trigger recovery: the agent leaving mid-call
    // needs a redispatch to the SAME pinned agent, not a silent skip. This is what keeps
    // a call transcribed through a worker crash once explicit dispatch has replaced the
    // ambient automatic-dispatch pool. A voice agent leaving needs no recovery.
    if (participant.identity.startsWith('agent-')) {
      logger.info(`[LiveKit Webhook] Skipping agent participant: ${participant.identity}`);
      // Xyne Colleague's job ends with the room; leaving a call that's still going means its
      // worker died, so it's dispatched again (only if people are there and no colleague is).
      if (isVoiceAgentIdentity(participant.identity)) return void livekitService.dispatchColleagueForCall(callId, { ifAbsent: true });
      const leftCall = await repositories.calls.findByExternalId(callId).catch(() => null);
      const pinnedAgentName = (leftCall?.metadata as { agentName?: string } | null)?.agentName;
      if (pinnedAgentName) {
        livekitService.ensureTranscriptionAgent(callId, pinnedAgentName, {
          excludeIdentity: participant.identity,
          reason: 'participant_left',
        }).catch((error) => {
          logger.error(`[LiveKit Webhook] ensure_transcription_agent_failed | room=${callId}, error=${error}`);
        });
      } else {
        logger.warn(`[LiveKit Webhook] agent_left_no_pinned_agent_name | room=${callId}, cannot_redispatch`);
      }
      return;
    }

    // Skip egress participants (the recording bot that joins to capture audio)
    if (participant.kind === ParticipantInfo_Kind.EGRESS) {
      logger.info(`[LiveKit Webhook] Skipping egress participant: ${participant.identity}`);
      return;
    }

    try {
      const now = new Date();

      // ACL Validation: Verify participant can update call status
      const aclCheck = await livekitWebhookACL.canUpdateCallStatus({
        callExternalId: callId,
        userId: participant.identity,
      });

      if (!aclCheck.valid) {
        logger.error(`[LiveKit Webhook] ACL validation failed: ${aclCheck.reason}`);
        return;
      }

      logger.info(`[LiveKit Webhook] ACL validation passed for participant leave: call=${callId}, user=${participant.identity}`);

      // Use repository method to handle participant leave atomically (includes system message update)
      // If this DB call throws, shouldEndCall is never checked and stopRecording is never
      // called — the egress auto-terminates without a graceful flush and the recording may be
      // truncated. Catch it explicitly and still attempt stopRecording before returning.
      const result = await repositories.calls.handleParticipantLeave({
        callExternalId: callId,
        userId: participant.identity,
        leftAt: now,
      }).catch(async (leaveError) => {
        logger.error('[LiveKit Webhook] participant_leave_db_failed', {
          stage: 'participant_leave_db_update',
          call: callId,
          user: participant.identity,
          error: leaveError,
        });
        // Still attempt to stop the recording so the egress can flush to GCS before the room tears down.
        try {
          await callRecordingService.stopActiveRecordingsForCall(callId);
          logger.info('[LiveKit Webhook] recording_stop_attempted_after_db_error', { call: callId });
        } catch (stopErr) {
          logger.error('[LiveKit Webhook] recording_stop_failed_after_db_error', { call: callId, error: stopErr });
        }
        return null;
      });

      if (!result) return;

      if (!result.call) {
        logger.warn(`[LiveKit Webhook] Call not found or participant not found for leave: ${callId}`);
        return;
      }

      logger.info(`[LiveKit Webhook] Marked participant ${participant.identity} as left for call ${callId}`);

      void userActivityStatusService.clearInCall(participant.identity, callId);

      if (result.shouldEndCall) {
        logger.info(`[LiveKit Webhook] No active participants remaining for call ${callId}. Call ended.`);

        // Gracefully stop any active recording so egress can flush to GCS before the room tears down
        try {
          await callRecordingService.stopActiveRecordingsForCall(callId);
        } catch (stopErr) {
          logger.error(`[LiveKit Webhook] Failed to stop recording for call ${callId}:`, stopErr);
        }

        await this.emitCallEndedAutomation(result.call, now, 'participant_left');

        // Trigger side effects for call end (missed call notifications, cleanup timeouts, activities)
        try {
          await callSideEffectService.handleCallEnded(result.call.id);
          logger.info(`[LiveKit Webhook] Triggered call ended side effects for ${callId}`);
        } catch (sideEffectError) {
          logger.error(`[LiveKit Webhook] Failed to trigger call ended side effects:`, sideEffectError);
        }

        // Emit analytics events (call_ended + per-participant) for the Calls dashboards
        try {
          await callSideEffectService.logCallAnalytics(
            { ...result.call, callOrigin: result.call.callOrigin as CallOrigin },
            now,
          );
        } catch (analyticsError) {
          logger.error(`[LiveKit Webhook] Failed to log call analytics for ${callId}:`, analyticsError);
        }

        // Post external chat summary if external participants sent messages
        try {
          await callSideEffectService.postExternalChatSummary(result.call.id, callId);
        } catch (sideEffectError) {
          logger.error(`[LiveKit Webhook] Failed to post external chat summary for ${callId}:`, sideEffectError);
        }
      }

      if (result.messageUpdated) {
        logger.info(`[LiveKit Webhook] Updated system message for call ${callId}`);
      }
      // Notify remaining connected clients that participants changed
      if (callId) {
        void livekitService.sendParticipantsChanged(callId);
      }
    } catch (error) {
      logger.error(`[LiveKit Webhook] Error handling participant leave:`, error);
    }
  }

  /**
   * Handle egress_started event.
   * The recording-started notification is published synchronously from the start
   * API (toast + room metadata for late joiners), so this is a confirmation log
   * only — kept to make egress lifecycle greppable.
   */
  private async handleEgressStarted(event: WebhookEvent): Promise<void> {
    const egressInfo = event.egressInfo;
    if (!egressInfo?.egressId) return;
    logger.info(`[LiveKit Webhook] Egress started: ${egressInfo.egressId}`, {
      roomName: egressInfo.roomName,
    });
  }

  /**
   * Handle egress_ended event.
   * Correlated by egressId (C2) so the right recording row is updated even with
   * multiple recordings per call. Terminal-but-failed statuses are passed through
   * so the row moves to UPLOAD_FAILED and the single-active lock is freed (H1).
   */
  private async handleEgressEnded(event: WebhookEvent): Promise<void> {
    const egressInfo = event.egressInfo;
    if (!egressInfo?.egressId) {
      logger.warn('[LiveKit Webhook] egress_ended event missing egressInfo');
      return;
    }

    const statusName = EgressStatus[egressInfo.status] ?? `UNKNOWN(${egressInfo.status})`;
    const completedSuccessfully = egressInfo.status === EgressStatus.EGRESS_COMPLETE;
    logger.info(`[LiveKit Webhook] Egress ended: ${egressInfo.egressId}`, {
      roomName: egressInfo.roomName,
      status: egressInfo.status,
      statusName,
      completedSuccessfully,
      error: egressInfo.error || undefined,
    });

    try {
      await callRecordingService.handleEgressEnded(egressInfo.egressId, completedSuccessfully);
    } catch (error) {
      logger.error(`[LiveKit Webhook] Error handling egress_ended for egress ${egressInfo.egressId}:`, error);
    }
  }
}

export const livekitWebhookController = new LiveKitWebhookController();

