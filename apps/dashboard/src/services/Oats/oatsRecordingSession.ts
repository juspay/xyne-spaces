import { BASE_URL } from '../clients/apiClient';
import { startPcmCapture, type PcmCapture } from '../VoiceInput/pcmCapture';
import { logger } from '../../utils/logger';

// One recording on the Oats socket (backend routes/oatsStream.ts): microphone PCM goes up,
// transcript lines come down, on one WebSocket. No LiveKit. The recording store drives it.

/** 16 kHz, 16-bit, mono: 32 bytes of audio per millisecond. */
const BYTES_PER_MS = 32;

type ServerMessage =
  | {
      type: 'ready';
      externalId: string;
      startedAt: number;
      notesCanvasId: string | null;
      liveSpeakers: boolean;
    }
  | { type: 'interim' | 'final'; text: string; speaker: string; startMs: number; endMs: number }
  | { type: 'done' }
  | { type: 'error'; message: string };

export interface OatsTranscriptLine {
  speaker: string;
  text: string;
  /** When the line was spoken, in ms since 1970. */
  spokenAt: number;
}

export interface OatsRecordingHandlers {
  /**
   * `notesCanvasId` is null when the server could not make the notes canvas. `liveSpeakers` is
   * false when the engine labels speakers only after the recording stops.
   */
  onReady: (
    externalId: string,
    startedAt: number,
    notesCanvasId: string | null,
    liveSpeakers: boolean,
  ) => void;
  onLine: (line: OatsTranscriptLine) => void;
  /** The recording cannot go on. Not called after `stop()`. */
  onError: (message: string) => void;
}

export interface OatsRecordingSession {
  /** While paused, microphone audio is dropped instead of sent. */
  setPaused: (paused: boolean) => void;
  /** Ends the recording; the server saves it and closes the socket. */
  stop: () => void;
}

export function startOatsRecordingSession(handlers: OatsRecordingHandlers): OatsRecordingSession {
  const pressedAt = performance.now();
  const ws = new WebSocket(`${BASE_URL.replace(/^http/, 'ws')}/oats/stream`);
  let capture: PcmCapture | null = null;
  // Audio is captured from the start; what is heard before the server is ready waits here.
  let waiting: ArrayBuffer[] | null = [];
  let startedAt = Date.now();
  let sentMs = 0;
  let maxLagMs = 0;
  let paused = false;
  let stopped = false;

  const sendFrame = (frame: ArrayBuffer): void => {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(frame);
    sentMs += frame.byteLength / BYTES_PER_MS;
  };
  const fail = (message: string): void => {
    if (stopped) return;
    stopped = true;
    capture?.stop();
    ws.close();
    handlers.onError(message);
  };

  ws.onmessage = (event: MessageEvent<string>): void => {
    const message = JSON.parse(event.data) as ServerMessage;
    switch (message.type) {
      case 'ready':
        startedAt = message.startedAt;
        for (const frame of waiting ?? []) sendFrame(frame);
        waiting = null;
        logger.info('oats_recording_ready', { readyMs: Math.round(performance.now() - pressedAt) });
        handlers.onReady(
          message.externalId,
          message.startedAt,
          message.notesCanvasId,
          message.liveSpeakers,
        );
        break;
      case 'interim':
      case 'final':
        // How far the newest text trails the audio already sent.
        maxLagMs = Math.max(maxLagMs, Math.round(sentMs - message.endMs));
        if (message.type === 'final') {
          handlers.onLine({
            speaker: message.speaker,
            text: message.text,
            spokenAt: startedAt + message.startMs,
          });
        }
        break;
      case 'done':
        logger.info('oats_recording_done', { maxLagMs, sentMs: Math.round(sentMs) });
        break;
      case 'error':
        fail(message.message);
        break;
    }
  };
  ws.onclose = (): void => fail('The recording connection closed');

  startPcmCapture({
    onFrame: frame => {
      if (paused) return;
      if (waiting) waiting.push(frame);
      else sendFrame(frame);
    },
  })
    .then(started => {
      if (stopped) started.stop();
      else capture = started;
    })
    .catch(() => fail('Microphone access is needed to record'));

  return {
    setPaused: (next: boolean): void => {
      paused = next;
    },
    stop: (): void => {
      if (stopped) return;
      stopped = true;
      // Flushes the last partial frame before the finish message.
      capture?.stop();
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'finish' }));
      else ws.close();
    },
  };
}
