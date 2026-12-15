import {
  CallOrigin,
  CallStatus,
  CallType,
  FILE_ENCRYPTION_HEADER,
  FILE_ENCRYPTION_HEADER_VALUE,
  InvitationResponse,
  MeetingStatus,
  NotificationType,
  ORIGINAL_TRANSCRIPT_LANGUAGE,
  RecordingType,
  RingStatus,
  SUPPORTED_TRANSCRIPT_LANGUAGES,
} from '@xyne/shared';
import { api } from '@xyne/spec';
import { Readable } from 'stream';
import { TrackSource } from 'livekit-server-sdk';
import { v4 as uuidv4 } from 'uuid';
import { hideCallTx } from '@/bypassAcl/transactions/callController';
import { callController } from '@/controllers/callController';
import { DatabaseClient, db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { ContractError, controller, file } from '@/framework/api';
import { callEncryptionService } from '@/services/callEncryptionService';
import { callNotesCanvasService } from '@/services/callNotesCanvasService';
import { callRecordingService } from '@/services/callRecordingService';
import { callShareService } from '@/services/callShareService';
import { callSideEffectService } from '@/services/callSideEffectService';
import { CallVespaFeedSource, queueCallVespaFeed } from '@/services/callVespaQueue';
import { livekitService } from '@/services/liveKitService';
import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import { notificationService } from '@/services/notificationService';
import { scheduledCallNotificationService } from '@/services/scheduledCallNotificationService';
import { transcriptService } from '@/services/transcriptService';
import { reencryptFileForClient } from '@/services/storage/fileContainerStream';
import type { TransitCaller } from '@/services/encryption';
import { clientFileCaller } from '@/middleware/clientFileEncryption';
import { transitCaller } from '@/middleware/decryptionMiddleware';
import { currentRequest } from '@/database/tenant/context';
import { isRecording } from '@/utils/callTypeUtils';
import { isTranscriptUnlinked } from '@/utils/transcriptUnlink';
import { logger } from '@/utils/logger';

// ─── One call's actions (/calls/:callId/...) ────────────────────────────────────
// Moved from CallController; every refusal keeps its `{ success: false, error }` answer.
// The edit and cancel of a scheduled call are in scheduled.controller.ts.

/** Rethrows a refusal; anything else is logged and answered as the route's 500. */
function failure(error: unknown, message: string, log: () => void): never {
  if (error instanceof ContractError) throw error;
  log();
  throw new ContractError(500, { success: false, error: message });
}

/** A bad body: zod's first message, as these routes answered a ZodError. */
const firstIssue = (issues: { message: string }[]) =>
  new ContractError(400, { success: false, error: issues[0]?.message || 'Invalid request body' });

/** A bad body answered with one fixed message, as the hand-written checks did. */
const badBody = (error: string) => () => new ContractError(400, { success: false, error });

/** GET /calls/:callId/recordings: the call's recording sessions, newest first, minus soft-deleted ones. */
export const listCallRecordings = controller(api.calls.call.recordings, async ({ params, user }) => {
  const { callId } = params;
  try {
    const call = await repositories.calls.findByExternalId(callId);
    if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });
    if (!(await callController.assertCanViewCallRecordings(callId, user!.id))) {
      throw new ContractError(403, { success: false, error: 'Access denied' });
    }

    const recordings = await repositories.callRecordings.listByCallId(call.id);
    return {
      success: true as const,
      recordings: recordings.map((recording) => ({
        id: recording.id,
        name: recording.name,
        recordingType: recording.recordingType,
        status: recording.status,
        startedAt: recording.startedAt,
        endedAt: recording.endedAt,
        durationMs: recording.endedAt
          ? new Date(recording.endedAt).getTime() - new Date(recording.startedAt).getTime()
          : null,
      })),
    };
  } catch (error) {
    return failure(error, 'Failed to list recordings', () =>
      logger.error(`[CallController] listCallRecordings failed | callId=${callId}, error=`, error));
  }
});

/** POST /calls/:callId/recordings/:recordingId/delete: its starter only. */
export const deleteCallRecording = controller(api.calls.call.deleteRecording, async ({ params, user }) => {
  const { callId, recordingId } = params;
  const userId = user!.id;
  try {
    const call = await repositories.calls.findByExternalId(callId);
    const recording = await repositories.callRecordings.findById(recordingId);
    if (!call || !recording || recording.callId !== call.id) {
      throw new ContractError(404, { success: false, error: 'Recording not found' });
    }
    if (recording.startedBy && recording.startedBy !== userId) {
      throw new ContractError(403, { success: false, error: 'Only the participant who started the recording can delete it' });
    }

    await callRecordingService.deleteRecording(recording);
    logger.info(`[CallController] deleteCallRecording | callId=${callId}, recordingId=${recordingId}, userId=${userId}`);
    return { success: true as const };
  } catch (error) {
    return failure(error, 'Failed to delete recording', () =>
      logger.error(`[CallController] deleteCallRecording failed | callId=${callId}, recordingId=${recordingId}, error=`, error));
  }
});

