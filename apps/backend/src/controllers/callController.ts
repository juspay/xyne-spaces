import { Request, Response } from 'express';
import {
  livekitService,
  LIVEKIT_ROOM_MAX_PARTICIPANTS,
  allowedSourcesForHostControls,
  hasTurnedOffHostControl,
  getHostControls,
  isTranscriptionAgentParticipant,
  isHumanParticipant,
} from '@/services/liveKitService';
import { repositories } from '@/database/repositories';
import { noteTakerCallRepository } from '@/database/repositories/noteTakerCallRepository';
import { activityTrackingService } from '@/services/activityTrackingService';
import { DatabaseClient, db } from '@/database/client';
import { logger } from '@/utils/logger';
import { v4 as uuidv4 } from 'uuid';
import { sealedTranscriptInput, sealedTranscriptPlaceholder, transcriptService } from '@/services/transcriptService';
import { Prisma } from '@prisma/client';
import type { DbCall } from '@/database/db';
import { unifiedBotUserService } from '@/bots/unified/services/unified-bot-user-service.js';
import { userActivityTrackingService } from '@/services/userActivityTrackingService';
import z from 'zod';
import { SaveWhiteboardAttachmentSchema } from '@/validators/callValidator';
import { normalizeStoragePath } from '@xyne/storage';
import { sdlcCallLinkSchema, type SdlcCallLink } from '@xyne/shared';
import { api, type RouteResponse } from '@xyne/spec';
import type { Readable } from 'node:stream';
import { uploadSingle } from '@/middleware/upload';
import { callRecordingService } from '@/services/callRecordingService';
import { callEncryptionService } from '@/services/callEncryptionService';
import { pinCallEncryptionKeyVersion } from '@/bypassAcl/callServices';
import { listWorkspaceUserIds } from '@/bypassAcl/workspace/api';
import { isRecording, isRecordingType } from '@/utils/callTypeUtils';
import { isTranscriptUnlinked } from '@/utils/transcriptUnlink';
import { config } from '@/config/env';
import { callDocumentService } from '@/services/callDocumentService';
import {
  type CallParticipantMetadata,
  SUMMARY_PROMPT_MAX_LENGTH,
  ShareableEntityType,
  ChannelRole,
  CallOrigin,
  CallStatus,
  CallType,
  InvitationResponse,
  RecordingType,
  AttachmentEntityType,
  Platform,
} from '@xyne/shared';
import { storageService } from '@/services/storage';
import {
  CallVespaFeedSource,
  queueCallVespaFeed,
  queueRecordingTranscriptDelete,
} from '@/services/callVespaQueue';
import { callShareService } from '@/services/callShareService';
import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import { acquireSummaryGenerationLock } from '@/utils/summaryGenerationLock';
import { releaseLock } from '@/utils/distributedLock';
import { canvasAuthService } from '@/services/canvasAuthService';
import { keyNewCanvas } from '@/utils/canvasContentWriter';
import { validateOwnerInChannel } from '@/sdlc/entityLinkService';
import { buildCallInviteUrl } from '@/utils/urlUtils';
import { resolveCallSttRouting } from '@/services/callSttRouting';
import { ContractError, controller, file, type Reply } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';

/** What the call routes read from the request: the raw body, the caller, and the session token. */
export type CallRequestInput = {
  body: Record<string, any>;
  user: AuthenticatedUser | undefined;
  authToken: string | undefined;
};

/**
 * Sets a header on the answer (initiate / join: `Cache-Control: no-store` when it hands out the
 * call's media key). The typed routes (api.calls.initiate / join and their Claw copies) pass `reply.header`.
 */
export type SetHeader = (name: string, value: string) => void;

/** What initiate and join answer: the call's credentials, or `pending` while the caller waits to be let in. */
type CallCredentials = RouteResponse<typeof api.calls.initiate>;

/** A stored recording file to download, or the refusal. */
export type RecordingDownload =
  | { ok: true; stream: NodeJS.ReadableStream; filename: string; mimetype: string }
  | { ok: false; status: number; body: { success: false; error: string } };

/** A recording download as the typed file answer (its headers set on `reply`), or its refusal thrown: the dashboard's and Claw's download routes. */
export function recordingFile(download: RecordingDownload, reply: Reply) {
  if (!download.ok) throw new ContractError(download.status, download.body);
  reply.header('Content-Type', download.mimetype);
  reply.header('Content-Disposition', `attachment; filename="${download.filename}"`);
  // The framework pipes the stream (and ends the response if storage fails mid-stream).
  return file(download.stream as Readable);
}

/** The upload step of POST /api/calls/:callId/save-whiteboard: one `file`, up to 15 MB, streamed to storage. */
const saveWhiteboardUpload = uploadSingle({ fieldName: 'file', maxBytes: 15 * 1024 * 1024 });

const RegenerateSummarySchema = z.object({
  summaryTemplateId: z.string().trim().min(1),
  // Optional explicit model tier (e.g. the "Try the thinking model" button).
  // Omitted → the creator's saved preference is used.
  modelType: z.enum(['fast', 'thinking']).optional(),
});

/**
 * Dispatches the keyless Xyne Colleague into the call, as the transcriber is: its fields for the
 * call's metadata, or none when no colleague is configured, the call isn't keyed by the encryption
 * service (its session would be refused, and redispatched for nothing), or anything fails.
 */
async function dispatchColleague(call: DbCall, creatorId: string): Promise<Record<string, string>> {
  try {
    const agentName = await livekitService.resolveAgentNameForUser(creatorId, { roomName: call.externalId }, 'colleague');
    if (!agentName) return {};
    if (!(await callEncryptionService.isServiceKeyedForJoin(call, pinCallEncryptionKeyVersion))) {
      logger.error(`[${call.externalId}] colleague_dispatch_skipped | reason=not_service_keyed`);
      return {};
    }
    const dispatch = await livekitService.dispatchTranscriptionAgentForCall(call.externalId, agentName, 'colleague');
    return livekitService.dispatchMetadata('colleague', agentName, dispatch?.dispatchId ?? null);
  } catch (error) {
    logger.error(`[${call.externalId}] colleague_dispatch_failed`, error);
    return {};
  }
}

export class CallController {
  private async cancelOtherActiveJoinRequests(
    userId: string,
    currentCallDbId: string,
    timestamp: Date,
  ): Promise<void> {
    const activeRequests = await db.callParticipant.findMany({
      where: {
        userId,
        response: InvitationResponse.REQUESTED,
        callId: { not: currentCallDbId },
        call: { status: CallStatus.ACTIVE },
      },
      select: {
        id: true,
        callId: true,
        metadata: true,
      },
    });

    const removedRequestIds: string[] = [];
    const staleRequestIds: string[] = [];

    for (const request of activeRequests) {
      const metadata = (request.metadata as CallParticipantMetadata | null) ?? null;
      if (metadata?.removedByHost) {
        removedRequestIds.push(request.id);
      } else {
        staleRequestIds.push(request.id);
      }
    }

    if (removedRequestIds.length === 0 && staleRequestIds.length === 0) {
      return;
    }

    await db.$transaction([
      ...(removedRequestIds.length > 0
        ? [
            db.callParticipant.updateMany({
              where: { id: { in: removedRequestIds } },
              data: {
                response: InvitationResponse.DECLINED,
                respondedAt: timestamp,
                joinedAt: null,
                leftAt: timestamp,
              },
            }),
          ]
        : []),
      ...(staleRequestIds.length > 0
        ? [
            db.callParticipant.deleteMany({
              where: { id: { in: staleRequestIds } },
            }),
          ]
        : []),
    ]);

    [...new Set(activeRequests.map((request) => request.callId))]
      .forEach((callId) => queueCallVespaFeed(callId, {
        source: CallVespaFeedSource.CallControllerCancelOtherActiveJoinRequests,
      }));
  }

  /**
   * Helper method to get the Xyne Automatic bot user
   * Uses the unified bot service to ensure consistency with transcript service
   */
  async getOrCreateBotUser(workspaceId: string) {
    try {
      const botUser = await unifiedBotUserService.getBotByBotId('xyne-automatic', workspaceId);

      if (!botUser) {
        throw new Error('Xyne Automatic bot not found - make sure bot registry is initialized');
      }

      return botUser;
    } catch (error) {
      logger.error('Failed to get bot user:', error);
      throw new Error('Failed to get bot user for headless recording');
    }
  }

