import { useGlobalSearchParams, usePathname, useRouter, useSegments } from 'expo-router';
import { LockOpen, Pause, Play } from 'lucide-react-native';
import { useCallback, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { CallBarShell } from '@/src/components/call/call-bar-shell';
import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { ICON_SIZE, cssVar } from '@/src/design-system';
import { colorOf } from '@/src/features/conversation/model/token-color';
import { useFlag } from '@/src/flags';
import { CALL_BAR_HEIGHT, isOnFullScreenRoute } from '@/src/hooks/useIsCallBarVisible';
import { sendRecordingAction, useRecordingStore } from '@/src/hooks/useRecordingStore';
import { tabRoute } from '@/src/navigation/routes';
import { isDarkSurface } from '@/src/theme/accent-contrast';
import { haptics } from '@/src/utils/haptics';
import { formatElapsedTime } from '@/src/utils/recordingUtils';

import { useElapsedMs } from '../use-recording-session';
import { Waveform, useRecordingPlace } from './recording-cards';

/** The Recordings list's path; its own live controls stand in for the bar there. */
const RECORDINGS_PATH = '/recordings';

/**
 * Whether the recording bar is up: the new Recordings screen is on, a
 * recording is starting or running, and the user is somewhere it adds
 * something. Not on the Recordings list or in the thread being recorded
 * (both show it already), not on a full-screen route, and never with a call,
 * whose bar wins.
 */
export function useRecordingBarVisible(isCallActive: boolean): boolean {
  const isNew = useFlag('ui.recordings');
  const status = useRecordingStore(s => s.status);
  const startedIn = useRecordingStore(s => s.startedIn);
  const segments = useSegments() as string[];
  const pathname = usePathname();
  const { threadId } = useGlobalSearchParams<{ threadId?: string | string[] }>();
  const openThreadId = Array.isArray(threadId) ? threadId[0] : threadId;
  if (!isNew || isCallActive) return false;
  if (status !== 'starting' && status !== 'recording') return false;
  if (pathname === RECORDINGS_PATH || isOnFullScreenRoute(segments)) return false;
  return !(startedIn !== null && openThreadId === startedIn.conversationId);
}

/**
 * The recording in progress, at the top of every other screen, in the call
 * bar's place and shape: pause or resume, where it is and how long, and stop.
 * Tapping it opens the Recordings tab, or the thread taking notes.
 */
export function RecordingBanner(): ReactElement {
  const router = useRouter();
  const { userID } = useAuthContextValues();
  const status = useRecordingStore(s => s.status);
  const isMicMuted = useRecordingStore(s => s.isMicMuted);
  const startTime = useRecordingStore(s => s.startTime);
  const startedIn = useRecordingStore(s => s.startedIn);
  const unencrypted = useRecordingStore(s => s.unencrypted);
  const elapsed = useElapsedMs(startTime);
  const place = useRecordingPlace(startedIn, userID, true).label;
  const accent = colorOf(useCSSVariable(cssVar('accent')));
  const subtle = colorOf(useCSSVariable(cssVar('subtle')));
  const onFill = colorOf(useCSSVariable(cssVar('accent-foreground')));

  const canControl = status === 'recording';
  const paused = canControl && isMicMuted;
  const color = paused ? subtle : accent;
  const lead = paused ? 'Paused' : startedIn ? 'Taking notes' : 'Recording';
  const label = startedIn ? `${lead} · ${place}` : lead;
  // No key came with it: say so, so nobody takes it for a private recording.
  const privacy = unencrypted ? ', not end-to-end encrypted' : '';
  const clock = formatElapsedTime(elapsed);
  const PauseIcon = paused ? Play : Pause;

  // Back to the shell's tab rather than pushed: pushing would stack a second shell. From a
  // screen pushed above the shell, dismiss to it; on the shell itself, switch tabs.
  const openRecordings = useCallback((): void => {
    const href = tabRoute('recordings');
    if (router.canDismiss()) router.dismissTo(href);
    else router.navigate(href);
  }, [router]);

  // navigate, as the call bar does: a second tap reuses the thread it opened.
  const open = useCallback((): void => {
    if (!startedIn) {
      openRecordings();
      return;
    }
    router.navigate({
      pathname: '/chat/[channelId]/[threadId]',
      params: {
        channelId: startedIn.channelId,
        threadId: startedIn.conversationId,
        isTranscript: 'false',
      },
    });
  }, [openRecordings, router, startedIn]);

  // The Recordings screen stops it on arrival and asks for the name, as a stop from the
  // notification does: one naming flow, whether its tab was already up or not.
  const stop = useCallback((): void => {
    void haptics.buttonTap();
    sendRecordingAction({ type: 'requestStop' });
    openRecordings();
  }, [openRecordings]);

  const togglePause = useCallback((): void => {
    void haptics.buttonTap();
    sendRecordingAction({ type: isMicMuted ? 'resumeRecording' : 'pauseRecording' });
  }, [isMicMuted]);

  return (
    <CallBarShell
      color={color}
      statusBarStyle={isDarkSurface(onFill) ? 'dark-content' : 'light-content'}
    >
      <View className='flex-row items-center gap-3 px-3' style={{ height: CALL_BAR_HEIGHT }}>
        <Pressable
          onPress={togglePause}
          disabled={!canControl}
          hitSlop={10}
          accessibilityRole='button'
          accessibilityLabel={paused ? 'Resume recording' : 'Pause recording'}
          className='size-9 items-center justify-center rounded-full bg-spaces-accent-foreground/20 active:opacity-pressed disabled:opacity-disabled'
        >
          <PauseIcon size={ICON_SIZE.sm} color={onFill} fill={onFill} />
        </Pressable>
        <Pressable
          onPress={open}
          accessibilityRole='button'
          accessibilityLabel={`${label}, ${clock}${privacy}`}
          accessibilityHint={startedIn ? 'Opens the thread' : 'Opens Recordings'}
          className='h-11 min-w-0 flex-1 flex-row items-center justify-center gap-2 active:opacity-pressed'
        >
          {unencrypted ? <LockOpen size={ICON_SIZE.sm} color={onFill} /> : null}
          <Waveform bars={5} active={canControl && !paused} height={ICON_SIZE.sm} onAccent />
          <Text
            numberOfLines={1}
            className='shrink text-body-sm font-spaces-semibold text-spaces-accent-foreground'
          >
            {unencrypted ? `${label} · Not encrypted` : label}
          </Text>
          <Text className='shrink-0 text-body-sm font-spaces-semibold tabular-nums text-spaces-accent-foreground'>
            {`· ${clock}`}
          </Text>
        </Pressable>
        <Pressable
          onPress={stop}
          disabled={!canControl}
          hitSlop={10}
          accessibilityRole='button'
          accessibilityLabel='Stop recording'
          className='size-9 items-center justify-center rounded-full bg-spaces-accent-foreground active:opacity-pressed disabled:opacity-disabled'
        >
          <View className='size-3 rounded-sm' style={{ backgroundColor: color }} />
        </Pressable>
      </View>
    </CallBarShell>
  );
}