/** POST /calls/:callId/invite: invite workspace users to an active call (creates call_participants). */
export const inviteUsers = controller(
  api.calls.call.invite,
  { invalidRequest: badBody('userIds array is required') },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { userIds } = body;
    const userId = user!.id;
    if (user!.role === 'GUEST') throw new ContractError(403, { success: false, error: 'Guests cannot invite people to a call' });
    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });

      const callerParticipant = await repositories.calls.findParticipant(call.id, userId);
      if (!callerParticipant && call.createdByUserId !== userId) {
        throw new ContractError(403, { success: false, error: 'You are not a participant of this call' });
      }
      if (call.status !== 'ACTIVE') throw new ContractError(400, { success: false, error: 'Call is not active' });

      const now = new Date();
      const invitedUserIds: string[] = [];
      const database = DatabaseClient.getInstance();

      // Invitees are resolved within the caller's workspace.
      const callerWorkspaceId = user!.workspaceId;
      if (!callerWorkspaceId) throw new ContractError(401, { success: false, error: 'Unauthorized' });
      const invitableUsers = await database.user.findMany({
        where: { id: { in: userIds }, workspaceId: callerWorkspaceId },
        select: { id: true },
      });
      const invitableUserIds = new Set(invitableUsers.map(u => u.id));
      const rejectedUserIds = userIds.filter(id => !invitableUserIds.has(id));
      if (rejectedUserIds.length > 0) {
        logger.warn(
          `[${callId}] invite_users_rejected_out_of_workspace | count=${rejectedUserIds.length} caller=${userId}`,
        );
      }

      for (const targetUserId of userIds) {
        if (!invitableUserIds.has(targetUserId)) {
          continue;
        }
        const existingParticipant = await repositories.calls.findParticipant(call.id, targetUserId);

        if (existingParticipant) {
          // Re-invite: update to INVITED if not currently accepted/active
          if (existingParticipant.response !== InvitationResponse.ACCEPTED || existingParticipant.leftAt !== null) {
            await database.callParticipant.update({
              where: { id: existingParticipant.id },
              data: {
                response: InvitationResponse.INVITED,
                ringStatus: RingStatus.CALLING,
                // An explicit invite rings even if the call was scheduled not to.
                ringNotification: null,
                invitedBy: userId,
                invitedAt: now,
                respondedAt: null,
                joinedAt: null,
                leftAt: null,
              },
            });
            queueCallVespaFeed(call.id, { source: CallVespaFeedSource.CallControllerInviteParticipantsReinvite });
            invitedUserIds.push(targetUserId);
          }
          // Already accepted and in call - skip
        } else {
          await repositories.calls.createParticipant({
            id: uuidv4(),
            callId: call.id,
            userId: targetUserId,
            invitedBy: userId,
            invitedAt: now,
            response: InvitationResponse.INVITED,
            ringStatus: RingStatus.CALLING,
          });
          invitedUserIds.push(targetUserId);
        }
      }

      logger.info(`User ${userId} invited ${invitedUserIds.length} user(s) to call ${callId}`);

      // Notify all connected clients that participants changed
      if (invitedUserIds.length > 0) {
        void livekitService.sendParticipantsChanged(callId);
      }

      return { success: true as const, invitedCount: invitedUserIds.length, invitedUserIds };
    } catch (error) {
      return failure(error, 'Failed to invite users', () => logger.error('Failed to invite users to call:', error));
    }
  },
);

/** POST /calls/:callId/decline: decline an incoming call. */
export const declineCall = controller(api.calls.call.decline, async ({ params, user }) => {
  const { callId } = params;
  const userId = user!.id;
  logger.info(`[CallController] Declining call ${callId} for user ${userId}`);
  try {
    const call = await repositories.calls.findByExternalId(callId);
    if (!call) {
      logger.warn(`[CallController] Call not found for decline: ${callId}`);
      throw new ContractError(404, { success: false, error: 'Call not found' });
    }

    const participant = await repositories.calls.findParticipant(call.id, userId);
    if (!participant) {
      logger.warn(`[CallController] Participant not found for decline: callId=${callId}, userId=${userId}`);
      throw new ContractError(404, { success: false, error: 'Participant not found' });
    }

    // Only update if currently invited (don't overwrite ACCEPTED/MISSED)
    if (participant.response === InvitationResponse.INVITED) {
      await db.callParticipant.update({
        where: { id: participant.id },
        data: {
          response: InvitationResponse.DECLINED,
          respondedAt: new Date(),
        },
      });
      queueCallVespaFeed(participant.callId, { source: CallVespaFeedSource.CallControllerDeclineCallInvitation });

      // Trigger side effects manually as Zero mutator won't catch this API update in time/context
      // This ensures notifications are cancelled and other participants are updated if needed
      await callSideEffectService.handleParticipantResponse(participant.id, InvitationResponse.DECLINED);

      logger.info(`User ${userId} declined call ${callId}`);
    } else {
      logger.info(`User ${userId} attempted to decline call ${callId} but status was ${participant.response}`);
    }

    return { success: true as const };
  } catch (error) {
    return failure(error, 'Failed to decline call', () => logger.error('Failed to decline call:', error));
  }
});

/**
 * POST /calls/:callId/ring-status: the callee's device reports it is ringing, or BUSY when the
 * ring arrives silenced. Mirrors the Zero `calls.updateRingStatus` mutator for clients that have
 * no Zero connection when the call arrives (native app woken by a VoIP push).
 */
