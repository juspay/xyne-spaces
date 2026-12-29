import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { callParticipant, callSession } from '@/api/call-lobby/callLobby.access';
import { runWithScopeParent } from '@/services/scopeContext';
import { externalJoinCallInCallWorkspace, getCallLobbyInfoInCallWorkspace, getLobbyMessagesInCallWorkspace, getLobbyParticipantsInCallWorkspace, getLobbyRecordingStateInCallWorkspace, getLobbyStatusInCallWorkspace, rejoinCallLobbyInCallWorkspace, requestToJoinCallInCallWorkspace, resolveInternalInCallWorkspace, sendLobbyMessageInCallWorkspace } from '@/bypassAcl/callLobbyServices';

/**
 * The public call lobby on the typed framework (api.callLobby). Every `/:externalId` route except
 * resolve-internal runs the call-session check (api/call-lobby/callLobby.access.ts), which was
 * the router's resolveCallSession / requireCallParticipant middleware.
 */

/**
 * `fn` with the call the route names (its room name, Call.externalId) as the record its internal calls are
 * for: a lobby request is a guest's, with no user token of its own.
 */
function inLobbyCall<T>(input: { params: unknown }, fn: () => Promise<T>): Promise<T> {
  return runWithScopeParent({ kind: 'call', id: (input.params as { externalId: string }).externalId }, fn);
}

export const callLobbyController = {
  /**
   * POST /api/call-lobby/:externalId/resolve-internal
   *
   * Opaque public routing probe. It only returns workspaceId after validating
   * the exact workspace-scoped auth cookie for the call's workspace.
   */
  resolveInternal: controller(api.callLobby.resolveInternal, async (input, reply) => await inLobbyCall(input, () => resolveInternalInCallWorkspace(input, reply))),

  /**
   * GET /api/call-lobby/:externalId
   * Returns safe call metadata for the pre-join page.
   * If a valid session cookie exists, includes hasSession so frontend can skip the name form.
   */
  getCallInfo: controller(api.callLobby.info, { checks: { lobby: callSession } }, async (input, reply) => await inLobbyCall(input, () => getCallLobbyInfoInCallWorkspace(input, reply))),

  /**
   * POST /api/call-lobby/:externalId/request
   * Body: { displayName?: string, publicKey?: string }
   *
   * Cookie exists → restore ACCEPTED, optionally update displayName, return skipApproval.
   * No cookie   → validate displayName, create participant with REQUESTED, SET COOKIE.
   */
  requestToJoin: controller(
    api.callLobby.request,
    { checks: { lobby: callSession }, bodyLimit: '16kb', invalidRequest: () => new ContractError(400, { error: 'publicKey must be a base64 raw P-256 public key' }) },
    async (input, reply) => await inLobbyCall(input, () => requestToJoinCallInCallWorkspace(input, reply))),

  /**
   * GET /api/call-lobby/:externalId/status
   * Polls the current admission status for an external participant.
   * Participant identity comes from the session cookie.
   */
  getLobbyStatus: controller(api.callLobby.status, { checks: { lobby: callSession } }, async (input, reply) => await inLobbyCall(input, () => getLobbyStatusInCallWorkspace(input, reply))),

  /**
   * POST /api/call-lobby/:externalId/join
   * Joins an admitted external participant — returns a LiveKit token.
   * All identity comes from the session cookie + check-resolved call.
   */
  externalJoin: controller(api.callLobby.join, { checks: { lobby: callSession } }, async (input, reply) => await inLobbyCall(input, () => externalJoinCallInCallWorkspace(input, reply))),

  /**
   * POST /api/call-lobby/:externalId/rejoin
   * Rejoins after disconnect. Cookie exists → restore ACCEPTED + skipApproval.
   * No cookie → 403.
   */
  rejoinLobby: controller(api.callLobby.rejoin, { checks: { lobby: callSession } }, async (input, reply) => await inLobbyCall(input, () => rejoinCallLobbyInCallWorkspace(input, reply))),

  /** POST /api/call-lobby/:externalId/messages */
  sendMessage: controller(
    api.callLobby.sendMessage,
    { checks: { lobby: callParticipant }, invalidRequest: () => new ContractError(400, { error: 'message is required' }) },
    async (input, reply) => await inLobbyCall(input, () => sendLobbyMessageInCallWorkspace(input, reply))),

  /** GET /api/call-lobby/:externalId/messages */
  getMessages: controller(api.callLobby.messages, { checks: { lobby: callParticipant } }, async (input) => await inLobbyCall(input, () => getLobbyMessagesInCallWorkspace(input))),

  /**
   * GET /api/call-lobby/:externalId/participants
   */
  getParticipants: controller(api.callLobby.participants, { checks: { lobby: callParticipant } }, async (input) => await inLobbyCall(input, () => getLobbyParticipantsInCallWorkspace(input))),

  /**
   * GET /api/call-lobby/:externalId/recording-state
   * Returns the active in-call recording state for an authenticated external participant.
   */
  getRecordingState: controller(api.callLobby.recordingState, { checks: { lobby: callParticipant } }, async (input) => await inLobbyCall(input, () => getLobbyRecordingStateInCallWorkspace(input))),
};