  /** Starts (or rejoins) a call: POST /api/calls/initiate and POST /api/calls/claw/initiate (and the SDK's). */
  initiate = async (input: CallRequestInput, setHeader: SetHeader): Promise<CallCredentials> => {
    const correlationId = uuidv4();
    let callExternalId: string | undefined;
    let headlessNotesCanvasId: string | undefined;
    let headlessDetailedSummaryCanvasId: string | undefined;
    // The PENDING Call row written before room creation; deleted again if the room never comes up.
    let pendingCallId: string | undefined;
    // Tracks which stage was active when an error is thrown; used in catch log.
    let stage = 'setup';

    try {
      const {
        callType = 'AUDIO',
        channelId,
        invitedUserIds,
        isHeadless,
        sttModel,
        conversationId,
        artifactMessageId,
        sdlcLink,
        summaryModelPreference,
        recordingType,
        supportsEncryption,
      } = input.body;
      // Recording summary LLM tier the client carried from its localStorage;
      // stamped onto the detailed summary canvas so headless call-end
      // auto-generation can honour a 'thinking' default. Anything but explicit
      // 'thinking' is 'fast'.
      const summaryModelPref: 'fast' | 'thinking' =
        summaryModelPreference === 'thinking' ? 'thinking' : 'fast';
      const userId = input.user?.id;
      const userName = input.user?.displayName || input.user?.name;
      const userEmail = input.user?.email;

      logger.info(`[${correlationId}] call_initiation_requested | user_id=${userId}, channel_id=${channelId}, call_type=${callType}, is_headless=${isHeadless}`);

      if (!userId) {
        throw new ContractError(401, { success: false, error: 'Unauthorized' });
      }

      // NOTE_TAKER (HEADLESS / "Xyne Oats") recordings never live inside a channel
      // and never create a message/conversation — they're created directly via
      // noteTakerCallRepository (see noteTakerWebhookController) once the first
      // participant joins. Handle this entirely separately from the channel-based
      // flow below.
      if (isHeadless) {
        if (!['AUDIO', 'VIDEO'].includes(callType)) {
          throw new ContractError(400, { success: false, error: 'Invalid call type' });
        }
        if (recordingType !== undefined && !isRecordingType(recordingType)) {
          throw new ContractError(400, { success: false, error: `Invalid recordingType. Must be one of: ${Object.values(RecordingType).join(', ')}` });
        }

        callExternalId = uuidv4();
        const notesCanvasId = uuidv4();
        headlessNotesCanvasId = notesCanvasId;
        stage = 'notes_canvas_creation';
        await canvasAuthService.createCanvasForUser(notesCanvasId, userId, {
          title: 'Untitled Notes',
          metadata: {
            source: 'call_notes',
            callId: callExternalId,
            isRecording: true,
          },
        });
        await keyNewCanvas(notesCanvasId, { emptyRow: true });

        stage = 'detailed_summary_canvas_creation';
        const xyneAutomaticBot = await unifiedBotUserService.getBotByBotId(
          'xyne-automatic',
          input.user!.workspaceId!,
        );
        if (!xyneAutomaticBot) {
          throw new Error('Xyne Automatic bot not found - make sure bot registry is initialized');
        }
        const detailedSummaryCanvasId = await callDocumentService.createDetailedSummaryCanvas(
          callExternalId,
          '_Detailed summary will appear here once the recording ends._',
          xyneAutomaticBot.id,
          null,
          null,
          new Date(),
          userId,
          undefined,
          undefined,
          input.user!.workspaceId,
          { summaryModelPreference: summaryModelPref, isRecording: true },
        );
        if (!detailedSummaryCanvasId) {
          throw new Error('Failed to create detailed summary canvas');
        }
        headlessDetailedSummaryCanvasId = detailedSummaryCanvasId;

        // Thread-linked recording: validate the conversation up front (fail
        // fast with a 404 instead of creating a LiveKit room for nothing) and
        // stamp channelId/conversationId onto the room metadata. The actual
        // Call DB row — and the thread's single anchor message — are created
        // together by noteTakerWebhookController on first participant_joined,
        // so nothing is posted into the thread unless the recording actually
        // starts (e.g. mic permission denied / room creation failure after
        // this point never leaves a ghost message behind).
        if (channelId && conversationId) {
          stage = 'thread_conversation_lookup';
          const conversation = await repositories.conversations.findByIdAndWorkspace(
            conversationId,
            input.user!.workspaceId!,
          );
          if (!conversation || conversation.channelId !== channelId) {
            throw new ContractError(404, { success: false, error: 'Conversation not found' });
          }
          stage = 'thread_channel_membership_check';
          const isMember = await repositories.channelParticipants.isParticipant(channelId, userId);
          if (!isMember) {
            throw new ContractError(403, { success: false, error: 'Not a member of this channel' });
          }
        }

        stage = 'transcription_agent_resolution';
        const headlessAgentName = await livekitService.resolveAgentNameForUser(userId, { roomName: callExternalId });

        const roomLink = buildCallInviteUrl(callExternalId);
        const sttRouting = await resolveCallSttRouting({
          requestedModel: sttModel,
          workspaceId: input.user!.workspaceId,
          email: userEmail,
        });
        const roomMetadata = JSON.stringify({
          callType: CallType.HEADLESS,
          ...sttRouting,
          createdBy: userId,
          workspaceId: input.user!.workspaceId,
          notesCanvasId,
          detailedSummaryCanvasId,
          ...(recordingType && { recordingType }),
          ...(channelId && conversationId ? { channelId, conversationId } : {}),
          ...(headlessAgentName && { agentName: headlessAgentName }),
        });

        // End-to-end encrypted when the recorder joins encrypted and the call can be recorded
        // encrypted. Pinned now, not at activation: this response hands out the key.
        const headlessE2ee = callEncryptionService.stateAtActivation(
          callEncryptionService.stateForNewCall({
            callType: CallType.HEADLESS,
            clientSupportsEncryption: supportsEncryption === true,
          }),
        );

        // The Call row is the webhook's only source of truth for this recording.
        // Written PENDING here; noteTakerWebhookController activates it on first join.
        stage = 'pending_call_record';
        pendingCallId = uuidv4();
        await repositories.calls.createPendingCall({
          id: pendingCallId,
          externalId: callExternalId,
          workspaceId: input.user!.workspaceId!,
          createdByUserId: userId,
          channelId: null,
          callType: CallType.HEADLESS,
          callOrigin: CallOrigin.CHANNEL,
          roomLink,
          intent: {
            createdBy: userId,
            workspaceId: input.user!.workspaceId!,
            callType: CallType.HEADLESS,
            notesCanvasId,
            detailedSummaryCanvasId,
            ...(recordingType && { recordingType }),
            ...(channelId && conversationId ? { channelId, conversationId } : {}),
            ...(headlessAgentName && { agentName: headlessAgentName }),
          },
          ...(headlessE2ee && { e2ee: headlessE2ee }),
          now: new Date(),
        });

        stage = 'livekit_room_creation';
        await livekitService.createRoom({
          name: callExternalId,
          maxParticipants: LIVEKIT_ROOM_MAX_PARTICIPANTS,
          emptyTimeout: 120,
          metadata: roomMetadata,
        });
        logger.info(`[${callExternalId}] livekit_room_created | user_id=${userId}, path=note_taker`);

        stage = 'transcription_agent_dispatch';
        if (headlessAgentName) {
          await livekitService.dispatchTranscriptionAgentForCall(callExternalId, headlessAgentName);
        } else {
          logger.error(`[${callExternalId}] transcription_agent_dispatch_skipped | reason=no_active_agent_name_configured`);
        }

        stage = 'initiator_user_lookup';
        const initiator = await db.user.findUnique({ where: { id: userId }, select: { picture: true } });
        stage = 'token_generation_new_call';
        const token = await livekitService.generateAccessToken({
          userIdentity: userId,
          roomName: callExternalId,
          userName: userName || userEmail || 'Unknown',
          metadata: JSON.stringify({ picture: initiator?.picture || null }),
        });

        void userActivityTrackingService.trackCallInitiated(userId, {
          callId: callExternalId,
          callType,
        });

        // The media key travels only here, over the authenticated response; never via LiveKit.
        const headlessEncryption = await callEncryptionService.credentialsForState(
          { externalId: callExternalId, workspaceId: input.user!.workspaceId! },
          headlessE2ee,
          input.authToken,
        );
        if (headlessEncryption) setHeader('Cache-Control', 'no-store');
        return {
            success: true,
            token,
            livekitUrl: livekitService.getServerUrl(),
            externalId: callExternalId,
            callId: callExternalId,
            roomLink,
            channelId: null,
            notesCanvasId,
            detailedSummaryCanvasId,
            ...(conversationId ? { conversationId } : {}),
            ...(headlessEncryption && { encryption: headlessEncryption }),
          };
      }

      let finalChannelId = channelId;

      // Checked before anything is created: the ids are only stored here, and their participant
      // rows are written when the first person joins.
      if (invitedUserIds?.length > 0) {
        stage = 'invitee_validation';
        const wellFormed = Array.isArray(invitedUserIds) && invitedUserIds.every((id) => typeof id === 'string');
        const found = wellFormed ? await listWorkspaceUserIds(invitedUserIds, input.user!.workspaceId!) : [];
        if (!wellFormed || found.length !== new Set(invitedUserIds).size) {
          logger.warn(`[${correlationId}] initiate_refused | reason=invitee_not_in_workspace, user_id=${userId}`);
          throw new ContractError(400, { success: false, error: 'Some invitees are not in this workspace' });
        }
      }

      // If no channelId but invitedUserIds is provided, find or create channel
      if (!channelId && invitedUserIds && invitedUserIds.length > 0) {
        stage = 'dm_channel_resolution';
        finalChannelId = await repositories.channels.findOrCreateDMChannel(
          userId,
          invitedUserIds,
          repositories.channelParticipants,
          input.user!.workspaceId!
        );
      }

      // Validate channelId is provided (either directly or resolved from invitedUserIds)
      if (!finalChannelId) {
        throw new ContractError(400, { success: false, error: 'Either channelId or invitedUserIds is required' });
      }

      // Validate call type
      if (!['AUDIO', 'VIDEO'].includes(callType)) {
        throw new ContractError(400, { success: false, error: 'Invalid call type' });
      }

      // No pre-flight validation of artifactMessageId: every artifact write is
      // scoped to the call's channel (see setSlashCommandArtifactLifecycle), so
      // an id that does not belong to this channel matches zero rows.
      // Not gated on conversationId — an artifact's call is channel-scoped even
      // though the artifact message itself may live inside a thread.
      const linkedArtifactMessageId =
        typeof artifactMessageId === 'string' ? artifactMessageId : undefined;

      // For headless recordings, always create a new recording session
      // For regular calls, check if there's already an active call in this channel
      logger.info(`[${correlationId}] existing_call_check | channel_id=${finalChannelId}, conversation_id=${conversationId || 'none'}`);
      stage = 'existing_call_lookup';
      // If conversationId is provided, check for calls matching both channelId and conversationId
      // Otherwise, check for calls matching only channelId
      const existingCall = conversationId
        ? await repositories.calls.findActiveCallByChannelIdAndConversationId(finalChannelId, conversationId)
        : await repositories.calls.findActiveCallByChannelId(finalChannelId);

      // Fetch channel to get scopeType (needed for existing call path)
      stage = 'channel_lookup';
      const channel = await repositories.channels.findById(finalChannelId);
      if (!channel) {
        throw new ContractError(404, { success: false, error: 'Channel not found' });
      }

      if (existingCall) {
        // Verify the LiveKit room still exists
        stage = 'existing_room_check';
        const roomInfo = await livekitService.getRoomInfo(existingCall.externalId);

        if (roomInfo) {
          stage = 'existing_call_removed_participant_gate';
          const participant = await repositories.calls.findParticipant(existingCall.id, userId);
          const pMeta = (participant?.metadata as CallParticipantMetadata | null) ?? null;

          if (participant?.response === InvitationResponse.REQUESTED) {
            await this.cancelOtherActiveJoinRequests(userId, existingCall.id, new Date());
            return { success: true, pending: true };
          }

          if (participant && pMeta?.removedByHost && participant.response !== InvitationResponse.ACCEPTED) {
            const requestedAt = new Date();
            await this.cancelOtherActiveJoinRequests(userId, existingCall.id, requestedAt);
            await db.callParticipant.update({
              where: { id: participant.id },
              data: {
                response: InvitationResponse.REQUESTED,
                respondedAt: requestedAt,
                joinedAt: null,
                leftAt: null,
              },
            });
            queueCallVespaFeed(existingCall.id, { source: CallVespaFeedSource.CallControllerInitiateCallRemovedUserExistingRoom });
            logger.info(`[${existingCall.externalId}] removed user initiated existing call, set REQUESTED | user_id=${userId}, correlation_id=${correlationId}`);
            return { success: true, pending: true };
          }

          if (participant && pMeta?.removedByHost && participant.response === InvitationResponse.ACCEPTED) {
            const restMeta = { ...pMeta };
            delete restMeta.removedByHost;
            await db.callParticipant.update({
              where: { id: participant.id },
              data: { metadata: restMeta as Prisma.InputJsonValue },
            });
            queueCallVespaFeed(existingCall.id, { source: CallVespaFeedSource.CallControllerInitiateCallClearRemovedByHostExistingRoom });
          }

          // A channel already running a call is the call this incident should
          // use — adopt it rather than leaving the artifact card stuck pending.
          if (linkedArtifactMessageId && existingCall.channelId) {
            stage = 'existing_call_artifact_link';
            const linked = await repositories.calls.linkArtifactToActiveCall({
              callId: existingCall.id,
              callExternalId: existingCall.externalId,
              channelId: existingCall.channelId,
              artifactMessageId: linkedArtifactMessageId,
              metadata: existingCall.metadata,
            });
            logger.info(`[${existingCall.externalId}] artifact_link_on_existing_call | linked=${linked}, correlation_id=${correlationId}`);
          }

          // Room exists, generate token to join the existing call
          stage = 'user_lookup_existing_call';
          const user = await db.user.findUnique({ where: { id: userId }, select: { picture: true } });
          stage = 'token_generation_existing_call';

          const existingHostControls = getHostControls(existingCall);
          const hostControlledSources =
            existingCall.createdByUserId !== userId && hasTurnedOffHostControl(existingHostControls)
              ? allowedSourcesForHostControls(existingHostControls)
              : undefined;

          const token = await livekitService.generateAccessToken({
            userIdentity: userId,
            roomName: existingCall.externalId,
            userName: userName || userEmail || 'Unknown',
            metadata: JSON.stringify({ picture: user?.picture || null }),
            canPublishSources: hostControlledSources,
          });

          logger.info(`[${existingCall.externalId}] joining_existing_call | user_id=${userId}, channel_id=${finalChannelId}, correlation_id=${correlationId}`);

          void userActivityTrackingService.trackCallJoined(userId, {
            callId: existingCall.externalId,
            channelId: finalChannelId,
          });

          // Return credentials for existing call
          const existingEncryption = await callEncryptionService.credentialsForJoin(existingCall, pinCallEncryptionKeyVersion, input.authToken);
          if (existingEncryption) setHeader('Cache-Control', 'no-store');
          return {
              success: true,
              token,
              livekitUrl: livekitService.getServerUrl(),
              externalId: existingCall.externalId,
              callId: existingCall.externalId,
              roomLink: existingCall.roomLink,
              channelId: finalChannelId,
              scopeType: channel.scopeType, // Add scopeType for CallKit filtering
              ...(existingEncryption && { encryption: existingEncryption }),
            };
        } else {
          // Room doesn't exist but call is marked as active - mark it as ended
          // (a PENDING row nobody ever joined is cancelled, not ended).
          logger.info(`[${existingCall.externalId}] existing_call_room_stale | marked_as=${existingCall.status}, room_exists=false`);
          stage = 'stale_room_cleanup';
          const staleStatus = existingCall.status === CallStatus.PENDING ? CallStatus.CANCELLED : CallStatus.ENDED;
          await repositories.calls.update(existingCall.id, {
            status: staleStatus,
            endedAt: new Date(),
          });
          logger.info(`[${existingCall.externalId}] call_status_updated | from=${existingCall.status}, to=${staleStatus}, reason=room_not_found`);
        }
      }

      // No active call or existing call's room is gone - create a new LiveKit room
      // DB records will be created by webhook when first participant joins
      callExternalId = uuidv4();
      logger.info(`[${callExternalId}] creating_new_livekit_room | user_id=${userId}, channel_id=${finalChannelId}, call_type=${callType}, correlation_id=${correlationId}`);

      // Fetch channel to get projectId and boardId for room metadata (only if not already fetched)
      if (!channel) {
        const channelData = await repositories.channels.findById(finalChannelId);
        if (!channelData) {
          throw new ContractError(404, { success: false, error: 'Channel not found' });
        }
        // This path should never execute since we already fetched channel above
      }
      // Generate room link
      const roomLink = buildCallInviteUrl(callExternalId);

      // SDLC linking context: validated here, applied by the LiveKit webhook when
      // the call record (and its conversation) are created. Invalid input is
      // dropped with a warning rather than failing the call.
      let validatedSdlcLink: SdlcCallLink | null = null;
      if (sdlcLink) {
        const parsedSdlcLink = sdlcCallLinkSchema.safeParse(sdlcLink);
        if (parsedSdlcLink.success) {
          const link = parsedSdlcLink.data;
          // The check the webhook makes before filing the call: an artifact or a track
          // in this hub, or an item on one of its tracks. Checking every owner as a
          // track dropped the link for folders, files and links.
          const linkTargetValid = await validateOwnerInChannel(
            db,
            { sourceType: link.ownerType, sourceId: link.ownerId },
            channel.id,
          );
          if (linkTargetValid) {
            validatedSdlcLink = link;
          } else {
            logger.warn(`[${correlationId}] sdlc_link_dropped | reason=entity_not_in_channel`);
          }
        } else {
          logger.warn(`[${correlationId}] sdlc_link_dropped | reason=invalid_shape`);
        }
      }

      stage = 'transcription_agent_resolution';
      const agentName = await livekitService.resolveAgentNameForUser(userId, { roomName: callExternalId });

      // Create LiveKit room with metadata
      // The webhook will create all DB records when first participant joins
      const sttRouting = await resolveCallSttRouting({
        requestedModel: sttModel,
        workspaceId: input.user!.workspaceId,
        email: userEmail,
      });
      const roomMetadata = JSON.stringify({
        channelId: channel.id,
        callOrigin: conversationId ? CallOrigin.CONVERSATION : CallOrigin.CHANNEL,
        callType,
        ...sttRouting,
        createdBy: userId,
        ...(conversationId && { conversationId }),
        ...(linkedArtifactMessageId && { artifactMessageId: linkedArtifactMessageId }),
        ...(invitedUserIds && invitedUserIds.length > 0 && { invitedUserIds }),
        ...(validatedSdlcLink && { sdlcLink: validatedSdlcLink }),
        ...(agentName && { agentName }),
      });

      // The Call row is the webhook's only source of truth for this call. Written
      // PENDING here with the full intent; the webhook activates it on first join
      // and never reads the LiveKit room metadata above.
      stage = 'pending_call_record';
      const callOrigin = conversationId ? CallOrigin.CONVERSATION : CallOrigin.CHANNEL;
      const callWorkspaceId = channel.workspaceId ?? input.user!.workspaceId!;
      // Pinned now, not at activation: this response hands out the key, and a master key
      // rotation before the first join must not give later joiners a different one.
      const e2eeState = callEncryptionService.stateAtActivation(
        callEncryptionService.stateForNewCall({ callType: callType as CallType }),
      );
      pendingCallId = uuidv4();
      await repositories.calls.createPendingCall({
        id: pendingCallId,
        externalId: callExternalId,
        workspaceId: callWorkspaceId,
        createdByUserId: userId,
        channelId: channel.id,
        callType: callType as CallType,
        callOrigin,
        roomLink,
        intent: {
          createdBy: userId,
          workspaceId: callWorkspaceId,
          callType: callType as CallType,
          callOrigin,
          channelId: channel.id,
          ...(conversationId && { conversationId }),
          ...(linkedArtifactMessageId && { artifactMessageId: linkedArtifactMessageId }),
          ...(Array.isArray(invitedUserIds) && invitedUserIds.length > 0 && { invitedUserIds }),
          ...(validatedSdlcLink && { sdlcLink: validatedSdlcLink }),
          ...(agentName && { agentName }),
        },
        e2ee: e2eeState,
        now: new Date(),
      });

      stage = 'livekit_room_creation';
      await livekitService.createRoom({
        name: callExternalId,
        maxParticipants: LIVEKIT_ROOM_MAX_PARTICIPANTS,
        emptyTimeout: 120,
        metadata: roomMetadata,
      });

      logger.info(`[${callExternalId}] livekit_room_created | user_id=${userId}`);

      // Explicit dispatch — the worker now runs with agent_name set, so it no longer
      // auto-joins; every call must be dispatched. Best-effort, with its own retry
      // chain (dispatchTranscriptionAgentForCall); must not fail call creation.
      stage = 'transcription_agent_dispatch';
      if (!agentName) {
        logger.error(`[${callExternalId}] transcription_agent_dispatch_skipped | reason=no_active_agent_name_configured`);
      }
      const startedCallId = pendingCallId;
      await Promise.all([
        agentName && livekitService.dispatchTranscriptionAgentForCall(callExternalId, agentName),
        repositories.calls.findById(startedCallId).then(async (started) => {
          const colleague = started ? await dispatchColleague(started, userId) : {};
          if (started && Object.keys(colleague).length > 0) {
            await repositories.calls.update(startedCallId, { metadata: { ...(started.metadata as Record<string, unknown> ?? {}), ...colleague } });
          }
        }),
      ]);

      setTimeout(async () => {
        try {
          const room = await livekitService.getRoomInfo(callExternalId!);
          if (!room) {
            logger.info(`[${callExternalId}] reason=room_not_active`);
            return;
          }
          // The call record is the source of truth for whether the call is over. Once
          // every human leaves, the webhook marks it ENDED and the agent leaves too, but
          // the room stays open for emptyTimeout. Someone who joins late lands in that
          // room alone, which used to look like a missing agent.
          const callRecord = await db.call.findUnique({
            where: { externalId: callExternalId! },
            select: { status: true },
          });
          if (callRecord && (callRecord.status === CallStatus.ENDED || callRecord.status === CallStatus.CANCELLED)) {
            logger.info(`[${callExternalId}] agent_join_check_skipped | reason=call_${callRecord.status.toLowerCase()}`);
            return;
          }
          const participants = await livekitService.listParticipants(callExternalId!);
          // A room outlives its last participant (emptyTimeout), so a call that ended
          // inside the 30s shows up here as an active room with nobody in it; that is
          // not an agent failure, only a short call.
          if (!participants.some(isHumanParticipant)) {
            logger.info(`[${callExternalId}] agent_join_check_skipped | reason=no_human_participants`);
            return;
          }
          const hasAgent = participants.some(isTranscriptionAgentParticipant);
          if (!hasAgent) {
            logger.error(`[${callExternalId}] agent_failed_to_join | reason=timeout_30s`);
            // Second safety net behind dispatchTranscriptionAgentForCall's own ~9s claim
            // check — covers e.g. a worker that claimed the job but crashed before publishing.
            if (agentName) {
              void livekitService.ensureTranscriptionAgent(callExternalId!, agentName, { reason: 'timeout_30s_no_agent_participant' });
            }
          }
        } catch (error) {
          // Room might already be closed or API error, ignore as it's a best-effort diagnostic log
        }
      }, 30000);

      // Generate access token for initiator
      stage = 'initiator_user_lookup';
      const initiator = await db.user.findUnique({ where: { id: userId }, select: { picture: true } });
      stage = 'token_generation_new_call';
      const token = await livekitService.generateAccessToken({
        userIdentity: userId,
        roomName: callExternalId,
        userName: userName || userEmail || 'Unknown',
        metadata: JSON.stringify({ picture: initiator?.picture || null }),
      });

      void userActivityTrackingService.trackCallInitiated(userId, {
        callId: callExternalId,
        channelId: finalChannelId,
        callType,
      });

      // Return credentials - the webhook activates the PENDING row on first join.
      // The media key travels only here, over the authenticated response; never via LiveKit.
      const newCallEncryption = await callEncryptionService.credentialsForState(
        { externalId: callExternalId, workspaceId: callWorkspaceId },
        e2eeState,
        input.authToken,
      );
      if (newCallEncryption) setHeader('Cache-Control', 'no-store');
      return {
          success: true,
          token,
          livekitUrl: livekitService.getServerUrl(),
          externalId: callExternalId,
          callId: callExternalId,
          roomLink,
          channelId: finalChannelId,
          scopeType: channel.scopeType, // Add scopeType for CallKit filtering
          ...(newCallEncryption && { encryption: newCallEncryption }),
        };
    } catch (error) {
      // A refusal decided above, answered as it is.
      if (error instanceof ContractError) throw error;
      const callIdForLog = callExternalId ?? correlationId;
      logger.error(`[${callIdForLog}] call_initiation_failed`, { stage, error: error, stack: error instanceof Error ? error.stack : undefined });
      // Past room creation the webhook owns the row (room_finished cancels it);
      // before that nothing else references it, so take it back out.
      if (pendingCallId && stage === 'livekit_room_creation') {
        await repositories.calls.delete(pendingCallId).catch((cleanupError) => {
          logger.error(`[${callIdForLog}] pending_call_cleanup_failed`, { pendingCallId, cleanupError });
        });
      }
      if (headlessNotesCanvasId) {
        try {
          await db.$transaction([
            db.canvasParticipant.deleteMany({ where: { canvasId: headlessNotesCanvasId } }),
            db.canvas.deleteMany({ where: { id: headlessNotesCanvasId } }),
          ]);
        } catch (cleanupError) {
          logger.error(`[${callIdForLog}] headless_notes_canvas_cleanup_failed`, {
            canvasId: headlessNotesCanvasId,
            cleanupError,
          });
        }
      }
      if (headlessDetailedSummaryCanvasId) {
        try {
          await db.$transaction([
            db.canvasParticipant.deleteMany({ where: { canvasId: headlessDetailedSummaryCanvasId } }),
            db.canvas.deleteMany({ where: { id: headlessDetailedSummaryCanvasId } }),
          ]);
        } catch (cleanupError) {
          logger.error(`[${callIdForLog}] headless_detailed_summary_canvas_cleanup_failed`, {
            canvasId: headlessDetailedSummaryCanvasId,
            cleanupError,
          });
        }
      }
      // If room was already created but token generation failed, the LiveKit room is now
      // orphaned. It will auto-close after emptyTimeout=120s, but this log makes it searchable.
      if (callExternalId && stage === 'token_generation_new_call') {
        logger.error(`[${callExternalId}] livekit_room_orphaned`, { reason: 'token_generation_failed_after_room_created', room_will_timeout_in: '120s' });
      }
      throw new ContractError(500, { success: false, error: 'Failed to initiate call' });
    }
  };

