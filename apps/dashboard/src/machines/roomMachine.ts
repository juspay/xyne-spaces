import { setup, assign, createActor, fromCallback, fromPromise } from 'xstate';
import type { CallEncryptionCredentials, SdlcCallLink } from '@xyne/shared';
import {
  applyRoomEncryption,
  attachRoomEncryption,
  createRoomEncryptionOptions,
} from '../utils/callEncryption';
import {
  Room,
  RoomEvent as LiveKitRoomEvent,
  RemoteParticipant,
  RemoteTrack,
  RemoteTrackPublication,
  LocalTrackPublication,
  ConnectionState,
  RoomConnectOptions,
  Participant,
  TrackPublication,
  setLogLevel,
  DisconnectReason,
  SubscriptionError,
  MediaDeviceFailure,
  Track,
  LocalVideoTrack,
  VideoPresets,
} from 'livekit-client';
import {
  BackgroundEffectProcessor,
  backgroundEffectsRenderer,
  supportsBackgroundEffects,
} from '../utils/backgroundEffects';
import type { Zero } from '@rocicorp/zero';
import { DEFAULT_HOST_CONTROLS, type Call, type HostControls } from '@xyne/shared';
import {
  parseAIDataMessage,
  decodeDataPayload,
  AI_DATA_TOPIC,
  type AIInviteUser,
  type AIEvent,
} from '@xyne/shared';
// import type { Mutators } from '../zero/mutators';
import { callService } from '../services/Call/callService';
import { openLink } from '../utils/openLink';
import { CallType } from '@xyne/shared';
import { playAudio, AUDIO_PATHS } from '../utils/audioPlayer';
import { isCallUrlApiAllowed, type CallUrlOverrides } from '../utils/callUrlOverrides';
import { toast } from 'sonner';
import {
  type BackgroundEffect,
  NO_BACKGROUND_EFFECT,
  loadBackgroundEffect,
  saveBackgroundEffect,
  toEffectOptions,
} from '../utils/callBackground';
import { MACOS_PRIVACY_URLS } from '../constants/permissions';
import {
  CALL_MEDIA_QUALITY_CONFIG,
  getCallMediaQualitySettings,
} from '../hooks/useCallMediaQualitySettings';
import {
  reactNativeBridge,
  detectReactNativeWebView,
  isNativeCallSupported,
} from '../utils/reactNativeBridge';
import { isParticipantScreenShareEnabled } from '../utils/livekitScreenShare';
import {
  AGENT_LEFT_CONFIRM_DELAY_MS,
  isTranscriptionAgentIdentity,
  isVoiceAgentIdentity,
  shouldConfirmTranscriptionAgentLeft,
} from '../utils/livekitAgent';
import { logger, Event } from '../utils/logger';
import { createEncryptionErrorReporter } from '../utils/callEncryptionErrors';
import { getCallJoinSettings } from '../hooks/useCallJoinSettings';
import {
  cancelPreparedCallWindow,
  focusCallWindow,
  openCallWindow,
  prepareCallWindow,
  sendCallWindowCommand,
  shouldUseCallWindow,
  onCallWindowStatus,
  waitForCallWindowPhase,
  CallWindowClosedError,
  type CallWindowHandoff,
  type CallWindowStatus,
} from '../utils/callWindow';
import {
  isHostControlTurnedOffForLocal,
  isHostControlTurnedOffForLocalWithControls,
  parseHostControlsFromMetadata,
} from '../utils/hostControls';

// Set LiveKit log level
setLogLevel('warn');

// Auto-mute threshold: mute the joining user when more than this many remote participants are already in the call
const DEFAULT_MUTE_THRESHOLD = 5;

// The window is opened (or already kept warm) at click, so its boot overlaps
// the token request. What is left is the window's own connect retries — the
// same 5 attempts with 8s signal timeouts the overlay makes, ~45s at worst —
// plus headroom for a cold boot that has not finished by then.
const CALL_WINDOW_CONNECT_TIMEOUT_MS = 60_000;
const CALL_WINDOW_DISCONNECT_TIMEOUT_MS = 5_000;

const logRoomMachineEvent = (
  callId: string | null | undefined,
  eventName: string,
  details: Record<string, unknown> = {},
): void => {
  logger.info(Event.LIVEKIT_ROOM_EVENT, {
    ...details,
    callId: callId ?? null,
    eventName,
  });
};

/**
 * HTTP status behind a rejected API call, when it carried one.
 *
 * Read as a field rather than off a typed error class on purpose: the shared
 * axios instance rewrites every failure into a plain `Error` with `status`
 * attached (see the response interceptor in services/clients/apiClient), so the
 * `ApiError` callService would otherwise construct never reaches a caller.
 * Both shapes expose `status`, so the field is the thing they agree on.
 */
const apiErrorStatus = (error: unknown): number | undefined => {
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
};

export interface ParticipantInfo {
  identity: string;
  name?: string;
  isCameraEnabled: boolean;
  isMicrophoneEnabled: boolean;
  isScreenShareEnabled: boolean;
  isLocal: boolean;
  participant?: Participant; // Optional - null in native mode because handled by native app
}

export interface ChatMessage {
  id: string;
  message: string;
  from: {
    identity: string;
    name?: string;
  };
  timestamp: number;
  isLocal: boolean;
}

// Permission error type
export type PermissionErrorType = 'microphone' | 'camera' | 'screen' | null;

// Reconcile the camera processor to the latest desired effect, one op at a time.
// `setProcessor` is async (awaits WASM/model init) and not registered until it
// resolves; serializing through this chain — and re-reading `desiredEffect` when
// each op actually runs — prevents rapid changes from desyncing the context from
// the real processor state.
let effectReconcileChain: Promise<void> = Promise.resolve();
let desiredEffect: BackgroundEffect = NO_BACKGROUND_EFFECT;

/**
 * Drive the background processor on the local camera track toward `effect`.
 * Idempotent and serialized, so it can be called on every LOCAL_TRACK_PUBLISHED
 * (join, camera re-enable, device switch) and on rapid changes without races.
 * One processor is attached while any effect is on and switched in place between
 * blur/image, which avoids the flicker of tearing it down; it is removed entirely
 * for "none" so an unused effect costs nothing.
 * Web only: native mode bridges the camera and has no web track to process.
 * `onError` fires if applying a non-"none" effect fails, so the caller can revert.
 */
function syncBackgroundEffect(
  room: Room | null,
  effect: BackgroundEffect,
  onError?: () => void,
): Promise<void> {
  desiredEffect = effect;
  effectReconcileChain = effectReconcileChain.then(async () => {
    const track = room?.localParticipant.getTrackPublication(Track.Source.Camera)?.track as
      | LocalVideoTrack
      | undefined;
    if (!track) return;
    const target = desiredEffect;
    const current = track.getProcessor();
    try {
      if (target.mode === 'none') {
        if (current) await track.stopProcessor();
        return;
      }
      if (!supportsBackgroundEffects()) throw new Error('Background effects unsupported');
      if (current instanceof BackgroundEffectProcessor) {
        await current.setEffect(toEffectOptions(target));
      } else {
        if (current) await track.stopProcessor();
        await track.setProcessor(new BackgroundEffectProcessor(toEffectOptions(target)));
      }
    } catch (error) {
      logger.error(Event.LIVEKIT_ROOM_EVENT, {
        eventName: 'background_effect_failed',
        effect: target.mode,
        renderer: backgroundEffectsRenderer(),
        error: error instanceof Error ? error.message : String(error),
      });
      // Only a failed "on" leaves a lying state to correct.
      if (desiredEffect.mode !== 'none') onError?.();
    }
  });
  return effectReconcileChain;
}

/** Who talks to a voice agent, and who is asking to (the Xyne AI control protocol, per agent). */
export interface VoiceAgentControlState {
  controller: { id: string; name: string } | null;
  request: { requesterId: string; requesterName: string } | null;
  status?: VoiceAgentStatus;
}

/**
 * A voice agent's work, shown on its tile (it never says it): whether it is working and on what,
 * and `ready` when a result waits for someone to take control and hear it.
 */
export interface VoiceAgentStatus {
  working: boolean;
  activity: string;
  ready: boolean;
}

/** The voice agents' states with one agent's changed; an agent not seen yet starts with nobody in control. */
function patchVoiceAgent(
  voiceAgents: Record<string, VoiceAgentControlState>,
  agent: string,
  patch: Partial<VoiceAgentControlState>,
): Record<string, VoiceAgentControlState> {
  return {
    ...voiceAgents,
    [agent]: { controller: null, request: null, ...voiceAgents[agent], ...patch },
  };
}

export interface RoomContext {
  room: Room | null;
  token: string | null;
  serverUrl: string | null;
  /** Media key of an end-to-end encrypted call; null for an unencrypted one. Never logged. */
  encryption: CallEncryptionCredentials | null;
  callType: CallType;
  participants: ParticipantInfo[];
  connectionState: ConnectionState;
  error: string | null;
  externalId: string | null;
  zero: Zero | null;
  viewMode: 'mini' | 'full';
  callId: string | null;
  channelId: string | null;
  // The invite URL the current join attempt came from, or null when the join
  // started inside the app. See the JOIN_CALL event and `routeToExternalCallLobby`.
  externalLobbyUrl: string | null;
  scopeType: string | null; // Channel scope type (DM, GROUP_DM, DEFAULT, etc.)
  invitedUserId: string | null;
  conversationId: string | null;
  artifactMessageId: string | null;
  sdlcLink: SdlcCallLink | null;
  targetUserIds: string[];
  roomLink: string | null;
  isChatOpen: boolean;
  chatMessages: ChatMessage[];
  unreadChatCount: number;
  activeCalls: Call[]; // Store all active calls for the user
  isInitiator: boolean; // Track if user initiated vs joined the call
  callStartTime: number | null; // Track when the call started for duration calculation
  isAIAssistantEnabled: boolean; // Track Xyne Automatic state
  transcriptionAgentLeft: boolean; // Track if the transcription agent left mid-call
  agentPresent: boolean; // Transcription agent actually in the room (drives the live indicator)
  isTranscriptionEnabled: boolean; // Host kill-switch: false = agent silenced (audio unsubscribed)
  transcriptionToggleNotice: { enabled: boolean; byName: string } | null; // Drives the toggle toast
  privacyPopoverOpen: boolean; // Shared open-state for the CallPrivacyIndicator popover
  transcriptionPending: boolean; // A host toggle is in-flight, awaiting the agent's confirmation
  aiController: { id: string; name: string } | null;
  pendingControlRequest: { requesterId: string; requesterName: string } | null;
  isAiControlRequested: boolean; // Track if local user has a pending control request
  // Voice agents (e.g. Xyne Colleague), by identity: the same control protocol as Xyne AI, per agent.
  voiceAgents: Record<string, VoiceAgentControlState>;
  // Invite dialog state (triggered by AI assistant)
  inviteDialogOpen: boolean;
  inviteUsers: Array<{ id: string; name: string; email: string }>;
  inviteSuggestedMessage: string;
  // Ticket creation dialog state (triggered by AI assistant)
  ticketDialogOpen: boolean;
  ticketTitle: string;
  ticketDescription: string;
  ticketAssignedToName: string | null;
  ticketBoardId: string | null;
  isNativeMode: boolean;
  // Display name for CallKit (DM: participant name, Channel: channel name)
  callDisplayName: string | null;
  permissionError: {
    type: PermissionErrorType;
    dismissed: boolean;
  };
  pushToTalkState: 'idle' | 'active';
  isCallChatOpen: boolean;
  unreadCallChatCount: number;
  hostControls: HostControls;
  // Background effect (blur / virtual image) on the local camera feed (web only).
  // Persisted per browser, so it is restored on the next call.
  backgroundEffect: BackgroundEffect;
  // What a call URL asked for, when the join was driven by one rather than by a
  // person clicking Join (see utils/callUrlOverrides). `null` is the normal case
  // and means "no request": enableLocalTracks falls back to the user's saved join
  // preferences, and failures surface as a toast.
  //
  // Non-null also marks the join as URL-driven, which is what makes it retry on
  // its own and stay silent while doing so — on an unattended display there is
  // nobody to read or dismiss a toast mid-recovery.
  //
  // Carried here rather than read from the URL at the point of use so it stays
  // scoped to one call and clears with the rest of the context on disconnect.
  // Every consumer re-checks the CAC flag before acting on it.
  callUrlOverrides: CallUrlOverrides | null;
  // Mic/camera picked on the incoming-call card before accepting.
  joinMediaOverrides: JoinMediaOverrides | null;
  // The call runs in the desktop call window (see utils/callWindow): this
  // machine fetched the token and mirrors the window's state, and has no Room.
  // Decided once per join, so flipping the preference mid-call changes nothing.
  isCallWindowMode: boolean;
  // Which handoff the call window is running; its status reports echo it.
  callWindowHandoffId: number | null;
  // Call window only, from the handoff. The main window already ran the CAC
  // check on callUrlOverrides; this window has not loaded that config.
  callUrlOverridesApproved: boolean;
  // Call window only, from the handoff: who the main window saw as the call's
  // host. The window shows the call before Zero has synced the call row, and
  // this stands in for it until then.
  callHostUserIdHint: string | null;
}

export interface JoinMediaOverrides {
  mic?: boolean;
  camera?: boolean;
  // Devices picked before joining (the external lobby's preview). Unset means
  // the system default, which is what every other entry point gets.
  audioDeviceId?: string;
  videoDeviceId?: string;
}

