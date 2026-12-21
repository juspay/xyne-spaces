import { requestRecordingPermissionsAsync } from 'expo-audio';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { sendRecordingAction, useRecordingStore } from '@/src/hooks/useRecordingStore';
import { roomActor } from '@/src/machines/roomMachine';
import { recordingService } from '@/src/services/recordingService';
import { getRecordingState, type RecordingState } from '@/src/stores/recordingStore';
import type { RecordingStatus } from '@/src/types/recordings';

/** Why a recording was not started: no microphone, or a call or recording already runs. */
export type StartBlock = 'mic-denied' | 'busy';

/**
 * Asks for the microphone, then starts a recording (in `thread`, when given)
 * unless a call or another recording is already running.
 */
export async function startRecordingGuarded(
  thread?: RecordingState['startedIn'],
): Promise<StartBlock | null> {
  const permission = await requestRecordingPermissionsAsync();
  if (!permission.granted) return 'mic-denied';
  const { status } = getRecordingState();
  // The prompt yields; a call or another recording may have started meanwhile.
  if ((status !== 'idle' && status !== 'error') || !roomActor.getSnapshot().matches('idle')) {
    return 'busy';
  }
  sendRecordingAction({ type: 'clearTranscripts' });
  sendRecordingAction({ type: 'startRecording', ...(thread ?? {}) });
  return null;
}

/** A recording just stopped from this screen, waiting for its name. */
export type StoppedRecording = { externalId: string | null; startTime: number | null };

export type RecordingSession = {
  status: RecordingStatus;
  /** The call being recorded, once the server has made it. */
  externalId: string | null;
  startedIn: RecordingState['startedIn'];
  startTime: number | null;
  isMicMuted: boolean;
  start: () => void;
  /** Stops it and asks for its name. */
  stop: () => void;
  togglePause: () => void;
  stopped: StoppedRecording | null;
  /** Names the stopped recording; throws when the server refuses, leaving it to name. */
  saveName: (title: string) => Promise<void>;
  closeNaming: () => void;
};

/**
 * The recordings screens' recording: start, pause, stop and naming over the
 * recording store, and the starts and stops a deep link or the WebView bridge
 * asks for while the screen is up.
 */
export function useRecordingSession(): RecordingSession {
  const status = useRecordingStore(s => s.status);
  const externalId = useRecordingStore(s => s.externalId);
  const startedIn = useRecordingStore(s => s.startedIn);
  const startTime = useRecordingStore(s => s.startTime);
  const isMicMuted = useRecordingStore(s => s.isMicMuted);
  const pendingAutoStart = useRecordingStore(s => s.pendingAutoStart);
  const pendingStop = useRecordingStore(s => s.pendingStop);
  const [stopped, setStopped] = useState<StoppedRecording | null>(null);

  const start = useCallback((): void => {
    sendRecordingAction({ type: 'clearTranscripts' });
    sendRecordingAction({ type: 'startRecording' });
  }, []);

  const stop = useCallback((): void => {
    const state = getRecordingState();
    const next = { externalId: state.externalId, startTime: state.startTime };
    sendRecordingAction({ type: 'stopRecording' });
    setStopped(next);
  }, []);

  const togglePause = useCallback((): void => {
    sendRecordingAction({ type: isMicMuted ? 'resumeRecording' : 'pauseRecording' });
  }, [isMicMuted]);

  useEffect(() => {
    if (pendingAutoStart && (status === 'idle' || status === 'error')) start();
  }, [pendingAutoStart, status, start]);

  useEffect(() => {
    if (pendingStop && status === 'recording') stop();
  }, [pendingStop, status, stop]);

  const saveName = useCallback(
    async (title: string): Promise<void> => {
      if (stopped?.externalId) {
        await recordingService.updateRecordingTitle(stopped.externalId, title);
      }
      setStopped(null);
      sendRecordingAction({ type: 'clearTranscripts' });
    },
    [stopped],
  );

  const closeNaming = useCallback((): void => setStopped(null), []);

  return useMemo(
    () => ({
      status,
      externalId,
      startedIn,
      startTime,
      isMicMuted,
      start,
      stop,
      togglePause,
      stopped,
      saveName,
      closeNaming,
    }),
    [
      closeNaming,
      externalId,
      isMicMuted,
      saveName,
      start,
      startTime,
      startedIn,
      status,
      stop,
      stopped,
      togglePause,
    ],
  );
}

/** Milliseconds since `startTime`, ticking each second while it is set. */
export function useElapsedMs(startTime: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startTime === null) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return (): void => clearInterval(timer);
  }, [startTime]);
  return startTime === null ? 0 : Math.max(0, now - startTime);
}
