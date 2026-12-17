import type { CookieOptions } from 'express';
import { CallStatus, InvitationResponse } from '@xyne/shared';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { ContractError, type AccessCheck, type CheckInput, type CookieOp } from '@/framework/api';
import { logger } from '@/utils/logger';
import {
  externalCallTokenService,
  extCallCookieName,
  clearExtCallCookie,
} from '@/services/externalCallTokenService';
import type { CallLobbySession } from '@/types/express';
import { asService } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';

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

// ---------------------------------------------------------------------------
// Layer 1: resolveCallSession (was the router middleware of routes/callLobby.ts)
//
// Runs on ALL :externalId routes. Resolves the call from the DB, checks for
// a valid session cookie, and returns call + callSession.
// Does NOT filter by participant status — handlers decide what states they accept.
// ---------------------------------------------------------------------------

export async function resolveCallSession(input: CheckInput<unknown>): Promise<CallSessionAccess> {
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

/** The call session check (resolveCallSession) for the lobby routes. */
/**
 * Runs `fn` in the workspace of the call named by the route's `:externalId` (unique). Lobby routes
 * serve guests with no login, so the call is the only thing that says which workspace they are in.
 * A call that is gone runs unscoped: its lookups then fail and the route answers as before.
 */
export async function inLobbyCallWorkspace<T>(externalId: string | undefined, fn: () => Promise<T>): Promise<T> {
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

/** Wraps a lobby handler so it runs in its call's workspace (see inLobbyCallWorkspace). */
export function lobbyScoped<I extends { params: unknown }, R, A extends unknown[]>(
  fn: (input: I, ...rest: A) => Promise<R>,
): (input: I, ...rest: A) => Promise<R> {
  return (input, ...rest) =>
    inLobbyCallWorkspace((input.params as { externalId?: string }).externalId, async () => await fn(input, ...rest));
}

export const callSession: AccessCheck<CallSessionAccess> = (input) =>
  inLobbyCallWorkspace((input.params as { externalId?: string }).externalId, async () => await resolveCallSession(input));

// ---------------------------------------------------------------------------
// Layer 2: requireCallParticipant (was the router middleware of routes/callLobby.ts)
//
// For protected routes (messages, participants, recording state). Ensures the
// request has an admitted external participant via cookie session, and returns
// its participantId as callParticipantId.
// Internal (logged-in) users use /api/calls/chat/ endpoints instead.
// ---------------------------------------------------------------------------

export type CallParticipantAccess = CallSessionAccess & { callParticipantId: string };

export const callParticipant: AccessCheck<CallParticipantAccess> = (input) =>
  inLobbyCallWorkspace((input.params as { externalId?: string }).externalId, async () => await resolveCallParticipant(input));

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
