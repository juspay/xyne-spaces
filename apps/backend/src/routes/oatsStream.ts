import WebSocket, { WebSocketServer } from 'ws';
import type { Server as HttpServer, IncomingMessage } from 'http';
import type { Socket } from 'net';
import { randomUUID } from 'crypto';
import { createWriteStream } from 'fs';
import { readFile, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { monitorEventLoopDelay } from 'perf_hooks';
import { setTimeout as sleep } from 'timers/promises';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import {
  createOatsRecording,
  endOatsRecording,
  storeOatsAudio,
  storeOatsTranscript,
  type OatsRecorder,
} from '@/bypassAcl/oatsRecordingServices';
import { transcriptReadyQueue } from '@/queues/transcriptReadyQueue';
import { openDeepgramStream, type DeepgramStreamHandlers } from '@/services/oatsDeepgramStream';
import { LivePace } from '@/services/audioQueue';
import { diarizeRecording, MAX_DIARIZED_SECONDS, openNeurolinkStream } from '@/services/oatsNeurolink';
import { diarizeWithSdk, openSdkStream } from '@/services/oatsSdkStream';
import { oatsEngine, speechSettings, type SpeechSettings } from '@/services/speechFlags';
import type { TranscriptEntry } from '@/services/transcriptService';
import { encodeSpeechPcmToMp4 } from '@/utils/ffmpeg';
import { authenticateUpgrade, isAllowedOrigin } from './voiceInputStream';

/**
 * An Oats recording without LiveKit (docs/oats-recording-without-livekit-plan.md): one socket
 * carries the microphone's PCM up and the transcript down. The audio is relayed to the engine
 * OATS_STT_ENGINE names; on stop the transcript is stored and handed to the recording pipeline
 * Scribe uses.
 *
 * The audio is also kept in a temporary file. After stop it is stored as the recording's
 * audio-only MP4, which is what the detail screen plays and downloads.
 *
 * Deepgram labels speakers live. NeuroLink does not: after stop that same file is sent to be
 * labelled, which rewrites the stored transcript before the summary is queued.
 *
 * Client → server: binary PCM16 LE mono 16 kHz frames, then the text frame {"type":"finish"}.
 * Server → client: ServerMessage, as JSON text frames.
 *
 * Transcript text is never logged.
 */

const OATS_STREAM_PATH = '/api/oats/stream';
const MAX_FRAME_BYTES = 1024 * 1024;
/** How long stop waits for Deepgram to flush its last results. */
const FINISH_TIMEOUT_MS = 10_000;
/** PCM16 mono 16 kHz. */
const AUDIO_BYTES_PER_SECOND = 32_000;
const TAG = '[OatsStream]';

type ServerMessage =
  /**
   * `notesCanvasId` is null when the notes canvas could not be made. `liveSpeakers` is false
   * for an engine that labels speakers only after stop, so the page can say so from the start.
   */
  | { type: 'ready'; externalId: string; startedAt: number; notesCanvasId: string | null; liveSpeakers: boolean }
  /** Times are relative to the start of the recording's audio. */
  | { type: 'interim' | 'final'; text: string; speaker: string; startMs: number; endMs: number }
  | { type: 'done' }
  | { type: 'error'; message: string };

// ponytail: counted in this process, so the limit is per pod (as voice input's is). Move to Redis if it must hold across pods.
const recordingUsers = new Set<string>();

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

type RecordingEngine = { name: 'deepgram' | 'neurolink' } | { name: 'neurolink-sdk'; settings: SpeechSettings };

function runRecording(ws: WebSocket, recorder: OatsRecorder, engine: RecordingEngine): void {
  const externalId = randomUUID();
  const startedAt = new Date();
  const entries: TranscriptEntry[] = [];
  /** NeuroLink's lines by their number, for the corrected text that follows each. */
  const lines = new Map<number, TranscriptEntry>();
  /** Deepgram labels speakers live; NeuroLink, as a service or in this process, after stop. */
  const liveSpeakers = engine.name === 'deepgram';
  // The audio is kept in one temporary file until stop: it becomes the recording played back
  // later, and NeuroLink labels speakers from it first.
  // ponytail: on this pod's disk, so a restart mid-recording loses it (as it loses the unsaved
  // transcript). Upload it in pieces as it arrives if that has to survive.
  const audioPath = join(tmpdir(), `oats-${externalId}.pcm`);
  const audio = createWriteStream(audioPath);
  audio.on('error', error => logger.error(`${TAG} audio_write_failed`, { externalId, error: error.message }));
  const deepgramOpen = deferred();
  const deepgramClosed = deferred();
  // How long this process kept the relay waiting behind other work.
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  loopDelay.enable();

  const send = (message: ServerMessage): void => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };

  const handlers: DeepgramStreamHandlers = {
    onOpen: deepgramOpen.resolve,
    onResult(result) {
      if (result.corrected) {
        // The saved line gets the corrected text; the page keeps the line it already shows.
        const line = lines.get(result.utterance ?? -1);
        if (line) line.text = result.text;
        return;
      }
      // Deepgram numbers speakers from 0, per connection; it knows no names.
      const speaker = `Speaker ${(result.speaker ?? 0) + 1}`;
      if (result.isFinal) {
        const entry: TranscriptEntry = {
          user: speaker,
          text: result.text,
          timestamp: (startedAt.getTime() + result.startMs) / 1000,
          participant_identity: '',
        };
        entries.push(entry);
        if (result.utterance !== undefined) lines.set(result.utterance, entry);
      }
      send({
        type: result.isFinal ? 'final' : 'interim',
        text: result.text,
        speaker,
        startMs: result.startMs,
        endMs: result.endMs,
      });
    },
    onError(error) {
      logger.error(`${TAG} deepgram_error`, { externalId, error: error.message });
    },
    onClose(expected) {
      deepgramClosed.resolve();
      if (expected) return;
      send({ type: 'error', message: 'Transcription stopped' });
      void finish();
    },
  };
  const deepgram =
    engine.name === 'deepgram'
      ? openDeepgramStream(config.deepgram.apiKey, handlers)
      : engine.name === 'neurolink-sdk'
        ? openSdkStream(engine.settings, handlers)
        : openNeurolinkStream(config.oats.neurolink, externalId, handlers);

  // The Call row and the Deepgram socket open side by side: the recorder waits for the slower one only.
  const created = createOatsRecording(recorder, externalId, startedAt);
  Promise.all([created, deepgramOpen.promise])
    .then(([call]) => {
      logger.info(`${TAG} ready`, { externalId, readyMs: Date.now() - startedAt.getTime() });
      const notesCanvasId = (call.metadata as { notesCanvasId?: string } | null)?.notesCanvasId ?? null;
      send({ type: 'ready', externalId, startedAt: startedAt.getTime(), notesCanvasId, liveSpeakers });
    })
    .catch((error: unknown) => {
      logger.error(`${TAG} start_failed`, { externalId, error });
      send({ type: 'error', message: 'Could not start the recording' });
      ws.close();
    });

  let finishing: Promise<void> | null = null;
  /** Every way out (stop, a dropped socket, Deepgram closing) ends here once: what was heard is saved and the Call is ended. */
  const finish = (): Promise<void> =>
    (finishing ??= (async () => {
      deepgram.finish();
      await Promise.race([deepgramClosed.promise, sleep(FINISH_TIMEOUT_MS)]);
      deepgram.close();
      loopDelay.disable();

      const call = await created.catch(() => null);
      let stored = false;
      let ended = false;
      if (call) {
        try {
          if (entries.length > 0) {
            // Before the Call ends, so an ended recording always has its transcript.
            await storeOatsTranscript(recorder, externalId, entries);
            stored = true;
          }
        } catch (error) {
          logger.error(`${TAG} transcript_store_failed`, { externalId, error });
        }
        try {
          await endOatsRecording(recorder, externalId);
          ended = true;
        } catch (error) {
          logger.error(`${TAG} end_failed`, { externalId, error });
        }
      }

      logger.info(`${TAG} finished`, {
        externalId,
        entries: entries.length,
        durationMs: Date.now() - startedAt.getTime(),
        loopDelayP99Ms: Math.round(loopDelay.percentile(99) / 1e6),
        loopDelayMaxMs: Math.round(loopDelay.max / 1e6),
      });
      // The recorder is done here; labelling speakers and the summary go on without the socket.
      send({ type: 'done' });
      ws.close();

      await new Promise<void>(resolve => audio.end(resolve));
      const audioSeconds = await stat(audioPath).then(
        file => file.size / AUDIO_BYTES_PER_SECOND,
        () => 0,
      );

      // ponytail: one upload, so a longer recording keeps its live lines, without speakers.
      // Send it in overlapping pieces and match voices across them when that matters.
      if (!liveSpeakers && ended && stored && audioSeconds <= MAX_DIARIZED_SECONDS) {
        const labelStartedAt = Date.now();
        try {
          const turns =
            engine.name === 'neurolink-sdk' ? await diarizeWithSdk(engine.settings, audioPath) : await diarizeRecording(config.oats.neurolink, audioPath, externalId);
          if (turns.length > 0) {
            await storeOatsTranscript(
              recorder,
              externalId,
              turns.map(turn => ({
                user: turn.speaker,
                text: turn.text,
                timestamp: startedAt.getTime() / 1000 + turn.start,
                participant_identity: '',
              })),
            );
          }
          logger.info(`${TAG} speakers_labelled`, {
            externalId,
            turns: turns.length,
            speakers: new Set(turns.map(turn => turn.speaker)).size,
            audioSeconds: Math.round(audioSeconds),
            labelMs: Date.now() - labelStartedAt,
          });
        } catch (error) {
          // The live transcript stays as stored.
          logger.error(`${TAG} speaker_labelling_failed`, { externalId, error: error instanceof Error ? error.message : String(error) });
        }
      }

      // The audio is saved for playback, whichever engine transcribed it. A failure here costs
      // the playback only: the transcript is stored already and the summary still runs.
      const mp4Path = `${audioPath}.mp4`;
      try {
        if (call && ended && audioSeconds > 0) {
          const saveStartedAt = Date.now();
          await encodeSpeechPcmToMp4(audioPath, mp4Path);
          await storeOatsAudio(recorder, call, await readFile(mp4Path));
          logger.info(`${TAG} audio_saved`, { externalId, audioSeconds: Math.round(audioSeconds), saveMs: Date.now() - saveStartedAt });
        }
      } catch (error) {
        logger.error(`${TAG} audio_save_failed`, { externalId, error: error instanceof Error ? error.message : String(error) });
      } finally {
        await rm(audioPath, { force: true }).catch(() => undefined);
        await rm(mp4Path, { force: true }).catch(() => undefined);
      }

      if (ended) {
        try {
          await transcriptReadyQueue.enqueue({ callId: externalId, hasTranscript: stored });
        } catch (error) {
          logger.error(`${TAG} summary_enqueue_failed`, { externalId, error });
        }
      }
    })());

  const pace = engine.name === 'neurolink-sdk' ? new LivePace(ws, AUDIO_BYTES_PER_SECOND) : undefined;
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      // ws hands binary frames over as a Buffer (its default binaryType).
      deepgram.sendAudio(data as Buffer);
      pace?.took(data as Buffer);
      audio.write(data as Buffer);
      return;
    }
    try {
      if ((JSON.parse(data.toString()) as { type?: unknown }).type === 'finish') void finish();
    } catch {
      // Not a control message.
    }
  });
  ws.on('close', () => {
    pace?.stop();
    void finish();
  });
  ws.on('error', error => logger.error(`${TAG} socket_error`, { externalId, error: error.message }));
}