  /** Joins an existing call: POST /api/calls/join and POST /api/calls/claw/join (both workspace-scoped). */
  join = async (input: CallRequestInput, setHeader: SetHeader): Promise<CallCredentials> => {
    try {
      let callId: string = input.body.callId;
      const user = input.user;

      if (!user?.id) {
        throw new ContractError(401, { success: false, error: 'Unauthorized' });
      }

      if (!callId) {
        throw new ContractError(400, { success: false, error: 'Call ID is required' });
      }

      let call = await repositories.calls.findByExternalId(callId);

      // Calls are tenant-scoped by the repository ACL. Fail closed before any
      // LiveKit lookup so an authenticated user in workspace B cannot receive
      // a token for an already-running workspace A room whose UUID they know.
      if (!call) {
        throw new ContractError(404, { success: false, error: 'Call not found' });
      }

      // --- Recurring series link resolution ---
      // If the requested call belongs to a recurring series, try to redirect the
      // participant to the currently active instance (someone shared an old link).
      // Fallback: use the current in-window SCHEDULED instance, or the next one
      // when the requested link points to an occurrence whose window has ended.
      if (call.recurringSeriesId) {
        const activeSeriesCall = await repositories.calls.findActiveCallByRecurringSeriesId(call.recurringSeriesId);
        if (activeSeriesCall) {
          logger.info(`[joinCall] Recurring series redirect: old call ${callId} → active call ${activeSeriesCall.externalId}`);
          call = activeSeriesCall;
          callId = activeSeriesCall.externalId;
        } else {
          const currentOrNextSeriesCall =
            await repositories.calls.findCurrentOrNextScheduledCallByRecurringSeriesId(
              call.recurringSeriesId
            );
          if (currentOrNextSeriesCall) {
            logger.info(
              `[joinCall] Recurring series redirect: old call ${callId} → current/next scheduled call ${currentOrNextSeriesCall.externalId}`
            );
            call = currentOrNextSeriesCall;
            callId = currentOrNextSeriesCall.externalId;
          }
        }
      }

      // Defense in depth after recurring resolution: the final call instance
      // must belong to the workspace identity selected by authentication.
      if (!user.workspaceId || call.workspaceId !== user.workspaceId) {
        logger.warn(
          `[CallController] join denied, workspace mismatch | callId=${callId}, userId=${user.id}`,
        );
        throw new ContractError(403, { success: false, error: 'You do not have access to this call' });
      }

      if (call && call.status === CallStatus.ENDED) {
        throw new ContractError(400, { success: false, error: 'Cannot join an ended call' });
      }

      // Fetch channel to get scopeType for CallKit filtering and participant gating
      let scopeType = null;
      let callChannel = null;
      if (call.channelId) {
        callChannel = await repositories.channels.findById(call.channelId);
        scopeType = callChannel?.scopeType || null;
      }

      // Verify room exists in LiveKit
      const roomInfo = await livekitService.getRoomInfo(callId);

      if (!roomInfo || (call && call.status === CallStatus.SCHEDULED)) {
        // Room doesn't exist - create it if we have a call record
        if (!call) {
          throw new ContractError(404, { success: false, error: 'Call not found' });
        }

        logger.info(`Room not found for call ${callId}, creating from call metadata`);

        // Fetch channel to get metadata (reuse callChannel if already fetched for the same id)
        const channel = callChannel ?? await repositories.channels.findById(call.channelId ?? '');
        if (!channel) {
          throw new ContractError(404, { success: false, error: 'Channel not found' });
        }

        // Resolved from the call's creator, not the joining participant — so the agent
        // choice is deterministic regardless of which participant's join happens to
        // trigger this block, rather than depending on join order.
        const activeCall = call;
        if (roomInfo) {
          logger.info(`Found existing room ${callId}, deleting before creating new one`);
          await livekitService.deleteRoom(callId);
          logger.info(`Deleted existing room ${callId}`);
        }

        const joinAgentName = await livekitService.resolveAgentNameForUser(activeCall.createdByUserId, { roomName: callId });

        // Prepare room metadata
        const roomMetadata = JSON.stringify({
          channelId: channel.id,
          createdBy: activeCall.createdByUserId,
          ...(activeCall.status === CallStatus.SCHEDULED && { scheduledCallId: activeCall.id }),
          ...(joinAgentName && { agentName: joinAgentName }),
        });

        // Create LiveKit room
        await livekitService.createRoom({
          name: callId,
          maxParticipants: LIVEKIT_ROOM_MAX_PARTICIPANTS,
          emptyTimeout: 120,
          metadata: roomMetadata,
        });

        if (!joinAgentName) {
          logger.error(`[${callId}] transcription_agent_dispatch_skipped | reason=no_active_agent_name_configured`);
        }
        // Both agents at once, and one write of the fields they leave on the call.
        const [dispatch, colleague] = await Promise.all([
          joinAgentName ? livekitService.dispatchTranscriptionAgentForCall(callId, joinAgentName) : null,
          dispatchColleague(activeCall, activeCall.createdByUserId),
        ]);
        const transcriber = joinAgentName ? livekitService.dispatchMetadata('transcription', joinAgentName, dispatch?.dispatchId ?? null) : {};
        if (joinAgentName || Object.keys(colleague).length > 0) {
          await repositories.calls.update(activeCall.id, {
            metadata: { ...(activeCall.metadata as Record<string, unknown> ?? {}), ...transcriber, ...colleague },
          });
        }
      }

      // Removed users re-enter through the admit queue.
      if (call) {
        const participant = await repositories.calls.findParticipant(call.id, user.id);
        const pMeta = (participant?.metadata as CallParticipantMetadata | null) ?? null;

        if (participant?.response === InvitationResponse.REQUESTED) {
          await this.cancelOtherActiveJoinRequests(user.id, call.id, new Date());
          return { success: true, pending: true };
        }

        if (participant && pMeta?.removedByHost && participant.response !== InvitationResponse.ACCEPTED) {
          const requestedAt = new Date();
          await this.cancelOtherActiveJoinRequests(user.id, call.id, requestedAt);
          await db.callParticipant.update({
            where: { id: participant.id },
            data: {
              response: InvitationResponse.REQUESTED,
              respondedAt: requestedAt,
              joinedAt: null,
              leftAt: null,
            },
          });
          queueCallVespaFeed(call.id, { source: CallVespaFeedSource.CallControllerJoinCallRemovedUserReknock });
          logger.info(`[CallController] removed user re-knocked, set REQUESTED | callId=${callId}, userId=${user.id}`);
          return { success: true, pending: true };
        }

        if (participant && pMeta?.removedByHost && participant.response === InvitationResponse.ACCEPTED) {
          const restMeta = { ...pMeta };
          delete restMeta.removedByHost;
          await db.callParticipant.update({
            where: { id: participant.id },
            data: { metadata: restMeta as Prisma.InputJsonValue },
          });
          queueCallVespaFeed(call.id, { source: CallVespaFeedSource.CallControllerJoinCallClearRemovedByHost });
        }

        // The call link is the invitation: anyone in the call's workspace who holds
        // it may join, invited or not. The workspace check above is the boundary;
        // people outside the workspace go through the lobby and are admitted by the
        // host. The webhook creates the participant row on join, which is what makes
        // a link joiner part of the call's audience (see isCallAudience) afterwards.
        if (!participant && call.createdByUserId !== user.id) {
          logger.info(
            `[CallController] link join without invitation | callId=${callId}, userId=${user.id}`,
          );
        }
      }

      // Generate access token
      // Participant record will be created/updated by webhook when user actually joins

      const joiner = await db.user.findUnique({ where: { id: user.id }, select: { picture: true } });

      const hostControls = getHostControls(call);
      const isHostJoining = call?.createdByUserId === user.id;
      const hostControlledSources =
        !isHostJoining && hasTurnedOffHostControl(hostControls)
          ? allowedSourcesForHostControls(hostControls)
          : undefined;

      const token = await livekitService.generateAccessToken({
        userIdentity: user.id,
        roomName: callId,
        userName: user.displayName || user.name || user.email || 'Unknown',
        metadata: JSON.stringify({ picture: joiner?.picture || null }),
        canPublishSources: hostControlledSources,
      });

      logger.info(`LiveKit credentials generated for user ${user.id} to join call ${callId}`);

      void userActivityTrackingService.trackCallJoined(user.id, {
        callId,
        channelId: call?.channelId || undefined,
      });

      // Return credentials - participant record will be handled by webhook
      const encryption = await callEncryptionService.credentialsForJoin(call, pinCallEncryptionKeyVersion, input.authToken);
      if (encryption) setHeader('Cache-Control', 'no-store');
      return {
          success: true,
          token,
          livekitUrl: livekitService.getServerUrl(),
          externalId: callId,
          roomLink: call?.roomLink,
          channelId: call?.channelId,
          scopeType, // Channel scope type for CallKit filtering
          ...(encryption && { encryption }),
        };
    } catch (error) {
      // A refusal decided above, answered as it is.
      if (error instanceof ContractError) throw error;
      logger.error('Failed to join call:', error);
      throw new ContractError(500, { success: false, error: 'Failed to join call' });
    }
  };

