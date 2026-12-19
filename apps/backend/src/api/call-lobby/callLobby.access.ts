import type { AccessCheck } from '@/framework/api';
import {
  resolveCallParticipantInCallWorkspace,
  resolveCallSessionInCallWorkspace,
  type CallParticipantAccess,
  type CallSessionAccess,
} from '@/bypassAcl/callLobbyServices';

export type { CallLobbyCall, CallParticipantAccess, CallSessionAccess } from '@/bypassAcl/callLobbyServices';

// The call session / participant checks (the router's resolveCallSession / requireCallParticipant
// middleware before) run in bypassAcl/callLobbyServices.ts, in the workspace of the call named by
// the route's `:externalId`.

/** The call session check for the lobby routes. */
export const callSession: AccessCheck<CallSessionAccess> = (input) => resolveCallSessionInCallWorkspace(input);

/** For protected routes (messages, participants, recording state): an admitted external participant. */
export const callParticipant: AccessCheck<CallParticipantAccess> = (input) => resolveCallParticipantInCallWorkspace(input);