export const updateRingStatus = controller(
  api.calls.call.ringStatus,
  { invalidRequest: firstIssue },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { ringStatus } = body;
    const userId = user!.id;
    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        logger.warn(`[CallController] Call not found for ring status: ${callId}`);
        throw new ContractError(404, { success: false, error: 'Call not found' });
      }

      const participant = await repositories.calls.findParticipant(call.id, userId);
      if (!participant) {
        logger.warn(`[CallController] Participant not found for ring status: callId=${callId}, userId=${userId}`);
        throw new ContractError(404, { success: false, error: 'Participant not found' });
      }

      // No-op unless still INVITED; a reported RINGING does not replace BUSY.
      const count = await repositories.calls.updateParticipantRingStatus(participant.id, ringStatus);
      if (count > 0) {
        logger.info(`User ${userId} reported ring status ${ringStatus} for call ${callId}`);
      }

      return { success: true as const };
    } catch (error) {
      return failure(error, 'Failed to update ring status', () => logger.error('Failed to update ring status:', error));
    }
  },
);

/** POST /calls/:callId/hide: participant-only, irreversible. */
export const hideCall = controller(
  api.calls.call.hide,
  { invalidRequest: firstIssue },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { isSeries } = body;
    const userId = user!.id;
    try {
      const now = new Date();

      const call = await repositories.calls.findByExternalId(callId);
      if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });
      if (call.status === CallStatus.CANCELLED) {
        throw new ContractError(400, { success: false, error: 'Cannot hide a cancelled call' });
      }
      if (call.callOrigin === CallOrigin.GOOGLE_CALENDAR || call.callOrigin === CallOrigin.MICROSOFT_CALENDAR) {
        throw new ContractError(400, { success: false, error: 'Hiding external calendar events is not supported yet' });
      }
      if (call.createdByUserId === userId) {
        throw new ContractError(403, { success: false, error: 'Organizers cannot hide their own call — use cancel instead' });
      }

      const participant = await repositories.calls.findParticipant(call.id, userId);
      if (!participant) throw new ContractError(403, { success: false, error: 'You are not a participant of this call' });
      if (participant.meetingStatus === MeetingStatus.HIDDEN) {
        throw new ContractError(400, { success: false, error: 'Call is already hidden' });
      }

      const updatedCount = await hideCallTx(participant, now, isSeries, call, userId);

      return {
        success: true as const,
        message: 'Call hidden successfully',
        seriesUpdated: Boolean(isSeries && call.recurringSeriesId),
        instanceCount: updatedCount,
      };
    } catch (error) {
      return failure(error, 'Failed to hide call', () => logger.error('Failed to hide call:', error));
    }
  },
);

/** GET /calls/:callId/participants: every participant with their response and user details (native app). */
export const getCallParticipants = controller(api.calls.call.participants, async ({ params }) => {
  const { callId } = params;
  try {
    logger.info(`[getCallParticipants] Fetching participants for callId: ${callId}`);
    const participants = await repositories.calls.getParticipantsInfo(callId);
    logger.info(`[getCallParticipants] Found ${participants.length} participants for callId: ${callId}`);
    return { success: true as const, participants };
  } catch (error) {
    return failure(error, 'Failed to get call participants', () => logger.error('Failed to get call participants:', error));
  }
});

/** GET /calls/:callId/chat-history: the in-call chat, for the recording detail page. */
export const getCallChatHistory = controller(api.calls.call.chatHistory, async ({ params, user }) => {
  const { callId: externalId } = params;
  try {
    const call = await db.call.findUnique({
      where: { externalId },
      select: { id: true },
    });
    if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });

    const participant = await db.callParticipant.findFirst({
      where: { callId: call.id, userId: user!.id },
    });
    if (!participant) throw new ContractError(404, { success: false, error: 'You are not a participant of this call' });

    const messages = await repositories.callMessages.getByCallId(call.id);
    const hasExternalMessages = messages.some(m => m.isExternal);

    return { success: true as const, messages, hasExternalMessages };
  } catch (error) {
    return failure(error, 'Failed to get call chat history', () => logger.error('Failed to get call chat history:', error));
  }
});

/** POST /calls/:callId/labels: the call's labels (the call's audience; recordings use /recordings/:callId). */
export const updateCallLabels = controller(
  api.calls.call.labels,
  { invalidRequest: firstIssue },
  async ({ params, body, user }) => {
    const { callId } = params;
    const userId = user!.id;
    const workspaceId = user!.workspaceId;
    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call || isRecording(call) || !workspaceId || call.workspaceId !== workspaceId) {
        throw new ContractError(404, { success: false, error: 'Call not found' });
      }
      if (!(await callShareService.isCallAudience(call, userId))) {
        throw new ContractError(403, { success: false, error: 'You do not have access to this call' });
      }

      // Labels arrive as a mix of already-applied Tag ids and raw text just typed
      // in the dashboard — resolve creates a real Tag row (method=manual) for any
      // raw text, so Call.labels only ever holds Tag ids, never bare strings.
      const labels = await noteTakerTranscriptService.resolveLabelsToTagIds(call, body.labels);
      await repositories.calls.update(call.id, { labels });

      // Echo the resolved ids: the caller optimistically holds the raw text it
      // typed, and the detail screen has no live query to correct it from.
      return { success: true as const, labels };
    } catch (error) {
      return failure(error, 'Failed to update labels', () => logger.error('Failed to update call labels:', error));
    }
  },
);

/**
 * POST /calls/:callId/end-for-all: the host removes all participants from the LiveKit room; the
 * webhook marks them as left and updates the call status.
 */