// Events for Room operations
export type RoomMachineEvent =
  | {
      type: 'CONNECT';
      token: string;
      serverUrl: string;
      /** Omitted = keep what a prior join stored; null = unencrypted. */
      encryption?: CallEncryptionCredentials | null;
      callType: CallType;
      externalId: string;
      zero: Zero | null;
      // Set when the call window takes over a call the main window joined:
      // the rest of the context that join produced.
      handoff?: CallWindowHandoff;
      // What the user chose on a pre-join screen (the external lobby).
      joinMediaOverrides?: JoinMediaOverrides;
    }
  | {
      type: 'INITIATE_CALL';
      channelId?: string;
      scopeType?: string; // Channel scope type for CallKit filtering (DM, GROUP_DM, DEFAULT, etc.)
      callType: CallType;
      targetUserIds?: string[];
      zero: Zero | null;
      callDisplayName?: string; // Display name for CallKit (DM: participant name, Channel: channel name)
      viewMode?: 'mini' | 'full';
      conversationId?: string; // Optional: for thread-initiated calls
      artifactMessageId?: string; // Exact slash-command artifact that owns the call
      sdlcLink?: SdlcCallLink; // Optional: SDLC entity to link the call to
      // Omit for a join a person drove themselves (see RoomContext).
      callUrlOverrides?: CallUrlOverrides;
    }
  | {
      type: 'JOIN_CALL';
      callId: string;
      zero: Zero | null;
      viewMode?: 'mini' | 'full';
      // Omit for a join a person drove themselves (see RoomContext).
      callUrlOverrides?: CallUrlOverrides;
      // Set by the invite-link entry points, and only by them: where to send
      // the user if this call turns out not to be theirs to join.
      externalLobbyUrl?: string;
      joinMediaOverrides?: JoinMediaOverrides;
    }
  | { type: 'TOGGLE_MIC' }
  | { type: 'PUSH_TO_TALK_START' }
  | { type: 'PUSH_TO_TALK_END' }
  | { type: 'TOGGLE_CAMERA' }
  | { type: 'SET_BACKGROUND_EFFECT'; effect: BackgroundEffect }
  | { type: 'TOGGLE_SCREEN_SHARE' }
  | { type: 'SCREEN_SHARE_FAILED' }
  | { type: 'TOGGLE_VIEW' }
  | { type: 'TOGGLE_CHAT' }
  | { type: 'TOGGLE_CALL_CHAT' }
  | { type: 'INCREMENT_UNREAD_CALL_CHAT' }
  | { type: 'TOGGLE_AI_ASSISTANT' }
  | { type: 'ADD_CHAT_MESSAGE'; message: ChatMessage }
  | { type: 'DISCONNECT'; endForAll?: boolean }
  | {
      type: 'CONNECTION_STATE_CHANGED';
      state: ConnectionState;
      disconnectReason?: DisconnectReason;
    }
  | { type: 'PARTICIPANTS_CHANGED' }
  | { type: 'TRACK_SUBSCRIBED'; participant: RemoteParticipant; track: RemoteTrack }
  | { type: 'TRACK_UNSUBSCRIBED'; participant: RemoteParticipant; track: RemoteTrack }
  | { type: 'LOCAL_TRACK_PUBLISHED' }
  | { type: 'LOCAL_TRACK_UNPUBLISHED' }
  | { type: 'ERROR'; error: string }
  | { type: 'UPDATE_ACTIVE_CALLS'; calls: Call[] }
  | { type: 'HOST_CONTROLS_CHANGED'; hostControls: HostControls }
  | {
      type: 'AI_INVITE_ACTION';
      users: AIInviteUser[];
      suggestedMessage: string;
    }
  | { type: 'CLOSE_INVITE_DIALOG' }
  | { type: 'SEND_INVITE'; userIds: string[]; message: string }
  | {
      type: 'AI_CREATE_TICKET_ACTION';
      title: string;
      description: string;
      assignedToName?: string;
      boardId?: string;
    }
  | { type: 'CLOSE_TICKET_DIALOG' }
  | { type: 'TICKET_CREATED' }
  | { type: 'AI_CONTROLLER_CHANGED'; controller: string | null; controllerName: string | null }
  | { type: 'TRANSCRIPTION_AGENT_LEFT' } // LiveKit signalled the agent dropped mid-call
  | { type: 'AGENT_PRESENCE_CHANGED'; present: boolean } // Transcription agent joined/left the room
  | { type: 'DISMISS_AGENT_LEFT_WARNING' } // User acknowledged the agent-left toast
  | { type: 'TOGGLE_TRANSCRIPTION' } // Host requested a transcription on/off change (command only)
  | { type: 'TRANSCRIPTION_CONFIRMED'; enabled: boolean } // Agent's authoritative state broadcast
  | { type: 'TRANSCRIPTION_TIMEOUT' } // No agent confirmation within the timeout window
  | { type: 'DISMISS_TRANSCRIPTION_NOTICE' } // User acknowledged the transcription-toggle toast
  | { type: 'SET_PRIVACY_POPOVER'; open: boolean } // Open/close the transcription privacy popover
  | { type: 'SYNC_TRANSCRIPTION_STATE'; enabled: boolean } // Late-joiner sync from room metadata
  | { type: 'AI_CONTROL_REQUEST'; requesterId: string; requesterName: string }
  | {
      type: 'VOICE_AGENT_CONTROLLER';
      agent: string;
      controller: { id: string; name: string } | null;
    }
  | { type: 'VOICE_AGENT_REQUEST'; agent: string; request: VoiceAgentControlState['request'] }
  | { type: 'VOICE_AGENT_STATUS'; agent: string; status: VoiceAgentStatus }
  | { type: 'VOICE_AGENT_LEFT'; agent: string }
  | {
      type: 'VOICE_AGENT_COMMAND';
      agent: string;
      command: 'talk' | 'stop' | 'ask' | 'approve' | 'deny';
    }
  | { type: 'AI_CONTROL_REQUEST_PENDING'; requesterId: string; requesterName: string }
  | { type: 'AI_CONTROL_REQUEST_SENT' } // Local user sent a control request
  | { type: 'AI_CONTROL_REQUEST_DENIED' } // Local user's request was denied
  | { type: 'APPROVE_CONTROL_REQUEST' }
  | { type: 'DENY_CONTROL_REQUEST' }
  | { type: 'SET_CONVERSATION_ID'; conversationId: string }
  // Permission error events
  | { type: 'PERMISSION_ERROR'; errorType: PermissionErrorType }
  | { type: 'DISMISS_PERMISSION_ERROR' }
  // Native mode events (from React Native bridge)
  | {
      type: 'NATIVE_CONNECTION_STATE';
      state: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
    }
  | {
      type: 'NATIVE_PARTICIPANTS_CHANGED';
      participants: Array<{
        identity: string;
        name?: string;
        isCameraEnabled: boolean;
        isMicrophoneEnabled: boolean;
        isScreenShareEnabled: boolean;
        isLocal: boolean;
      }>;
    }
  | { type: 'NATIVE_ERROR'; error: string }
  | {
      type: 'NATIVE_CALL_ENDED';
      callId: string;
      callType: CallType;
      durationMs: number;
      initiatedBy: 'user' | 'callkit' | 'error';
    }
  | { type: 'NATIVE_DISCONNECTED' }
  // Call window events (main window side, see utils/callWindow)
  | { type: 'CALL_WINDOW_STATUS'; status: CallWindowStatus }
  | { type: 'ATTACH_CALL_WINDOW'; status: CallWindowStatus };

/** What the call window needs to take over a call this machine joined. */
const buildCallWindowHandoff = (context: RoomContext): CallWindowHandoff => ({
  token: context.token ?? '',
  serverUrl: context.serverUrl ?? '',
  encryption: context.encryption,
  callType: context.callType,
  externalId: context.externalId ?? '',
  callId: context.callId,
  channelId: context.channelId,
  roomLink: context.roomLink,
  scopeType: context.scopeType,
  conversationId: context.conversationId,
  artifactMessageId: context.artifactMessageId,
  sdlcLink: context.sdlcLink,
  targetUserIds: context.targetUserIds,
  callDisplayName: context.callDisplayName,
  isInitiator: context.isInitiator,
  callUrlOverrides: context.callUrlOverrides,
  callUrlOverridesApproved: !!context.callUrlOverrides && isCallUrlApiAllowed(),
  joinMediaOverrides: context.joinMediaOverrides,
  callHostUserIdHint: context.isInitiator
    ? null
    : (context.activeCalls.find(call => call.externalId === context.externalId)?.createdByUserId ??
      null),
});