  /**
   * Process the transcript for a call: shared by the agent's webhook (transcriptReady) and
   * POST /calls/:callId/process-transcript (api/calls/call).
   */
  async processCallTranscript(callId: string, messageId?: string, hasTranscript: boolean = true): Promise<{ success: boolean; message?: string; attachmentId?: string; error?: string; statusCode?: number }> {
    try {
      // 1. Verify the call exists
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        logger.error(`Call not found: ${callId}`);
        return { success: false, error: 'Call not found', statusCode: 404 };
      }

      // 2. Get the call message - either by messageId or by callId metadata lookup
      let callMessage;
      if (messageId) {
        logger.info(`Using messageId from request: ${messageId}`);
        callMessage = await repositories.messages.findById(messageId);
        if (!callMessage) {
          logger.error(`Message not found: ${messageId}`);
          return { success: false, error: 'Message not found', statusCode: 404 };
        }

        // Cross-validate that the message belongs to the specified call
        const messageCallId = (callMessage.metadata as { callId?: string })?.callId;
        if (messageCallId !== callId) {
          logger.error(`Message ${messageId} does not belong to call ${callId}. Message callId: ${messageCallId}`);
          return { success: false, error: 'Message does not belong to the specified call', statusCode: 400 };
        }
      } else {
        logger.info(`messageId not provided, querying by callId`);
        callMessage = await repositories.messages['db'].message.findFirst({
          where: {
            metadata: {
              path: ['callId'],
              equals: callId
            }
          }
        });

        if (!callMessage) {
          logger.error(`Call message not found for call: ${callId}`);
          return { success: false, error: 'Call message not found', statusCode: 404 };
        }
      }

      logger.info(`Found call message ${callMessage.messageId} for call ${callId}`);

      // 3. Check if attachment already exists
      const existingAttachments = await repositories.messageAttachments.findByMessageId(callMessage.messageId);
      const transcriptAttachment = existingAttachments.find(att =>
        att.metadata && typeof att.metadata === 'object' && 'type' in att.metadata && att.metadata.type === 'transcript'
      );

      if (transcriptAttachment) {
        logger.info(`Transcript already exists for call ${callId}`);
        return {
          success: true,
          message: 'Transcript already exists',
          attachmentId: transcriptAttachment.id
        };
      }

      // 4. Process the transcript and generate AI summary
      await transcriptService.processCallWithSummary(callId, callMessage.messageId, hasTranscript);

      logger.info(`Successfully processed transcript and AI summary for call ${callId}`);
      return { success: true, message: 'Transcript and summary processed successfully' };
    } catch (error) {
      logger.error(`Failed to process transcript for call ${callId}:`, error);
      return { success: false, error: 'Transcript not available or processing failed', statusCode: 404 };
    }
  }

  /**
   * POST /api/calls/:callId/transcript-ready
   * Webhook called by Python transcription agent when transcript file is uploaded to GCS
   * The agent calls this after successfully closing the GCS stream
   */
  transcriptReady = async (req: Request, res: Response): Promise<void> => {
    const { callId } = req.params;
    const hasTranscript = req.body.hasTranscript ?? true;

    if (!callId) {
      res.status(400).json({ success: false, error: 'Call ID is required' });
      return;
    }

    logger.info(`[${callId}] transcript_ready_webhook_received | webhook_source=python_agent`);
    
    const result = await this.processCallTranscript(callId, undefined, hasTranscript);

    if (result.statusCode) {
      res.status(result.statusCode).json(result);
    } else {
      res.json(result);
    }
  };

  /**
   * POST /api/calls/recordings/:callId/generate-summary  (recordings)
   * POST /api/calls/:callId/generate-summary             (calls)
   * Kick off detailed-summary generation with an explicitly chosen template and
   * return 202 immediately. Progress is observable through
   * Call.metadata.detailedSummaryStatus ('pending' → 'ready' | 'failed'),
   * which Zero replicates to the open screen; completion also notifies the
   * owner (RECORDING_SUMMARY_READY). The underlying LLM call retries
   * transient failures internally via callLlmRetry.
   */
  regenerateRecordingSummary = async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.id;
    const { callId } = req.params;

    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    try {
      const input = RegenerateSummarySchema.parse(req.body);
      const call = await repositories.calls.findByExternalId(callId);

      if (
        !call ||
        (call.workspaceId !== null && call.workspaceId !== req.user!.workspaceId)
      ) {
        res.status(404).json({ success: false, error: 'Recording not found' });
        return;
      }

      const canRegenerate = isRecording(call)
        ? await callShareService.hasAtLeast(call, userId, req.user!.workspaceId, 'edit')
        : await callShareService.isCallAudience(call, userId);
      if (!canRegenerate) {
        res.status(403).json({ success: false, error: 'Access denied' });
        return;
      }

      // Shared with every other summary entry point (admin panel included): two
      // overlapping runs would overwrite each other's detailedSummaryStatus.
      const lockHandle = await acquireSummaryGenerationLock(call.externalId);
      if (!lockHandle) {
        res.status(409).json({ success: false, error: 'A summary is already being generated' });
        return;
      }

      // Fire-and-forget: the service owns every status transition ('pending'
      // at start, 'ready'/'failed' at the end) plus the completion
      // notification, so holding this HTTP request open for a minutes-long
      // LLM run adds nothing except timeout risk. The lock is released when it settles.
      void noteTakerTranscriptService
        .regenerateSummary(call, input.summaryTemplateId, input.modelType)
        .catch(error => {
          logger.error(`[${callId}] Background summary regeneration threw`, error);
        })
        .finally(() => {
          void releaseLock(lockHandle);
        });

      res.status(202).json({ success: true, status: 'pending' });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ success: false, error: error.issues[0]?.message });
        return;
      }
      logger.error(`[${callId}] Failed to start recording summary regeneration`, error);
      res.status(500).json({ success: false, error: 'Failed to start summary regeneration' });
    }
  };

  /**
   * POST /api/calls/recordings/:callId/generate-labels
   * Generate topical labels for a headless recording on demand (list-view action),
   * mirroring the auto-generation that normally runs off the transcript-ready webhook.
   */
  regenerateRecordingLabels = async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.id;
    const { callId } = req.params;

    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    try {
      const call = await repositories.calls.findByExternalId(callId);

      if (
        !call ||
        call.callType !== CallType.HEADLESS ||
        (call.workspaceId !== null && call.workspaceId !== req.user!.workspaceId)
      ) {
        res.status(404).json({ success: false, error: 'Recording not found' });
        return;
      }

      if (!(await callShareService.hasAtLeast(call, userId, req.user!.workspaceId, 'edit'))) {
        res.status(403).json({ success: false, error: 'Access denied' });
        return;
      }

      const labelIds = await noteTakerTranscriptService.regenerateLabels(call);
      if (labelIds === null) {
        res.status(404).json({
          success: false,
          error: 'Transcript is not available',
        });
        return;
      }

      res.json({ success: true, labelIds });
    } catch (error) {
      logger.error(`[${callId}] Failed to generate recording labels`, error);
      res.status(500).json({ success: false, error: 'Failed to generate recording labels' });
    }
  };

  /** GET /api/calls/:callId/download-transcript: the call's formatted transcript as a .txt download. */
  downloadTranscriptFile = controller(api.calls.downloadTranscript, async (input, reply) => {
    const userId = input.user?.id;
    const { callId } = input.params;
    logger.info(`[${callId}] download_transcript_request_received | user_id=${userId}`);

    if (!userId) {
      logger.warn(`[${callId}] download_transcript_unauthorized | user_id=undefined`);
      throw new ContractError(401, { success: false, error: 'Unauthorized' });
    }

    if (!callId) {
      logger.warn(`[${callId}] download_transcript_bad_request | call_id=missing`);
      throw new ContractError(400, { success: false, error: 'Call ID is required' });
    }

    let loaded: Awaited<ReturnType<CallController['loadTranscript']>>;
    try {
      loaded = await this.loadTranscript(userId, callId);
    } catch (error) {
      logger.error(`[${callId}] download_transcript_failed | user_id=${userId}, error=${error}`);
      throw new ContractError(500, { success: false, error: 'Failed to download transcript' });
    }
    if (!loaded.ok) throw new ContractError(loaded.status, loaded.body);
    const transcriptBuffer = loaded.buffer;

    const fileName = `call_transcript_${callId}_${new Date().toISOString().split('T')[0]}.txt`;
    reply.header('Content-Type', 'text/plain; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${fileName}"`);
    reply.header('Content-Length', String(transcriptBuffer.length));

    logger.info(`[${callId}] download_transcript_headers_set | filename=${fileName}, content_length=${transcriptBuffer.length}`);
    logger.info(`[${callId}] download_transcript_completed | user_id=${userId}, bytes_sent=${transcriptBuffer.length}`);
    return file(transcriptBuffer);
  });

  /**
   * A call's formatted transcript for a user who may read it (GET /calls/:callId/download-transcript,
   * as a text file, and the typed GET /calls/claw/:callId/download-transcript, as JSON). Refusals
   * are returned with their status and body.
   */
  async loadTranscript(
    userId: string,
    callId: string,
  ): Promise<{ ok: true; buffer: Buffer } | { ok: false; status: number; body: { success: false; error: string } }> {
    const call = await repositories.calls.findByExternalId(callId);

    if (!call) {
      logger.warn(`[${callId}] download_transcript_call_not_found | user_id=${userId}`);
      return { ok: false, status: 404, body: { success: false, error: 'Call not found' } };
    }

    if (call.callType !== CallType.HEADLESS && !(await callShareService.isCallAudience(call, userId))) {
      return { ok: false, status: 403, body: { success: false, error: 'You do not have access to this call' } };
    }

    if (!(await this.assertCanViewCallRecordings(callId, userId))) {
      return { ok: false, status: 403, body: { success: false, error: 'Access denied' } };
    }

    logger.info(`[${callId}] download_transcript_call_found | call_status=${call.status}, created_by=${call.createdByUserId}`);

    // A sealed transcript is never read here: the browser opens it (GET /calls/:callId/sealed-transcript).
    if (!isTranscriptUnlinked(call) && (await transcriptService.transcriptIsSealed(callId))) {
      logger.info(`[${callId}] download_transcript_sealed | user_id=${userId}`);
      logger.info(`[${callId}] e2ee: backend_download_refused_sealed`, { userId, openedIn: 'browser' });
      return { ok: false, status: 409, body: { success: false, error: 'TRANSCRIPT_SEALED' } };
    }

    const transcriptPath = call.transcript;

    if (!transcriptPath || typeof transcriptPath !== 'string') {
      logger.warn(`[${callId}] download_transcript_invalid_path | path=${transcriptPath}`);
      return { ok: false, status: 404, body: { success: false, error: 'Transcript not available for this call' } };
    }

    const normalizedPath = normalizeStoragePath(transcriptPath);
    const transcriptBuffer = await transcriptService.downloadFormattedTranscript(callId, normalizedPath);

    if (!transcriptBuffer) {
      logger.warn(`[${callId}] download_transcript_not_available | path=${normalizedPath}`);
      return { ok: false, status: 404, body: { success: false, error: 'Transcript not available for this call' } };
    }

    logger.info(`[${callId}] download_transcript_buffer_received | buffer_size=${transcriptBuffer.length} bytes`);

    return { ok: true, buffer: transcriptBuffer };
  }

  /**
   * GET /api/calls/:callId/download-recording
   * Download call recording (redirects to signed GCS URL)
   */
  downloadRecording = controller(api.calls.downloadRecording, async (input, reply) => {
    const userId = input.user?.id;
    const { callId } = input.params;

    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Unauthorized' });
    }

    if (!callId) {
      throw new ContractError(400, { success: false, error: 'Call ID is required' });
    }

    try {
      return recordingFile(await this.openLatestRecording(userId, callId), reply);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`[${callId}] download_recording_failed | user_id=${userId}, error=${error}`);
      throw new ContractError(500, { success: false, error: 'Failed to download recording' });
    }
  });

  /**
   * The call's most recent UPLOADED recording, opened for download, for a user who may view the
   * call's recordings: GET /api/calls/:callId/download-recording and its Claw twin.
   */
  async openLatestRecording(userId: string, callId: string): Promise<RecordingDownload> {
    const call = await repositories.calls.findByExternalId(callId);
    if (!call) {
      return { ok: false, status: 404, body: { success: false, error: 'Call not found' } };
    }

    // Single-recording download path (used by the headless recording player and
    // legacy links): resolve the call's most recent UPLOADED recording.
    const latest = await repositories.callRecordings.findLatestUploadedByCallId(call.id);
    if (!latest) {
      return { ok: false, status: 404, body: { success: false, error: 'No recording available for this call' } };
    }

    if (!(await this.assertCanViewCallRecordings(callId, userId))) {
      return { ok: false, status: 403, body: { success: false, error: 'Access denied' } };
    }

    const recording = await callRecordingService.streamRecordingById(latest.id);
    if (!recording) {
      logger.warn(`[${callId}] download_recording_no_file | user_id=${userId}, recordingId=${latest.id}`);
      return { ok: false, status: 404, body: { success: false, error: 'Recording file not found in storage' } };
    }

    const mimetype = latest.recordingType === RecordingType.AUDIO_ONLY ? 'audio/mp4' : 'video/mp4';
    return { ok: true, stream: recording.stream, filename: recording.filename, mimetype };
  }

  /**
   * POST /api/calls/:callId/generate-prd
   * Generate PRD from call transcript and post to conversation as Canvas
   */
  generatePRD = async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.id;
    const { callId } = req.params;
    const { messageId } = req.body;

    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    if (!callId) {
      res.status(400).json({ success: false, error: 'Call ID is required' });
      return;
    }

    logger.info(`PRD generation requested for call ${callId} by user ${userId}`);

    try {
      // 1. Get call details
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        res.status(404).json({ success: false, error: 'Call not found' });
        return;
      }

      if (!(await callShareService.isCallAudience(call, userId))) {
        res.status(403).json({ success: false, error: 'You do not have access to this call' });
        return;
      }
      if (
        call.callType === CallType.HEADLESS &&
        !(await callShareService.hasAtLeast(call, userId, req.user!.workspaceId, 'view'))
      ) {
        res.status(403).json({ success: false, error: 'Access denied' });
        return;
      }

      // 2. Get call message to find conversationId
      let callMessage;
      if (messageId) {
        callMessage = await repositories.messages.findById(messageId);
      } else {
        callMessage = await repositories.messages['db'].message.findFirst({
          where: {
            metadata: {
              path: ['callId'],
              equals: callId,
            },
          },
        });
      }

      if (!callMessage) {
        res.status(404).json({ success: false, error: 'Call message not found' });
        return;
      }

      // 3. Get transcript content
      const transcriptContent = isTranscriptUnlinked(call)
        ? null
        : await transcriptService.getTranscriptContent(call.externalId);
      if (!transcriptContent) {
        res.status(404).json({ success: false, error: 'Transcript not available for this call' });
        return;
      }

      // 4. Get AI summary if available
      const summary = call.aiSummary ?? null;

      // 5. Generate PRD and post to conversation
      const { customPrompt } = z.object({
        customPrompt: z.string().optional().refine(
          val => !val || val.length < 5000,
          "Custom prompt must be less than 5000 characters"
        ),
      }).parse(req.body);
      const result = await callDocumentService.generateAndPostPRD(
        callId,
        transcriptContent,
        summary,
        userId,
        callMessage.conversationId,
        customPrompt
      );

      if (!result.success) {
        res.status(500).json({ success: false, error: result.error || 'Failed to generate PRD' });
        return;
      }

      logger.info(`Successfully generated PRD for call ${callId}`);
      res.json({
        success: true,
        message: 'PRD generated successfully',
        canvasUrl: result.canvasUrl,
      });
    } catch (error) {
      logger.error('Failed to generate PRD:', error);
      res.status(500).json({ success: false, error: 'Failed to generate PRD' });
    }
  };

  /**
   * POST /api/calls/:callId/generate-detailed-summary
   * Generate detailed summary from call transcript
   */
  generateDetailedSummary = async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.id;
    const { callId } = req.params;
    const { messageId, customPrompt } = req.body;

    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    if (!callId) {
      res.status(400).json({ success: false, error: 'Call ID is required' });
      return;
    }

    logger.info(`Detailed summary generation requested for call ${callId} by user ${userId}`);

    try {
      // 1. Get call details
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        res.status(404).json({ success: false, error: 'Call not found' });
        return;
      }

      if (!(await callShareService.isCallAudience(call, userId))) {
        res.status(403).json({ success: false, error: 'You do not have access to this call' });
        return;
      }
      if (
        call.callType === CallType.HEADLESS &&
        !(await callShareService.hasAtLeast(call, userId, req.user!.workspaceId, 'view'))
      ) {
        res.status(403).json({ success: false, error: 'Access denied' });
        return;
      }

      // 2. Get call message to find conversationId
      let callMessage;
      if (messageId) {
        callMessage = await repositories.messages.findById(messageId);
      } else {
        callMessage = await repositories.messages['db'].message.findFirst({
          where: {
            metadata: {
              path: ['callId'],
              equals: callId,
            },
          },
        });
      }

      if (!callMessage) {
        res.status(404).json({ success: false, error: 'Call message not found' });
        return;
      }

      // 3. Get transcript content. A sealed one is summarised through its placeholders, never read here.
      const sealedTranscript = isTranscriptUnlinked(call)
        ? null
        : await transcriptService.loadSealedTranscript(call.externalId);
      const transcriptContent = isTranscriptUnlinked(call)
        ? null
        : sealedTranscript
          ? sealedTranscriptPlaceholder(sealedTranscript)
          : await transcriptService.getTranscriptContent(call.externalId);
      if (!transcriptContent) {
        res.status(404).json({ success: false, error: 'Transcript not available for this call' });
        return;
      }

      // 4. Generate detailed summary and post to conversation, under the lock every
      // summary entry point shares so runs can't overlap.
      const lockHandle = await acquireSummaryGenerationLock(call.externalId);
      if (!lockHandle) {
        res.status(409).json({ success: false, error: 'A summary is already being generated' });
        return;
      }
      let result: Awaited<ReturnType<typeof callDocumentService.generateAndPostDetailedSummary>>;
      try {
        result = await callDocumentService.generateAndPostDetailedSummary(
          callId,
          transcriptContent,
          callMessage.conversationId,
          customPrompt,
          sealedTranscript
            ? {
                sealed: {
                  workspaceId: call.workspaceId,
                  transcript: sealedTranscriptInput(sealedTranscript),
                  segmentCount: sealedTranscript.stats.segmentCount ?? sealedTranscript.stats.entryCount,
                },
              }
            : {},
        );
      } finally {
        await releaseLock(lockHandle);
      }

      if (!result.success) {
        res.status(500).json({ success: false, error: result.error || 'Failed to generate detailed summary' });
        return;
      }

      logger.info(`Successfully generated detailed summary for call ${callId}`);
      res.json({
        success: true,
        message: 'Detailed summary generated successfully',
        canvasUrl: result.canvasUrl,
      });
    } catch (error) {
      logger.error('Failed to generate detailed summary:', error);
    res.status(500).json({ success: false, error: 'Failed to generate detailed summary' });
    }
  };

  editSummaryPrompt = async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const parsed = z
      .object({
        channelId: z.string().min(1),
        currentPrompt: z.string().max(SUMMARY_PROMPT_MAX_LENGTH),
        instruction: z.string().min(1).max(5000),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'channelId, currentPrompt and instruction are required' });
      return;
    }

    const channel = await repositories.channels.findById(parsed.data.channelId);
    if (!channel) {
      res.status(404).json({ success: false, error: 'Channel not found' });
      return;
    }
    const [participant] = await repositories.channelParticipants.findMany({
      channelId: parsed.data.channelId,
      userId,
    });
    const isCreator = channel.createdBy === userId;
    const isAdmin = participant?.role === ChannelRole.ADMIN;
    if (!isCreator && !isAdmin) {
      res.status(403).json({ success: false, error: 'Only channel admins or the owner can edit call summary settings' });
      return;
    }

    try {
      const prompt = await callDocumentService.editSummaryStructureWithAI(
        parsed.data.currentPrompt,
        parsed.data.instruction,
        req.user?.workspaceId,
      );
      if (!prompt) {
        res.status(500).json({ success: false, error: 'Failed to edit summary template' });
        return;
      }
      res.json({ success: true, prompt });
    } catch (error) {
      logger.error('Failed to edit summary prompt with AI:', error);
      res.status(500).json({ success: false, error: 'Failed to edit summary template' });
    }
  };

  /**
   * The legacy leave answer (older app versions): success, and nothing done; the LiveKit webhook
   * records the leave. POST /api/calls/:callId/leave and POST /api/calls/claw/:callId/leave.
   */
  leave(): { success: true } {
    logger.info(`[CallController] Legacy leave call endpoint called - returning success for backward compatibility`);
    return { success: true };
  }

  /**
   * Ensure the user is a participant of (or the creator of) the call.
   * Any participant may start/stop recordings — recording is no longer host-only.
   */
  async assertCallParticipant(callId: string, userId: string): Promise<boolean> {
    const call = await repositories.calls.findByExternalId(callId);
    if (!call) return false;
    if (call.createdByUserId === userId) return true;
    const participant = await repositories.calls.findParticipant(call.id, userId);
    return !!participant;
  }

  /**
   * View access for a call's recordings: any call participant/creator, OR any member
   * of the channel the call belongs to. Recordings are posted into that channel, so
   * channel members can view/download them even if they didn't join the call.
   * Mutating ops (start/stop/rename/delete) stay participant/starter-gated.
   */
  async assertCanViewCallRecordings(callId: string, userId: string): Promise<boolean> {
    const call = await repositories.calls.findByExternalId(callId);
    return !!call && callShareService.canViewRecordings(call, userId);
  }

  /**
   * GET /api/calls/:callId/recordings/:recordingId/download
   * Stream a specific recording file. Any call participant or channel member may download.
   */
  downloadCallRecording = controller(api.calls.downloadCallRecording, async (input, reply) => {
    const userId = input.user?.id;
    const { callId, recordingId } = input.params;

    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Unauthorized' });
    }

    try {
      return recordingFile(await this.openCallRecording(userId, callId, recordingId), reply);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`[CallController] downloadCallRecording failed | callId=${callId}, recordingId=${recordingId}, error=`, error);
      throw new ContractError(500, { success: false, error: 'Failed to download recording' });
    }
  });

  /**
   * One recording of the call, opened for download, for a user who may view the call's
   * recordings: GET /api/calls/:callId/recordings/:recordingId/download and its Claw twin.
   */
  async openCallRecording(userId: string, callId: string, recordingId: string): Promise<RecordingDownload> {
    const call = await repositories.calls.findByExternalId(callId);
    const recording = await repositories.callRecordings.findById(recordingId);
    if (!call || !recording || recording.callId !== call.id) {
      return { ok: false, status: 404, body: { success: false, error: 'Recording not found' } };
    }
    if (!(await this.assertCanViewCallRecordings(callId, userId))) {
      return { ok: false, status: 403, body: { success: false, error: 'Access denied' } };
    }

    const file = await callRecordingService.streamRecordingById(recordingId);
    if (!file) {
      return { ok: false, status: 404, body: { success: false, error: 'Recording file not found in storage' } };
    }

    const mimetype = recording.recordingType === RecordingType.AUDIO_ONLY ? 'audio/mp4' : 'video/mp4';
    return { ok: true, stream: file.stream, filename: file.filename, mimetype };
  }

  deleteHeadlessRecordingCascade = async (
    call: { id: string; externalId: string; metadata: Prisma.JsonValue | null; createdByUserId: string },
  ): Promise<void> => {
    const db = DatabaseClient.getInstance();
    const callId = call.externalId;

    // Find conversation for this recording
    const conversation = await db.conversation.findFirst({
      where: {
        metadata: {
          path: ['callId'],
          equals: callId,
        },
      },
    });

    if (conversation) {
      // Get all message IDs in this conversation to delete their attachments
      const messages = await db.message.findMany({
        where: { conversationId: conversation.conversationId },
        select: { messageId: true },
      });
      const messageIds = messages.map(m => m.messageId);

      // Delete attachments for these messages (transcript attachments, etc.)
      if (messageIds.length > 0) {
        const deleteResult = await db.messageAttachment.deleteMany({
          where: {
            entityId: { in: messageIds },
            entityType: AttachmentEntityType.CHAT,
          },
        });
        logger.info(`Deleted ${deleteResult.count} attachments for recording ${callId}`);
      }

      // Update all messages in this conversation with placeholder text
      await db.message.updateMany({
        where: {
          conversationId: conversation.conversationId,
        },
        data: {
          content: '<p>Transcript was deleted for this recording</p>',
          metadata: {
            deleted: true,
            deletedAt: new Date().toISOString(),
          },
        },
      });

      logger.info(`Updated messages in conversation ${conversation.conversationId} for deleted recording ${callId}`);
    }

    // Note-taker recordings started from a thread are not found by the lookup above:
    // their anchor lives in an existing discussion thread and is addressed by id from
    // call.metadata. Only that one message is touched — an updateMany on the thread
    // would overwrite the user's own messages.
    const anchor = await noteTakerCallRepository.markThreadAnchorDeleted(call);
    if (anchor?.removed) {
      logger.info(`Removed thread anchor message for deleted recording ${callId}`);
      // Same MESSAGE.DELETED event MessagesSideEffectHandler.onDelete emits for a user
      // delete, so surface-link and nudge cleanup see this removal too. Best-effort.
      void activityTrackingService.saveActivityEvent({
        user_id: call.createdByUserId,
        session_id: `recording-delete-${callId}`,
        event_category: 'MESSAGE',
        event_name: 'DELETED',
        url: '',
        trigger_type: 'SYSTEM',
        platform: Platform.WEB,
        timestamp: Date.now(),
        context_metadata: { messageId: anchor.messageId, conversationId: anchor.conversationId },
      });
    } else if (anchor) {
      logger.warn(`Thread anchor left in place for deleted recording ${callId}`, {
        reason: anchor.reason,
        messageId: anchor.messageId,
        conversationId: anchor.conversationId,
      });
    }

    // Delete activities
    await db.activity.deleteMany({
      where: {
        callId: call.id,
      },
    });

    await db.callParticipant.deleteMany({
      where: {
        callId: call.id,
      },
    });

    await repositories.entityAccess.deleteForResource(ShareableEntityType.NOTE_TAKER, call.id);

    // Recording attachments aren't linked to the call, so remove them before it cascades away.
    const recordings = await repositories.callRecordings.listByCallId(call.id);
    await repositories.messageAttachments.deleteByRecordingIds(recordings.map(recording => recording.id));

    // Delete the call record
    await repositories.calls.delete(call.id);
    // That drops the call doc; the recording's transcript doc goes separately.
    void queueRecordingTranscriptDelete(call);
  };

  /**
   * POST /api/calls/:callId/save-whiteboard
   * Idempotently saves an in-call whiteboard PNG page as a call thread reply.
   */
  saveWhiteboardAttachment = controller(api.calls.saveWhiteboard, { upload: saveWhiteboardUpload }, async ({ params, body, files, user }) =>
    this.saveWhiteboard({ user, callId: params.callId, file: files?.[0], body }),
  );

  /**
   * Saves a whiteboard page (the uploaded PNG, already in storage): POST
   * /api/calls/:callId/save-whiteboard and its Claw twin. The upload is deleted again on a refusal.
   */
  saveWhiteboard = async (input: {
    user: AuthenticatedUser | undefined;
    callId: unknown;
    file: Express.Multer.File | undefined;
    body: unknown;
  }): Promise<RouteResponse<typeof api.calls.claw.saveWhiteboard>> => {
    const uploadedFile = input.file;
    const rawCallId = typeof input.callId === 'string' ? input.callId : 'unknown';

    const cleanupUploadedFile = async (): Promise<void> => {
      if (!uploadedFile?.path) return;
      try {
        await storageService.deleteFile(uploadedFile.path);
      } catch (error) {
        logger.warn(`[${rawCallId}] save_whiteboard_cleanup_failed`, {
          path: uploadedFile.path,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };

    const validationResult = SaveWhiteboardAttachmentSchema.safeParse({
      userId: input.user?.id,
      requestWorkspaceId: input.user?.workspaceId,
      callId: input.callId,
      file: uploadedFile,
      body: input.body,
    });
    if (!validationResult.success) {
      await cleanupUploadedFile();
      const firstIssue = validationResult.error.issues[0];
      const isUnauthorized = firstIssue?.path[0] === 'userId';
      throw new ContractError(isUnauthorized ? 401 : 400, {
        success: false,
        error: firstIssue?.message ?? 'Invalid whiteboard save request',
      });
    }

    const {
      userId,
      requestWorkspaceId,
      callId,
      file,
      pageId,
      pageLabel,
      pageOrder,
      width,
      height,
    } = validationResult.data;

    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        await cleanupUploadedFile();
        throw new ContractError(404, { success: false, error: 'Call not found' });
      }

      const participant = await repositories.calls.findParticipant(call.id, userId);
      if (!participant) {
        await cleanupUploadedFile();
        throw new ContractError(403, { success: false, error: 'Access denied' });
      }

      const callMetadata = call.metadata as { conversationId?: string; systemMessageId?: string } | null;
      const conversationId = callMetadata?.conversationId;
      const callMessageId = callMetadata?.systemMessageId;
      if (!conversationId || !callMessageId) {
        await cleanupUploadedFile();
        throw new ContractError(404, { success: false, error: 'Call message not found' });
      }

      const conversation = await repositories.conversations.findById(conversationId);
      if (!conversation) {
        await cleanupUploadedFile();
        throw new ContractError(404, { success: false, error: 'Call conversation not found' });
      }

      const workspaceId = conversation.workspaceId;
      if (!workspaceId) {
        logger.error(`[${callId}] save_whiteboard_missing_workspace`, {
          callMessageId,
          conversationId,
          userId,
        });
        await cleanupUploadedFile();
        throw new ContractError(500, { success: false, error: 'Call workspace not found' });
      }
      if (requestWorkspaceId && requestWorkspaceId !== workspaceId) {
        logger.warn(`[${callId}] save_whiteboard_workspace_mismatch`, {
          callMessageId,
          conversationId,
          requestWorkspaceId,
          workspaceId,
          userId,
        });
        await cleanupUploadedFile();
        throw new ContractError(403, { success: false, error: 'Invalid workspace' });
      }

      const xyneAutomaticBot = await this.getOrCreateBotUser(workspaceId);
      const { attachment, alreadyExists, whiteboardMessageId } =
        await repositories.callWhiteboards.saveCallWhiteboardAttachment({
          callId,
          conversationId,
          workspaceId,
          callMessageId,
          botUserId: xyneAutomaticBot.id,
          savedByUserId: userId,
          originalFilename:
            file.originalname || `whiteboard-${callId}${pageLabel ? `-${pageLabel}` : ''}.png`,
          size: file.size || 0,
          url: file.path,
          storageProvider: config.fileStorage.provider,
          ...(pageId && { pageId }),
          ...(pageLabel && { pageLabel }),
          ...(pageOrder !== undefined && { pageOrder }),
          ...(width !== undefined && { width }),
          ...(height !== undefined && { height }),
        });

      if (alreadyExists) {
        await cleanupUploadedFile();
        return { success: true as const, attachmentId: attachment.id, alreadyExists: true as const, pageId };
      }

      logger.info(`[${callId}] save_whiteboard_attachment_created`, {
        attachmentId: attachment.id,
        messageId: whiteboardMessageId,
        pageId,
        userId,
        botUserId: xyneAutomaticBot.id,
      });

      return { success: true as const, attachmentId: attachment.id, pageId };
    } catch (error) {
      // A refusal decided above, answered as it is.
      if (error instanceof ContractError) throw error;
      logger.error(`Failed to save whiteboard attachment for call ${callId}:`, error);
      await cleanupUploadedFile();
      throw new ContractError(500, { success: false, error: 'Failed to save whiteboard attachment' });
    }
  };

  /**
   * POST /api/calls/:callId/pulse-actionable
   * Browser-initiated "Create Actionable" proxy — forwards the request to the
   * Pulse S2S API from the server side so that Pulse credentials are never
   * exposed to the client.
   */
  createPulseActionable = async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.id;
    const { callId } = req.params;

    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    if (!callId) {
      res.status(400).json({ success: false, error: 'Call ID is required' });
      return;
    }

    const { title, description, assignee, merchantName, orgId, merchantId, productId } = req.body as {
      title?: string;
      description?: string;
      assignee?: string;
      merchantName?: string;
      orgId?: string;
      merchantId?: string | null;
      productId?: string | null;
    };

    if (!title) {
      res.status(400).json({ success: false, error: 'title is required' });
      return;
    }

    try {
      const { pulseService } = await import('@/services/pulseService');

      // Fetch call info for meetCode and host
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) {
        res.status(404).json({ success: false, error: 'Call not found' });
        return;
      }

      const creatorUser = await repositories.users.findById(call.createdByUserId);
      const host = (creatorUser as any)?.email ?? call.createdByUserId;

      // Prioritize explicit IDs if provided (from pre-resolved frontmatter)
      let orgContext = orgId
        ? { orgId, merchantId: merchantId ?? null, productId: productId ?? null }
        : null;

      // If no explicit IDs, resolve dynamically from merchant name
      if (!orgContext && merchantName) {
        orgContext = await pulseService.resolveOrgForMerchant(merchantName);
      }

      if (!orgContext) {
        return;
      }

      const result = await pulseService.postActionables(
        {
          meetCode: callId,
          host,
          participants: [],
          summary: description ?? title ?? '',
          chapters: [{ topic: title ?? 'Action Item' }],
          action_items: [{ content: title ?? '', assignee: assignee ?? '' }],
        },
        orgContext
      );

      if (result.success) {
        logger.info(`[Pulse] User ${userId} created actionable for call ${callId}: "${title}"`);
        res.json({ success: true });
      } else {
        logger.error(`[Pulse] Failed to create actionable for call ${callId}: ${result.error}`);
        res.status(502).json({ success: false, error: result.error });
      }
    } catch (error) {
      logger.error('Failed to create Pulse actionable:', error);
      res.status(500).json({ success: false, error: 'Failed to create Pulse actionable' });
    }
  };

  /**
   * GET /api/calls/pulse-orgs?channelId=...
   * Return the list of Pulse organisations so the frontend can let users
   * reassign a merchant without exposing Pulse credentials to the browser.
   * Only members of a channel in PULSE_ENABLED_CHANNELS may read the list.
   */
  getPulseOrgs = async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.id;
    const channelId = typeof req.query['channelId'] === 'string' ? req.query['channelId'].trim() : '';

    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    if (!channelId) {
      res.status(400).json({ success: false, error: 'channelId is required' });
      return;
    }

    if (!config.pulse.enabledChannels.includes(channelId)) {
      res.status(403).json({ success: false, error: 'Pulse is not enabled for this channel' });
      return;
    }

    try {
      const isMember = await repositories.channelParticipants.isParticipant(channelId, userId);
      if (!isMember) {
        res.status(403).json({ success: false, error: 'Not a member of this channel' });
        return;
      }

      const { pulseService } = await import('@/services/pulseService');
      const orgs = await pulseService.fetchOrgList();

      // logger.info(`[Pulse] getPulseOrgs: retrieved ${orgs.length} orgs — ${orgs.map(o => o.name ?? o.orgName ?? o.id).join(', ')}`);

      res.json({
        success: true,
        orgs: orgs.map(o => ({
          id: o.id ?? o.orgId ?? '',
          name: o.name ?? o.orgName ?? '',
          orgId: o.id ?? o.orgId ?? '',
          merchantIds: o.merchantIdList ?? o.merchantIds ?? [],
        })),
      });
    } catch (error) {
      logger.error('Failed to fetch Pulse orgs:', error);
      res.status(500).json({ success: false, error: 'Failed to fetch Pulse orgs' });
    }
  };

}

export const callController = new CallController();