export const endCallForAll = controller(api.calls.call.endForAll, async ({ params, user }) => {
  const { callId } = params;
  const userId = user!.id;
  try {
    const call = await repositories.calls.findByExternalId(callId);
    if (!call) {
      logger.warn(`[CallController] Call not found for end-for-all: ${callId}`);
      throw new ContractError(404, { success: false, error: 'Call not found' });
    }
    if (call.createdByUserId !== userId) {
      logger.warn(`[CallController] User ${userId} attempted to end call ${callId} but is not the host`);
      throw new ContractError(403, { success: false, error: 'Only the call host can end the call for everyone' });
    }

    try {
      const participants = await livekitService.listParticipants(callId);

      // Filter out LiveKit agents (default pattern: agent-<id>)
      const participantsToRemove = participants.filter(participant => !participant.identity.startsWith('agent-'));

      await Promise.all(
        participantsToRemove.map(participant =>
          livekitService.removeParticipant(callId, participant.identity).catch(error => {
            logger.warn(`[CallController] Failed to remove participant ${participant.identity}:`, error);
          }),
        ),
      );
    } catch (liveKitError) {
      logger.warn(`[CallController] Failed to remove participants from room ${callId}:`, liveKitError);
    }

    logger.info(`[CallController] Host ${userId} successfully removed all participants from call ${callId}`);
    return { success: true as const };
  } catch (error) {
    return failure(error, 'Failed to end call for everyone', () => logger.error('Failed to end call for all:', error));
  }
});

/** Mutes the microphones of the given participants of a room; the number of tracks muted. */
async function muteParticipantMicrophones(roomName: string, identities: string[]): Promise<number> {
  const participants = await livekitService.listParticipants(roomName);
  const identitySet = new Set(identities);

  const muteRequests: Promise<void>[] = [];
  for (const participant of participants) {
    if (!identitySet.has(participant.identity)) {
      logger.info(
        `[CallController] muteParticipantMicrophones SKIPPING participant | roomName=${roomName}, identity=${participant.identity}, name=${participant.name} not in identitySet`,
      );
      continue;
    }

    for (const track of participant.tracks || []) {
      if (track.source === TrackSource.MICROPHONE && !track.muted) {
        logger.info(`[CallController] muteParticipantMicrophones MUTING track | roomName=${roomName}, identity=${participant.identity}, trackSid=${track.sid}`);
        muteRequests.push(livekitService.muteTrack(roomName, participant.identity, track.sid, true));
      }
    }
  }

  const results = await Promise.allSettled(muteRequests);
  const mutedCount = results.filter(({ status }) => status === 'fulfilled').length;
  const failedCount = results.length - mutedCount;
  if (failedCount > 0) {
    logger.warn(
      `[CallController] muteParticipantMicrophones partial failure | roomName=${roomName}, failedCount=${failedCount}, attempted=${muteRequests.length}`,
    );
  }

  return mutedCount;
}

/** POST /calls/:callId/mute-all: the host mutes everyone else (agents excluded). */
export const muteAllParticipants = controller(api.calls.call.muteAll, async ({ params, user }) => {
  const { callId } = params;
  const userId = user!.id;
  logger.info(`[CallController] mute-all request received | callId=${callId}, requestingUserId=${userId}, requestingUserName=${user?.name}, requestingUserEmail=${user?.email}`);
  try {
    const call = await repositories.calls.findByExternalId(callId);
    if (!call) {
      logger.warn(`[CallController] mute-all call not found | callId=${callId}`);
      throw new ContractError(404, { success: false, error: 'Call not found' });
    }

    logger.info(`[CallController] mute-all call found | callId=${callId}, createdByUserId=${call.createdByUserId}`);

    if (call.createdByUserId !== userId) {
      logger.warn(`[CallController] mute-all not host | callId=${callId}, userId=${userId}, hostId=${call.createdByUserId}`);
      throw new ContractError(403, { success: false, error: 'Only the call host can mute all participants' });
    }

    // Exclude the host and agents.
    const participants = await livekitService.listParticipants(callId);
    const identitiesToMute = participants
      .filter(p => p.identity !== userId && !p.identity.startsWith('agent-'))
      .map(p => p.identity);

    logger.info(`[CallController] mute-all identities to mute | callId=${callId}, count=${identitiesToMute.length}, identities=${identitiesToMute.join(', ')}`);

    const mutedCount = await muteParticipantMicrophones(callId, identitiesToMute);

    logger.info(`[CallController] mute-all completed | callId=${callId}, mutedCount=${mutedCount}`);
    void livekitService.sendParticipantsChanged(callId);

    return { success: true as const, mutedCount };
  } catch (error) {
    return failure(error, 'Failed to mute participants', () =>
      logger.error(`[CallController] mute-all failed | callId=${callId}, error=`, error));
  }
});

