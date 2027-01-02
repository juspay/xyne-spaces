import { ParticipantInfo_Kind } from '@livekit/protocol';
import { Prisma } from '@prisma/client';
import { InvitationResponse, normalizeHostControls } from '@xyne/shared';
import { api } from '@xyne/spec';
import { repositories } from '@/database/repositories';
import { ContractError, controller } from '@/framework/api';
import { transcriptDiscardQueue } from '@/queues/transcriptDiscardQueue';
import { callHostControlService } from '@/services/callHostControlService';
import {
  allowedSourcesForHostControls,
  getHostControls,
  isLiveKitNotFoundError,
  livekitService,
} from '@/services/liveKitService';
import { logger } from '@/utils/logger';

// ─── The host's controls of a call (/calls/:callId/...), host only ──────────────

/** Rethrows a refusal; anything else is logged and answered as the route's 500. */
function failure(error: unknown, message: string, log: () => void): never {
  if (error instanceof ContractError) throw error;
  log();
  throw new ContractError(500, { success: false, error: message });
}

const badBody = (error: string) => () => new ContractError(400, { success: false, error });

/** The call, when the caller is its host; `action` names the refusal ("change host controls"). */
async function hostedCall(callId: string, userId: string, step: string, action: string) {
  const call = await repositories.calls.findByExternalId(callId);
  if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });
  if (call.createdByUserId !== userId) {
    logger.warn(`[CallHostControlController] ${step} not host | callId=${callId}, userId=${userId}, hostId=${call.createdByUserId}`);
    throw new ContractError(403, { success: false, error: `Only the call host can ${action}` });
  }
  return call;
}

/** The call's metadata as an object (empty when it is not one). */
function metadataObject(metadata: Prisma.JsonValue | null): Record<string, unknown> {
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Record<string, unknown>) : {};
}

/**
 * POST /calls/:callId/host-controls: turn off/allow audio, camera, screen-share for every
 * non-host participant. Stored first, then enforced in LiveKit; a LiveKit failure rolls both back (502).
 */
