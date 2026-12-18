import type { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { InvitationResponse } from '@xyne/shared';
import { api } from '@xyne/spec';
import { repositories } from '@/database/repositories';
import {
  livekitService,
  allowedSourcesForHostControls,
  hasTurnedOffHostControl,
  getHostControls,
} from '@/services/liveKitService';
import { callEncryptionService } from '@/services/callEncryptionService';
import { pinCallEncryptionKeyVersion } from '@/bypassAcl/callServices';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import {
  externalCallTokenService,
  extCallCookieName,
  extCallCookieOptions,
  clearExtCallCookie,
} from '@/services/externalCallTokenService';
import type { CallParticipantMetadata } from '@xyne/shared';
import { callInviteRoutingService } from '@/services/callInviteRoutingService';
import { config } from '@/config/env';
import { ContractError, controller, type CookieWriter } from '@/framework/api';
import { callParticipant, callSession, lobbyScoped } from '@/api/call-lobby/callLobby.access';

const isProduction = config.env === 'production';

function hasRemovedByHost(metadata: unknown): boolean {
  return (metadata as CallParticipantMetadata | null)?.removedByHost === true;
}

function stripRemovedByHostFlag(metadata: unknown): Prisma.InputJsonValue {
  const meta = (metadata as CallParticipantMetadata | null) ?? {};
  const rest = { ...meta };
  delete rest.removedByHost;
  return rest as Prisma.InputJsonValue;
}

/**
 * A guest the host already admitted. LEFT counts too: the LiveKit
 * participant_left webhook flips ACCEPTED to LEFT when the guest hangs up,
 * and they must be able to come back without being re-admitted.
 */
function wasAdmitted(response: string | null): boolean {
  return response === InvitationResponse.ACCEPTED || response === InvitationResponse.LEFT;
}

/** Helper — set the HTTP-only session cookie for an external participant. */
function setSessionCookie(
  res: CookieWriter,
  participantId: string,
  callId: string,
  externalId: string
): void {
  const token = externalCallTokenService.sign({ participantId, callId, externalId });
  res.cookie(extCallCookieName(externalId), token, extCallCookieOptions(isProduction));
}

/** A handler's own refusals pass through; anything else is the lobby's 500. */
function internalError(err: unknown, logMessage: string): ContractError {
  if (err instanceof ContractError) return err;
  logger.error(`${logMessage} | error=${err}`);
  return new ContractError(500, { error: 'Internal server error' });
}

/**
 * The public call lobby on the typed framework (api.callLobby). Every `/:externalId` route except
 * resolve-internal runs the call-session check (api/call-lobby/callLobby.access.ts), which was
 * the router's resolveCallSession / requireCallParticipant middleware.
 */
export const callLobbyController = {
  /**
   * POST /api/call-lobby/:externalId/resolve-internal
   *
   * Opaque public routing probe. It only returns workspaceId after validating
   * the exact workspace-scoped auth cookie for the call's workspace.
   */
  resolveInternal: controller(api.callLobby.resolveInternal, lobbyScoped(async (input, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      // The routing service reads only the request's headers and cookies (readWorkspaceJwt),
      // and writes only a cookie (xyne_last_workspace, listed in the contract) on the reply.
      const req = { headers: input.headers, cookies: input.cookies } as unknown as Request;
      return await callInviteRoutingService.resolve(req, reply as unknown as Response, input.params.externalId);
    } catch (err) {
      logger.error(`[call-lobby] resolveInternal failed | error=${err}`);
      throw new ContractError(500, { result: 'external' } as unknown as ContractError['body']);
    }
  })),

  /**
   * GET /api/call-lobby/:externalId
   * Returns safe call metadata for the pre-join page.
   * If a valid session cookie exists, includes hasSession so frontend can skip the name form.
   */
  getCallInfo: controller(api.callLobby.info, { checks: { lobby: callSession } }, lobbyScoped(async (input, reply) => {
    const { call, callSession, clearCookie } = input.access.lobby;
    if (clearCookie) clearExtCallCookie(reply, input.params.externalId);
    try {
      const [participantCount, sessionParticipant] = await Promise.all([
        repositories.calls.countInCallParticipants(call.callId),
        callSession
          ? repositories.calls.findExternalParticipantById({
              participantId: callSession.participantId,
              callId: call.callId,
            })
          : null,
      ]);

      const base = {
        title: call.title,
        callType: call.callType,
        status: call.status,
        participantCount,
      };

      if (callSession) {
        return { ...base, hasSession: true as const, displayName: sessionParticipant?.displayName ?? null };
      }

      return base;
    } catch (err) {
      throw internalError(err, '[call-lobby] getCallInfo failed');
    }
  })),

  /**
   * POST /api/call-lobby/:externalId/request
   * Body: { displayName?: string }
   *
   * Cookie exists → restore ACCEPTED, optionally update displayName, return skipApproval.
   * No cookie   → validate displayName, create participant with REQUESTED, SET COOKIE.
   */
  requestToJoin: controller(api.callLobby.request, { checks: { lobby: callSession } }, lobbyScoped(async (input, reply) => {
    const { externalId } = input.params;
    const { call, callSession, clearCookie } = input.access.lobby;
    if (clearCookie) clearExtCallCookie(reply, externalId);
    try {
      const { displayName, publicKey } = input.body as { displayName?: string; publicKey?: unknown };

      // Session exists — only restore an already-approved participant.
      if (callSession) {
        const trimmedName = displayName?.trim();
        const existing = await repositories.calls.findExternalParticipantById({
          participantId: callSession.participantId,
          callId: call.callId,
        });
        if (!existing) {
          throw new ContractError(403, { error: 'Not authenticated for this call' });
        }

        if (hasRemovedByHost(existing.metadata)) {
          await repositories.calls.markExternalParticipantRequested({
            participantId: callSession.participantId,
            ...(trimmedName && { displayName: trimmedName }),
            respondedAt: new Date(),
          });

          logger.info(
            `[call-lobby] requestToJoin: removed participant re-requested approval | participantId=${callSession.participantId}`,
          );
          return { skipApproval: false, participantId: callSession.participantId };
        }

        if (!wasAdmitted(existing.response)) {
          return { skipApproval: false, participantId: callSession.participantId };
        }

        await repositories.calls.acceptExternalParticipantSession({
          participantId: callSession.participantId,
          ...(trimmedName && { displayName: trimmedName }),
        });

        logger.info(
          `[call-lobby] requestToJoin: session valid, skipping approval | participantId=${callSession.participantId}`
        );
        return { skipApproval: true };
      }

      // No session — displayName is required
      if (!displayName || typeof displayName !== 'string' || displayName.trim().length === 0) {
        throw new ContractError(400, { error: 'displayName is required' });
      }
      if (displayName.trim().length > 100) {
        throw new ContractError(400, { error: 'displayName must be 100 characters or fewer' });
      }

      // Raw uncompressed P-256 point: 65 bytes, 88 base64 characters.
      if (publicKey !== undefined && (typeof publicKey !== 'string' || Buffer.from(publicKey, 'base64').length !== 65)) {
        throw new ContractError(400, { error: 'publicKey must be a base64 raw P-256 public key' });
      }
      const guestPublicKey = typeof publicKey === 'string' ? publicKey : undefined;

      const participant = await repositories.calls.createLobbyRequest({
        callId: call.callId,
        displayName: displayName.trim(),
        ...(guestPublicKey && { guestPublicKey }),
      });

      // Set cookie at creation time — all subsequent requests are cookie-authenticated
      setSessionCookie(reply, participant.id, call.callId, externalId);

      reply.status(201);
      return { participantId: participant.id };
    } catch (err) {
      throw internalError(err, '[call-lobby] requestToJoin failed');
    }
  })),

  /**
   * GET /api/call-lobby/:externalId/status
   * Polls the current admission status for an external participant.
   * Participant identity comes from the session cookie.
   */
  getLobbyStatus: controller(api.callLobby.status, { checks: { lobby: callSession } }, lobbyScoped(async (input, reply) => {
    const { call, callSession, clearCookie } = input.access.lobby;
    if (clearCookie) clearExtCallCookie(reply, input.params.externalId);
    try {
      if (!callSession) {
        throw new ContractError(403, { error: 'Not authenticated for this call' });
      }

      const row = await repositories.calls.getLobbyStatus({
        participantId: callSession.participantId,
        callId: call.callId,
      });

      if (!row) {
        throw new ContractError(404, { error: 'Participant not found' });
      }

      return { response: row.response };
    } catch (err) {
      throw internalError(err, '[call-lobby] getLobbyStatus failed');
    }
  })),

  /**
   * POST /api/call-lobby/:externalId/join
   * Joins an admitted external participant — returns a LiveKit token.
   * All identity comes from the session cookie + check-resolved call.
   */
  externalJoin: controller(api.callLobby.join, { checks: { lobby: callSession } }, lobbyScoped(async (input, reply) => {
    const { call, callSession, clearCookie } = input.access.lobby;
    if (clearCookie) clearExtCallCookie(reply, input.params.externalId);
    try {
      if (!callSession) {
        throw new ContractError(403, { error: 'Not authenticated for this call' });
      }

      const participant = await repositories.calls.externalJoin({
        participantId: callSession.participantId,
        callId: call.callId,
      });

      if (!participant) {
        throw new ContractError(403, { error: 'Not admitted or already joined' });
      }

      if (hasRemovedByHost(participant.metadata)) {
        await repositories.calls.updateParticipantMetadata(
          participant.id,
          stripRemovedByHostFlag(participant.metadata),
        );
      }

      const callRecord = await repositories.calls.findById(call.callId);
      // A service-issued call key reaches a guest only as the box the host locked to the guest's key.
      const keyBox = (participant.metadata as CallParticipantMetadata | null)?.guestKeyBox;
      const serviceKeyed = callRecord ? callEncryptionService.isServiceKeyed(callRecord) : false;
      if (serviceKeyed && !keyBox) {
        logger.warn(`[call-lobby] externalJoin: no guest key box | callId=${call.roomName}, participantId=${participant.id}`);
        throw new ContractError(409, { error: 'Call key not shared with this guest' });
      }
      const hostControls = getHostControls(callRecord);
      const hostControlledSources = hasTurnedOffHostControl(hostControls)
        ? allowedSourcesForHostControls(hostControls)
        : undefined;

      if (hasTurnedOffHostControl(hostControls)) {
        try {
          await livekitService.setRoomHostControls(call.roomName, hostControls);
        } catch (err) {
          logger.warn(
            `[call-lobby] externalJoin: failed to sync host controls metadata | callId=${call.roomName}, error=${err}`,
          );
        }
      }

      const token = await livekitService.generateAccessToken({
        userIdentity: participant.id,
        roomName: call.roomName,
        userName: participant.displayName ?? 'Guest',
        metadata: JSON.stringify({ isExternal: true }),
        canPublishSources: hostControlledSources,
      });

      // Refresh cookie on join
      setSessionCookie(reply, participant.id, call.callId, call.roomName);

      // An admitted guest is a participant like any other and needs the media key.
      const encryption = serviceKeyed && keyBox
        ? { keyBox }
        : callRecord
          ? await callEncryptionService.credentialsForJoin(callRecord, pinCallEncryptionKeyVersion)
          : undefined;
      if (encryption) reply.header('Cache-Control', 'no-store');
      return {
        token,
        serverUrl: livekitService.getServerUrl(),
        externalId: call.roomName,
        callType: call.callType,
        participantId: participant.id,
        ...(encryption && { encryption }),
      };
    } catch (err) {
      throw internalError(err, '[call-lobby] externalJoin failed');
    }
  })),

  /**
   * POST /api/call-lobby/:externalId/rejoin
   * Rejoins after disconnect. Cookie exists → restore ACCEPTED + skipApproval.
   * No cookie → 403.
   */
  rejoinLobby: controller(api.callLobby.rejoin, { checks: { lobby: callSession } }, lobbyScoped(async (input, reply) => {
    const { call, callSession, clearCookie } = input.access.lobby;
    if (clearCookie) clearExtCallCookie(reply, input.params.externalId);
    try {
      if (!callSession) {
        throw new ContractError(403, { error: 'Not authenticated for this call' });
      }

      const existing = await repositories.calls.findExternalParticipantById({
        participantId: callSession.participantId,
        callId: call.callId,
      });
      if (!existing) {
        throw new ContractError(403, { error: 'Not authenticated for this call' });
      }

      if (hasRemovedByHost(existing.metadata)) {
        await repositories.calls.markExternalParticipantRequested({
          participantId: callSession.participantId,
          respondedAt: new Date(),
        });

        logger.info(
          `[call-lobby] rejoinLobby: removed participant re-requested approval | participantId=${callSession.participantId}`,
        );
        return { skipApproval: false, participantId: callSession.participantId };
      }

      if (!wasAdmitted(existing.response)) {
        return { skipApproval: false, participantId: callSession.participantId };
      }

      await repositories.calls.acceptExternalParticipantSession({
        participantId: callSession.participantId,
      });

      logger.info(
        `[call-lobby] rejoinLobby: session valid, skipping approval | participantId=${callSession.participantId}`
      );
      return { skipApproval: true };
    } catch (err) {
      throw internalError(err, '[call-lobby] rejoinLobby failed');
    }
  })),

  /** POST /api/call-lobby/:externalId/messages */
  sendMessage: controller(api.callLobby.sendMessage, { checks: { lobby: callParticipant } }, lobbyScoped(async (input, reply) => {
    try {
      const { call, callParticipantId: participantId } = input.access.lobby;
      const { message } = input.body as { message?: string };

      if (!participantId) {
        throw new ContractError(403, { error: 'Not authenticated' });
      }
      if (!message || typeof message !== 'string' || message.trim().length === 0) {
        throw new ContractError(400, { error: 'message is required' });
      }
      if (message.length > 4000) {
        throw new ContractError(400, { error: 'message must be 4000 characters or fewer' });
      }

      const participant = await db.callParticipant.findFirst({
        where: { userId: participantId, callId: call.callId },
        select: { displayName: true, isExternal: true, userId: true },
      });

      // Resolve display name
      let displayName = participant?.displayName ?? 'Guest';
      if (participant && !participant.isExternal && participant.userId) {
        const user = await db.user.findUnique({
          where: { id: participant.userId },
          select: { displayName: true, name: true },
        });
        if (user) {
          displayName = user.displayName || user.name || displayName;
        }
      }

      const created = await repositories.callMessages.create({
        callId: call.callId,
        participantId,
        message: message.trim(),
      });

      reply.status(201);
      return { ...created, displayName, isExternal: participant?.isExternal ?? false };
    } catch (err) {
      throw internalError(err, '[call-lobby] sendMessage failed');
    }
  })),

  /** GET /api/call-lobby/:externalId/messages */
  getMessages: controller(api.callLobby.messages, { checks: { lobby: callParticipant } }, lobbyScoped(async (input) => {
    try {
      const { call } = input.access.lobby;
      const { limit, before } = input.query;

      const messages = await repositories.callMessages.getByCallId(call.callId, {
        limit: limit ? Math.min(parseInt(limit, 10), 200) : 100,
        before: before || undefined,
      });

      return { messages };
    } catch (err) {
      throw internalError(err, '[call-lobby] getMessages failed');
    }
  })),

  /**
   * GET /api/call-lobby/:externalId/participants
   */
  getParticipants: controller(api.callLobby.participants, { checks: { lobby: callParticipant } }, lobbyScoped(async (input) => {
    try {
      const { call } = input.access.lobby;

      const participants = await repositories.calls.getCallParticipantsPublic(call.callId);
      return { participants };
    } catch (err) {
      throw internalError(err, '[call-lobby] getParticipants failed');
    }
  })),

  /**
   * GET /api/call-lobby/:externalId/recording-state
   * Returns the active in-call recording state for an authenticated external participant.
   */
  getRecordingState: controller(api.callLobby.recordingState, { checks: { lobby: callParticipant } }, lobbyScoped(async (input) => {
    try {
      const { call, callSession } = input.access.lobby;

      if (callSession?.response !== InvitationResponse.ACCEPTED) {
        throw new ContractError(403, { error: 'Not admitted for this call' });
      }

      const recording = await repositories.callRecordings.findActiveByCallId(call.callId);

      if (!recording) {
        return { activeRecording: null };
      }

      const starter = await db.user.findUnique({
        where: { id: recording.startedBy },
        select: { displayName: true, name: true },
      });

      return {
        activeRecording: {
          recordingId: recording.id,
          startedBy: recording.startedBy,
          startedByName: starter?.displayName || starter?.name || null,
          startedAt: recording.startedAt.getTime(),
          recordingType: recording.recordingType,
        },
      };
    } catch (err) {
      throw internalError(err, '[call-lobby] getRecordingState failed');
    }
  })),
};