export function attachOatsStreamHandler(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  httpServer.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    if (!(req.url ?? '').startsWith(OATS_STREAM_PATH)) return;

    const refuse = (status: string): void => {
      socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
      socket.destroy();
    };
    if (!isAllowedOrigin(req)) {
      logger.warn(`${TAG} Rejected upgrade from disallowed origin: ${req.headers.origin ?? '(none)'}`);
      return refuse('403 Forbidden');
    }

    void (async () => {
      try {
        const recorder = await authenticateUpgrade(req);
        if (!recorder) return refuse('401 Unauthorized');
        const flagUser = { id: recorder.userId, workspaceId: recorder.workspaceId };
        const name = await oatsEngine(flagUser);
        if (!name) return refuse('503 Service Unavailable');
        const engine = name === 'neurolink-sdk' ? { name, settings: await speechSettings(flagUser) } : { name };
        if (recordingUsers.has(recorder.userId)) return refuse('429 Too Many Requests');
        wss.handleUpgrade(req, socket, head, ws => {
          recordingUsers.add(recorder.userId);
          ws.once('close', () => recordingUsers.delete(recorder.userId));
          runRecording(ws, recorder, engine);
        });
      } catch (error) {
        logger.error(`${TAG} Upgrade error:`, error);
        refuse('500 Internal Server Error');
      }
    })();
  });

  logger.info(`${TAG} WS upgrade handler registered at ${OATS_STREAM_PATH}`);
}