/** POST /calls/:callId/mute-participant: the host mutes one participant's microphone. */
export const muteParticipant = controller(
  api.calls.call.muteParticipant,
  { invalidRequest: badBody('participantUserId is required') },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { participantUserId } = body;
    const userId = user!.id;
    logger.info(`[CallController] mute-participant request received | callId=${callId}, targetUserId=${participantUserId}, requestingUserId=${userId}, requestingUserName=${user?.name}, requestingUserEmail=${user?.email}`);
    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        logger.warn(`[CallController] mute-participant call not found | callId=${callId}`);
        throw new ContractError(404, { success: false, error: 'Call not found' });
      }

      logger.info(`[CallController] mute-participant call found | callId=${callId}, createdByUserId=${call.createdByUserId}`);

      if (call.createdByUserId !== userId) {
        logger.warn(`[CallController] mute-participant not host | callId=${callId}, userId=${userId}, hostId=${call.createdByUserId}`);
        throw new ContractError(403, { success: false, error: 'Only the call host can mute participants' });
      }
      if (participantUserId === userId) {
        logger.warn(`[CallController] mute-participant cannot mute self | callId=${callId}, userId=${userId}`);
        throw new ContractError(400, { success: false, error: 'Cannot mute yourself' });
      }
      if (participantUserId.startsWith('agent-')) {
        logger.warn(`[CallController] mute-participant cannot mute agent | callId=${callId}, targetUserId=${participantUserId}`);
        throw new ContractError(400, { success: false, error: 'Cannot mute agents' });
      }

      const mutedCount = await muteParticipantMicrophones(callId, [participantUserId]);
      if (mutedCount === 0) {
        logger.info(`[CallController] mute-participant no audio track to mute | callId=${callId}, targetUserId=${participantUserId}`);
      }

      logger.info(`[CallController] mute-participant completed | callId=${callId}, targetUserId=${participantUserId}, mutedCount=${mutedCount}`);
      void livekitService.sendParticipantsChanged(callId);

      return { success: true as const };
    } catch (error) {
      return failure(error, 'Failed to mute participant', () =>
        logger.error(`[CallController] mute-participant failed | callId=${callId}, targetUserId=${participantUserId}, error=`, error));
    }
  },
);

/**
 * POST /calls/:callId/recording/start: any participant may start a recording. The DB partial
 * unique index enforces a single ACTIVE recording per call, so concurrent starts collapse to one egress.
 */
export const startCallRecording = controller(
  api.calls.call.recordingStart,
  { invalidRequest: badBody(`Invalid recordingType. Must be one of: ${Object.values(RecordingType).join(', ')}`) },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { recordingType = RecordingType.AUDIO_SCREEN, name } = body;
    const userId = user!.id;
    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });

      if (!(await callController.assertCallParticipant(callId, userId))) {
        throw new ContractError(403, { success: false, error: 'Only call participants can start recording' });
      }

      // Egress records an end-to-end encrypted call through the recording template, which
      // joins with the call key: from the backend for a key it derives, from the Xyne egress
      // (its pinned recording client) for one held by the encryption service.
      if (!callEncryptionService.canRecordCall(call)) {
        throw new ContractError(409, {
          success: false,
          error: 'Recording is not available on end-to-end encrypted calls',
          code: 'CALL_ENCRYPTED',
        });
      }

      const result = await callRecordingService.startRecording({
        call,
        recordingType,
        startedBy: userId,
        name: name ?? null,
      });
      if (!result) throw new ContractError(500, { success: false, error: 'Failed to start recording' });

      const { recording, alreadyActive } = result;

      // Room-metadata indicator is published inside callRecordingService.startRecording
      // so every start path (incl. non-HTTP callers) stays consistent.

      logger.info(`[CallController] startCallRecording | callId=${callId}, recordingId=${recording.id}, recordingType=${recordingType}, alreadyActive=${alreadyActive}, userId=${userId}`);
      return {
        success: true as const,
        alreadyActive,
        recording: {
          id: recording.id,
          name: recording.name,
          recordingType: recording.recordingType,
          status: recording.status,
          startedBy: recording.startedBy,
          startedAt: recording.startedAt,
        },
      };
    } catch (error) {
      return failure(error, 'Failed to start recording', () =>
        logger.error(`[CallController] startCallRecording failed | callId=${callId}, error=`, error));
    }
  },
);

/**
 * POST /calls/:callId/recording/stop: stops the call's active recording (or `recordingId`). Only
 * the participant who started it may stop it; `name` renames it at stop (the rename popup).
 */
export const stopCallRecording = controller(
  api.calls.call.recordingStop,
  { invalidRequest: badBody('Invalid request body') },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { recordingId, name } = body;
    const userId = user!.id;
    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });

      const recording = recordingId
        ? await repositories.callRecordings.findById(recordingId)
        : await repositories.callRecordings.findActiveByCallId(call.id);

      if (!recording || recording.callId !== call.id || recording.status !== 'RECORDING_ACTIVE') {
        throw new ContractError(404, { success: false, error: 'No active recording found for this call' });
      }

      // Starter-only authz.
      if (recording.startedBy && recording.startedBy !== userId) {
        throw new ContractError(403, { success: false, error: 'Only the participant who started the recording can stop it' });
      }

      if (name && name.trim()) {
        await repositories.callRecordings.rename(recording.id, name.trim());
      }

      // stopRecording clears the room-metadata indicator (every stop path) and the
      // egress_ended webhook finalizes the file + posts it to the thread.
      await callRecordingService.stopRecording(recording, call.externalId);

      logger.info(`[CallController] stopCallRecording | callId=${callId}, recordingId=${recording.id}, userId=${userId}`);
      return { success: true as const, recordingId: recording.id };
    } catch (error) {
      return failure(error, 'Failed to stop recording', () =>
        logger.error(`[CallController] stopCallRecording failed | callId=${callId}, error=`, error));
    }
  },
);

