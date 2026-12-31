import type { Request, Response } from 'express';
import type { CookieOptions } from 'express';
import { Prisma } from '@prisma/client';
import { CallStatus, InvitationResponse } from '@xyne/shared';
import type { CallParticipantMetadata } from '@xyne/shared';
import { api } from '@xyne/spec';
import { asService } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { pinCallEncryptionKeyVersion } from '@/bypassAcl/callServices';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import {
  ContractError,
  type AccessCheck,
  type CheckInput,
  type CookieOp,
  type CookieWriter,
  type HandlerInput,
  type Reply,
  type RouteAnswer,
} from '@/framework/api';
import { callEncryptionService } from '@/services/callEncryptionService';
import { callInviteRoutingService } from '@/services/callInviteRoutingService';
import {
  externalCallTokenService,
  extCallCookieName,
  extCallCookieOptions,
  clearExtCallCookie,
} from '@/services/externalCallTokenService';
import {
  livekitService,
  allowedSourcesForHostControls,
  hasTurnedOffHostControl,
  getHostControls,
} from '@/services/liveKitService';
import type { CallLobbySession } from '@/types/express';
import { logger } from '@/utils/logger';

// Statuses a call may be in when external users try to enter the lobby.
// SCHEDULED is included so externals who click the invitation link before the
// host starts the call land on the pre-join / waiting view instead of being
// told "call ended".
const JOINABLE_STATUSES: CallStatus[] = [
  CallStatus.PENDING,
  CallStatus.SCHEDULED,
  CallStatus.ACTIVE,
  CallStatus.IN_PROGRESS,
];

export type CallLobbyCall = NonNullable<Awaited<ReturnType<typeof repositories.calls.getPublicCallInfo>>>;

/** What the call-session check hands the handler (`input.access.lobby`). */
export type CallSessionAccess = {
  call: CallLobbyCall;
  callSession: CallLobbySession | null;
  /**
   * The request carried a guest cookie that is no longer valid for this call: the handler
   * clears it on its reply (`clearExtCallCookie(reply, externalId)`), as the middleware did.
   */
  clearCookie: boolean;
  /**
   * The call's workspace: whose DEK the route's encryption steps use (a `guest` login has no user
   * to take it from, framework/api.ts guestWorkspace). Never answered.
   */
  workspaceId: string | null;
};

/** The guest cookie's clear, as a CookieOp sent with a refusal. */
function clearOps(externalId: string): CookieOp[] {
  const ops: CookieOp[] = [];
  clearExtCallCookie({ clearCookie: (name, options) => ops.push({ clear: name, options: options as CookieOptions }) }, externalId);
  return ops;
}


export type CallParticipantAccess = CallSessionAccess & { callParticipantId: string };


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

/** The metadata with the guest's current public key. A box locked to an earlier key is dropped with it. */
function withGuestKey(metadata: unknown, guestPublicKey: string | undefined): CallParticipantMetadata {
  const meta = (metadata as CallParticipantMetadata | null) ?? {};
  if (!guestPublicKey || meta.guestPublicKey === guestPublicKey) return meta;
  const rest = { ...meta, guestPublicKey };
  delete rest.guestKeyBox;
  return rest;
}