export const setHostControls = controller(api.calls.call.hostControls, async ({ params, body, user }) => {
  const { callId } = params;
  const userId = user!.id;
  try {
    const call = await hostedCall(callId, userId, 'host-controls', 'change host controls');

    const current = getHostControls(call);
    const hostControls = normalizeHostControls(body, current) ?? current;

    const allowedSources = allowedSourcesForHostControls(hostControls);
    const rollbackAllowedSources = allowedSourcesForHostControls(current);
    const roomExists = (await livekitService.listRooms([callId])).length > 0;
    let appliedTo = 0;
    let mutedTurnedOffTrackCount = 0;
    let failedParticipantCount = 0;
    let targetIdentities: string[] = [];

    const previousMetadata = call.metadata;
    await repositories.calls.update(call.id, {
      metadata: { ...metadataObject(previousMetadata), hostControls },
    });

    try {
      if (roomExists) {
        const participants = await livekitService.listParticipantsOrThrow(callId);
        const targets = participants.filter(
          p =>
            p.identity !== userId &&
            !p.identity.startsWith('agent-') &&
            p.kind !== ParticipantInfo_Kind.EGRESS,
        );
        targetIdentities = targets.map(p => p.identity);
        const updateResults = await Promise.allSettled(
          targetIdentities.map(identity =>
            livekitService.updateParticipantPublishSources(callId, identity, allowedSources),
          ),
        );
        const failedUpdates = updateResults.filter(result => result.status === 'rejected');
        if (failedUpdates.length > 0) {
          failedParticipantCount = failedUpdates.length;
          let firstFailure: unknown;
          for (const result of updateResults) {
            if (result.status === 'rejected') {
              firstFailure = result.reason;
              break;
            }
          }
          logger.error(
            `[CallHostControlController] host-controls partial participant permission failure | callId=${callId}, failedUpdates=${failedParticipantCount}, attempted=${targets.length}`,
            firstFailure,
          );
          throw new Error(`Failed to update host controls for ${failedParticipantCount} participant(s)`);
        }

        appliedTo = targets.length;
        mutedTurnedOffTrackCount = await callHostControlService.muteTurnedOffHostControlTracks(
          callId,
          targetIdentities,
          hostControls,
        );

        const roomMetadataUpdated = await livekitService.setRoomHostControls(callId, hostControls);
        if (!roomMetadataUpdated) {
          throw new Error('LiveKit room disappeared while applying host controls');
        }
      }
    } catch (liveKitError) {
      await repositories.calls.update(call.id, {
        metadata: previousMetadata === null ? Prisma.DbNull : (previousMetadata as Prisma.InputJsonValue),
      });

      if (roomExists && targetIdentities.length > 0) {
        const rollbackResults = await Promise.allSettled(
          targetIdentities.map(identity =>
            livekitService.updateParticipantPublishSources(callId, identity, rollbackAllowedSources),
          ),
        );
        const failedRollbacks = rollbackResults.filter(result => result.status === 'rejected').length;
        if (failedRollbacks > 0) {
          logger.warn(
            `[CallHostControlController] host-controls participant permission rollback partial failure | callId=${callId}, failedRollbacks=${failedRollbacks}, attempted=${targetIdentities.length}`,
          );
        }
      }

      if (roomExists) {
        try {
          await livekitService.setRoomHostControls(callId, current);
        } catch (rollbackError) {
          logger.warn(`[CallHostControlController] host-controls room metadata rollback failed | callId=${callId}, error=${rollbackError}`);
        }
      }

      logger.error(`[CallHostControlController] host-controls LiveKit enforcement failed | callId=${callId}, error=`, liveKitError);
      throw new ContractError(502, {
        success: false,
        error: 'Failed to apply host controls',
        code: 'LIVEKIT_ENFORCEMENT_FAILED',
      });
    }

    logger.info(`[CallHostControlController] host-controls updated | callId=${callId}, ${JSON.stringify(hostControls)}, appliedTo=${appliedTo}, failedParticipantCount=${failedParticipantCount}, mutedTurnedOffTrackCount=${mutedTurnedOffTrackCount}`);
    return { success: true as const, hostControls, failedParticipantCount };
  } catch (error) {
    return failure(error, 'Failed to update host controls', () =>
      logger.error(`[CallHostControlController] host-controls failed | callId=${callId}, error=`, error));
  }
});

/** POST /calls/:callId/transcript-disposition: end of call, transcription was off; keep or discard. */
export const setTranscriptDisposition = controller(
  api.calls.call.transcriptDisposition,
  { invalidRequest: badBody("disposition must be 'keep' or 'discard'") },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { disposition } = body;
    try {
      const call = await hostedCall(callId, user!.id, 'transcript-disposition', 'set transcript disposition');
      await repositories.calls.update(call.id, {
        metadata: { ...metadataObject(call.metadata), transcriptDisposition: disposition },
      });
      // Awaited: if the delete cannot be queued, the host sees the error and can try again.
      if (disposition === 'discard') {
        await transcriptDiscardQueue.enqueue({ callId, workspaceId: call.workspaceId });
      }

      logger.info(`[CallHostControlController] transcript-disposition set | callId=${callId}, disposition=${disposition}`);
      return { success: true as const, disposition };
    } catch (error) {
      return failure(error, 'Failed to set transcript disposition', () =>
        logger.error(`[CallHostControlController] transcript-disposition failed | callId=${callId}, error=`, error));
    }
  },
);

/**
 * PATCH /calls/:callId/transcription-state: mirrors the host's mid-call transcription on/off
 * state into LiveKit room metadata so participants who join AFTER the host toggled it stay in
 * sync (data messages only reach participants present at broadcast time).
 */
export const setTranscriptionState = controller(
  api.calls.call.transcriptionState,
  { invalidRequest: badBody('enabled (boolean) is required') },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { enabled } = body;
    try {
      await hostedCall(callId, user!.id, 'transcription-state', 'change transcription state');
      await livekitService.setRoomTranscriptionEnabled(callId, enabled);
      logger.info(`[CallHostControlController] transcription-state set | callId=${callId}, enabled=${enabled}`);
      return { success: true as const, enabled };
    } catch (error) {
      return failure(error, 'Failed to update transcription state', () =>
        logger.error(`[CallHostControlController] transcription-state failed | callId=${callId}, error=`, error));
    }
  },
);