/** POST /calls/:callId/recordings/:recordingId/update: its starter renames a recording. */
export const renameCallRecording = controller(
  api.calls.call.renameRecording,
  { invalidRequest: badBody('name is required') },
  async ({ params, body, user }) => {
    const { callId, recordingId } = params;
    const userId = user!.id;
    const name = body.name?.trim();
    if (!name) throw new ContractError(400, { success: false, error: 'name is required' });

    try {
      const call = await repositories.calls.findByExternalId(callId);
      const recording = await repositories.callRecordings.findById(recordingId);
      if (!call || !recording || recording.callId !== call.id) {
        throw new ContractError(404, { success: false, error: 'Recording not found' });
      }
      if (!(await callController.assertCallParticipant(callId, userId))) {
        throw new ContractError(403, { success: false, error: 'Access denied' });
      }
      // Starter-only, fail closed: a null startedBy (e.g. starter hard-deleted) means nobody qualifies.
      if (recording.startedBy !== userId) {
        throw new ContractError(403, { success: false, error: 'Only the participant who started the recording can rename it' });
      }

      const updated = await repositories.callRecordings.rename(recording.id, name);
      // Keep the recording's attachment filename in sync with the new name.
      // The title is sealed: it goes as it is; an empty one falls back inside the composed filename.
      void callRecordingService.updateRecordingFilename(call.externalId, call.title ?? updated.name ?? 'Recording');

      return { success: true as const, recording: { id: updated.id, name: updated.name } };
    } catch (error) {
      return failure(error, 'Failed to rename recording', () =>
        logger.error(`[CallController] renameCallRecording failed | callId=${callId}, recordingId=${recordingId}, error=`, error));
    }
  },
);

/** POST /calls/:callId/notes-canvas: the call's collaborative notes canvas (shared across a recurring series). */
export const getOrCreateNotesCanvas = controller(api.calls.call.notesCanvas, async ({ params, user }) => {
  const { callId } = params;
  const userId = user!.id;
  try {
    const call = await repositories.calls.findByExternalId(callId);
    if (!call || isRecording(call)) throw new ContractError(404, { success: false, error: 'Call not found' });
    if (call.workspaceId !== user!.workspaceId || !(await callShareService.isCallAudience(call, userId))) {
      throw new ContractError(403, { success: false, error: 'You do not have access to this call' });
    }

    const canvasId = await callNotesCanvasService.getOrCreate(call, userId);
    return { success: true as const, canvasId, isSeriesCanvas: Boolean(call.recurringSeriesId) };
  } catch (error) {
    return failure(error, 'Failed to open call notes', () =>
      logger.error(`[${callId}] call_notes_canvas_get_or_create_failed`, {
        error: error instanceof Error ? error.message : String(error),
      }));
  }
});

/** The call's start as the RSVP notification shows it ("Jan 5, 03:00 PM"). */
const rsvpCallTime = (startsAt: Date | null) =>
  startsAt
    ? new Date(startsAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })
    : '';

/** POST /calls/:callId/rsvp: a participant answers the invite of a future call (or of its whole series). */
export const updateMeetingStatus = controller(
  api.calls.call.rsvp,
  { invalidRequest: firstIssue },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { status: requestedStatus, isSeries } = body;
    const userId = user!.id;
    const now = new Date();
    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });
      if (call.status === CallStatus.ENDED || call.status === CallStatus.CANCELLED) {
        throw new ContractError(400, { success: false, error: 'Cannot RSVP to an ended or cancelled call' });
      }
      if (!call.startsAt || call.startsAt <= now) {
        throw new ContractError(400, { success: false, error: 'RSVP is only allowed for future scheduled calls' });
      }

      const participant = await repositories.calls.findParticipant(call.id, userId);
      if (!participant) throw new ContractError(403, { success: false, error: 'You are not a participant of this call' });

      const updatedCount = await scheduledCallNotificationService.updateParticipantMeetingStatus({
        participantId: participant.id,
        meetingStatus: requestedStatus,
        respondedAt: now,
        isSeries: !!isSeries,
        recurringSeriesId: call.recurringSeriesId ?? undefined,
        userId,
        organizerId: call.createdByUserId,
        callId: call.id,
        callExternalId: call.externalId,
        channelId: call.channelId ?? undefined,
      });

      if (call.createdByUserId !== userId) {
        const responder = await repositories.users.findById(userId);
        const responderName = responder?.displayName || responder?.name || responder?.email || 'A participant';
        // The call title is sealed and stays out of notification text.
        const callName = 'the scheduled call';
        const wholeSeries = isSeries && call.recurringSeriesId;

        let notificationTitle = '';
        let notificationMessage = '';
        if (requestedStatus === MeetingStatus.ACCEPTED) {
          notificationTitle = 'Call Invite Accepted';
          notificationMessage = wholeSeries
            ? `${responderName} accepted call invite for ${callName}`
            : `${responderName} accepted call invite for ${callName} at ${rsvpCallTime(call.startsAt)}`;
        } else if (requestedStatus === MeetingStatus.DECLINED) {
          notificationTitle = 'Call Invite Declined';
          notificationMessage = wholeSeries
            ? `${responderName} declined call invite for ${callName}`
            : `${responderName} declined call invite for ${callName} at ${rsvpCallTime(call.startsAt)}`;
        } else if (requestedStatus === MeetingStatus.MAYBE) {
          notificationTitle = 'Call Invite Response';
          notificationMessage = `${responderName} might join ${callName} at ${rsvpCallTime(call.startsAt)}`;
        }

        if (notificationTitle && notificationMessage) {
          await notificationService.createNotification(call.createdByUserId, {
            title: notificationTitle,
            message: notificationMessage,
            type: NotificationType.CALL_UPDATED,
            relatedEntityType: 'call',
            relatedEntityId: call.externalId,
            metadata: {
              action: 'CALL_RSVP_UPDATED',
              callId: call.externalId,
              responderUserId: userId,
              responderName,
              meetingStatus: requestedStatus,
              isSeries: Boolean(wholeSeries),
              instanceCount: updatedCount,
            },
          });
        }
      }

      return {
        success: true as const,
        message: 'RSVP status updated successfully',
        rsvpStatus: requestedStatus,
        seriesUpdated: Boolean(isSeries && call.recurringSeriesId),
        instanceCount: updatedCount,
      };
    } catch (error) {
      return failure(error, 'Failed to update RSVP', () => logger.error('Failed to update RSVP:', error));
    }
  },
);