export const roomMachine = setup({
  types: {
    context: {} as RoomContext,
    events: {} as RoomMachineEvent,
  },
  actors: {
    // Actor to create a new call - Uses backend API for LiveKit room
    createCallEntry: fromPromise(
      async ({
        input,
      }: {
        input: {
          channelId?: string;
          callType: CallType;
          targetUserIds?: string[];
          conversationId?: string;
          artifactMessageId?: string;
          sdlcLink?: SdlcCallLink;
        };
      }) => {
        const { channelId, callType, targetUserIds, conversationId, artifactMessageId, sdlcLink } =
          input;

        // Backend now only generates LiveKit credentials, no DB writes
        // If targetUserIds is provided without channelId, backend will find/create DM or group DM channel
        const result = await callService.initiateCall({
          ...(channelId && { channelId }),
          ...(targetUserIds && targetUserIds.length > 0 && { invitedUserIds: targetUserIds }),
          ...(conversationId && { conversationId }),
          ...(artifactMessageId && { artifactMessageId }),
          ...(sdlcLink && { sdlcLink }),
          callType,
        });

        if (result.pending || !result.token) {
          return { pending: true as const };
        }

        return {
          pending: false as const,
          externalId: result.externalId ?? null,
          token: result.token,
          livekitUrl: result.livekitUrl ?? null,
          encryption: result.encryption ?? null,
          callType,
          roomLink: result.roomLink ?? null,
          channelId: result.channelId ?? null,
          targetUserIds,
          scopeType: result.scopeType ?? null,
        };
      },
    ),

    // Actor to join call - Uses backend API for LiveKit token generation
    // Handles both regular calls and scheduled calls (backend logic determines behavior)
    joinCall: fromPromise(async ({ input }: { input: { callId: string } }) => {
      const { callId } = input;

      // Backend now only generates LiveKit credentials, no DB writes
      // For scheduled calls, backend creates room if it doesn't exist yet
      const result = await callService.joinCall({ callId });

      // No token means the host must admit this user.
      if (result.pending || !result.token) {
        return { pending: true as const };
      }

      return {
        pending: false as const,
        externalId: result.externalId ?? callId,
        token: result.token,
        livekitUrl: result.livekitUrl ?? '',
        encryption: result.encryption ?? null,
        callId: callId, // Pass through the externalId for DB writes
        roomLink: result.roomLink ?? null,
        channelId: result.channelId ?? null,
        scopeType: result.scopeType ?? null,
      };
    }),

    // Room event listener - continuously listens to Room events and sends them to the machine
    roomEventListener: fromCallback(
      ({
        sendBack,
        input,
      }: {
        sendBack: (event: RoomMachineEvent) => void;
        input: { room: Room; callId: string };
      }) => {
        const { room, callId } = input;
        let agentLeftTimer: ReturnType<typeof setTimeout> | null = null;

        const clearAgentLeftTimer = (): void => {
          if (agentLeftTimer) {
            clearTimeout(agentLeftTimer);
            agentLeftTimer = null;
          }
        };

        const confirmAgentLeft = (): void => {
          clearAgentLeftTimer();
          agentLeftTimer = setTimeout(() => {
            agentLeftTimer = null;
            if (shouldConfirmTranscriptionAgentLeft(room)) {
              sendBack({ type: 'TRANSCRIPTION_AGENT_LEFT' });
            }
          }, AGENT_LEFT_CONFIRM_DELAY_MS);
        };

        // Helper to update participants
        const updateParticipants = (): void => {
          sendBack({ type: 'PARTICIPANTS_CHANGED' });
        };

        // Reflect whether the transcription agent is actually in the room. Drives the
        // "Transcribing" vs "Connecting…" indicator — independent of the host's on/off intent.
        const syncAgentPresence = (): void => {
          const present = Array.from(room.remoteParticipants.values()).some(p =>
            isTranscriptionAgentIdentity(p.identity),
          );
          sendBack({ type: 'AGENT_PRESENCE_CHANGED', present });
        };

        const syncHostControls = (metadata?: string) => {
          if (!metadata) return;
          const hostControls = parseHostControlsFromMetadata(metadata, callId);
          if (hostControls) {
            sendBack({
              type: 'HOST_CONTROLS_CHANGED',
              hostControls,
            });
          }
        };

        // Late-joiner sync: the host's transcription on/off state is mirrored into room
        // metadata by the backend (data messages don't reach participants who join later).
        const syncTranscriptionState = (metadata?: string) => {
          if (!metadata) return;
          try {
            const parsed = JSON.parse(metadata) as { transcriptionEnabled?: unknown };
            if (typeof parsed.transcriptionEnabled === 'boolean') {
              sendBack({ type: 'SYNC_TRANSCRIPTION_STATE', enabled: parsed.transcriptionEnabled });
            }
          } catch {
            // ignore malformed metadata
          }
        };

        // Connection events
        room.on(LiveKitRoomEvent.Connected, () => {
          sendBack({ type: 'CONNECTION_STATE_CHANGED', state: ConnectionState.Connected });
          updateParticipants();
          syncAgentPresence();
          syncHostControls(room.metadata);
          syncTranscriptionState(room.metadata);
        });

        room.on(LiveKitRoomEvent.RoomMetadataChanged, (metadata: string) => {
          syncHostControls(metadata);
          syncTranscriptionState(metadata);
          updateParticipants();
        });

        // Listener mounts after connect; sync current metadata once.
        syncHostControls(room.metadata);
        syncTranscriptionState(room.metadata);
        updateParticipants();
        // The agent may already be in the room (late joiner) — seed presence now.
        syncAgentPresence();

        // Same for connection state: the Connected event fired before this listener
        // existed, so seed from room.state instead of waiting for the next event.
        sendBack({ type: 'CONNECTION_STATE_CHANGED', state: room.state });

        // A participant whose frames cannot be decrypted is silence and black video,
        // not an error dialog from LiveKit; surface it so the user knows to rejoin.
        // Start-up missing-key glitches are logged but only toasted if they persist.
        const encryptionErrors = createEncryptionErrorReporter({
          log: fields => logger.error(Event.LIVEKIT_ROOM_EVENT, { callId, ...fields }),
          notify: () =>
            toast.error('Could not decrypt this call', {
              id: `encryption-error-${callId}`,
              description:
                'Media from a participant could not be decrypted. Try rejoining the call.',
            }),
        });
        room.on(
          LiveKitRoomEvent.EncryptionError,
          (error: Error, participant?: { identity: string }) => {
            encryptionErrors.report(error, participant?.identity);
          },
        );
        room.once(LiveKitRoomEvent.Disconnected, () => encryptionErrors.dispose());

        room.on(LiveKitRoomEvent.Reconnecting, () => {
          sendBack({ type: 'CONNECTION_STATE_CHANGED', state: ConnectionState.Reconnecting });
        });

        room.on(LiveKitRoomEvent.Reconnected, () => {
          sendBack({ type: 'CONNECTION_STATE_CHANGED', state: ConnectionState.Connected });
        });

        room.on(LiveKitRoomEvent.Disconnected, (reason?: DisconnectReason) => {
          clearAgentLeftTimer();
          logger.info(Event.LIVEKIT_ROOM_DISCONNECTED, {
            callId,
          });
          sendBack({
            type: 'CONNECTION_STATE_CHANGED',
            state: ConnectionState.Disconnected,
            ...(reason !== undefined && { disconnectReason: reason }),
          });
        });

        // Participant events
        room.on(LiveKitRoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
          logger.info(Event.LIVEKIT_PARTICIPANT_DISCONNECTED, {
            callId,
            participantIdentity: participant.identity,
          });
          updateParticipants();
          if (isTranscriptionAgentIdentity(participant.identity)) {
            confirmAgentLeft();
          }
          if (isVoiceAgentIdentity(participant.identity)) {
            sendBack({ type: 'VOICE_AGENT_LEFT', agent: participant.identity });
          }
          playAudio(AUDIO_PATHS.CALL_EXIT);
        });

        // Track events
        room.on(
          LiveKitRoomEvent.TrackSubscribed,
          (
            track: RemoteTrack,
            publication: RemoteTrackPublication,
            participant: RemoteParticipant,
          ) => {
            logger.info(Event.LIVEKIT_TRACK_SUBSCRIBED, {
              callId,
              participantIdentity: participant.identity,
              trackSource: publication.source?.toString() ?? 'unknown',
              trackKind: track.kind,
              trackSid: publication.trackSid,
              isMuted: publication.isMuted,
              isSubscribed: publication.isSubscribed,
            });
            updateParticipants();
            sendBack({ type: 'TRACK_SUBSCRIBED', participant, track });
          },
        );

        room.on(
          LiveKitRoomEvent.TrackUnsubscribed,
          (
            track: RemoteTrack,
            publication: RemoteTrackPublication,
            participant: RemoteParticipant,
          ) => {
            logger.info(Event.LIVEKIT_TRACK_UNSUBSCRIBED, {
              callId,
              participantIdentity: participant.identity,
              trackSource: publication.source?.toString() ?? 'unknown',
              trackKind: track.kind,
              trackSid: publication.trackSid,
            });
            updateParticipants();
            sendBack({ type: 'TRACK_UNSUBSCRIBED', participant, track });
          },
        );

        // Remote track published (before subscription)
        room.on(
          LiveKitRoomEvent.TrackPublished,
          (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
            logger.info(Event.LIVEKIT_TRACK_PUBLISHED, {
              callId,
              participantIdentity: participant.identity,
              trackSource: publication.source?.toString() ?? 'unknown',
              trackKind: publication.kind,
              trackSid: publication.trackSid,
              isSubscribed: publication.isSubscribed,
              isMuted: publication.isMuted,
            });
          },
        );

        room.on(
          LiveKitRoomEvent.TrackUnpublished,
          (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
            logger.info(Event.LIVEKIT_TRACK_UNSUBSCRIBED, {
              callId,
              participantIdentity: participant.identity,
              trackSource: publication.source?.toString() ?? 'unknown',
              trackKind: publication.kind,
              trackSid: publication.trackSid,
            });
            updateParticipants();
          },
        );

        // Track subscription failed
        room.on(
          LiveKitRoomEvent.TrackSubscriptionFailed,
          (trackSid: string, participant: RemoteParticipant, reason?: SubscriptionError) => {
            logger.error(Event.LIVEKIT_TRACK_SUBSCRIPTION_FAILED, {
              callId,
              participantIdentity: participant.identity,
              trackSid,
              reason: reason?.toString() ?? 'unknown',
            });
          },
        );

        room.on(LiveKitRoomEvent.LocalTrackPublished, (publication: LocalTrackPublication) => {
          logger.info(Event.LIVEKIT_TRACK_PUBLISHED, {
            callId,
            participantIdentity: room.localParticipant.identity,
            trackSource: publication.source?.toString() ?? 'unknown',
            trackKind: publication.kind,
            trackSid: publication.trackSid,
            isLocal: true,
          });
          updateParticipants();
          sendBack({ type: 'LOCAL_TRACK_PUBLISHED' });
        });

        room.on(LiveKitRoomEvent.LocalTrackUnpublished, (publication: LocalTrackPublication) => {
          logger.info(Event.LIVEKIT_TRACK_UNSUBSCRIBED, {
            callId,
            participantIdentity: room.localParticipant.identity,
            trackSource: publication.source?.toString() ?? 'unknown',
            trackKind: publication.kind,
            trackSid: publication.trackSid,
            isLocal: true,
          });
          updateParticipants();
          sendBack({ type: 'LOCAL_TRACK_UNPUBLISHED' });
        });

        // Track muted/unmuted events
        room.on(
          LiveKitRoomEvent.TrackMuted,
          (publication: TrackPublication, participant: Participant) => {
            logger.info(Event.LIVEKIT_TRACK_MUTE_CHANGED, {
              callId,
              participantIdentity: participant.identity,
              trackSource: publication.source?.toString() ?? 'unknown',
              trackSid: publication.trackSid,
              isMuted: true,
            });
            updateParticipants();
          },
        );
        room.on(
          LiveKitRoomEvent.TrackUnmuted,
          (publication: TrackPublication, participant: Participant) => {
            logger.info(Event.LIVEKIT_TRACK_MUTE_CHANGED, {
              callId,
              participantIdentity: participant.identity,
              trackSource: publication.source?.toString() ?? 'unknown',
              trackSid: publication.trackSid,
              isMuted: false,
            });
            updateParticipants();
          },
        );

        // Participant connected
        room.on(LiveKitRoomEvent.ParticipantConnected, (participant: RemoteParticipant) => {
          if (isTranscriptionAgentIdentity(participant.identity)) {
            clearAgentLeftTimer();
            sendBack({ type: 'AGENT_PRESENCE_CHANGED', present: true });
          }
          updateParticipants();
          playAudio(AUDIO_PATHS.PARTICIPANT_JOIN);
        });

        // Error handling - use MediaDeviceFailure.getFailure() for reliable error classification
        room.on(LiveKitRoomEvent.MediaDevicesError, (error: Error, kind?: MediaDeviceKind) => {
          const failure = MediaDeviceFailure.getFailure(error);
          let permissionType: PermissionErrorType = null;

          // Use kind parameter (added in livekit-client v2.13.1) to determine which device failed
          if (kind === 'audioinput') {
            permissionType = 'microphone';
          } else if (kind === 'videoinput') {
            permissionType = 'camera';
          } else if (!kind && failure === MediaDeviceFailure.PermissionDenied) {
            // Screen share errors often have undefined kind since getDisplayMedia doesn't use MediaDeviceKind
            permissionType = 'screen';
          }

          // Send permission error event if we detected a permission issue
          if (permissionType) {
            sendBack({ type: 'PERMISSION_ERROR', errorType: permissionType });
          }

          // Also send generic error for logging/debugging with failure type
          sendBack({ type: 'ERROR', error: `[${failure ?? 'Unknown'}] ${error.message}` });
        });

        // Unified handler for AI data channel messages
        room.on(
          LiveKitRoomEvent.DataReceived,
          (
            payload: Uint8Array,
            _participant?: RemoteParticipant,
            _kind?: unknown,
            _topic?: string,
          ) => {
            // Decode the payload
            const data = decodeDataPayload(payload);
            if (!data) return;

            // A voice agent's control messages: its own announcements, or people's requests naming it.
            const voiceAgent =
              data.agent ??
              (_participant && isVoiceAgentIdentity(_participant.identity)
                ? _participant.identity
                : null);
            if (voiceAgent && isVoiceAgentIdentity(voiceAgent)) {
              if (data.type === 'ai_controller_changed' && _participant?.identity === voiceAgent) {
                // The controller's name from this room, never the packet: the agent names no one,
                // and someone not in the room is not shown as in control.
                const inRoom =
                  typeof data.controller === 'string'
                    ? room.getParticipantByIdentity(data.controller)
                    : undefined;
                const controller = inRoom
                  ? { id: inRoom.identity, name: inRoom.name || inRoom.identity }
                  : null;
                sendBack({ type: 'VOICE_AGENT_CONTROLLER', agent: voiceAgent, controller });
              } else if (
                data.type === 'colleague_status' &&
                _participant?.identity === voiceAgent
              ) {
                sendBack({
                  type: 'VOICE_AGENT_STATUS',
                  agent: voiceAgent,
                  status: {
                    working: data.working === true,
                    activity: typeof data.activity === 'string' ? data.activity : '',
                    ready: data.ready === true,
                  },
                });
              } else if (
                data.type === 'ai_control_request' &&
                data.requester_id &&
                data.requester_name
              ) {
                const request = {
                  requesterId: data.requester_id,
                  requesterName: data.requester_name,
                };
                sendBack({ type: 'VOICE_AGENT_REQUEST', agent: voiceAgent, request });
              } else if (data.type === 'ai_control_request_denied') {
                sendBack({ type: 'VOICE_AGENT_REQUEST', agent: voiceAgent, request: null });
              }
              return;
            }

            // Parse into AI event using shared parser
            const event: AIEvent | null = parseAIDataMessage(data);
            if (!event) return;

            // Handle different AI event types
            switch (event.type) {
              case 'AI_INVITE':
                // Only process on 'ai-actions' topic
                if (_topic === AI_DATA_TOPIC && event.type === 'AI_INVITE') {
                  sendBack({
                    type: 'AI_INVITE_ACTION',
                    users: event.users,
                    suggestedMessage: event.suggestedMessage,
                  } as const);
                }
                break;

              case 'AI_CREATE_TICKET':
                // Only process on 'ai-actions' topic
                if (_topic === AI_DATA_TOPIC && event.type === 'AI_CREATE_TICKET') {
                  sendBack({
                    type: 'AI_CREATE_TICKET_ACTION',
                    title: event.title,
                    description: event.description,
                    ...(event.assignedToName && { assignedToName: event.assignedToName }),
                    ...(event.boardId && { boardId: event.boardId }),
                  } as const);
                }
                break;

              case 'AI_CONTROLLER_CHANGED':
                if (event.type === 'AI_CONTROLLER_CHANGED') {
                  sendBack({
                    type: 'AI_CONTROLLER_CHANGED',
                    controller: event.controller,
                    controllerName: event.controllerName,
                  } as const);
                }
                break;

              case 'AI_CONTROL_REQUEST':
                if (event.type === 'AI_CONTROL_REQUEST') {
                  sendBack({
                    type: 'AI_CONTROL_REQUEST',
                    requesterId: event.requesterId,
                    requesterName: event.requesterName,
                  } as const);
                }
                break;

              case 'AI_CONTROL_REQUEST_DENIED':
                if (event.type === 'AI_CONTROL_REQUEST_DENIED') {
                  sendBack({
                    type: 'AI_CONTROL_REQUEST_DENIED',
                  } as const);
                }
                break;

              case 'AI_TRANSCRIPTION_STATE':
                // The AGENT's authoritative state broadcast. Only the agent (a trusted,
                // LiveKit-authenticated identity) may drive the client's privacy state, so
                // the UI never shows "off" unless the agent actually stopped. The raw
                // `transcription_toggle` command is intentionally NOT reflected here — a
                // peer could otherwise spoof "off" while the agent keeps capturing.
                if (
                  _topic === AI_DATA_TOPIC &&
                  event.type === 'AI_TRANSCRIPTION_STATE' &&
                  !!_participant?.identity &&
                  isTranscriptionAgentIdentity(_participant.identity)
                ) {
                  sendBack({ type: 'TRANSCRIPTION_CONFIRMED', enabled: event.enabled } as const);
                }
                break;
            }
          },
        );

        // Debug: Log ALL LiveKit events
        // This ensures we catch any unhandled events for debugging purposes
        Object.values(LiveKitRoomEvent).forEach(eventName => {
          room.on(eventName, (...args: unknown[]) => {
            // Filter out DataReceived as it can be very noisy and we have specific handling
            if (eventName === LiveKitRoomEvent.DataReceived) return;

            // Filter out ActiveSpeakersChanged as it is very frequent
            if (eventName === LiveKitRoomEvent.ActiveSpeakersChanged) return;

            // Simplify arguments for logging (avoid circular references in Room/Participant objects if possible)
            // We just log the event name and validity of args for now, or simple primitives
            // Safe logging of args
            const safeArgs = args.map(arg => {
              if (typeof arg === 'object' && arg !== null && !Array.isArray(arg)) {
                // Return generic type/id if available, otherwise just "object"
                const record = arg as Record<string, unknown>;
                const constructor = record['constructor'] as { name?: string } | undefined;
                const constructorName = constructor?.name ?? 'Object';

                if ('sid' in record && typeof record['sid'] === 'string') {
                  return { sid: record['sid'], type: constructorName };
                }
                if ('identity' in record && typeof record['identity'] === 'string') {
                  return { identity: record['identity'], type: constructorName };
                }
                if ('id' in record && typeof record['id'] === 'string') {
                  return { id: record['id'], type: constructorName };
                }
                return { type: constructorName };
              }
              return arg;
            });

            logger.info(Event.LIVEKIT_ROOM_EVENT, {
              callId,
              eventName,
              args: safeArgs,
            });
          });
        });

        // Cleanup
        return (): void => {
          clearAgentLeftTimer();
          room.removeAllListeners();
        };
      },
    ),

    connectToRoom: fromPromise(
      async ({
        input,
      }: {
        input: {
          room: Room;
          token: string;
          serverUrl: string;
          encryption: CallEncryptionCredentials | null;
          callType: CallType;
          externalId: string;
          roomLink?: string;
          isNativeMode: boolean;
          channelId?: string | null;
          conversationId?: string | null;
          callDisplayName?: string | null;
          scopeType?: string | null; // Channel scope type for CallKit filtering
          callWindowHandoff: CallWindowHandoff | null;
        };
      }): Promise<{ callWindowHandoffId: number } | void> => {
        // Call window mode: hand the token to the call window and wait for it
        // to report the room connected. Its own connect retries run there.
        if (input.callWindowHandoff) {
          const handoffId = await openCallWindow(input.callWindowHandoff);
          logRoomMachineEvent(input.externalId, 'call_window_handoff_sent', { handoffId });
          await waitForCallWindowPhase(handoffId, 'connected', CALL_WINDOW_CONNECT_TIMEOUT_MS);
          return { callWindowHandoffId: handoffId };
        }

        const {
          room,
          token,
          serverUrl,
          encryption,
          callType,
          externalId,
          roomLink,
          isNativeMode,
          channelId,
          conversationId,
          callDisplayName,
          scopeType,
        } = input;

        // If in native mode, send connect command to React Native bridge and wait for connection
        if (isNativeMode) {
          // Use pre-computed callDisplayName from context (computed by UI components using useChannelDisplayName hook)
          // For DM: participant name, for channels: channel name
          const callerName = callDisplayName || undefined;

          logRoomMachineEvent(externalId, 'callkit_display_name_resolved', {
            callerName,
            channelId,
            conversationId,
          });

          reactNativeBridge.livekitConnect({
            token,
            serverUrl,
            ...(encryption && { encryption }),
            callType: callType,
            externalId,
            ...(roomLink && { roomLink }),
            ...(callerName && { callerName }),
            ...(channelId && { channelId }),
            ...(conversationId && { conversationId }),
            ...(scopeType && { scopeType }),
          });

          // Wait for native connection state to become 'connected'
          return new Promise<void>((resolve, reject) => {
            let hasStartedConnecting = false;

            const timeout = setTimeout(() => {
              unsubscribe();
              reject(new Error('Native LiveKit connection timed out'));
            }, 15000); // 15 second timeout (reduced from 30s for better UX)

            const unsubscribe = reactNativeBridge.on('LIVEKIT_CONNECTION_STATE', message => {
              const state = message.payload?.state;
              logRoomMachineEvent(externalId, 'native_connection_state_changed', {
                state,
              });

              if (state === 'connecting' || state === 'reconnecting') {
                hasStartedConnecting = true;
              } else if (state === 'connected') {
                clearTimeout(timeout);
                unsubscribe();
                resolve();
              } else if (state === 'disconnected' && hasStartedConnecting) {
                // Only reject on disconnected if we had started connecting
                // (ignore initial disconnected state before connection attempt)
                clearTimeout(timeout);
                unsubscribe();
                reject(new Error('Native LiveKit connection failed'));
              }
            });

            // Also listen for errors
            const unsubError = reactNativeBridge.on('LIVEKIT_ERROR', message => {
              clearTimeout(timeout);
              unsubscribe();
              unsubError();
              reject(new Error(message.payload?.error ?? 'Native LiveKit error'));
            });
          });
        }

        // Web mode - connect directly using livekit-client
        const options: RoomConnectOptions = {
          autoSubscribe: true,
          websocketTimeout: 8000,
          peerConnectionTimeout: 8000,
        };

        // The key must be in the provider before the first frame goes out or comes in.
        if (encryption) {
          await applyRoomEncryption(room, encryption, externalId);
          logRoomMachineEvent(externalId, 'encryption_enabled');
        }

        const MAX_RETRIES = 5;

        let lastError: Error | null = null;

        for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
          try {
            logRoomMachineEvent(externalId, 'connection_attempt_started', {
              attempt: attempt + 1,
              maxRetries: MAX_RETRIES,
            });

            await room.connect(serverUrl, token, options);

            logRoomMachineEvent(externalId, 'connection_succeeded', {
              attempt: attempt + 1,
            });
            return; // Success!
          } catch (error) {
            lastError = error instanceof Error ? error : new Error(String(error));

            logger.error(Event.LIVEKIT_ROOM_EVENT, {
              callId: externalId,
              eventName: 'connection_attempt_failed',
              attempt: attempt + 1,
              maxRetries: MAX_RETRIES,
              error: lastError.message,
            });

            // Don't retry on the last attempt
            if (attempt < MAX_RETRIES - 1) {
              logRoomMachineEvent(externalId, 'connection_retry_scheduled', {
                nextAttempt: attempt + 2,
                maxRetries: MAX_RETRIES,
              });
            }
          }
        }

        // All retries failed
        logger.error(Event.LIVEKIT_ROOM_EVENT, {
          callId: externalId,
          eventName: 'all_connection_attempts_failed',
          maxRetries: MAX_RETRIES,
          error: lastError?.message ?? 'Unknown connection error',
        });
        throw lastError || new Error('Failed to connect to room after multiple attempts');
      },
    ),

    disconnectAndCleanup: fromPromise(
      async ({
        input,
      }: {
        input: {
          room: Room | null;
          externalId: string | null;
          zero: Zero | null;
          isNativeMode: boolean;
          endForAll: boolean;
          isCallWindowMode: boolean;
          callWindowHandoffId: number | null;
        };
      }) => {
        const { room, externalId, isNativeMode, endForAll } = input;

        // The call window owns the room, including ending it for everyone.
        if (input.isCallWindowMode) {
          logRoomMachineEvent(externalId, 'call_window_disconnect_sent', { endForAll });
          sendCallWindowCommand({ type: 'DISCONNECT', endForAll });
          await waitForCallWindowPhase(
            input.callWindowHandoffId,
            'ended',
            CALL_WINDOW_DISCONNECT_TIMEOUT_MS,
          );
          return;
        }

        logRoomMachineEvent(externalId, 'disconnect_cleanup_started', {
          hasRoom: !!room,
          isNativeMode,
          endForAll,
        });

        try {
          // If ending call for all, call the API first
          if (endForAll && externalId) {
            try {
              await callService.endCallForAll(externalId);
            } catch (error) {
              logger.error(Event.API_CALL_FAILED, {
                callId: externalId,
                context: 'roomMachine.disconnectAndCleanup.endForAll',
                error: error instanceof Error ? error.message : String(error),
              });
              // Continue with disconnect even if API call fails
            }
          }

          // If in native mode, send disconnect to React Native bridge
          if (isNativeMode) {
            logRoomMachineEvent(externalId, 'native_disconnect_sent');
            reactNativeBridge.livekitDisconnect();
            logRoomMachineEvent(externalId, 'disconnect_cleanup_completed', {
              mode: 'native',
            });
            return;
          }

          // Web mode - disconnect directly
          if (room) {
            logger.info(Event.LIVEKIT_ROOM_DISCONNECTED, {
              callId: externalId,
            });
            await room.disconnect();
            room.removeAllListeners();
          }

          await new Promise(resolve => setTimeout(resolve, 200));

          logRoomMachineEvent(externalId, 'disconnect_cleanup_completed', {
            mode: 'web',
          });
        } catch (error) {
          logger.error(Event.LIVEKIT_ROOM_EVENT, {
            callId: externalId,
            eventName: 'disconnect_cleanup_failed',
            error: error instanceof Error ? error.message : String(error),
          });
          // Don't rethrow - we want to transition to idle even on error
        }
      },
    ),

    // Native bridge event listener - receives events from React Native
    nativeBridgeEventListener: fromCallback(
      ({
        sendBack,
        input,
      }: {
        sendBack: (event: RoomMachineEvent) => void;
        input: { callId: string | null };
      }) => {
        const { callId } = input;
        logRoomMachineEvent(callId, 'native_bridge_listener_started');

        const unsubConnectionState = reactNativeBridge.on('LIVEKIT_CONNECTION_STATE', message => {
          logRoomMachineEvent(callId, 'native_connection_state_received', {
            state: message.payload?.state,
          });
          sendBack({
            type: 'NATIVE_CONNECTION_STATE',
            state: message.payload?.state ?? 'disconnected',
          });
        });

        const unsubParticipants = reactNativeBridge.on('LIVEKIT_PARTICIPANTS_CHANGED', message => {
          sendBack({
            type: 'NATIVE_PARTICIPANTS_CHANGED',
            participants: message.payload?.participants ?? [],
          });
        });

        const unsubError = reactNativeBridge.on('LIVEKIT_ERROR', message => {
          logRoomMachineEvent(callId, 'native_error_received', {
            error: message.payload?.error,
          });
          sendBack({ type: 'NATIVE_ERROR', error: message.payload?.error ?? 'Unknown error' });
        });

        const unsubCallEnded = reactNativeBridge.on('LIVEKIT_CALL_ENDED', message => {
          logRoomMachineEvent(message.payload?.callId ?? callId, 'native_call_ended_received', {
            payload: message.payload,
          });
          if (message.payload) {
            sendBack({
              type: 'NATIVE_CALL_ENDED',
              callId: message.payload.callId,
              callType: message.payload.callType,
              durationMs: message.payload.durationMs,
              initiatedBy: message.payload.initiatedBy,
            });
          }
        });

        return (): void => {
          logRoomMachineEvent(callId, 'native_bridge_listener_stopped');
          unsubConnectionState();
          unsubParticipants();
          unsubError();
          unsubCallEnded();
        };
      },
    ),

    // Call window status listener - mirrors the call window into this machine
    callWindowEventListener: fromCallback(
      ({
        sendBack,
        input,
      }: {
        sendBack: (event: RoomMachineEvent) => void;
        input: { handoffId: number | null };
      }) =>
        onCallWindowStatus(status => {
          if (input.handoffId !== null && status.handoffId !== input.handoffId) return;
          sendBack({ type: 'CALL_WINDOW_STATUS', status });
        }),
    ),
  },
  actions: {
    createRoom: assign({
      room: ({ context }) => {
        // Check dynamically - context.isNativeMode is stale from module init
        if (isNativeCallSupported()) {
          return null;
        }
        // The call window creates its own.
        if (context.isCallWindowMode) {
          return null;
        }

        const mediaQualitySettings = getCallMediaQualitySettings();
        const videoQuality = CALL_MEDIA_QUALITY_CONFIG[mediaQualitySettings.videoQuality];
        const screenShareQuality =
          CALL_MEDIA_QUALITY_CONFIG[mediaQualitySettings.screenShareQuality];

        // `encryption` (not the deprecated `e2ee`) so data messages are encrypted too.
        const encryptionOptions = context.encryption ? createRoomEncryptionOptions() : null;
        const room = new Room({
          adaptiveStream: false,
          dynacast: true,
          ...(encryptionOptions && { encryption: encryptionOptions }),
          videoCaptureDefaults: {
            resolution: {
              width: videoQuality.width,
              height: videoQuality.height,
              frameRate: videoQuality.frameRate,
            },
          },
          audioCaptureDefaults: {
            autoGainControl: true,
            echoCancellation: true,
            noiseSuppression: true,
          },
          publishDefaults: {
            videoCodec: 'vp9',
            backupCodec: true,
            videoSimulcastLayers: [VideoPresets.h540, VideoPresets.h216],
            screenShareEncoding: {
              maxBitrate: screenShareQuality.maxBitrate,
              maxFramerate: screenShareQuality.frameRate,
              priority: 'high',
            },
            // Maintain resolution over framerate for screen sharing
            degradationPreference: 'maintain-resolution',
          },
        });
        if (encryptionOptions) attachRoomEncryption(room, encryptionOptions);
        return room;
      },
    }),

    updateParticipants: assign({
      participants: ({ context }) => {
        // Mirrored from the call window instead (CALL_WINDOW_STATUS).
        if (context.isCallWindowMode) return context.participants;
        const room = context.room;
        if (!room) return [];

        const participantList: ParticipantInfo[] = [];

        // Add local participant
        const localParticipant = room.localParticipant;
        participantList.push({
          identity: localParticipant.identity,
          name: localParticipant.name || 'You',
          isCameraEnabled: localParticipant.isCameraEnabled,
          isMicrophoneEnabled: localParticipant.isMicrophoneEnabled,
          isScreenShareEnabled: isParticipantScreenShareEnabled(localParticipant),
          isLocal: true,
          participant: localParticipant,
        });

        // Add remote participants
        room.remoteParticipants.forEach((participant: RemoteParticipant) => {
          participantList.push({
            identity: participant.identity,
            name: participant.name || participant.identity,
            isCameraEnabled: participant.isCameraEnabled ?? false,
            isMicrophoneEnabled: participant.isMicrophoneEnabled ?? false,
            isScreenShareEnabled: isParticipantScreenShareEnabled(participant),
            isLocal: false,
            participant: participant,
          });
        });

        return participantList;
      },
    }),

    updateConnectionState: assign({
      connectionState: ({ event }) =>
        event.type === 'CONNECTION_STATE_CHANGED' ? event.state : ConnectionState.Disconnected,
    }),

    showDisconnectedToast: ({ event }) => {
      if (event.type !== 'CONNECTION_STATE_CHANGED') return;
      const reason = event.disconnectReason;

      // We disconnected ourselves - the user already knows.
      if (reason === DisconnectReason.CLIENT_INITIATED) return;

      if (reason === DisconnectReason.ROOM_DELETED || reason === DisconnectReason.ROOM_CLOSED) {
        toast.info('Call ended', {
          description: 'This call has ended',
          duration: 5000,
        });
        return;
      }

      toast.error('Disconnected from call', {
        description: 'Your connection to the call was lost. Rejoin to continue.',
        duration: 6000,
      });
    },

    setError: assign({
      error: ({ event }) => (event.type === 'ERROR' ? event.error : null),
    }),

    clearError: assign({
      error: () => null,
    }),

    setPermissionError: assign({
      permissionError: ({ event }) => ({
        type: event.type === 'PERMISSION_ERROR' ? event.errorType : null,
        dismissed: false,
      }),
    }),

    showPermissionErrorToast: ({ event }) => {
      if (event.type === 'PERMISSION_ERROR' && event.errorType) {
        const isElectron = typeof window !== 'undefined' && !!window.electronAPI;

        // In web, cancelling the native screen picker fires the same NotAllowedError
        // as a real denial — don't show a toast for screen in non-Electron environments.
        if (event.errorType === 'screen' && !isElectron) return;

        const deviceName =
          event.errorType === 'microphone'
            ? 'Microphone'
            : event.errorType === 'camera'
              ? 'Camera'
              : 'Screen recording';
        const settingsUrl = MACOS_PRIVACY_URLS[event.errorType];

        toast.error(`${deviceName} access is blocked`, {
          description: 'Please allow access in your system settings and reload.',
          duration: 6000,
          action:
            isElectron && settingsUrl
              ? {
                  label: 'Open Settings',
                  onClick: () => {
                    void window.electronAPI?.openExternal?.(settingsUrl);
                  },
                }
              : undefined,
        });
      }
    },

    dismissPermissionError: assign({
      permissionError: ({ context }) => ({
        ...context.permissionError,
        dismissed: true,
      }),
    }),

    storeConnectionParams: assign({
      token: ({ event }) => (event.type === 'CONNECT' ? event.token : null),
      serverUrl: ({ event }) => (event.type === 'CONNECT' ? event.serverUrl : null),
      encryption: ({ event, context }) =>
        event.type === 'CONNECT'
          ? event.encryption === undefined
            ? context.encryption
            : event.encryption
          : null,
      callType: ({ event }) => (event.type === 'CONNECT' ? event.callType : CallType.VIDEO),
      externalId: ({ event }) => (event.type === 'CONNECT' ? event.externalId : null),
      zero: ({ event }) => (event.type === 'CONNECT' ? event.zero : null),
      joinMediaOverrides: ({ event, context }) =>
        event.type === 'CONNECT'
          ? (event.joinMediaOverrides ?? context.joinMediaOverrides)
          : context.joinMediaOverrides,
    }),

    // The call window's CONNECT carries what the main window's join produced.
    storeCallWindowHandoff: assign(({ event, context }) => {
      if (event.type !== 'CONNECT' || !event.handoff) return {};
      const { handoff } = event;
      return {
        callId: handoff.callId,
        channelId: handoff.channelId,
        roomLink: handoff.roomLink,
        scopeType: handoff.scopeType,
        conversationId: handoff.conversationId,
        artifactMessageId: handoff.artifactMessageId,
        sdlcLink: handoff.sdlcLink,
        targetUserIds: handoff.targetUserIds,
        callDisplayName: handoff.callDisplayName,
        isInitiator: handoff.isInitiator,
        callUrlOverrides: handoff.callUrlOverrides,
        callUrlOverridesApproved: handoff.callUrlOverridesApproved,
        joinMediaOverrides: handoff.joinMediaOverrides,
        callHostUserIdHint: handoff.callHostUserIdHint,
        viewMode: 'full' as const,
        externalLobbyUrl: context.externalLobbyUrl,
      };
    }),

    mirrorCallWindowStatus: assign(({ event, context }) => {
      if (event.type !== 'CALL_WINDOW_STATUS' && event.type !== 'ATTACH_CALL_WINDOW') return {};
      const { status } = event;
      return {
        isCallWindowMode: true,
        callWindowHandoffId: status.handoffId,
        externalId: status.externalId ?? context.externalId,
        callId: status.callId ?? context.callId,
        channelId: status.channelId ?? context.channelId,
        callType: status.callType ?? context.callType,
        roomLink: status.roomLink ?? context.roomLink,
        scopeType: status.scopeType ?? context.scopeType,
        conversationId: status.conversationId ?? context.conversationId,
        callStartTime: status.callStartTime ?? context.callStartTime,
        connectionState:
          (status.connectionState as ConnectionState | null) ?? context.connectionState,
        participants: status.participants.map(p => ({ ...p })),
      };
    }),

    showCallWindowErrorToast: ({ context, event }) => {
      if (!context.isCallWindowMode) return;
      const error = (event as { error?: unknown }).error;
      if (error instanceof CallWindowClosedError) return;
      toast.error('Could not open the call window', {
        description: error instanceof Error ? error.message : 'Please try joining again.',
        duration: 5000,
      });
    },

    cleanupRoom: ({ context }) => {
      if (context.room) {
        void context.room.disconnect();
        context.room.removeAllListeners();
      }
    },

    clearContext: assign({
      room: () => null,
      token: () => null,
      serverUrl: () => null,
      encryption: () => null,
      participants: () => [],
      connectionState: () => ConnectionState.Disconnected,
      error: () => null,
      callId: () => null,
      channelId: () => null,
      externalId: () => null,
      externalLobbyUrl: () => null,
      invitedUserId: () => null,
      conversationId: () => null,
      artifactMessageId: () => null,
      targetUserIds: () => [],
      roomLink: () => null,
      isChatOpen: () => false,
      chatMessages: () => [],
      unreadChatCount: () => 0,
      viewMode: () => 'mini' as const, // Reset to default mini view
      isInitiator: () => false,
      callStartTime: () => null,
      isAIAssistantEnabled: () => false,
      transcriptionAgentLeft: () => false,
      agentPresent: () => false,
      isTranscriptionEnabled: () => true,
      transcriptionToggleNotice: () => null,
      privacyPopoverOpen: () => false,
      transcriptionPending: () => false,
      aiController: () => null,
      pendingControlRequest: () => null,
      isAiControlRequested: () => false,
      voiceAgents: () => ({}),
      inviteDialogOpen: () => false,
      inviteUsers: () => [],
      inviteSuggestedMessage: () => '',
      ticketDialogOpen: () => false,
      ticketTitle: () => '',
      ticketDescription: () => '',
      ticketAssignedToName: () => null,
      ticketBoardId: () => null,
      permissionError: () => ({ type: null as PermissionErrorType, dismissed: false }),
      isCallChatOpen: () => false,
      unreadCallChatCount: () => 0,
      backgroundEffect: () => loadBackgroundEffect(),
      hostControls: () => DEFAULT_HOST_CONTROLS,
      callUrlOverrides: () => null,
      joinMediaOverrides: () => null,
      isCallWindowMode: () => false,
      callWindowHandoffId: () => null,
      callUrlOverridesApproved: () => false,
      callHostUserIdHint: () => null,
    }),

    enableLocalTracks: ({ context }) => {
      if (context.room) {
        const enableTracksAndSelectDevices = async (): Promise<void> => {
          try {
            const { joinMuted, joinWithoutVideo } = getCallJoinSettings();
            const metadataHostControls = context.room!.metadata
              ? parseHostControlsFromMetadata(
                  context.room!.metadata,
                  context.externalId ?? context.callId,
                )
              : null;
            const effectiveHostControls = metadataHostControls ?? context.hostControls;

            const alreadyJoinedCount = context.room!.remoteParticipants.size;
            const shouldMuteByDefault = alreadyJoinedCount > DEFAULT_MUTE_THRESHOLD;
            const audioTurnedOffByHost = isHostControlTurnedOffForLocalWithControls(
              context,
              effectiveHostControls,
              'turnOffAudio',
            );
            const cameraTurnedOffByHost = isHostControlTurnedOffForLocalWithControls(
              context,
              effectiveHostControls,
              'turnOffCamera',
            );

            // The CAC flag is re-checked here, at the point the override is acted
            // on, rather than being trusted from whoever sent the event: the hook
            // that reads the URL gates entry, and this gates effect. A caller that
            // sets callUrlOverrides without the flag gets the saved preferences,
            // exactly as if it had asked for nothing.
            // In the call window the main window ran this check before the handoff.
            const urlOverrides =
              context.callUrlOverridesApproved || isCallUrlApiAllowed()
                ? context.callUrlOverrides
                : null;

            // Precedence, strongest first:
            //   1. host controls — never overridable by anyone but the host
            //   2. an explicit request from the call URL (e.g. ?mic=on), once the
            //      flag above allows it
            //   3. what the user picked on the ringing card before accepting
            //   4. the user's saved join preferences + the crowded-room mute threshold
            // Applying (2) here rather than toggling after 'connected' is deliberate:
            // this action is the single writer of the initial track state, so there is
            // no window where a post-connect compare-and-toggle could read a value
            // these very awaits are about to overwrite and end up inverted.
            const mediaOverrides = context.joinMediaOverrides;
            const enableMic =
              !audioTurnedOffByHost &&
              (urlOverrides?.mic ?? mediaOverrides?.mic ?? (!joinMuted && !shouldMuteByDefault));

            const enableCamera =
              !cameraTurnedOffByHost &&
              (urlOverrides?.camera ?? mediaOverrides?.camera ?? !joinWithoutVideo);

            const audioDeviceId = mediaOverrides?.audioDeviceId;
            const videoDeviceId = mediaOverrides?.videoDeviceId;

            await context.room!.localParticipant.setMicrophoneEnabled(
              enableMic,
              audioDeviceId ? { deviceId: audioDeviceId } : undefined,
            );

            await context.room!.localParticipant.setCameraEnabled(
              enableCamera,
              videoDeviceId ? { deviceId: videoDeviceId } : undefined,
            );

            // Select the pre-join pick, else the default, regardless of mute state
            await context.room!.switchActiveDevice('audioinput', audioDeviceId ?? 'default');
            await context.room!.switchActiveDevice('audiooutput', 'default');
            if (videoDeviceId) {
              await context.room!.switchActiveDevice('videoinput', videoDeviceId);
            }
          } catch {
            // Fail silently - error will be handled by MediaDevicesError event listener
          }
        };

        // Fire and forget, but properly sequenced
        void enableTracksAndSelectDevices();
      }
    },

    /**
     * Hand a call this session cannot see over to the guest lobby.
     *
     * Calls are read through the tenant ACL, so one belonging to another
     * workspace is not "forbidden" to /calls/join — it is absent, and comes
     * back 404 (403 when the workspace check catches it after a recurring-series
     * hop). The person holding the link is not necessarily a stranger to it,
     * though: they may be a member of that other workspace. The lobby is what
     * settles that, so the invite URL they arrived on is where they go.
     *
     * In a new tab, and only ever a new tab: the workspace they are working in
     * is not the one the call lives in, and joining someone else's call is no
     * reason to tear them out of it. `openLink` is the app's one external-link
     * path, so this picks up the Electron and React Native handling for free.
     */
    routeToExternalCallLobby: ({ context }) => {
      if (!context.externalLobbyUrl) return;
      openLink(context.externalLobbyUrl, null, { force: 'external' });
    },

    showJoinCallErrorToast: ({ context }) => {
      if (context.callUrlOverrides) return;
      toast.error('Failed to join call', {
        description: 'Unable to connect to the room. Please try again.',
        duration: 4000,
      });
    },
    // Sync the background processor with the context effect (web only).
    // If applying fails (e.g. WASM/model load, unsupported browser), revert to
    // no effect so the picker doesn't lie, and tell the user.
    applyBackgroundEffect: ({ context, self }) => {
      if (context.isNativeMode) return;
      void syncBackgroundEffect(context.room, context.backgroundEffect, () => {
        self.send({ type: 'SET_BACKGROUND_EFFECT', effect: NO_BACKGROUND_EFFECT });
        toast.error('Could not apply background effect');
      });
    },
    persistBackgroundEffect: ({ context }) => {
      saveBackgroundEffect(context.backgroundEffect);
    },
    enforceHostControls: ({ context }) => {
      const audioTurnedOffByHost = isHostControlTurnedOffForLocal(context, 'turnOffAudio');
      const cameraTurnedOffByHost = isHostControlTurnedOffForLocal(context, 'turnOffCamera');
      const screenShareTurnedOffByHost = isHostControlTurnedOffForLocal(
        context,
        'turnOffScreenShare',
      );

      if (!context.isNativeMode) {
        const localParticipant = context.room?.localParticipant;
        if (audioTurnedOffByHost && localParticipant?.isMicrophoneEnabled) {
          void localParticipant.setMicrophoneEnabled(false);
        }
        if (cameraTurnedOffByHost && localParticipant?.isCameraEnabled) {
          void localParticipant.setCameraEnabled(false);
        }
        if (screenShareTurnedOffByHost && localParticipant?.isScreenShareEnabled) {
          void localParticipant?.setScreenShareEnabled(false);
        }
        return;
      }

      const localParticipant = context.participants.find(p => p.isLocal);
      if (audioTurnedOffByHost && localParticipant?.isMicrophoneEnabled) {
        reactNativeBridge.livekitToggleMic(false);
      }
      if (cameraTurnedOffByHost && localParticipant?.isCameraEnabled) {
        reactNativeBridge.livekitToggleCamera(false);
      }
      if (screenShareTurnedOffByHost && localParticipant?.isScreenShareEnabled) {
        reactNativeBridge.livekitToggleScreenShare(false);
      }
    },
    // Open the call window as the join starts, so it boots alongside the token
    // request rather than after it.
    prepareCallWindowIfNeeded: ({ context }) => {
      if (context.isCallWindowMode) prepareCallWindow();
    },
    // The join ended before anything was handed over (lobby, error).
    cancelPreparedCallWindowIfNeeded: ({ context }) => {
      if (context.isCallWindowMode) cancelPreparedCallWindow();
    },
    showRequestingAdmissionToast: () => {
      toast.info('Requesting to join', {
        description: 'Waiting for the host to let you in.',
        duration: 4000,
      });
    },
  },
}).createMachine({
  /** @xstate-layout N4IgpgJg5mDOIC5QCcD2qC2BZAhgYwAsBLAOzADoIjY9USy8AXSAYgGEB5AOS4FE2AKgG0ADAF1EoAA6pYRRkTqSQAD0QBWAIwAOcgHZtAThEA2E5r2aATNYDMAGhABPRNpPr9VgCwj1JrwEi2tqaAL6hjmiYuISkFLT0YEykUCwQdBSkAG6oANYUUdj4xGTkCQwKJFAI2ah4OAp0omLNyjJyjSTKagiGeobktrbqhlqmvlbq6o4uCJo6urb+JtpW5np+k+GR6EWxpeVJlalgyGjI5FIANg0AZqjIGOSFMSXxdBUpNSQ59Z3NrSQIHa8kUXSBPXUthE5C82i8tgM2j0ehEIkMVhmiE0Ik0JnIQVsCPmejMVnJ2xAL2KcTKHyOrAAIgBJADKnB4-GE4jaslBSgh2K8-XIbj0NjhekCIi8WLmVlM5CsISJhmsIls5O0lOp+3eiSYrAEHAA4iaADK8AD6WGZbEB0j5nW62MmXgJXishjVawVmnUejlOJWouV5Os6islhlOt2r1ph0NEBYxrNlqtbAAglheAAlTMO4FOsEu+VLcgWdTaUz9KaaWzaOV9KyDDZBdQ+KPt2PRGkHelJlOmi3W9m53i8LhW1kACUz48LIOdgvl6MGhnhfhMKLWHblyI8GM0hi8o0jqPcPb2bzpBuYyY5fEEzO404EmYE1rYc64Jt4jMXYsBVAHp5m0WxYU0HxVk2KsjDlFEBi8FYVVRLtkKveN+zvVgAAV5wEO1mXwrgBFZDMfz-ACeSBJcSxXdU9FhSZq1RSxhncOUVgg3E-BRbRzxELYIipOM+31CojXzNgAGlpwAVQAITHZlFP-QCOnokDXUmUUTCGIT3ARSMHGcDQ3HIWDPTRLtfEw8Tb0k5MBGkuT5K4VklJUtTqIkWigPBbT5X9CtePhatfT3MyEFPGEcRPUx-TWDd1HsvVHIZZNzQ4LNzStFzM1kq1cKU802RndSaMdTTgNUV0NUGKZT0mQx9JGTFotsQwIPcEwu2hZLLxE3Ub0Te8WGy3L8tcq13JKxSytnSq-Oq-lArquZjxbEZESlKVkM1Ew5S9JiFVsesAkjEwT1S4axPSsbWDzXMOFzDS1tLaxUUs1Ehn04w4Q62YFRhKVvQ3ExDIxYU0pvKgaAHY4WHe5cgv9YVyBWDZlT0XbkMbaKQlhcG+mhvpPTCO7e3S24cCIK5WEfLkUa0jaoM0Ct-FMSZoQCVqg39RZ0W9TskWRWHaVp+mmTZJnBBZ2rQK8Dm8R8PqoRlU8jui4wmIDGV-UjZEhkMcIRJIVAIDgZQRriXkavWnoAFptdmF2CTRT2vc9mwJdKeHHoge2PpXJYYUh-0VhOnEutlHWggJVFlb6FCuspnZqdGxGUmD1GNqlXRyXcSxuoMMxA2i+Z9L0-HUT6DXtSp68E0RyBc9Z0CFSYjcZSMf1vTRUzZhJGFlXrAMcSjOw-YoAPs6qdvFexfwWxRIkzC0bqvSH7E8QGNx8eFG73CsGfyClhmg-8h3S09IMNV0cZcVrSxxT0M3QiAA */
  context: {
    room: null,
    token: null,
    serverUrl: null,
    encryption: null,
    callType: CallType.VIDEO,
    participants: [],
    connectionState: ConnectionState.Disconnected,
    error: null,
    externalId: null,
    zero: null,
    viewMode: 'mini',
    callId: null,
    channelId: null,
    externalLobbyUrl: null,
    sdlcLink: null,
    scopeType: null,
    invitedUserId: null,
    conversationId: null,
    artifactMessageId: null,
    targetUserIds: [],
    roomLink: null,
    isChatOpen: false,
    chatMessages: [],
    unreadChatCount: 0,
    activeCalls: [],
    isInitiator: false,
    callStartTime: null,
    isAIAssistantEnabled: false,
    transcriptionAgentLeft: false,
    agentPresent: false,
    isTranscriptionEnabled: true,
    transcriptionToggleNotice: null,
    privacyPopoverOpen: false,
    transcriptionPending: false,
    aiController: null,
    pendingControlRequest: null,
    isAiControlRequested: false,
    voiceAgents: {},
    inviteDialogOpen: false,
    inviteUsers: [],
    inviteSuggestedMessage: '',
    ticketDialogOpen: false,
    ticketTitle: '',
    ticketDescription: '',
    ticketAssignedToName: null,
    ticketBoardId: null,
    // Use native LiveKit flow only if explicitly enabled by React Native app
    // The native app sets window.nativeCallSupported = true to enable this
    isNativeMode: isNativeCallSupported(),
    callDisplayName: null,
    // Permission error state
    permissionError: {
      type: null,
      dismissed: false,
    },
    pushToTalkState: 'idle',
    isCallChatOpen: false,
    unreadCallChatCount: 0,
    backgroundEffect: loadBackgroundEffect(),
    hostControls: DEFAULT_HOST_CONTROLS,
    callUrlOverrides: null,
    joinMediaOverrides: null,
    isCallWindowMode: false,
    callWindowHandoffId: null,
    callUrlOverridesApproved: false,
    callHostUserIdHint: null,
  },
  id: 'roomMachine',
  on: {
    UPDATE_ACTIVE_CALLS: {
      actions: [
        assign({
          activeCalls: ({ event }) => (event.type === 'UPDATE_ACTIVE_CALLS' ? event.calls : []),
        }),
        'enforceHostControls',
      ],
    },
    HOST_CONTROLS_CHANGED: {
      actions: [
        assign({
          hostControls: ({ event, context }) =>
            event.type === 'HOST_CONTROLS_CHANGED' ? event.hostControls : context.hostControls,
        }),
        'enforceHostControls',
      ],
    },
  },
  initial: 'idle',
  states: {
    idle: {
      entry: [
        ({ context }): void => {
          logRoomMachineEvent(context.externalId ?? context.callId, 'idle_state_entered');
        },
      ],
      on: {
        CONNECT: {
          target: 'connecting',
          actions: ['storeConnectionParams', 'storeCallWindowHandoff', 'createRoom', 'clearError'],
        },
        // The main window (re)loaded while a call runs in the call window.
        ATTACH_CALL_WINDOW: {
          target: 'connected',
          actions: [
            ({ event }): void => {
              logRoomMachineEvent(event.status.externalId, 'call_window_attached', {
                handoffId: event.status.handoffId,
              });
            },
            'mirrorCallWindowStatus',
          ],
        },
        INITIATE_CALL: {
          target: 'initiating',
          actions: assign({
            channelId: ({ event }) =>
              event.type === 'INITIATE_CALL' ? (event.channelId ?? null) : null,
            scopeType: ({ event }) =>
              event.type === 'INITIATE_CALL' ? (event.scopeType ?? null) : null,
            callType: ({ event }) =>
              event.type === 'INITIATE_CALL' ? event.callType : CallType.VIDEO,
            targetUserIds: ({ event }) =>
              event.type === 'INITIATE_CALL' ? event.targetUserIds || [] : [],
            zero: ({ event }) => (event.type === 'INITIATE_CALL' ? event.zero : null),
            callDisplayName: ({ event }) =>
              event.type === 'INITIATE_CALL' ? (event.callDisplayName ?? null) : null,
            viewMode: ({ event }) =>
              event.type === 'INITIATE_CALL' && event.viewMode ? event.viewMode : ('mini' as const),
            conversationId: ({ event }) =>
              event.type === 'INITIATE_CALL' ? (event.conversationId ?? null) : null,
            artifactMessageId: ({ event }) =>
              event.type === 'INITIATE_CALL' ? (event.artifactMessageId ?? null) : null,
            sdlcLink: ({ event }) =>
              event.type === 'INITIATE_CALL' ? (event.sdlcLink ?? null) : null,
            callUrlOverrides: ({ event }) =>
              event.type === 'INITIATE_CALL' ? (event.callUrlOverrides ?? null) : null,
            isInitiator: () => true,
            isCallWindowMode: () => shouldUseCallWindow(),
            callWindowHandoffId: () => null,
          }),
        },
        JOIN_CALL: {
          target: 'joining',
          actions: [
            ({ event }): void => {
              const callId = event.type === 'JOIN_CALL' ? event.callId : null;
              logRoomMachineEvent(callId, 'join_call_received');
            },
            assign({
              callId: ({ event }) => (event.type === 'JOIN_CALL' ? event.callId : null),
              zero: ({ event }) => (event.type === 'JOIN_CALL' ? (event.zero ?? null) : null),
              viewMode: ({ event }) =>
                event.type === 'JOIN_CALL' && event.viewMode ? event.viewMode : ('mini' as const),
              callUrlOverrides: ({ event }) =>
                event.type === 'JOIN_CALL' ? (event.callUrlOverrides ?? null) : null,
              externalLobbyUrl: ({ event }) =>
                event.type === 'JOIN_CALL' ? (event.externalLobbyUrl ?? null) : null,
              joinMediaOverrides: ({ event }) =>
                event.type === 'JOIN_CALL' ? (event.joinMediaOverrides ?? null) : null,
              isInitiator: () => false,
              isCallWindowMode: () => shouldUseCallWindow(),
              callWindowHandoffId: () => null,
            }),
          ],
        },
      },
    },
    initiating: {
      entry: [
        'prepareCallWindowIfNeeded',
        // Send CALL_INITIATING to native app before API call (only if native calls are enabled)
        ({ context }): void => {
          if (isNativeCallSupported() && reactNativeBridge.isAvailable()) {
            const payload: {
              channelId?: string;
              scopeType?: string | null;
              callType?: CallType;
            } = {
              callType: context.callType,
            };
            if (context.channelId) {
              payload.channelId = context.channelId;
            }
            // Use scopeType from context (already set from INITIATE_CALL event)
            if (context.scopeType) {
              payload.scopeType = context.scopeType;
            }
            reactNativeBridge.send('CALL_INITIATING', payload);
          } else {
            logRoomMachineEvent(
              context.externalId ?? context.callId,
              'native_call_initiating_skipped',
              {
                reason: 'native_calls_not_supported',
              },
            );
          }
        },
      ],
      on: {
        // Handle early disconnects from native during API call phase
        NATIVE_DISCONNECTED: {
          target: 'failed',
          actions: assign({
            error: () => 'Call setup was interrupted',
          }),
        },
        DISCONNECT: {
          target: 'disconnecting',
        },
      },
      invoke: {
        src: 'createCallEntry',
        input: ({ context }) => {
          const input: {
            channelId?: string;
            callType: CallType;
            targetUserIds?: string[];
            conversationId?: string;
            artifactMessageId?: string;
            sdlcLink?: SdlcCallLink;
          } = {
            callType: context.callType,
          };
          if (context.channelId) {
            input.channelId = context.channelId;
          }
          if (context.targetUserIds && context.targetUserIds.length > 0) {
            input.targetUserIds = context.targetUserIds;
          }
          if (context.conversationId) {
            input.conversationId = context.conversationId;
          }
          if (context.artifactMessageId) {
            input.artifactMessageId = context.artifactMessageId;
          }
          if (context.sdlcLink) {
            input.sdlcLink = context.sdlcLink;
          }
          return input;
        },
        onDone: [
          {
            guard: ({ event }): boolean => event.output.pending === true,
            target: 'idle',
            actions: ['cancelPreparedCallWindowIfNeeded', 'showRequestingAdmissionToast'],
          },
          {
            target: 'connecting',
            actions: [
              assign({
                externalId: ({ event }) => event.output.externalId ?? null,
                token: ({ event }) => event.output.token ?? null,
                serverUrl: ({ event }) => event.output.livekitUrl ?? null,
                encryption: ({ event }) => event.output.encryption ?? null,
                callType: ({ event, context }) => event.output.callType ?? context.callType,
                roomLink: ({ event }) => event.output.roomLink ?? null,
                channelId: ({ event }) => event.output.channelId ?? null,
                targetUserIds: ({ event }) => event.output.targetUserIds || [],
                scopeType: ({ event }) => event.output.scopeType ?? null,
              }),
              'createRoom',
              'clearError',
            ],
          },
        ],
        onError: {
          target: 'failed',
          actions: assign({
            error: ({ event }) =>
              event.error instanceof Error ? event.error.message : 'Failed to initiate call',
          }),
        },
      },
    },
    joining: {
      entry: [
        'prepareCallWindowIfNeeded',
        // Send CALL_INITIATING to native app for incoming call overlay (only if native calls are enabled)
        ({ context }): void => {
          logRoomMachineEvent(context.externalId ?? context.callId, 'joining_state_entered', {
            isNativeCallSupported: isNativeCallSupported(),
          });
          if (isNativeCallSupported() && reactNativeBridge.isAvailable()) {
            // Find the call being joined to get its type and channel
            const call = context.activeCalls.find(c => c.externalId === context.callId);
            const payload: { channelId?: string; callType?: CallType } = {
              callType: call?.callType ?? CallType.AUDIO,
            };
            if (call?.channelId) {
              payload.channelId = call.channelId;
            }
            reactNativeBridge.send('CALL_INITIATING', payload);
          }
        },
      ],
      invoke: {
        src: 'joinCall',
        input: ({ context }) => ({
          callId: context.callId || '',
        }),
        onDone: [
          {
            guard: ({ event }): boolean => event.output.pending === true,
            target: 'idle',
            actions: ['cancelPreparedCallWindowIfNeeded', 'showRequestingAdmissionToast'],
          },
          {
            target: 'connecting',
            actions: [
              assign({
                externalId: ({ event }) => event.output.externalId ?? null,
                token: ({ event }) => event.output.token ?? null,
                serverUrl: ({ event }) => event.output.livekitUrl ?? null,
                encryption: ({ event }) => event.output.encryption ?? null,
                callId: ({ event }) => event.output.callId ?? null,
                roomLink: ({ event }) => event.output.roomLink ?? null,
                channelId: ({ event }) => event.output.channelId || null,
                scopeType: ({ event }) => event.output.scopeType ?? null,
              }),
              'createRoom',
              'clearError',
            ],
          },
        ],
        onError: [
          {
            // Not a failure to report — the call is simply not one this
            // workspace can see, and the lobby takes it from here. Guarded on
            // the invite URL so only link-borne joins open one: an in-app join
            // button hitting 404 means the call ended, and that belongs in a
            // toast rather than a tab.
            guard: ({ context, event }): boolean =>
              Boolean(context.externalLobbyUrl) &&
              [403, 404].includes(apiErrorStatus(event.error) ?? 0),
            target: 'failed',
            actions: [
              ({ context }): void => {
                logRoomMachineEvent(context.callId, 'join_call_routed_to_external_lobby');
              },
              assign({
                error: () => 'Call is not in this workspace',
              }),
              'routeToExternalCallLobby',
            ],
          },
          {
            target: 'failed',
            actions: [
              assign({
                error: ({ event }) =>
                  event.error instanceof Error ? event.error.message : 'Failed to join call',
              }),
              'showJoinCallErrorToast',
            ],
          },
        ],
      },
      on: {
        DISCONNECT: {
          target: 'disconnecting',
        },
      },
    },
    connecting: {
      entry: assign({
        callStartTime: () => Date.now(), // Start tracking join time
      }),
      invoke: {
        src: 'connectToRoom',
        input: ({ context }) => ({
          room: context.room!,
          token: context.token!,
          serverUrl: context.serverUrl!,
          encryption: context.encryption,
          callType: context.callType,
          externalId: context.externalId || '',
          ...(context.roomLink && { roomLink: context.roomLink }),
          isNativeMode: isNativeCallSupported(), // Check dynamically - context.isNativeMode is stale from module init
          channelId: context.channelId,
          conversationId: context.conversationId,
          callDisplayName: context.callDisplayName,
          scopeType: context.scopeType,
          callWindowHandoff: context.isCallWindowMode ? buildCallWindowHandoff(context) : null,
        }),
        onDone: {
          target: 'connected',
          actions: assign({
            callWindowHandoffId: ({ event, context }) =>
              (event.output as { callWindowHandoffId?: number } | undefined)?.callWindowHandoffId ??
              context.callWindowHandoffId,
          }),
        },
        onError: {
          target: 'idle',
          actions: [
            ({ context, event }): void => {
              if (!context.isCallWindowMode) return;
              logger.error(Event.LIVEKIT_ROOM_EVENT, {
                callId: context.externalId,
                eventName: 'call_window_connect_failed',
                error: event.error instanceof Error ? event.error.message : String(event.error),
              });
              // Gave up waiting (e.g. the timeout): the call window may still
              // connect later, so tell it to leave rather than leave a call
              // running there that this window no longer shows.
              sendCallWindowCommand({ type: 'DISCONNECT' });
            },
            'showCallWindowErrorToast',
            'cleanupRoom',
            'clearContext',
            assign({
              error: ({ event }) =>
                event.error instanceof Error ? event.error.message : 'Failed to connect',
            }),
          ],
        },
      },
      on: {
        DISCONNECT: {
          target: 'disconnecting',
        },
      },
    },
    connected: {
      initial: 'determineMode',
      states: {
        determineMode: {
          always: [
            {
              guard: ({ context }): boolean => context.isCallWindowMode,
              target: 'windowMode',
            },
            {
              guard: ({ context }): boolean => context.isNativeMode,
              target: 'nativeMode',
            },
            {
              target: 'webMode',
            },
          ],
        },
        nativeMode: {
          entry: ({ context }): void => {
            logRoomMachineEvent(
              context.externalId ?? context.callId,
              'connected_native_mode_entered',
            );
          },
          invoke: {
            src: 'nativeBridgeEventListener',
            input: ({ context }) => ({
              callId: context.externalId ?? context.callId,
            }),
          },
        },
        // The call runs in the call window. Media controls are forwarded to it;
        // anything that needs the call UI brings the window forward instead.
        windowMode: {
          entry: [
            ({ context }): void => {
              logRoomMachineEvent(
                context.externalId ?? context.callId,
                'connected_call_window_mode_entered',
                { handoffId: context.callWindowHandoffId },
              );
            },
            // The full call view is the call window. Here the call is never
            // "full", so nothing in this window hides itself to make room.
            assign({ viewMode: 'mini' as const }),
          ],
          invoke: {
            src: 'callWindowEventListener',
            input: ({ context }) => ({ handoffId: context.callWindowHandoffId }),
          },
          on: {
            CALL_WINDOW_STATUS: [
              {
                guard: ({ event }): boolean => event.status.phase === 'ended',
                target: '#roomMachine.idle',
                actions: [
                  ({ context }): void => {
                    logRoomMachineEvent(
                      context.externalId ?? context.callId,
                      'call_window_ended_transition_to_idle',
                    );
                  },
                  // The call window may be hidden by now (it is parked when its
                  // call ends), so a failure it hit is shown here.
                  ({ event }): void => {
                    if (event.status.error) toast.error(event.status.error, { duration: 5000 });
                  },
                  'clearContext',
                ],
              },
              { actions: 'mirrorCallWindowStatus' },
            ],
            TOGGLE_MIC: { actions: () => sendCallWindowCommand({ type: 'TOGGLE_MIC' }) },
            TOGGLE_CAMERA: { actions: () => sendCallWindowCommand({ type: 'TOGGLE_CAMERA' }) },
            TOGGLE_CALL_CHAT: {
              actions: (): void => {
                sendCallWindowCommand({ type: 'TOGGLE_CALL_CHAT' });
                focusCallWindow();
              },
            },
            // Screen capture needs a gesture in the window that asks for it.
            TOGGLE_SCREEN_SHARE: { actions: () => focusCallWindow() },
            TOGGLE_VIEW: { actions: () => focusCallWindow() },
            TOGGLE_CHAT: { actions: () => focusCallWindow() },
            // Held keys do not survive a hop between windows.
            PUSH_TO_TALK_START: {},
            PUSH_TO_TALK_END: {},
          },
        },
        webMode: {
          invoke: {
            src: 'roomEventListener',
            input: ({ context }) => ({
              room: context.room!,
              callId: context.externalId || 'unknown',
            }),
          },
        },
      },
      entry: [
        'enableLocalTracks',
        'updateParticipants',
        assign({
          callStartTime: ({ context }) =>
            context.isCallWindowMode && context.callStartTime ? context.callStartTime : Date.now(),
        }),
        // Play sound when successfully joined the call (the call window plays its own)
        ({ context }): void => {
          if (context.isCallWindowMode) return;
          playAudio(AUDIO_PATHS.CALL_JOIN);
        },
      ],
      on: {
        DISCONNECT: {
          target: 'disconnecting',
          actions: ({ context, event }): void => {
            logRoomMachineEvent(context.externalId ?? context.callId, 'disconnect_event_received', {
              endForAll: event.type === 'DISCONNECT' ? (event.endForAll ?? false) : false,
              stack: new Error().stack,
            });
          },
        },
        TOGGLE_MIC: {
          actions: ({ context }) => {
            if (isHostControlTurnedOffForLocal(context, 'turnOffAudio')) return;

            if (context.isNativeMode) {
              // Get current state from participants
              const localParticipant = context.participants.find(p => p.isLocal);
              const currentState = localParticipant?.isMicrophoneEnabled ?? false;
              reactNativeBridge.livekitToggleMic(!currentState);
            } else if (context.room) {
              const currentState = context.room.localParticipant.isMicrophoneEnabled;
              void context.room.localParticipant.setMicrophoneEnabled(!currentState);
            }
          },
        },
        PUSH_TO_TALK_START: {
          actions: [
            assign({
              pushToTalkState: ({ context }) => {
                if (isHostControlTurnedOffForLocal(context, 'turnOffAudio')) return 'idle';

                // Only activate push-to-talk if currently muted
                const isCurrentlyMuted = context.isNativeMode
                  ? !(context.participants.find(p => p.isLocal)?.isMicrophoneEnabled ?? false)
                  : !(context.room?.localParticipant.isMicrophoneEnabled ?? false);
                return isCurrentlyMuted ? 'active' : 'idle';
              },
            }),
            ({ context }) => {
              if (isHostControlTurnedOffForLocal(context, 'turnOffAudio')) return;

              // Only unmute if currently muted
              const isCurrentlyMuted = context.isNativeMode
                ? !(context.participants.find(p => p.isLocal)?.isMicrophoneEnabled ?? false)
                : !(context.room?.localParticipant.isMicrophoneEnabled ?? false);

              if (isCurrentlyMuted) {
                if (context.isNativeMode) {
                  reactNativeBridge.livekitToggleMic(true);
                } else if (context.room) {
                  void context.room.localParticipant.setMicrophoneEnabled(true);
                }
              }
            },
          ],
        },
        PUSH_TO_TALK_END: {
          actions: [
            assign({
              pushToTalkState: () => 'idle',
            }),
            ({ context }) => {
              // Always mute since push-to-talk can only be triggered when muted
              if (context.isNativeMode) {
                reactNativeBridge.livekitToggleMic(false);
              } else if (context.room) {
                void context.room.localParticipant.setMicrophoneEnabled(false);
              }
            },
          ],
        },
        TOGGLE_CAMERA: {
          actions: ({ context }) => {
            if (isHostControlTurnedOffForLocal(context, 'turnOffCamera')) return;

            if (context.isNativeMode) {
              const localParticipant = context.participants.find(p => p.isLocal);
              const currentState = localParticipant?.isCameraEnabled ?? false;
              reactNativeBridge.livekitToggleCamera(!currentState);
            } else if (context.room) {
              const currentState = context.room.localParticipant.isCameraEnabled;
              void context.room.localParticipant.setCameraEnabled(!currentState);
            }
          },
        },
        SET_BACKGROUND_EFFECT: {
          // Update context first, then persist/apply — assign runs before the actions see context.
          actions: [
            assign({
              backgroundEffect: ({ event }) =>
                event.type === 'SET_BACKGROUND_EFFECT' ? event.effect : NO_BACKGROUND_EFFECT,
            }),
            'persistBackgroundEffect',
            'applyBackgroundEffect',
          ],
        },
        TOGGLE_SCREEN_SHARE: {
          actions: ({ context }): void => {
            if (isHostControlTurnedOffForLocal(context, 'turnOffScreenShare')) return;

            if (context.isNativeMode) {
              // Get current state from participants
              const localParticipant = context.participants.find(p => p.isLocal);
              const currentState = localParticipant?.isScreenShareEnabled ?? false;
              reactNativeBridge.livekitToggleScreenShare(!currentState);
            } else if (context.room) {
              const currentState = context.room.localParticipant.isScreenShareEnabled;
              const { screenShareQuality } = getCallMediaQualitySettings();
              const quality = CALL_MEDIA_QUALITY_CONFIG[screenShareQuality];
              void context.room.localParticipant
                .setScreenShareEnabled(!currentState, {
                  resolution: {
                    width: quality.width,
                    height: quality.height,
                    frameRate: quality.frameRate,
                  },
                })
                .catch((error: Error) => {
                  // User cancelled or error occurred
                  logRoomMachineEvent(
                    context.externalId ?? context.callId,
                    'screen_share_toggle_failed',
                    {
                      error: error.message,
                    },
                  );
                });
            }
          },
        },
        TOGGLE_VIEW: {
          actions: assign({
            viewMode: ({ context }) => (context.viewMode === 'mini' ? 'full' : 'mini'),
          }),
        },
        TOGGLE_CHAT: {
          actions: assign({
            isChatOpen: ({ context }) => !context.isChatOpen,
            unreadChatCount: ({ context }) => (!context.isChatOpen ? 0 : context.unreadChatCount),
          }),
        },
        TOGGLE_CALL_CHAT: {
          actions: assign({
            isCallChatOpen: ({ context }) => !context.isCallChatOpen,
            unreadCallChatCount: ({ context }) =>
              !context.isCallChatOpen ? 0 : context.unreadCallChatCount,
          }),
        },
        INCREMENT_UNREAD_CALL_CHAT: {
          actions: assign({
            unreadCallChatCount: ({ context }) => context.unreadCallChatCount + 1,
          }),
        },
        TOGGLE_AI_ASSISTANT: {
          actions: [
            assign({
              isAIAssistantEnabled: ({ context }) => !context.isAIAssistantEnabled,
            }),
            ({ context }): void => {
              if (context.room) {
                const enabled = context.isAIAssistantEnabled;
                // Send data message to LiveKit room to notify Python agent
                void context.room.localParticipant.publishData(
                  new TextEncoder().encode(
                    JSON.stringify({
                      type: 'ai_voice_toggle',
                      enabled,
                      participantId: context.room.localParticipant.identity,
                      participantName: context.room.localParticipant.name,
                    }),
                  ),
                  { reliable: true },
                );
              }
            },
          ],
        },
        TRANSCRIPTION_AGENT_LEFT: {
          actions: assign({
            transcriptionAgentLeft: () => true,
            agentPresent: () => false,
          }),
        },
        // Positive presence signal from LiveKit participant events. When the agent is back,
        // clear the "agent left" warning too — it's stale.
        AGENT_PRESENCE_CHANGED: {
          actions: assign({
            agentPresent: ({ event }) => event.present,
            transcriptionAgentLeft: ({ event, context }) =>
              event.present ? false : context.transcriptionAgentLeft,
          }),
        },
        DISMISS_AGENT_LEFT_WARNING: {
          actions: assign({
            transcriptionAgentLeft: () => false,
          }),
        },
        // Host kill-switch (COMMAND ONLY): request the change from the agent and mark it
        // pending. We do NOT flip the local privacy state here — the client reflects the
        // agent's authoritative `transcription_state` confirmation instead, so the UI can
        // never show "off" while the agent may still be capturing (e.g. if the publish
        // fails or the agent rejects the command).
        TOGGLE_TRANSCRIPTION: {
          actions: [
            assign({
              transcriptionPending: () => true,
            }),
            ({ context }): void => {
              if (!context.room) return;
              const desired = !context.isTranscriptionEnabled;
              void context.room.localParticipant.publishData(
                new TextEncoder().encode(
                  JSON.stringify({
                    type: 'transcription_toggle',
                    enabled: desired,
                    at: Date.now(),
                    participantId: context.room.localParticipant.identity,
                    participantName: context.room.localParticipant.name,
                  }),
                ),
                { reliable: true, topic: AI_DATA_TOPIC },
              );
            },
          ],
        },
        // Agent's authoritative confirmation: reflect the real state + clear pending.
        // Peers get the toast; the host's own toast/undo is handled by useTranscriptionHostToast.
        TRANSCRIPTION_CONFIRMED: {
          actions: assign({
            isTranscriptionEnabled: ({ event }) => event.enabled,
            // An authoritative message from the agent proves it is present.
            agentPresent: () => true,
            isAIAssistantEnabled: ({ event, context }) =>
              event.enabled ? context.isAIAssistantEnabled : false,
            transcriptionPending: () => false,
            transcriptionToggleNotice: ({ event }) => ({
              enabled: event.enabled,
              byName: 'The host',
            }),
          }),
        },
        // No confirmation arrived — clear pending; the privacy state is left unchanged
        // (never optimistically flipped), so the UI keeps the last confirmed state.
        TRANSCRIPTION_TIMEOUT: {
          actions: assign({
            transcriptionPending: () => false,
          }),
        },
        DISMISS_TRANSCRIPTION_NOTICE: {
          actions: assign({
            transcriptionToggleNotice: () => null,
          }),
        },
        SET_PRIVACY_POPOVER: {
          actions: assign({
            privacyPopoverOpen: ({ event }) => event.open,
          }),
        },
        // Silent late-joiner sync from room metadata (no toast; idempotent for peers
        // who already reflected the live data-channel toggle).
        SYNC_TRANSCRIPTION_STATE: {
          actions: assign({
            isTranscriptionEnabled: ({ event }) => event.enabled,
            isAIAssistantEnabled: ({ event, context }) =>
              event.enabled ? context.isAIAssistantEnabled : false,
          }),
        },
        AI_CONTROLLER_CHANGED: {
          actions: assign({
            aiController: ({ event }) =>
              event.controller && event.controllerName
                ? { id: event.controller, name: event.controllerName }
                : null,
            // Clear pending request for everyone when controller changes
            pendingControlRequest: () => null,
            // Clear pending request flag if local user became the controller
            isAiControlRequested: ({ event, context }) => {
              if (
                event.controller &&
                context.room &&
                event.controller === context.room.localParticipant.identity
              ) {
                return false;
              }
              return context.isAiControlRequested;
            },
          }),
        },
        VOICE_AGENT_CONTROLLER: {
          actions: assign({
            voiceAgents: ({ context, event }) =>
              patchVoiceAgent(context.voiceAgents, event.agent, {
                controller: event.controller,
                request: null,
              }),
          }),
        },
        VOICE_AGENT_STATUS: {
          actions: assign({
            voiceAgents: ({ context, event }) =>
              patchVoiceAgent(context.voiceAgents, event.agent, { status: event.status }),
          }),
        },
        // What it showed (who had control, its work) went with it: one that joins again announces its own.
        VOICE_AGENT_LEFT: {
          actions: assign({
            voiceAgents: ({ context, event }) => {
              const { [event.agent]: _left, ...rest } = context.voiceAgents;
              return rest;
            },
          }),
        },
        VOICE_AGENT_REQUEST: {
          actions: assign({
            voiceAgents: ({ context, event }) =>
              patchVoiceAgent(context.voiceAgents, event.agent, { request: event.request }),
          }),
        },
        // Sends Xyne AI's control messages, naming the voice agent they're for.
        VOICE_AGENT_COMMAND: {
          actions: [
            ({ context, event, self }): void => {
              const me = context.room?.localParticipant;
              if (!me) return;
              const request = context.voiceAgents[event.agent]?.request;
              const message = {
                talk: { type: 'ai_voice_toggle', enabled: true },
                stop: { type: 'ai_voice_toggle', enabled: false },
                // Field names are the protocol's (python-agent, packages/shared/src/ai/parser.ts).
                ask: {
                  type: 'ai_control_request',
                  // eslint-disable-next-line @typescript-eslint/naming-convention
                  requester_id: me.identity,
                  // eslint-disable-next-line @typescript-eslint/naming-convention
                  requester_name: me.name || me.identity,
                },
                approve: request && {
                  type: 'ai_control_transfer',
                  // eslint-disable-next-line @typescript-eslint/naming-convention
                  new_controller_id: request.requesterId,
                  // eslint-disable-next-line @typescript-eslint/naming-convention
                  new_controller_name: request.requesterName,
                },
                deny: request && {
                  type: 'ai_control_request_denied',
                  // eslint-disable-next-line @typescript-eslint/naming-convention
                  requester_id: request.requesterId,
                },
              }[event.command];
              if (!message) return;
              void me.publishData(
                new TextEncoder().encode(JSON.stringify({ ...message, agent: event.agent })),
                {
                  reliable: true,
                },
              );
              // The data message is end-to-end encrypted: the other browsers read it (a request,
              // its answer), a keyless agent can't. The backend sends the agent its control.
              // The room's name is the call's external id: set by starting a call and by joining one
              // (callId is only set by joining).
              const callId = context.externalId ?? context.callId;
              if (!callId || event.command === 'deny') return;
              const { agent, command } = event;
              callService
                .sendColleagueControl(callId, {
                  agent,
                  command,
                  ...(command === 'approve' && request && { newControllerId: request.requesterId }),
                })
                .catch((error: unknown) => {
                  logger.error(Event.LIVEKIT_ROOM_EVENT, {
                    eventName: 'colleague_control_failed',
                    command,
                    error: error instanceof Error ? error.message : String(error),
                  });
                  // The colleague didn't get it: say so, and keep the request to approve again.
                  toast.error(
                    {
                      talk: 'Could not hand Xyne Colleague control',
                      stop: 'Could not stop Xyne Colleague: it may still be listening',
                      ask: 'Could not ask for control of Xyne Colleague',
                      approve: 'Could not hand over control of Xyne Colleague',
                    }[command],
                  );
                  if (command === 'approve' && request) {
                    self.send({ type: 'VOICE_AGENT_REQUEST', agent, request });
                  }
                });
            },
            assign({
              voiceAgents: ({ context, event }) => {
                const me = context.room?.localParticipant;
                // Senders don't receive their own data: mirror the request locally.
                const request =
                  event.command === 'ask' && me
                    ? { requesterId: me.identity, requesterName: me.name || me.identity }
                    : event.command === 'approve' || event.command === 'deny'
                      ? null
                      : (context.voiceAgents[event.agent]?.request ?? null);
                return patchVoiceAgent(context.voiceAgents, event.agent, { request });
              },
            }),
          ],
        },
        AI_CONTROL_REQUEST: {
          actions: assign({
            pendingControlRequest: ({ event }) => ({
              requesterId: event.requesterId,
              requesterName: event.requesterName,
            }),
            // Set isAiControlRequested if the requester is the local user
            isAiControlRequested: ({ event, context }) => {
              if (context.room && event.requesterId === context.room.localParticipant.identity) {
                return true;
              }
              return context.isAiControlRequested;
            },
          }),
        },
        AI_CONTROL_REQUEST_PENDING: {
          actions: assign({
            pendingControlRequest: ({ event }) => ({
              requesterId: event.requesterId,
              requesterName: event.requesterName,
            }),
            // Set isAiControlRequested if the requester is the local user
            isAiControlRequested: ({ event, context }) => {
              if (context.room && event.requesterId === context.room.localParticipant.identity) {
                return true;
              }
              return context.isAiControlRequested;
            },
          }),
        },
        AI_CONTROL_REQUEST_SENT: {
          actions: assign({
            isAiControlRequested: () => true,
          }),
        },
        APPROVE_CONTROL_REQUEST: {
          actions: [
            ({ context }): void => {
              if (context.room && context.pendingControlRequest) {
                const payload = {
                  type: 'ai_control_transfer',
                  // eslint-disable-next-line @typescript-eslint/naming-convention
                  new_controller_id: context.pendingControlRequest.requesterId,
                  // eslint-disable-next-line @typescript-eslint/naming-convention
                  new_controller_name: context.pendingControlRequest.requesterName,
                };
                void context.room.localParticipant.publishData(
                  new TextEncoder().encode(JSON.stringify(payload)),
                  { reliable: true },
                );
              }
            },
            assign({
              pendingControlRequest: null,
              isAiControlRequested: () => false,
            }),
          ],
        },
        DENY_CONTROL_REQUEST: {
          actions: [
            ({ context }): void => {
              // Broadcast denial to ALL participants so everyone clears their pending state
              if (context.room && context.pendingControlRequest) {
                const payload = {
                  type: 'ai_control_request_denied',
                  requester_id: context.pendingControlRequest.requesterId,
                };
                void context.room.localParticipant.publishData(
                  new TextEncoder().encode(JSON.stringify(payload)),
                  { reliable: true },
                );
              }
            },
            assign({
              isAiControlRequested: () => false,
              pendingControlRequest: null,
            }),
          ],
        },
        AI_CONTROL_REQUEST_DENIED: {
          actions: assign({
            isAiControlRequested: () => false,
            pendingControlRequest: null,
          }),
        },
        AI_INVITE_ACTION: {
          actions: assign({
            inviteDialogOpen: true,
            inviteUsers: ({ event }) => event.users,
            inviteSuggestedMessage: ({ event }) => event.suggestedMessage,
          }),
        },
        CLOSE_INVITE_DIALOG: {
          actions: assign({
            inviteDialogOpen: false,
            inviteUsers: [],
            inviteSuggestedMessage: '',
          }),
        },
        SEND_INVITE: {
          actions: assign({
            inviteDialogOpen: false,
            inviteUsers: [],
            inviteSuggestedMessage: '',
          }),
        },
        AI_CREATE_TICKET_ACTION: {
          actions: assign({
            ticketDialogOpen: true,
            ticketTitle: ({ event }) => event.title,
            ticketDescription: ({ event }) => event.description,
            ticketAssignedToName: ({ event }) => event.assignedToName || null,
            ticketBoardId: ({ event }) => event.boardId || null,
          }),
        },
        CLOSE_TICKET_DIALOG: {
          actions: assign({
            ticketDialogOpen: false,
            ticketTitle: '',
            ticketDescription: '',
            ticketAssignedToName: null,
            ticketBoardId: null,
          }),
        },
        TICKET_CREATED: {
          actions: assign({
            ticketDialogOpen: false,
            ticketTitle: '',
            ticketDescription: '',
            ticketAssignedToName: null,
            ticketBoardId: null,
          }),
        },
        ADD_CHAT_MESSAGE: {
          actions: assign({
            chatMessages: ({ context, event }) => [...context.chatMessages, event.message],
            unreadChatCount: ({ context, event }) => {
              // Only increment unread count if chat is closed and message is not from local user
              if (!context.isChatOpen && !event.message.isLocal) {
                return context.unreadChatCount + 1;
              }
              return context.unreadChatCount;
            },
          }),
        },
        CONNECTION_STATE_CHANGED: [
          {
            guard: ({ event }): boolean =>
              event.type === 'CONNECTION_STATE_CHANGED' &&
              event.state === ConnectionState.Disconnected &&
              event.disconnectReason === DisconnectReason.PARTICIPANT_REMOVED,
            target: 'disconnecting',
            actions: [
              'updateConnectionState',
              (): void => {
                toast.info('Call ended', {
                  description: 'The host has ended the call for you',
                  duration: 5000,
                });
              },
            ],
          },
          {
            // User switched to this call from another device/tab - evicted silently, no toast
            guard: ({ event }): boolean =>
              event.type === 'CONNECTION_STATE_CHANGED' &&
              event.state === ConnectionState.Disconnected &&
              event.disconnectReason === DisconnectReason.DUPLICATE_IDENTITY,
            target: 'disconnecting',
            actions: ['updateConnectionState'],
          },
          {
            // Any other disconnect (network outage, server shutdown, room deleted).
            // LiveKit only emits Disconnected once its own retries are exhausted, so
            // the call is really over - staying here left the UI showing a dead call.
            guard: ({ event }): boolean =>
              event.type === 'CONNECTION_STATE_CHANGED' &&
              event.state === ConnectionState.Disconnected,
            target: 'disconnecting',
            actions: ['updateConnectionState', 'showDisconnectedToast'],
          },
          {
            // Connecting/Reconnecting - LiveKit is still retrying, keep the call up.
            actions: ['updateConnectionState'],
          },
        ],
        PARTICIPANTS_CHANGED: {
          actions: 'updateParticipants',
        },
        TRACK_SUBSCRIBED: {
          actions: 'updateParticipants',
        },
        TRACK_UNSUBSCRIBED: {
          actions: 'updateParticipants',
        },
        LOCAL_TRACK_PUBLISHED: {
          // Re-apply the background effect when the camera track (re)publishes: join,
          // re-enable, or device switch (which republishes a fresh track, dropping the processor).
          actions: ['updateParticipants', 'enforceHostControls', 'applyBackgroundEffect'],
        },
        LOCAL_TRACK_UNPUBLISHED: {
          actions: 'updateParticipants',
        },
        ERROR: {
          actions: 'setError',
        },
        PERMISSION_ERROR: {
          actions: ['setPermissionError', 'showPermissionErrorToast'],
        },
        DISMISS_PERMISSION_ERROR: {
          actions: 'dismissPermissionError',
        },
        // Native mode events
        NATIVE_CONNECTION_STATE: [
          {
            // When native reports disconnected, transition to idle and cleanup
            guard: ({ event }): boolean =>
              event.type === 'NATIVE_CONNECTION_STATE' && event.state === 'disconnected',
            target: 'idle',
            actions: [
              ({ context }): void => {
                logRoomMachineEvent(
                  context.externalId ?? context.callId,
                  'native_disconnected_transition_to_idle',
                );
              },
              'clearContext',
            ],
          },
          {
            // For other states (connecting, connected, reconnecting), just update context
            actions: assign({
              connectionState: ({ event }) => {
                if (event.type !== 'NATIVE_CONNECTION_STATE') return ConnectionState.Disconnected;
                const stateMap: Record<string, ConnectionState> = {
                  disconnected: ConnectionState.Disconnected,
                  connecting: ConnectionState.Connecting,
                  connected: ConnectionState.Connected,
                  reconnecting: ConnectionState.Reconnecting,
                };
                return stateMap[event.state] ?? ConnectionState.Disconnected;
              },
            }),
          },
        ],
        NATIVE_PARTICIPANTS_CHANGED: {
          actions: assign({
            participants: ({ event }): ParticipantInfo[] => {
              if (event.type !== 'NATIVE_PARTICIPANTS_CHANGED') return [];
              return event.participants.map(p => ({
                identity: p.identity,
                name: p.name || p.identity,
                isCameraEnabled: p.isCameraEnabled,
                isMicrophoneEnabled: p.isMicrophoneEnabled,
                isScreenShareEnabled: p.isScreenShareEnabled,
                isLocal: p.isLocal,
                participant: null as unknown as Participant, // Not available in native mode
              }));
            },
          }),
        },
        NATIVE_ERROR: {
          actions: assign({
            error: ({ event }) => (event.type === 'NATIVE_ERROR' ? event.error : 'Unknown error'),
          }),
        },
        // Handle native-initiated call end with cleanup
        NATIVE_CALL_ENDED: {
          target: 'idle',
          actions: [
            // Play exit sound
            (): void => {
              playAudio(AUDIO_PATHS.CALL_EXIT);
            },
            'clearContext',
          ],
        },
      },
    },
    disconnecting: {
      entry: [
        ({ context }): void => {
          logRoomMachineEvent(context.externalId ?? context.callId, 'disconnecting_state_entered');
        },
        // Play sound when exiting the call (the call window plays its own)
        ({ context }): void => {
          if (context.isCallWindowMode) return;
          playAudio(AUDIO_PATHS.CALL_EXIT);
        },
      ],
      invoke: {
        src: 'disconnectAndCleanup',
        input: ({ context, event }) => ({
          room: context.room, // May be null in native mode
          externalId: context.externalId,
          zero: context.zero,
          isNativeMode: isNativeCallSupported(), // Check dynamically - context.isNativeMode is stale from module init
          endForAll: event.type === 'DISCONNECT' ? (event.endForAll ?? false) : false,
          isCallWindowMode: context.isCallWindowMode,
          callWindowHandoffId: context.callWindowHandoffId,
        }),
        onDone: {
          target: 'idle',
          actions: [
            ({ context }): void => {
              logRoomMachineEvent(
                context.externalId ?? context.callId,
                'disconnect_cleanup_done_transition_to_idle',
              );
            },
            'clearContext',
          ],
        },
        onError: {
          target: 'idle',
          actions: [
            ({ context, event }): void => {
              logger.error(Event.LIVEKIT_ROOM_EVENT, {
                callId: context.externalId ?? context.callId,
                eventName: 'disconnect_cleanup_actor_failed',
                error: event.error instanceof Error ? event.error.message : String(event.error),
              });
            },
            'clearContext',
            assign({
              error: () => 'Failed to disconnect from room',
            }),
          ],
        },
      },
    },
    failed: {
      entry: [
        // Runs before `always` clears the context, so the mode is still known.
        'cancelPreparedCallWindowIfNeeded',
        // Notify native app of failure so it can show error and reset UI
        ({ context }): void => {
          if (detectReactNativeWebView() && reactNativeBridge.isAvailable()) {
            reactNativeBridge.send('CALL_FAILED', {
              error: context.error || 'Call failed',
            });
          }
        },
      ],
      always: {
        target: 'idle',
        actions: ['clearContext', 'clearError'],
      },
    },
  },
});

