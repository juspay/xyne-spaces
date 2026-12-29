import { useMemo, useState } from 'react';
import { ConnectionQuality, Track } from 'livekit-client';
import { useSelector } from '@xstate/react';
import { useParticipantNetworkQuality } from '../hooks/useParticipantNetworkQuality';
import { Hand, Monitor, ImagePlus, Pin } from 'lucide-react';
import { SignalBars } from '../components/SignalBars';
import { AudioIndicator } from '../components/AudioIndicator';
import { getParticipantPicturePath } from '../callParticipant.utils';
import type { ParticipantInfo } from '../../../machines/roomMachine';
import { roomActor } from '../../../machines/roomMachine';
import { ParticipantAvatar } from '../ParticipantAvatar/ParticipantAvatar';
import { getAvatarColors } from '../ParticipantAvatar/avatarColors';
import { cn } from '../../../utils/classNames';
import { useProfilePictureUrl } from '../../../hooks/useProfilePicture';
import { isScreenShareActive } from '../../../utils/livekitScreenShare';
import { isTranscriptionAgentIdentity, isVoiceAgentIdentity } from '../../../utils/livekitAgent';
import { VoiceAgentTileStatus } from './VoiceAgentTileStatus';
import CompactActionsMenu from '../../ui/CompactActionsMenu';
import { SlashedBot } from '../CallPrivacyIndicator/CallPrivacyIndicator';
import { BackgroundPicker } from '../BackgroundPicker/BackgroundPicker';
import { Popover } from '../../ui/Popover/Popover';

// Import LiveKit's built-in hooks that handle track management with observables
import { VideoTrack } from '@livekit/components-react';
import { useIsSpeaking } from '@livekit/components-react';
import { Button } from '@/components/ui/Button';

interface ParticipantTileProps {
  participant: ParticipantInfo;
  isScreenShare?: boolean | undefined;
  isFocused?: boolean | undefined;
  onClick?: (() => void) | undefined;
  onKeyDown?: ((e: React.KeyboardEvent) => void) | undefined;
  className?: string | undefined;
  avatarSize?: 'small' | 'medium' | 'large' | undefined;
  showScreenShareBadge?: boolean | undefined;
  compact?: boolean | undefined;
  aiController?: { id: string; name: string } | null;
  requestedAiController?: boolean;
  isHandRaised?: boolean | undefined;
  onToggleHandRaise?: (() => void) | undefined;
  /** Shows a hover "Pin" button (top-centre of the tile) that spotlights this participant. */
  onExpand?: (() => void) | undefined;
}