/** Whether the call's key can reach a guest only as a box locked to the guest's key. */
async function needsGuestKeyBox(callId: string): Promise<boolean> {
  const call = await repositories.calls.findById(callId);
  return call ? callEncryptionService.isServiceKeyedForJoin(call, pinCallEncryptionKeyVersion) : false;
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


// ---------------------------------------------------------------------------
// Layer 1: resolveCallSession (was the router middleware of routes/callLobby.ts)
//
// Runs on ALL :externalId routes. Resolves the call from the DB, checks for
// a valid session cookie, and returns call + callSession.
// Does NOT filter by participant status — handlers decide what states they accept.
// ---------------------------------------------------------------------------

async function resolveCallSession(input: CheckInput<unknown>): Promise<CallSessionAccess> {
  const { externalId } = input.params as { externalId: string };
  try {
    const call = await repositories.calls.getPublicCallInfo(externalId);
    if (!call) {
      throw new ContractError(404, { error: 'Call not found' }, clearOps(externalId));
    }

    if (!JOINABLE_STATUSES.includes(call.status)) {
      // Not a refusal: the lobby's 200 "call ended" answer, sent before the handler.
      throw new ContractError(200, { status: 'ended' } as unknown as ContractError['body'], clearOps(externalId));
    }

    let callSession: CallLobbySession | null = null;
    let clearCookie = false;

    // Check cookie — just verify the participant exists for this call
    const cookieToken = input.cookies[extCallCookieName(externalId)];
    if (cookieToken) {
      const payload = externalCallTokenService.verify(cookieToken);
      if (payload && payload.externalId === externalId && payload.callId === call.callId) {
        const existing = await db.callParticipant.findFirst({
          where: {
            id: payload.participantId,
            callId: call.callId,
            isExternal: true,
          },
          select: { id: true, response: true },
        });

        if (existing) {
          callSession = {
            participantId: existing.id,
            response: existing.response ?? 'REQUESTED',
          };
        } else {
          clearCookie = true;
        }
      } else {
        clearCookie = true;
      }
    }

    const workspaceId = (await repositories.calls.getCallInviteRoutingInfo(externalId))?.workspaceId ?? null;
    return { call, callSession, clearCookie, workspaceId };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error(`[call-lobby] resolveCallSession failed | error=${err}`);
    throw new ContractError(500, { error: 'Internal server error' });
  }
}

async function resolveCallParticipant(input: CheckInput<unknown>): Promise<CallParticipantAccess> {
  const access = await resolveCallSession(input);
  const { externalId } = input.params as { externalId: string };
  const cookies = access.clearCookie ? clearOps(externalId) : undefined;

  // Only admitted participants may touch call chat / participants / recording.
  // A cookie alone is not enough: REQUESTED and DECLINED guests also hold one.
  if (access.callSession) {
    if (access.callSession.response !== InvitationResponse.ACCEPTED) {
      throw new ContractError(403, { error: 'Not admitted for this call' }, cookies);
    }
    return { ...access, callParticipantId: access.callSession.participantId };
  }

  throw new ContractError(403, { error: 'Not authenticated for this call' }, cookies);
};

type SessionChecks = { lobby: AccessCheck<CallSessionAccess> };
type ParticipantChecks = { lobby: AccessCheck<CallParticipantAccess> };
type NoChecks = Record<never, never>;
type LobbyInput<C, A extends Record<string, AccessCheck>> = HandlerInput<C, A>;

/**
 * Runs `fn` in the workspace of the call named by the route's `:externalId` (unique). Lobby routes
 * serve guests with no login, so the call is the only thing that says which workspace they are in.
 * A call that is gone runs unscoped: its lookups then fail and the route answers as before.
 * Module-private: callers use the named lobby operations below.
 */
async function inLobbyCallWorkspace<T>(externalId: string | undefined, fn: () => Promise<T>): Promise<T> {
  const workspaceId = externalId
    ? await resolveWorkspaceIdFromModel(db, 'call', { externalId }).catch(() => null)
    : null;
  if (!workspaceId) return fn();
  return asService(
    ['Call', 'CallParticipant', 'CallMessage', 'CallRecording', 'User'],
    'call lobby: a guest request for one call, in the call\'s workspace',
    'call-lobby',
    workspaceId,
    fn,
  );
}

/** Moved from api/call-lobby/callLobby.access.ts (callSession check): resolves the call session in the call's workspace. */
export function resolveCallSessionInCallWorkspace(input: CheckInput<unknown>): Promise<CallSessionAccess> {
  return inLobbyCallWorkspace((input.params as { externalId?: string }).externalId, async () => await resolveCallSession(input));
}

/** Moved from api/call-lobby/callLobby.access.ts (callParticipant check): resolves the admitted participant in the call's workspace. */
export function resolveCallParticipantInCallWorkspace(input: CheckInput<unknown>): Promise<CallParticipantAccess> {
  return inLobbyCallWorkspace((input.params as { externalId?: string }).externalId, async () => await resolveCallParticipant(input));
}

/** Moved from controllers/callLobbyController.ts (resolveInternal). A guest request for one call runs in that call's workspace. */
export async function resolveInternalInCallWorkspace(input: LobbyInput<typeof api.callLobby.resolveInternal, NoChecks>, reply: Reply): Promise<RouteAnswer<typeof api.callLobby.resolveInternal>> {
  return inLobbyCallWorkspace<RouteAnswer<typeof api.callLobby.resolveInternal>>(input.params.externalId, async () => {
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
  });
}

/** Moved from controllers/callLobbyController.ts (getCallInfo). A guest request for one call runs in that call's workspace. */
export async function getCallLobbyInfoInCallWorkspace(input: LobbyInput<typeof api.callLobby.info, SessionChecks>, reply: Reply): Promise<RouteAnswer<typeof api.callLobby.info>> {
  return inLobbyCallWorkspace<RouteAnswer<typeof api.callLobby.info>>(input.params.externalId, async () => {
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
  });
}

/** Moved from controllers/callLobbyController.ts (requestToJoin). A guest request for one call runs in that call's workspace. */
export async function requestToJoinCallInCallWorkspace(input: LobbyInput<typeof api.callLobby.request, SessionChecks>, reply: Reply): Promise<RouteAnswer<typeof api.callLobby.request>> {
  return inLobbyCallWorkspace<RouteAnswer<typeof api.callLobby.request>>(input.params.externalId, async () => {
    const { externalId } = input.params;
    const { call, callSession, clearCookie } = input.access.lobby;
    if (clearCookie) clearExtCallCookie(reply, externalId);
    try {
      const { displayName, publicKey: guestPublicKey } = input.body as { displayName?: string; publicKey?: string };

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

        const metadata = withGuestKey(existing.metadata, guestPublicKey);
        if (guestPublicKey && guestPublicKey !== (existing.metadata as CallParticipantMetadata | null)?.guestPublicKey) {
          await repositories.calls.updateParticipantMetadata(existing.id, metadata as Prisma.InputJsonValue);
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

        // Admitted, but with no box this guest can open: someone in the call has to admit them again.
        if (!metadata.guestKeyBox && (await needsGuestKeyBox(call.callId))) {
          await repositories.calls.markExternalParticipantRequested({
            participantId: callSession.participantId,
            ...(trimmedName && { displayName: trimmedName }),
            respondedAt: new Date(),
          });
          logger.info(`[call-lobby] requestToJoin: guest needs a new key box, re-requested approval | participantId=${callSession.participantId}`);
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
  });
}

/** Moved from controllers/callLobbyController.ts (getLobbyStatus). A guest request for one call runs in that call's workspace. */
export async function getLobbyStatusInCallWorkspace(input: LobbyInput<typeof api.callLobby.status, SessionChecks>, reply: Reply): Promise<RouteAnswer<typeof api.callLobby.status>> {
  return inLobbyCallWorkspace<RouteAnswer<typeof api.callLobby.status>>(input.params.externalId, async () => {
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
  });
}

/** Moved from controllers/callLobbyController.ts (externalJoin). A guest request for one call runs in that call's workspace. */
export async function externalJoinCallInCallWorkspace(input: LobbyInput<typeof api.callLobby.join, SessionChecks>, reply: Reply): Promise<RouteAnswer<typeof api.callLobby.join>> {
  return inLobbyCallWorkspace<RouteAnswer<typeof api.callLobby.join>>(input.params.externalId, async () => {
    const { call, callSession, clearCookie } = input.access.lobby;
    if (clearCookie) clearExtCallCookie(reply, input.params.externalId);
    try {
      if (!callSession) {
        throw new ContractError(403, { error: 'Not authenticated for this call' });
      }

      const admitted = await repositories.calls.findExternalParticipantById({
        participantId: callSession.participantId,
        callId: call.callId,
      });
      if (admitted?.response !== InvitationResponse.ACCEPTED) {
        throw new ContractError(403, { error: 'Not admitted or already joined' });
      }

      // Only members open a call's room. LiveKit would create a missing one for whoever holds a token, so a guest
      // gets none until the room is open. Before externalJoin, which marks the guest as joined.
      if ((await livekitService.listRooms([call.roomName])).length === 0) {
        throw new ContractError(409, {
          error: 'This call isn’t open right now. Try again once the host is in the call.',
          code: 'ROOM_NOT_OPEN',
        });
      }

      // A service-issued call key reaches a guest only as the box locked to the guest's key.
      // Checked before externalJoin, which marks the guest as in the call.
      const serviceKeyed = await needsGuestKeyBox(call.callId);
      const keyBox = (admitted.metadata as CallParticipantMetadata | null)?.guestKeyBox;
      if (serviceKeyed && !keyBox) {
        logger.warn(`[call-lobby] externalJoin: no guest key box | callId=${call.roomName}, participantId=${admitted.id}`);
        throw new ContractError(409, { error: 'Call key not shared with this guest' });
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
          { removedBy: null },
        );
      }

      const callRecord = await repositories.calls.findById(call.callId);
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
  });
}

/** Moved from controllers/callLobbyController.ts (rejoinLobby). A guest request for one call runs in that call's workspace. */
export async function rejoinCallLobbyInCallWorkspace(input: LobbyInput<typeof api.callLobby.rejoin, SessionChecks>, reply: Reply): Promise<RouteAnswer<typeof api.callLobby.rejoin>> {
  return inLobbyCallWorkspace<RouteAnswer<typeof api.callLobby.rejoin>>(input.params.externalId, async () => {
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
  });
}

/** Moved from controllers/callLobbyController.ts (sendMessage). A guest request for one call runs in that call's workspace. */
export async function sendLobbyMessageInCallWorkspace(input: LobbyInput<typeof api.callLobby.sendMessage, ParticipantChecks>, reply: Reply): Promise<RouteAnswer<typeof api.callLobby.sendMessage>> {
  return inLobbyCallWorkspace<RouteAnswer<typeof api.callLobby.sendMessage>>(input.params.externalId, async () => {
    try {
      const { call, callParticipantId: participantId } = input.access.lobby;
      // The message is sealed: decided on its facts (no facts = empty). The client trims it.
      const { message } = input.body;
      const facts = input.derived?.fields.message;

      if (!participantId) {
        throw new ContractError(403, { error: 'Not authenticated' });
      }
      if (!facts || facts.textIsEmpty) {
        throw new ContractError(400, { error: 'message is required' });
      }
      if (facts.rawLength > 4000) {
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
        message,
      });

      reply.status(201);
      return { ...created, displayName, isExternal: participant?.isExternal ?? false };
    } catch (err) {
      throw internalError(err, '[call-lobby] sendMessage failed');
    }
  });
}

/** Moved from controllers/callLobbyController.ts (getMessages). A guest request for one call runs in that call's workspace. */
export async function getLobbyMessagesInCallWorkspace(input: LobbyInput<typeof api.callLobby.messages, ParticipantChecks>): Promise<RouteAnswer<typeof api.callLobby.messages>> {
  return inLobbyCallWorkspace<RouteAnswer<typeof api.callLobby.messages>>(input.params.externalId, async () => {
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
  });
}

/** Moved from controllers/callLobbyController.ts (getParticipants). A guest request for one call runs in that call's workspace. */
export async function getLobbyParticipantsInCallWorkspace(input: LobbyInput<typeof api.callLobby.participants, ParticipantChecks>): Promise<RouteAnswer<typeof api.callLobby.participants>> {
  return inLobbyCallWorkspace<RouteAnswer<typeof api.callLobby.participants>>(input.params.externalId, async () => {
    try {
      const { call } = input.access.lobby;

      const participants = await repositories.calls.getCallParticipantsPublic(call.callId);
      return { participants };
    } catch (err) {
      throw internalError(err, '[call-lobby] getParticipants failed');
    }
  });
}

/** Moved from controllers/callLobbyController.ts (getRecordingState). A guest request for one call runs in that call's workspace. */
export async function getLobbyRecordingStateInCallWorkspace(input: LobbyInput<typeof api.callLobby.recordingState, ParticipantChecks>): Promise<RouteAnswer<typeof api.callLobby.recordingState>> {
  return inLobbyCallWorkspace<RouteAnswer<typeof api.callLobby.recordingState>>(input.params.externalId, async () => {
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
  });
}