/** POST /calls/:callId/remove-participant: rejoining needs re-admission. */
export const removeCallParticipant = controller(
  api.calls.call.removeParticipant,
  { invalidRequest: badBody('participantUserId is required') },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { participantUserId } = body;
    const userId = user!.id;
    try {
      const call = await hostedCall(callId, userId, 'remove-participant', 'remove participants');

      if (participantUserId === userId) throw new ContractError(400, { success: false, error: 'Cannot remove yourself' });
      if (participantUserId.startsWith('agent-')) throw new ContractError(400, { success: false, error: 'Cannot remove agents' });

      const participant = await repositories.calls.markParticipantRemovedByHost({
        callId: call.id,
        participantUserId,
        removedAt: new Date(),
      });

      try {
        await livekitService.removeParticipant(callId, participantUserId);
      } catch (err) {
        if (isLiveKitNotFoundError(err)) {
          logger.info(`[CallHostControlController] remove-participant target already absent from LiveKit | callId=${callId}, targetUserId=${participantUserId}`);
        } else {
          if (participant) {
            await repositories.calls.restoreParticipantState(participant);
          }

          logger.error(`[CallHostControlController] remove-participant LiveKit removal failed | callId=${callId}, targetUserId=${participantUserId}, error=`, err);
          throw new ContractError(502, {
            success: false,
            error: 'Failed to remove participant from room',
            code: 'LIVEKIT_REMOVAL_FAILED',
          });
        }
      }

      logger.info(`[CallHostControlController] remove-participant completed | callId=${callId}, targetUserId=${participantUserId}`);
      return { success: true as const };
    } catch (error) {
      return failure(error, 'Failed to remove participant', () =>
        logger.error(`[CallHostControlController] remove-participant failed | callId=${callId}, targetUserId=${participantUserId}, error=`, error));
    }
  },
);

/**
 * POST /calls/:callId/guest-key-box: stores the call key locked to a lobby guest's public key.
 * Not host only: anyone in the call may admit a guest.
 */
export const setGuestKeyBox = controller(
  api.calls.call.guestKeyBox,
  { invalidRequest: badBody('participantId, guestPublicKey and keyBox are required') },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { participantId, guestPublicKey, keyBox } = body;
    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });
      const inCall = (await repositories.calls.findParticipant(call.id, user!.id))?.response === InvitationResponse.ACCEPTED;
      if (!inCall && call.createdByUserId !== user!.id) {
        logger.warn(`[CallHostControlController] guest-key-box not in call | callId=${callId}, userId=${user!.id}`);
        throw new ContractError(403, { success: false, error: 'Only someone in the call can share the call key' });
      }

      const guest = await repositories.calls.findExternalParticipantById({ participantId, callId: call.id });
      const metadata = metadataObject(guest?.metadata ?? null);
      // Only a guest still waiting or admitted, and a box locked to the key they have now.
      const waitingOrAdmitted = guest?.response === InvitationResponse.REQUESTED || guest?.response === InvitationResponse.ACCEPTED;
      if (!guest || !waitingOrAdmitted || metadata.guestPublicKey !== guestPublicKey) {
        throw new ContractError(409, { success: false, error: 'Guest is not waiting for the call key' });
      }

      await repositories.calls.updateParticipantMetadata(guest.id, { ...metadata, guestKeyBox: keyBox } as Prisma.InputJsonValue);
      logger.info(`[CallHostControlController] guest-key-box stored | callId=${callId}, participantId=${participantId}`);
      return { success: true as const };
    } catch (error) {
      return failure(error, 'Failed to store guest key box', () =>
        logger.error(`[CallHostControlController] guest-key-box failed | callId=${callId}, participantId=${participantId}, error=`, error));
    }
  },
);