export function ParticipantTile({
  participant,
  isScreenShare = false,
  isFocused = false,
  onClick,
  onKeyDown,
  className = '',
  avatarSize = 'large',
  showScreenShareBadge = false,
  compact = false,
  aiController,
  requestedAiController,
  isHandRaised = false,
  onToggleHandRaise,
  onExpand,
}: ParticipantTileProps): React.ReactElement {
  // Get track publications - these are observables that update automatically
  const cameraPublication = participant.participant?.getTrackPublication(Track.Source.Camera);
  const screenSharePublication = participant.participant?.getTrackPublication(
    Track.Source.ScreenShare,
  );

  // Determine if video should be shown
  const hasScreenShareVideo = isScreenShare && isScreenShareActive(participant.participant);
  const hasVideo =
    (participant.isCameraEnabled && cameraPublication?.isSubscribed) || hasScreenShareVideo;

  const isClickable = !!onClick;

  // Background effect (web only) — the local tile has a button that opens the picker.
  const hasBackgroundEffect = useSelector(
    roomActor,
    state => state.context.backgroundEffect.mode !== 'none',
  );
  const isNativeMode = useSelector(roomActor, state => state.context.isNativeMode);
  const showBlurToggle = participant.isLocal && !isScreenShare && !!hasVideo && !isNativeMode;
  // Bottom-right corner holds a control button on the local tile: the blur toggle
  // when the camera is on, otherwise the hand-raise button. Used to lift the
  // network-quality badge clear of whichever control owns the corner.
  const cornerHasControl =
    showBlurToggle || (participant.isLocal && !isScreenShare && !!onToggleHandRaise);

  // Check if this is the transcription agent (voice agents get an ordinary tile)
  const isAIAgent = isTranscriptionAgentIdentity(participant.identity);
  // A voice agent (e.g. Xyne Colleague) shows who talks to it the way Xyne Automatic's tile does.
  const voiceAgentController = useSelector(
    roomActor,
    state => state.context.voiceAgents[participant.identity]?.controller ?? null,
  );
  const controlledBy = isAIAgent ? aiController : voiceAgentController;
  const isControlled = (isAIAgent && aiController) || !!voiceAgentController;
  const canPin = !!onExpand && !isScreenShare && !compact && !isAIAgent;

  // Host detection + host name for the agent-tile menu: the backend stamps the
  // host's LiveKit identity as `createdBy` in room metadata (same source the toggle uses).
  const room = useSelector(roomActor, state => state.context.room);
  const hostIdentity = useMemo(() => {
    if (!room?.metadata) return null;
    try {
      return (JSON.parse(room.metadata) as { createdBy?: string }).createdBy ?? null;
    } catch {
      return null;
    }
  }, [room?.metadata]);
  const isHost = !!hostIdentity && hostIdentity === room?.localParticipant.identity;
  const hostName = useMemo(() => {
    if (!room || !hostIdentity) return null;
    if (hostIdentity === room.localParticipant.identity) return room.localParticipant.name ?? null;
    return room.remoteParticipants.get(hostIdentity)?.name ?? null;
  }, [room, hostIdentity]);

  // Use LiveKit's built-in hook for speaking detection - uses observables internally
  const isSpeaking = useIsSpeaking(participant.participant);

  // Track per-participant network quality
  const networkQuality = useParticipantNetworkQuality(participant.participant);

  // Determine avatar and background colors
  const colors = getAvatarColors(participant.identity);

  const { url: pictureUrl } = useProfilePictureUrl(
    participant.identity,
    getParticipantPicturePath(participant.participant),
  );

  // Camera-off backdrop is the participant's own profile picture, blown up and
  // blurred to a wash (Meet's treatment) — so a tile is recognisably *theirs*
  // rather than tinted by an arbitrary hash bucket. Falls back to the identity
  // colour when they have no picture or it fails to load. The AI agent keeps the
  // colour wash: its logo is a white disc, which blurs to a glaring pale tile.
  const [pictureBackdropFailed, setPictureBackdropFailed] = useState(false);
  const showPictureBackdrop = !!pictureUrl && !pictureBackdropFailed && !isAIAgent;

  // Create track references for LiveKit components only if publication exists.
  // Memoized so the trackRef keeps a stable identity across unrelated re-renders
  // (e.g. active-speaker / audio-level updates). Without this, VideoTrack
  // re-attaches the <video> element on every render, which flickers when a
  // processor (background blur) has swapped the underlying MediaStreamTrack.
  const videoTrackRef = useMemo(
    () =>
      hasScreenShareVideo && screenSharePublication && participant.participant
        ? {
            participant: participant.participant,
            source: Track.Source.ScreenShare,
            publication: screenSharePublication,
          }
        : cameraPublication && participant.participant
          ? {
              participant: participant.participant,
              source: Track.Source.Camera,
              publication: cameraPublication,
            }
          : undefined,
    [hasScreenShareVideo, screenSharePublication, cameraPublication, participant.participant],
  );

  const videoTrackStyle = useMemo(
    () => (participant.isLocal && !isScreenShare ? { transform: 'scaleX(-1)' } : undefined),
    [isScreenShare, participant.isLocal],
  );

  // State frame, drawn as an overlay ON TOP of the tile's contents rather than
  // as a border or inset ring on the tile itself. The tile's children are
  // full-bleed and absolutely positioned (blurred backdrop, scrim, <video>), and
  // every one of them paints over the element's own box — so an inset ring was
  // almost entirely hidden and the speaking state read as a faint outer haze.
  // An overlay is also free of layout cost: a real border width change would
  // resize the content box and nudge the video every time someone spoke.
  const getStateBorderClass = (): string => {
    if (isFocused && isScreenShare) {
      return 'border-[1.5px] border-blue-500';
    }
    if (isScreenShare) {
      return 'border-[1.5px] border-blue-400 group-hover:border-blue-300';
    }
    // General "this tile is the current main/focused view" highlight — used e.g.
    // when a camera tile has been pinned to the main stage during screen share.
    if (isFocused) {
      return 'border-[1.5px] border-blue-400';
    }
    // Hand raised — amber to draw attention (a raised hand usually means the
    // person is waiting to speak, so it takes precedence over the speaking ring).
    if (isHandRaised) {
      return compact ? 'border-[1.5px] border-amber-400' : 'border-2 border-amber-400';
    }
    // Active speaker: Meet's blue frame.
    if (isSpeaking && participant.isMicrophoneEnabled) {
      return compact ? 'border-[1.5px] border-[#8ab4f8]' : 'border-[3px] border-[#8ab4f8]';
    }
    // Resting state: a hairline highlight rather than a grey border. This is the
    // edge that reads as "pane of glass" rather than "boxed div".
    return 'border border-white/10';
  };

  // Outer glow. Lives on the tile itself (a non-inset box-shadow paints outside
  // the element, so nothing can cover it). Kept faint — the overlay border is the
  // real state signal; a strong glow bleeds onto neighbouring tiles.
  const getGlowClass = (): string => {
    if (isHandRaised) {
      return 'shadow-[0_0_8px_rgba(251,191,36,0.2)]';
    }
    if (isSpeaking && participant.isMicrophoneEnabled) {
      return 'shadow-[0_0_10px_rgba(138,180,248,0.25)]';
    }
    return compact ? 'shadow-lg' : 'shadow-[0_4px_24px_rgba(0,0,0,0.45)]';
  };

  return (
    <div
      className={cn(
        'relative bg-[#1e1f20] overflow-hidden flex items-center justify-center transition-all duration-200 group',
        compact ? 'rounded-xl' : 'rounded-2xl',
        isClickable && !isScreenShare && 'cursor-pointer hover:brightness-110',
        isScreenShare && 'cursor-pointer',
        getGlowClass(),
        className,
      )}
      role={isClickable ? 'button' : undefined}
      tabIndex={isClickable ? 0 : undefined}
      // React events bubble through portals: ignore ones from the portaled
      // background picker so using it doesn't also activate the tile.
      onClick={
        onClick &&
        ((e): void => {
          if (e.currentTarget.contains(e.target as Node)) onClick();
        })
      }
      onKeyDown={
        onKeyDown &&
        ((e): void => {
          if (e.currentTarget.contains(e.target as Node)) onKeyDown(e);
        })
      }
      data-track-category='CALLS'
      data-track-name='Participant_Tile'
      data-track-metadata={JSON.stringify({
        participantIdentity: participant.identity,
        participantName: participant.name,
      })}
    >
      {/* Hover actions — a small pill at the top-centre, clear of the avatar, the
          name/mic row bottom-left and the corner controls. Pin puts
          this participant on the main stage; the AI agent gets its actions menu
          instead (host: "Remove from call" opens the transcription popover, the
          reversible soft kill-switch; non-host: a note pointing to the host).
          Not shown on screen-share tiles (ScreenShareView has its own entry
          point) or compact mini-view tiles. */}
      {(canPin || (isAIAgent && !compact)) && (
        <div
          data-theme='midnight'
          className={cn(
            'absolute left-1/2 top-2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-full p-0.5 sm:top-3',
            'bg-black/60 shadow-md ring-1 ring-inset ring-white/15 backdrop-blur-md',
            'opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100',
          )}
        >
          {canPin && (
            <Button
              variant='ghost'
              size='sm'
              type='button'
              onClick={e => {
                e.stopPropagation();
                onExpand?.();
              }}
              title='Pin to the main stage'
              aria-label={`Pin ${participant.isLocal ? 'your' : `${participant.name}'s`} video`}
              data-track-category='CALLS'
              data-track-name='Expand_Participant_Tile'
              data-track-metadata={JSON.stringify({ participantIdentity: participant.identity })}
              className='text-xs flex items-center gap-1 rounded-full text-white hover:bg-white/15 hover:text-white dark:hover:bg-white/15 focus-visible:ring-white/60'
            >
              <Pin className='size-3.5' />
              <span>Pin</span>
            </Button>
          )}
          {isAIAgent && !compact && (
            <CompactActionsMenu
              triggerClassName='p-1.5 h-7 w-7 rounded-full border-0 bg-transparent text-white hover:bg-white/15'
              forceDarkTheme
              items={[
                isHost
                  ? {
                      onSelect: () => roomActor.send({ type: 'SET_PRIVACY_POPOVER', open: true }),
                      testId: 'remove-agent-menu-item',
                      customContent: (
                        <div className='flex items-start gap-2.5 px-3 py-2'>
                          <SlashedBot className='mt-0.5 h-4 w-4 text-destructive' />
                          <div className='min-w-0'>
                            <div className='text-sm font-semibold text-destructive'>
                              Remove from call
                            </div>
                            <div className='mt-0.5 text-xs leading-snug text-muted-foreground'>
                              Stops transcription for everyone. You can add the agent back later.
                            </div>
                          </div>
                        </div>
                      ),
                    }
                  : {
                      disabled: true,
                      onSelect: () => undefined,
                      testId: 'remove-agent-menu-item-disabled',
                      customContent: (
                        <div className='flex max-w-[16rem] items-start gap-2.5 px-3 py-2'>
                          <SlashedBot className='mt-0.5 h-4 w-4 shrink-0 text-muted-foreground' />
                          <div className='min-w-0 text-xs leading-snug text-muted-foreground'>
                            Please ask{' '}
                            <span className='font-semibold text-foreground'>
                              {hostName ?? 'the host'}
                            </span>{' '}
                            (host) to stop transcribing the call.
                          </div>
                        </div>
                      ),
                    },
              ]}
            />
          )}
        </div>
      )}

      {/* Video Track - Using LiveKit's VideoTrack component */}
      {(hasVideo || isScreenShare) && videoTrackRef ? (
        <VideoTrack
          trackRef={videoTrackRef}
          className={cn(
            'w-full h-full',
            // Camera tiles: object-cover so the tile is always fully filled with
            // no empty letterbox bars, matching Discord/Google Meet's grid tiles
            // (they crop-to-fill from center rather than pillarboxing). Screen
            // shares stay object-contain — cropping a shared screen would hide content.
            isScreenShare ? 'object-contain bg-black' : 'object-cover',
          )}
          style={videoTrackStyle}
        />
      ) : (
        <div
          className='relative flex items-center justify-center w-full h-full overflow-hidden'
          style={
            showPictureBackdrop
              ? { backgroundColor: '#1e1f20' }
              : {
                  // Fallback: a near-neutral tile lit by a soft radial wash of the
                  // identity colour behind the avatar — rather than that colour
                  // filling the whole cell as a flat saturated slab.
                  backgroundColor: '#1e1f20',
                  backgroundImage: `radial-gradient(115% 95% at 50% 45%, ${colors.background} 0%, rgba(30,31,32,0) 60%)`,
                }
          }
        >
          {showPictureBackdrop ? (
            <>
              {/* Scaled past the tile edges so the blur's soft, semi-transparent
                  border is clipped away rather than showing as a pale frame. */}
              <img
                src={pictureUrl}
                alt=''
                aria-hidden
                onError={() => setPictureBackdropFailed(true)}
                className={cn(
                  'pointer-events-none absolute inset-0 h-full w-full object-cover',
                  'scale-150 saturate-150 visual-regression-hide',
                  compact ? 'blur-xl' : 'blur-2xl sm:blur-3xl',
                )}
              />
              {/* Holds the wash well below the avatar and keeps the name pill and
                  badges legible over whatever the picture happens to contain. */}
              <div
                aria-hidden
                className='pointer-events-none absolute inset-0'
                style={{
                  background:
                    'radial-gradient(115% 95% at 50% 45%, rgba(30,31,32,0.35) 0%, rgba(30,31,32,0.92) 75%)',
                }}
              />
            </>
          ) : (
            /* Faint halo so the avatar sits *in* the wash instead of floating on top
               of it — kept low-opacity so it doesn't read as a glow. */
            <div
              aria-hidden
              className={cn(
                'pointer-events-none absolute rounded-full blur-2xl opacity-[0.08]',
                compact ? 'h-16 w-16' : 'h-28 w-28 sm:h-36 sm:w-36',
              )}
              style={{ backgroundColor: colors.avatar }}
            />
          )}
          {isAIAgent ? (
            <img
              src='/images/xyne_logo.png'
              alt='Xyne Automatic'
              className={cn(
                'relative rounded-full object-cover ring-1 ring-white/15 visual-regression-hide',
                avatarSize === 'small'
                  ? 'w-8 h-8'
                  : avatarSize === 'medium'
                    ? 'w-12 h-12'
                    : 'w-16 h-16',
              )}
            />
          ) : (
            <ParticipantAvatar
              name={participant.name || 'Unknown'}
              size={avatarSize}
              backgroundColor={colors.avatar}
              pictureUrl={pictureUrl}
              className='relative shadow-none ring-1 ring-white/15'
            />
          )}
        </div>
      )}

      {/* State frame. z-30 puts it above the video/backdrop and all the badges;
          pointer-events-none so the controls underneath stay clickable. */}
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-0 z-30',
          compact ? 'rounded-xl' : 'rounded-2xl',
          getStateBorderClass(),
        )}
      />

      {/* Screen Share Indicator Badge */}
      {showScreenShareBadge && (
        <div
          className={cn(
            'absolute bg-blue-500/85 backdrop-blur-md ring-1 ring-inset ring-white/20 rounded-full shadow-lg z-10',
            compact ? 'top-0.5 left-0.5 p-0.5' : 'top-1 left-1 sm:top-2 sm:left-2 p-1 sm:p-1.5',
          )}
        >
          <Monitor
            className={cn('text-white', compact ? 'w-2.5 h-2.5' : 'w-2.5 h-2.5 sm:w-3 sm:h-3')}
          />
        </div>
      )}

      {/* No per-tile <AudioTrack> here: `RoomAudioRenderer` is mounted once,
          globally, in GlobalCallOverlay.tsx and already plays every remote
          participant's audio exactly once for the whole call — regardless of
          how many ParticipantTile instances visually represent them (grid,
          spotlight main stage, spotlight sidebar, fullscreen modal, mini
          view, etc). Rendering a second <AudioTrack> per tile here used to
          double (or triple, whenever a participant appeared in more than one
          tile at once) their audio. */}

      {/* Bottom-left: mic state + name. The mic badge sits beside the name rather
          than in a corner, because the corners are taken by view controls
          (spotlight exit/fullscreen, modal close, the blur toggle). Presentation
          mode hides the name and the speaking bars but keeps the muted state. */}
      <div
        className={cn(
          'pointer-events-none absolute z-10 flex items-center visual-regression-hide',
          compact
            ? 'bottom-1 left-1 gap-1 max-w-[calc(100%-2rem)]'
            : 'bottom-2 left-2 gap-1.5 max-w-[calc(100%-4.5rem)] sm:bottom-3 sm:left-3',
        )}
      >
        <AudioIndicator
          isMuted={!participant.isMicrophoneEnabled}
          isSpeaking={isSpeaking && participant.isMicrophoneEnabled}
        />
        <span
          className={cn(
            'truncate font-medium text-white [text-shadow:0_1px_3px_rgba(0,0,0,0.75)]',
            compact ? 'text-[10px]' : 'text-xs sm:text-sm',
          )}
        >
          {participant.isLocal ? 'You' : isAIAgent ? 'Xyne Automatic' : participant.name}
        </span>
      </div>

      {/* Background effects - local tile only, when camera is on */}
      {showBlurToggle && (
        <Popover
          side='top'
          align='end'
          sideOffset={8}
          collisionPadding={8}
          className='z-90 rounded-xl border-0 bg-[#1e1f20] p-0 text-[#e3e3e3] shadow-2xl ring-1 ring-white/10'
          trigger={
            <button
              type='button'
              onClick={e => e.stopPropagation()}
              title='Backgrounds'
              aria-label='Backgrounds'
              data-track-category='CALLS'
              data-track-name='OPEN_BACKGROUND_PICKER_TILE'
              data-track-metadata={JSON.stringify({ active: hasBackgroundEffect })}
              className={cn(
                'absolute z-10 flex items-center justify-center rounded-full shadow-md transition-colors',
                'backdrop-blur-md ring-1 ring-inset ring-white/15',
                compact
                  ? 'bottom-1 right-1 p-1'
                  : 'bottom-1 right-1 p-1.5 sm:bottom-2 sm:right-2 sm:p-2',
                hasBackgroundEffect
                  ? 'bg-blue-600/90 text-white hover:bg-blue-500'
                  : 'bg-black/45 text-white hover:bg-black/70',
              )}
            >
              <ImagePlus className={cn(compact ? 'w-3 h-3' : 'w-4 h-4 sm:w-5 sm:h-5')} />
            </button>
          }
        >
          <BackgroundPicker />
        </Popover>
      )}

      {/* Raised-hand indicator — prominent, shown on EVERY participant's tile so
          all members clearly see who has their hand up (driven by data channel). */}
      {isHandRaised && (
        <div
          className={cn(
            'absolute left-0 top-0 z-20 flex items-center gap-1 rounded-br-xl bg-amber-500/90 backdrop-blur-md font-semibold text-white shadow-md',
            compact ? 'px-1 py-0.5 text-[9px]' : 'px-2 py-1 text-[10px] sm:text-xs',
          )}
        >
          <Hand
            className={cn('animate-bounce', compact ? 'h-2.5 w-2.5' : 'h-3.5 w-3.5 sm:h-4 sm:w-4')}
          />
          {!compact && <span className='hidden sm:inline'>Raised</span>}
        </div>
      )}

      {/* Hand Raise Toggle - local tile only, always available (no camera needed).
          Owns the bottom-right corner; when the camera is on the background-blur
          button takes the corner, so step left to sit beside it. */}
      {participant.isLocal && !isScreenShare && onToggleHandRaise && (
        <button
          onClick={e => {
            e.stopPropagation();
            onToggleHandRaise();
          }}
          title={isHandRaised ? 'Lower hand' : 'Raise hand'}
          aria-label={isHandRaised ? 'Lower hand' : 'Raise hand'}
          data-track-category='CALLS'
          data-track-name='TOGGLE_HAND_RAISE_TILE'
          data-track-metadata={JSON.stringify({ raised: !isHandRaised })}
          className={cn(
            'absolute z-10 flex items-center justify-center rounded-full shadow-md outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-white/60',
            compact ? 'bottom-1 p-1' : 'bottom-1 p-1.5 sm:bottom-2 sm:p-2',
            // Camera on → blur button holds the corner, so offset left; else take the corner.
            hasVideo
              ? compact
                ? 'right-6.5'
                : 'right-10 sm:right-12'
              : compact
                ? 'right-1'
                : 'right-1 sm:right-2',
            'backdrop-blur-md ring-1 ring-inset ring-white/15',
            isHandRaised
              ? 'bg-amber-500/90 text-white hover:bg-amber-400'
              : 'bg-black/45 text-white hover:bg-black/75',
          )}
        >
          <Hand className={cn(compact ? 'h-3 w-3' : 'h-4 w-4 sm:h-5 sm:w-5')} />
        </button>
      )}

      {/* AI Controller Badge - Show "Acquired by [UserName]" when AI is controlled */}
      {isControlled && (
        <div
          className={cn(
            'absolute bg-purple-600/85 backdrop-blur-md ring-1 ring-inset ring-white/20 text-white font-medium rounded-lg px-2 py-1 shadow-lg',
            compact
              ? 'top-0.5 right-0.5 text-[8px]'
              : 'top-1 right-1 sm:top-2 sm:right-2 text-[9px] sm:text-[10px]',
          )}
        >
          {isAIAgent && requestedAiController
            ? `Requested control from ${aiController?.name}`
            : `Acquired by ${controlledBy?.name}`}
        </div>
      )}

      {isVoiceAgentIdentity(participant.identity) && !isScreenShare && (
        <VoiceAgentTileStatus identity={participant.identity} compact={compact} />
      )}

      {/* Network quality indicator.
          Bottom-right corner is shared with the local tile's control button (blur
          when camera on, hand-raise when off). When a control holds the corner,
          lift the badge above it so the signal indicator stays visible on
          poor/lost connections. */}
      {(networkQuality === ConnectionQuality.Poor || networkQuality === ConnectionQuality.Lost) && (
        <div
          className={cn(
            'absolute rounded-full backdrop-blur-md ring-1 ring-inset ring-white/10 visual-regression-hide',
            compact
              ? cornerHasControl
                ? 'bottom-6 right-0.5 p-0.5'
                : 'bottom-0.5 right-0.5 p-0.5'
              : cornerHasControl
                ? 'bottom-10 right-1 sm:bottom-12 sm:right-2 p-1'
                : 'bottom-1 right-1 sm:bottom-2 sm:right-2 p-1',
            networkQuality === ConnectionQuality.Lost
              ? 'bg-black/50 text-red-400'
              : 'bg-black/50 text-amber-400',
          )}
          title={networkQuality === ConnectionQuality.Lost ? 'Connection lost' : 'Poor connection'}
        >
          <SignalBars
            activeColor={networkQuality === ConnectionQuality.Lost ? '#f87171' : '#fbbf24'}
            className={cn(compact ? 'w-2.5 h-2.5' : 'w-3.5 h-3.5')}
          />
        </div>
      )}
    </div>
  );
}
