import { useEffect, useState, type ReactElement } from 'react';
import {
  CarouselLayout,
  FocusLayout,
  FocusLayoutContainer,
  GridLayout,
  ParticipantTile,
  RoomAudioRenderer,
  RoomContext,
  isTrackReference,
  useTracks,
  type TrackReferenceOrPlaceholder,
} from '@livekit/components-react';
import axios from 'axios';
import { ParticipantKind, Room, RoomEvent, Track, type Participant } from 'livekit-client';
import type { CallEncryptionCredentials } from '@xyne/shared';
import { API_BASE_URL } from '../config';
import {
  applyRoomEncryption,
  attachRoomEncryption,
  createRoomEncryptionOptions,
} from '../utils/callEncryption';
import { endRecording, readEgressParams, startRecording, type EgressParams } from './egress';

/** Start recording this long after joining even if nobody publishes anything yet. */
const START_WITHOUT_TRACKS_MS = 3_000;

type JoinState =
  | { status: 'joining' }
  | { status: 'joined'; room: Room }
  | { status: 'failed'; reason: string };

/**
 * The call key for the egress recording this call. The backend releases it only to egress's
 * own token (recorder grant) while the call is being recorded. Plain axios, not the app's API
 * client: egress has no session, and the client's session and encryption interceptors don't apply.
 */
async function fetchCallKey(
  token: string,
): Promise<{ roomName: string; credentials: CallEncryptionCredentials }> {
  const { data } = await axios.post<{ roomName: string; credentials: CallEncryptionCredentials }>(
    `${API_BASE_URL}/recording-template/call-key`,
    { token },
    { withCredentials: false },
  );
  return data;
}

declare global {
  interface Window {
    /**
     * Set by the Xyne egress before this page's scripts run, for a call keyed by the encryption
     * service: the `{"callId","key"}` the service encrypted to egress's pinned recording key,
     * opened by egress. The backend never holds that key, so it can't answer call-key for it.
     */
    __xyneRecordingCall?: { roomName: string; encryptedKey: string };
  }
}

/**
 * The call key: handed over by egress for a call keyed by the encryption service, otherwise
 * from the backend (a key it derives). openCallKey still checks a handed-over key is this call's.
 */
async function callKey(
  token: string,
): Promise<{ roomName: string; credentials: CallEncryptionCredentials }> {
  const handed = window.__xyneRecordingCall;
  if (handed) {
    return { roomName: handed.roomName, credentials: { encryptedKey: handed.encryptedKey } };
  }
  return fetchCallKey(token);
}

/** Join the call with its key, so every track egress records is decrypted. */
async function joinEncrypted(params: EgressParams): Promise<Room> {
  const { roomName, credentials } = await callKey(params.token);
  const encryption = createRoomEncryptionOptions();
  // Egress records at one fixed size: take every track at full quality.
  const room = new Room({ adaptiveStream: false, dynacast: false, encryption });
  attachRoomEncryption(room, encryption);
  await applyRoomEncryption(room, credentials, roomName);
  await room.connect(params.url, params.token, { autoSubscribe: true });
  return room;
}

/**
 * A person in the call: not the recorder itself (local, hidden egress), another egress, or an
 * agent (the transcription agent has no video and would only be an empty tile). Same rule as
 * the backend's isHumanParticipant.
 */
const isPerson = (p: Participant): boolean =>
  !p.isLocal && !p.isAgent && p.kind !== ParticipantKind.EGRESS && !p.identity.startsWith('agent-');

/** A camera that is actually sending video (published and not turned off). */
const hasVideo = (t: TrackReferenceOrPlaceholder): boolean =>
  isTrackReference(t) && !t.publication.isMuted;

/**
 * What the recording shows: people's video only. Camera-off people get a tile only when nobody
 * has any video, so a voice-only call still shows who is in it.
 *
 * Speaker layout ('speaker-dark', Screen + voice): the newest screen share large with the
 * cameras beside it; without a share, the cameras in a grid. Grid layout ('grid-dark',
 * Audio + video): every screen share and camera in a grid.
 */
function CallLayout({ layout }: { layout: string }): ReactElement {
  const tracks = useTracks(
    [
      { source: Track.Source.ScreenShare, withPlaceholder: false },
      { source: Track.Source.Camera, withPlaceholder: true },
    ],
    { onlySubscribed: false },
  ).filter(t => isPerson(t.participant));
  const screenShares = tracks.filter(t => t.source === Track.Source.ScreenShare && hasVideo(t));
  const cameraTiles = tracks.filter(t => t.source === Track.Source.Camera);
  const liveCameras = cameraTiles.filter(hasVideo);
  const cameras = liveCameras.length > 0 || screenShares.length > 0 ? liveCameras : cameraTiles;
  const focus = layout.startsWith('speaker') ? screenShares[screenShares.length - 1] : undefined;

  if (focus) {
    if (cameras.length === 0) {
      return <FocusLayout trackRef={focus} className='recording-template__full' />;
    }
    return (
      <FocusLayoutContainer className='recording-template__focus'>
        <FocusLayout trackRef={focus} />
        <CarouselLayout tracks={cameras} orientation='vertical'>
          <ParticipantTile />
        </CarouselLayout>
      </FocusLayoutContainer>
    );
  }
  return (
    <GridLayout tracks={layout.startsWith('speaker') ? cameras : [...screenShares, ...cameras]}>
      <ParticipantTile />
    </GridLayout>
  );
}

export default function RecordingTemplateApp(): ReactElement {
  const [state, setState] = useState<JoinState>({ status: 'joining' });

  useEffect(() => {
    const params = readEgressParams();
    if (!params) {
      setState({ status: 'failed', reason: 'Missing egress parameters' });
      return undefined;
    }
    let room: Room | undefined;
    let cancelled = false;
    let fallback: ReturnType<typeof setTimeout> | undefined;

    joinEncrypted(params)
      .then(joined => {
        if (cancelled) {
          void joined.disconnect();
          return;
        }
        room = joined;
        setState({ status: 'joined', room: joined });
        // Start once there is something to record, or after a short wait for a silent call.
        if (joined.remoteParticipants.size > 0) {
          startRecording();
        }
        joined.on(RoomEvent.TrackSubscribed, startRecording);
        fallback = setTimeout(startRecording, START_WITHOUT_TRACKS_MS);
        joined.on(RoomEvent.Disconnected, endRecording);
      })
      .catch((error: unknown) => {
        // Nothing decrypted can be recorded: end the egress rather than record silence.
        const reason = error instanceof Error ? error.message : String(error);
        // eslint-disable-next-line no-console -- the only trace of why, when debugging the page
        console.error(`recording template: could not join the call: ${reason}`);
        setState({ status: 'failed', reason });
        endRecording();
      });

    return (): void => {
      cancelled = true;
      if (fallback) {
        clearTimeout(fallback);
      }
      void room?.disconnect();
    };
  }, []);

  if (state.status !== 'joined') {
    // Visible in egress logs/screenshots only; never part of a successful recording.
    return (
      <div className='recording-template__status'>
        {state.status === 'failed' ? state.reason : ''}
      </div>
    );
  }
  return (
    <RoomContext.Provider value={state.room}>
      <div className='lk-room-container recording-template' data-lk-theme='default'>
        <CallLayout layout={readEgressParams()?.layout ?? 'grid-dark'} />
        <RoomAudioRenderer />
      </div>
    </RoomContext.Provider>
  );
}