/**
 * POST /calls/:callId/process-transcript: build the transcript attachment and summary now (the
 * "View Transcript" button; a retry when the agent's webhook did not arrive). A failure answers
 * its status with the whole result, as it always has.
 */
export const processTranscript = controller(
  api.calls.call.processTranscript,
  { invalidRequest: firstIssue },
  async ({ params, body, user }) => {
    const { callId } = params;
    logger.info(`Manual transcript processing requested for call ${callId} by user ${user!.id}`);

    const { statusCode, ...result } = await callController.processCallTranscript(callId, body.messageId);
    if (statusCode) throw new ContractError(statusCode, { ...result, statusCode, error: result.error ?? '' });
    return { success: true as const, message: result.message, attachmentId: result.attachmentId };
  },
);

/**
 * GET /calls/:callId/sealed-transcript: a sealed transcript downloaded like any encrypted file.
 * The backend checks access exactly as for translate-transcript, then streams the agent's object
 * as stored through the encryption service (`open-chunks`), which re-encrypts each chunk from the
 * call's transcript key to this session's transit key; the browser decrypts it. The backend never
 * holds the text, and never answers plaintext: a request that names no transit key is refused.
 */
export const sealedTranscript = controller(api.calls.call.sealedTranscript, async ({ params, user }, reply) => {
  const { callId } = params;
  const userId = user!.id;
  const call = await repositories.calls.findByExternalId(callId);
  if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });
  if (call.callType !== CallType.HEADLESS && !(await callShareService.isCallAudience(call, userId))) {
    throw new ContractError(403, { success: false, error: 'You do not have access to this call' });
  }
  if (!(await callController.assertCanViewCallRecordings(callId, userId))) {
    throw new ContractError(403, { success: false, error: 'Access denied' });
  }
  if (isTranscriptUnlinked(call)) throw new ContractError(404, { success: false, error: 'Transcript not available for this call' });

  const caller = sealedTranscriptCaller();
  if (!caller) throw new ContractError(409, { success: false, error: 'TRANSIT_KEY_REQUIRED' });
  const source = await transcriptService.openSealedTranscriptObject(callId);
  if (!source) throw new ContractError(404, { success: false, error: 'Transcript not available for this call' });

  let stream: Readable;
  try {
    // The first batch carries every refusal (no transit key, no transcript key): answer it as a
    // status rather than a download cut short.
    stream = await startedStream(reencryptFileForClient(source, { workspaceId: call.workspaceId, caller }));
  } catch (error) {
    const { status, body } = error as { status?: number; body?: { code?: unknown } };
    logger.warn(`[${callId}] sealed_transcript_open_failed`, { status, userId });
    if (status === 409 || body?.code === 'TRANSIT_KEY_REQUIRED') {
      throw new ContractError(409, { success: false, error: 'TRANSIT_KEY_REQUIRED' });
    }
    if (status === 404) throw new ContractError(404, { success: false, error: 'Transcript not available for this call' });
    throw new ContractError(503, { success: false, error: 'Transcript unavailable' });
  }
  logger.info(`[${callId}] e2ee: backend_transcript_streamed_to_viewer`, {
    userId,
    // Re-encrypted by the encryption service for this session: opened only by its browser.
    transcriptHeldByBackend: 'sealed_only',
  });
  reply.header('Content-Type', 'application/octet-stream');
  reply.header('Cache-Control', 'no-store');
  return file(stream);
});

/**
 * GET /calls/:callId/meet-chat: the Google Meet chat the Meet bot captured, from the carrier the
 * call points at. Access exactly as for the sealed transcript. A sealed chat is streamed through
 * the encryption service, re-encrypted for this session as a sealed transcript is, and never
 * answered plain; an unsealed one (transcript sealing off) is sent as stored.
 */