// Create the global Room actor instance
export const roomActor = createActor(roomMachine).start();

/**
 * The call has been handed to the desktop call window, which now owns it and
 * keeps it through this window reloading. Before the handoff (initiating,
 * joining) the call, and the call window opened early for it, still belong here.
 */
export const isCallHandedToCallWindow = (
  snapshot: ReturnType<typeof roomActor.getSnapshot>,
): boolean =>
  snapshot.context.isCallWindowMode &&
  (snapshot.matches('connecting') || snapshot.matches('connected'));

/**
 * Join a call from outside the React tree, leaving any call already running.
 *
 * JOIN_CALL is only accepted from `idle`, so a join raised mid-call has to wait
 * out the teardown. Inside the tree that waiting is what useCallJoinOrInitiate
 * does — a pending ref plus an effect on the machine state — which is how the
 * "Switch" button on a call message works. The document-level link handler in
 * App.tsx sits above the providers that hook needs, so it comes through here.
 */
export const joinCallSwitchingIfNeeded = (
  event: Extract<RoomMachineEvent, { type: 'JOIN_CALL' }>,
): void => {
  if (reactNativeBridge.isAvailable()) {
    reactNativeBridge.requestMediaPermissions({
      permissions: ['microphone', 'camera', 'screenShare'],
    });
  }

  if (roomActor.getSnapshot().value === 'idle') {
    roomActor.send(event);
    return;
  }

  // Subscribed before the disconnect is sent, so the transition to idle cannot
  // be missed. Reading `subscription` inside its own callback is safe: this runs
  // only when the machine is not idle, so an implementation that replayed the
  // current state on subscribe would hit the early return first.
  const subscription = roomActor.subscribe(state => {
    if (state.value !== 'idle') return;
    subscription.unsubscribe();
    roomActor.send(event);
  });
  roomActor.send({ type: 'DISCONNECT' });
};

// Expose roomActor on window for debugging in development
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { roomActor: typeof roomActor }).roomActor = roomActor;
}