export const meetChat = controller(api.calls.call.meetChat, async ({ params, user }, reply) => {
  const { callId } = params;
  const userId = user!.id;
  const call = await repositories.calls.findByExternalId(callId);
  if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });
  if (call.callType !== CallType.HEADLESS && !(await callShareService.isCallAudience(call, userId))) {
    throw new ContractError(403, { success: false, error: 'You do not have access to this call' });
  }
  if (!(await callController.assertCanViewCallRecordings(callId, userId))) {
    throw new ContractError(403, { success: false, error: 'Access denied' });
  }
  if (isTranscriptUnlinked(call)) throw new ContractError(404, { success: false, error: 'Meet chat not available for this call' });

  const source = await transcriptService.openMeetChatObject(callId);
  if (!source) throw new ContractError(404, { success: false, error: 'Meet chat not available for this call' });
  reply.header('Cache-Control', 'no-store');
  if (!source.sealed) {
    reply.header('Content-Type', 'application/json');
    return file(Readable.from(source.stream));
  }

  const caller = sealedTranscriptCaller();
  if (!caller) throw new ContractError(409, { success: false, error: 'TRANSIT_KEY_REQUIRED' });
  let stream: Readable;
  try {
    stream = await startedStream(reencryptFileForClient(source.stream, { workspaceId: call.workspaceId, caller }));
  } catch (error) {
    const { status, body } = error as { status?: number; body?: { code?: unknown } };
    logger.warn(`[${callId}] meet_chat_open_failed`, { status, userId });
    if (status === 409 || body?.code === 'TRANSIT_KEY_REQUIRED') {
      throw new ContractError(409, { success: false, error: 'TRANSIT_KEY_REQUIRED' });
    }
    if (status === 404) throw new ContractError(404, { success: false, error: 'Meet chat not available for this call' });
    throw new ContractError(503, { success: false, error: 'Meet chat unavailable' });
  }
  logger.info(`[${callId}] e2ee: backend_meet_chat_streamed_to_viewer`, { userId, meetChatHeldByBackend: 'sealed_only' });
  reply.header('Content-Type', 'application/octet-stream');
  return file(stream);
});

/**
 * The transit caller a sealed transcript is re-encrypted for: a browser session that asked for an
 * encrypted file (`x-file-encryption: XEF1`). Not tied to the storage-encryption switches the
 * clientFileEncryption middleware follows: a sealed transcript is only ever sent encrypted.
 */
function sealedTranscriptCaller(): TransitCaller | null {
  const caller = clientFileCaller();
  if (caller) return caller;
  const req = currentRequest();
  if (!req || req.headers[FILE_ENCRYPTION_HEADER] !== FILE_ENCRYPTION_HEADER_VALUE) return null;
  const fromRequest = transitCaller(req);
  return fromRequest.authToken && !fromRequest.proxyClient ? fromRequest : null;
}

/** `stream` once its first bytes arrived (an error before then is thrown here), as a stream again. */
async function startedStream(stream: Readable): Promise<Readable> {
  const chunks = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const first = await chunks.next();
  return Readable.from(
    (async function* () {
      if (!first.done) yield first.value;
      for (let next = await chunks.next(); !next.done; next = await chunks.next()) yield next.value;
    })(),
  );
}

/**
 * POST /calls/:callId/translate-transcript: only ever the main transcript. 'original' returns it
 * as-is, synchronously (no LLM). Any other language is async: this starts the translation in the
 * background and answers 202 `pending`; the client asks again until the cached result is `ready`.
 */
export const translateTranscript = controller(
  api.calls.call.translateTranscript,
  { invalidRequest: badBody('Unsupported language') },
  async ({ params, body, user }, reply) => {
    const { callId } = params;
    const userId = user!.id;
    const { language } = body;
    // 'original' = no LLM, exempt from the whitelist below.
    const isOriginal = language === ORIGINAL_TRANSCRIPT_LANGUAGE;
    // Whitelist-only: this value is interpolated into the LLM prompt.
    const supportedLanguage = isOriginal ? undefined : SUPPORTED_TRANSCRIPT_LANGUAGES.find((l) => l.code === language);
    if (!isOriginal && !supportedLanguage) throw new ContractError(400, { success: false, error: 'Unsupported language' });

    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });
      if (call.callType !== CallType.HEADLESS && !(await callShareService.isCallAudience(call, userId))) {
        throw new ContractError(403, { success: false, error: 'You do not have access to this call' });
      }
      if (!(await callController.assertCanViewCallRecordings(callId, userId))) {
        throw new ContractError(403, { success: false, error: 'Access denied' });
      }

      // A sealed transcript is never read here: the browser opens it (sealed-transcript), and the
      // backend cannot translate what it cannot read.
      if (!isTranscriptUnlinked(call) && (await transcriptService.transcriptIsSealed(callId))) {
        throw new ContractError(409, { success: false, error: 'TRANSCRIPT_SEALED' });
      }

      // An admin-unlinked transcript still sits in storage (translations included); treat it as absent.
      const transcript = isTranscriptUnlinked(call) ? null : await transcriptService.getTranscriptContent(callId);
      if (transcript === null) {
        throw new ContractError(404, { success: false, error: 'Transcript not available for this call' });
      }

      if (isOriginal) return { success: true as const, status: 'ready' as const, text: transcript };

      // Non-null: the whitelist check above already refused otherwise.
      const languageCode = supportedLanguage!.code;

      const cached = await transcriptService.getTranslatedTranscript(callId, languageCode);
      if (cached !== null) return { success: true as const, status: 'ready' as const, text: cached };

      const basePath = isRecording(call) ? `/recordings/${call.externalId}` : `/calls/${call.externalId}/detail`;
      const actionUrl = `${basePath}?${new URLSearchParams({ lang: languageCode })}`;
      transcriptService.translateTranscriptInBackground(
        call.externalId,
        languageCode,
        transcript,
        supportedLanguage!.label,
        userId,
        actionUrl,
      );

      reply.status(202);
      return { success: true as const, status: 'pending' as const };
    } catch (error) {
      return failure(error, 'Failed to translate transcript', () =>
        logger.error(`[${callId}] Failed to translate transcript`, error));
    }
  },
);
